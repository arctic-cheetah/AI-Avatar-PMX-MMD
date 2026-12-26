"""Persistent Applio worker: Edge TTS + RVC with the model kept loaded.

Runs under Applio's own Python environment, never the avatar's:

    <Applio>/.venv/bin/python controller/applio_worker.py '<settings JSON>'
    (working directory: the Applio installation)

Only the standard library and Applio's own packages may be imported here.

Protocol: one JSON object per line. After loading and a warm-up conversion it
writes {"ready": true, "device": {...}, ...}, or {"ready": false, "error"} when
it cannot start (for example --rvc-device gpu without a GPU). Each request {"id", "run", "text", "source",
"output"} gets one reply {"id", "ok", ...}. {"cancel": "<run>"} drops that run's
requests that have not started RVC yet (reply: ok false, cancelled true).
Applio's own prints go to stderr so stdout carries only protocol lines.

Requests are pipelined: Edge TTS for later sentences runs while RVC converts an
earlier one. RVC runs on one thread, strictly in request order, so replies come
back in order unless a request fails or is cancelled.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import threading
from concurrent.futures import ThreadPoolExecutor
import math
import os
import struct
import sys
import tempfile
import time
import wave

EDGE_ATTEMPTS = 3
EDGE_CONCURRENCY = 2  # more parallel Edge requests make HTTP 429 likelier
MAX_PITCH_SHIFT = 12  # semitones; mood prosody itself stays within ±2
MAX_BENDS = 4         # pitch bends per sentence
MAX_BEND = 12.0       # semitones at a bend's peak; beyond ~+15 st total RVC turns rough
BEND_PEAK = 0.4       # a bend rises to its peak 40 % of the way through its span
# Question pitch fill (#314): voice a breathy last word that RMVPE dropped.
FILL_FLOOR_DB = -35.  # quieter frames (re the loudest frame) count as silence
FILL_LOW_HZ = 900.    # voiced frames keep most of their energy below this
FILL_LOW_SHARE = .6   # /s/ and /f/ measured 0.00-0.09, the breathy /i/ 0.81-0.96
FILL_WINDOW = 320     # samples each side of a frame (40 ms at 16 kHz)
FILL_THRESHOLD = .005  # second RMVPE pass; Applio's own threshold is 0.03
FILL_RANGE = 7.       # semitones from the clip's median pitch that count as plausible
FILL_REACH = 25       # frames beyond the word searched for plausible neighbours
# A filled word's rise sounded breathy and rough at +9.5 to +11.7 st (27 Dec 2026).
FILL_MAX_RISE = 5.    # semitones from the filled word's first voiced frame to its peak
FILL_MAX_STEP = 1.    # semitones between neighbouring voiced frames of a filled word


RVC_DEVICES = ('auto', 'gpu', 'cpu')


def hide_gpus(environ, requested: str) -> None:
    """For ``cpu``, hide every GPU from ROCm and CUDA PyTorch; call before importing torch."""
    if requested == 'cpu':
        environ['HIP_VISIBLE_DEVICES'] = ''
        environ['CUDA_VISIBLE_DEVICES'] = ''


def describe_device(torch) -> dict:
    """What RVC runs on: Applio uses ``cuda:0`` whenever PyTorch sees a GPU (ROCm too)."""
    hip, cuda = torch.version.hip, torch.version.cuda
    build = f'rocm {hip}' if hip else f'cuda {cuda}' if cuda else 'cpu'
    if not torch.cuda.is_available():
        info = {'device': 'cpu', 'backend': 'cpu', 'torch': torch.__version__}
        return {**info, 'build': build} if build != 'cpu' else info
    props = torch.cuda.get_device_properties(0)
    arch = getattr(props, 'gcnArchName', None)
    if not arch:
        major, minor = torch.cuda.get_device_capability(0)
        arch = f'sm_{major}{minor}'
    return {'device': 'gpu', 'backend': build, 'gpu': props.name, 'arch': arch,
            'torch': torch.__version__}


def require_device(requested: str, info: dict) -> None:
    """Refuse to start when ``gpu`` was asked for but PyTorch sees none."""
    if requested == 'gpu' and info['device'] != 'gpu':
        raise RuntimeError(
            f"--rvc-device gpu: no GPU visible to this Applio's PyTorch "
            f"(torch {info.get('torch')}, {info.get('build', 'cpu')} build). Use an Applio install "
            f"with GPU PyTorch, e.g. --applio-dir ../Applio-rocm, or --rvc-device auto")


def validate_bends(bends) -> None:
    """Check per-sentence pitch bends: up to MAX_BENDS [start, end, semitones(, peak, target Hz, peak seconds)] in source seconds."""
    def number(value):
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    if not isinstance(bends, list) or len(bends) > MAX_BENDS:
        raise ValueError(f'bend must be a list of up to {MAX_BENDS} [start, end, semitones]')
    for bend in bends:
        if not isinstance(bend, (list, tuple)) or len(bend) not in (3, 4, 5, 6) or not all(map(number, bend)):
            raise ValueError('expected start, end, semitones, optional peak, target Hz and peak seconds')
        start, end, semitones = bend[:3]
        if len(bend) >= 5 and not (50 <= bend[4] <= 1100 and semitones > 0):
            raise ValueError('targeted bends need positive lift and a target between 50 and 1100 Hz')
        if len(bend) == 6 and not 0 < bend[5] <= 1:
            raise ValueError('peak time must be positive and at most one second')
        if len(bend) >= 4 and not 0.05 <= bend[3] <= 1.0:
            raise ValueError('a bend peak must be between 0.05 and 1 of its span')
        if not 0 <= start < end <= 60 or abs(semitones) > MAX_BEND:
            raise ValueError(f'bend needs 0 <= start < end <= 60 s and at most ±{MAX_BEND} semitones')


def validate_fills(fills) -> None:
    """Check question pitch-fill spans: up to MAX_BENDS [start, end] in source seconds."""
    def number(value):
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    if not isinstance(fills, list) or len(fills) > MAX_BENDS:
        raise ValueError(f'fill must be a list of up to {MAX_BENDS} [start, end]')
    for span in fills:
        if not isinstance(span, (list, tuple)) or len(span) != 2 or not all(map(number, span)):
            raise ValueError('expected fill [start, end] in seconds')
        if not 0 <= span[0] < span[1] <= 60:
            raise ValueError('fill needs 0 <= start < end <= 60 s')


def _low_pass(samples, rate: float, cutoff: float) -> list[float]:
    """Fourth-order Butterworth low-pass: two cascaded biquads (Q 0.541 and 1.307)."""
    out = [float(v) for v in samples]
    w = 2 * math.pi * cutoff / rate
    for q in (.5412, 1.3066):
        alpha, cos = math.sin(w) / (2 * q), math.cos(w)
        a0 = 1 + alpha
        b0 = b2 = (1 - cos) / 2 / a0
        b1, a1, a2 = (1 - cos) / a0, -2 * cos / a0, (1 - alpha) / a0
        x1 = x2 = y1 = y2 = 0.
        for i, value in enumerate(out):
            y = b0 * value + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
            x2, x1, y2, y1 = x1, value, y1, y
            out[i] = y
    return out


def _ac_energy(values) -> float:
    """Mean power after removing the mean (Kokoro can leave a near-DC offset under /f/)."""
    if not values:
        return 0.
    mean = sum(values) / len(values)
    return sum((v - mean) ** 2 for v in values) / len(values)


def frame_voicing(x, frames, hop: int, rate: float, window: int = FILL_WINDOW):
    """Per analysis frame of ``x``: level in dB re the loudest frame, and the
    share of energy below FILL_LOW_HZ (only for ``frames``, a list of indices)."""
    x = [float(v) for v in x]
    loudest = max((_ac_energy(x[c - window:c + window]) for c in range(window, len(x) - window, hop)),
                  default=0.)
    levels, shares = {}, {}
    for i in frames:
        lo, hi = max(0, i * hop - window), min(len(x), i * hop + window)
        total = _ac_energy(x[lo:hi])
        if hi <= lo or loudest <= 0 or total <= 0:
            levels[i], shares[i] = -math.inf, 0.
            continue
        levels[i] = 10 * math.log10(total / loudest)
        warm = max(0, lo - window)  # let the filter settle before the window
        low = _low_pass(x[warm:hi], rate, FILL_LOW_HZ)[lo - warm:]
        shares[i] = _ac_energy(low) / total
    return levels, shares


def fill_voiced_gaps(f0, span: range, levels: dict, shares: dict, candidates=None):
    """Pitch for the zero frames of ``span`` that look voiced, or None to leave ``f0`` alone.

    Acts only when such frames are more than half of the span (RMVPE lost most
    of the word), so edges of silence and mostly pitched words stay as they are. ``candidates()`` may give a low-threshold pitch track; values
    within FILL_RANGE semitones of the median are used, others interpolated.
    """
    gaps = [i for i in span if f0[i] <= 0
            and levels.get(i, -math.inf) >= FILL_FLOOR_DB and shares.get(i, 0.) >= FILL_LOW_SHARE]
    if 2 * len(gaps) <= len(span):
        return None
    pitched = sorted(float(v) for v in f0 if v > 0)
    if not pitched:
        return None
    median = pitched[len(pitched) // 2]
    def plausible(hz):
        return hz > 0 and abs(12 * math.log2(hz / median)) <= FILL_RANGE
    track = [float(v) for v in f0]
    if candidates is not None:
        low = candidates()
        for i in gaps:
            if i < len(low) and plausible(float(low[i])):
                track[i] = float(low[i])
    lo, hi = max(0, span.start - FILL_REACH), min(len(track), span.stop + FILL_REACH)
    anchors = [i for i in range(lo, hi) if plausible(track[i])]
    if not anchors:
        return None
    filled = [float(v) for v in f0]
    for i in gaps:
        if plausible(track[i]):
            filled[i] = track[i]
            continue
        before = [j for j in anchors if j < i]
        after = [j for j in anchors if j > i]
        if before and after:
            j, k = before[-1], after[0]
            filled[i] = track[j] * (track[k] / track[j]) ** ((i - j) / (k - j))
        else:
            filled[i] = track[before[-1] if before else after[0]]
    return filled


def bend_shape(t: float, start: float, end: float, peak: float = BEND_PEAK) -> float:
    """0 outside the span; a smooth rise to 1 at ``peak`` (fraction of the span), then a fall.

    With ``peak`` 1 the bend rises all the way to the end of the span (a question).
    """
    if t <= start or t >= end:
        return 0.0
    u = (t - start) / (end - start)
    if u < peak:
        return math.sin(math.pi / 2 * u / peak) ** 2
    return math.cos(math.pi / 2 * (u - peak) / (1 - peak)) ** 2


def bend_factors(frames: int, frame_seconds: float, offset_seconds: float, bends) -> list[float]:
    """F0 multipliers per frame; frame i is at i * frame_seconds - offset_seconds in the source."""
    factors = []
    for i in range(frames):
        t = i * frame_seconds - offset_seconds
        semitones = sum(bend[2] * bend_shape(t, bend[0], bend[1], *bend[3:4]) for bend in bends)
        factors.append(2 ** (semitones / 12))
    return factors


def fit_word_peak(f0, factors, frame_seconds, offset_seconds, bend):
    """Scale a whole contour together so it reaches its target without a flat top."""
    start, end, amount, peak, target = bend[:5]
    # The corrected exclamations added a second rise about 95 ms into the
    # word. Put questions on the early vowel too, before the weak ending.
    peak_seconds = bend[5] if len(bend) == 6 else .095
    early = min(.4, peak_seconds / (end - start))
    if peak == BEND_PEAK:
        stages = [(peak, amount), (early, MAX_BEND - amount)]
    else:
        stages = [(min(peak, early) if peak < 1 else peak, MAX_BEND)]
    voiced = [(i, i * frame_seconds - offset_seconds) for i, hz in enumerate(f0)
              if hz > 0 and start < i * frame_seconds - offset_seconds < end]
    for position, budget in stages:
        # One gain for the whole shape. Stop when any voiced frame reaches
        # the target, or when the combined lift would exceed one octave.
        shapes = [(i, bend_shape(t, start, end, position)) for i, t in voiced]
        lift = budget
        for i, shape in shapes:
            if shape > 0:
                room = min(2., target / float(f0[i])) / factors[i]
                lift = min(lift, 12 * math.log2(room) / shape)
        if lift <= 0:
            break
        for i, shape in shapes:
            factors[i] *= 2 ** (lift * shape / 12)
        if lift < budget:
            break


def coarse_pitch(f0, mel_min: float, mel_max: float) -> list[int]:
    """Applio's 255-bucket coarse pitch for an F0 curve (same formula as Pipeline.get_f0)."""
    coarse = []
    for value in f0:
        mel = 1127 * math.log(1 + float(value) / 700)
        if mel > 0:
            mel = (mel - mel_min) * 254 / (mel_max - mel_min) + 1
        coarse.append(int(round(min(255.0, max(1.0, mel)))))
    return coarse


def limit_bend(hz: float, factor: float, ceiling_hz: float) -> float:
    """Limit added lift to one octave and remaining Hz headroom after RVC's pitch shift.

    Preserve natural highs, unvoiced frames, and downward bends.
    """
    return min(hz * min(factor, 2.0), max(hz, ceiling_hz))


def detector_candidates(pipe, x, frames: int, call: dict):
    """A lazy low-threshold RMVPE track in the same units as Applio's F0 (pitch shift applied)."""
    def run():
        if call.get('f0_method', 'rmvpe') != 'rmvpe' or 'rmvpe' not in getattr(pipe, 'f0_models', {}):
            return []
        samples = [float(v) for v in x]
        ordered = sorted(abs(v) for v in samples)
        scale = ordered[min(len(ordered) - 1, int(.999 * (len(ordered) - 1)))] if ordered else 0.
        if scale <= 0:
            return []
        audio = [v / scale for v in samples]  # Applio normalises the same way before RMVPE
        if hasattr(x, 'dtype'):
            import numpy
            audio = numpy.asarray(audio, dtype=numpy.float32)
        shift = 2 ** (call.get('pitch', 0) / 12)
        try:
            low = pipe.f0_models['rmvpe'].get_f0(audio, filter_radius=FILL_THRESHOLD)
        except Exception as error:  # interpolate instead of failing the sentence
            print(f'Question pitch fill: RMVPE pass failed ({type(error).__name__}); '
                  'interpolating.', file=sys.stderr)
            return []
        return [float(v) * shift for v in list(low)[:frames]]
    return run


def cap_filled_rise(curve, span, base, plausible=lambda i: True, max_rise: float = FILL_MAX_RISE,
                    max_step: float = FILL_MAX_STEP) -> None:
    """Limit a filled word's rise in place, measured from ``base(first)``: the pitch of
    its first believable voiced frame before any bend. The contour above that note is
    scaled so its peak is at most ``max_rise`` semitones up (same shape, no flat top),
    then it climbs from that note in steps of at most ``max_step``. Frames for which
    ``plausible(i)`` is false (creak an octave low) are left alone."""
    voiced = [i for i in span if curve[i] > 0 and plausible(i)]
    if not voiced:
        return
    start = float(base(voiced[0]))
    rise = max(12 * math.log2(curve[i] / start) for i in voiced)
    if rise > max_rise:
        for i in voiced:
            semitones = 12 * math.log2(curve[i] / start)
            if semitones > 0:
                curve[i] = start * 2 ** (semitones * max_rise / rise / 12)
    previous = start
    for i in voiced:
        semitones = max(-max_step, min(max_step, 12 * math.log2(curve[i] / previous)))
        curve[i] = previous * 2 ** (semitones / 12)
        previous = curve[i]


def fill_pitch(pipe, x, f0, fills, call: dict):
    """Apply every fill span to ``f0``; returns the new curve (or None if nothing
    changed) and the spans of frames that were filled."""
    step, offset = pipe.window / pipe.sample_rate, pipe.t_pad / pipe.sample_rate
    curve, acted = [float(v) for v in f0], []
    for start, end in fills:
        inside = [i for i in range(len(curve)) if start < i * step - offset < end]  # as the bends
        span = range(inside[0], inside[-1] + 1) if inside else range(0)
        if not any(curve[i] <= 0 for i in span):
            continue
        samples = x.tolist() if hasattr(x, 'tolist') else x
        levels, shares = frame_voicing(samples, list(span), pipe.window, pipe.sample_rate)
        filled = fill_voiced_gaps(curve, span, levels, shares,
                                  detector_candidates(pipe, x, len(curve), call))
        if filled is not None:
            curve = filled
            acted.append(span)
    return (curve if acted else None), acted


def _source_pitch(audio, start, end, expected, floor):
    """Check every 10 ms hop against the unshifted source, including missing frames."""
    import numpy as np

    # A 40 ms Hann window resolves the expected fundamental from the low island.
    # Check the central hop separately so nearby vowels cannot bridge silence.
    centres = np.arange(start, end) * 160
    if centres[0] < 320 or centres[-1] + 320 > len(audio):
        return None
    frames = audio[centres[:, None] + np.arange(-320, 320)]
    hops = frames[:, 320:480]
    power = np.mean(hops ** 2, axis=1)
    # Reject short noisy consonants that the longer window would smear out.
    roughness = np.mean(np.diff(hops, axis=1) ** 2, axis=1)
    if not np.all((power > floor) & (roughness < .25 * power)):
        return None
    spectrum = np.abs(np.fft.rfft(frames * np.hanning(640), n=1600)) ** 2
    hz = np.arange(spectrum.shape[1]) * 10
    band = (hz >= .75 * expected) & (hz <= 1.25 * expected)
    fundamental = spectrum[:, band].sum(axis=1)
    low = spectrum[:, (hz >= 50) & (hz <= 120)].sum(axis=1)
    if not np.all((fundamental > .08 * spectrum.sum(axis=1)) & (fundamental > 2 * low)):
        return None
    return np.median(hz[band][spectrum[:, band].argmax(axis=1)])


def _repair_dropouts(audio, f0, pad, pitch):
    """Interpolate a brief low island and trailing gap between similar voiced anchors.

    Work only on Applio's 16 kHz / 160 sample grid. RMVPE has already applied
    the semitone shift, so undo it for detection only. Never use reflected
    padding as evidence for either anchor.
    """
    import numpy as np

    scale = 2 ** (pitch / 12)
    hz = f0 / scale
    stop = min(len(f0), (len(audio) - pad) // 160)
    first = (pad + 159) // 160
    low = (hz[first:stop] >= 50) & (hz[first:stop] <= 105)
    edges = np.flatnonzero(np.diff(low, prepend=False, append=False)) + first
    repaired = f0
    floor = None
    for start, gap in edges.reshape(-1, 2):
        if not 4 <= gap - start <= 15:
            continue
        # Skip a preceding unvoiced stop (e.g. /p/). Only the gap AFTER the
        # low frames is eligible for repair, and only with sustained voicing.
        left = start - 1
        while left >= first and hz[left] == 0 and start - left <= 10:
            left -= 1
        end = gap
        while end < stop and hz[end] == 0 and end - gap < 8:
            end += 1
        if left < first or end == stop or end == gap or end - start > 20:
            continue
        a, b = float(hz[left]), float(hz[end])
        if not (155 <= min(a, b) and max(a, b) <= min(310, 1.25 * min(a, b))):
            continue
        if floor is None:
            floor = 1e-4 * np.max(np.abs(audio)) ** 2  # -40 dB relative to peak
        expected = (a + b) / 2
        estimate = _source_pitch(audio, start, end, expected, floor)
        if estimate is None:
            continue
        if repaired is f0:
            repaired = f0.copy()
        # Follow the source most strongly in the middle. Limit the
        # deviation from the interpolated pitch to 10% in either direction.
        u = np.linspace(0, 1, end - start + 2)[1:-1]
        baseline = a + (b - a) * u
        target = np.clip(estimate, .9 * baseline, 1.1 * baseline)
        repaired[start:end] = scale * (baseline + (target - baseline) * np.sin(np.pi * u) ** 2)
    return repaired


def install_f0_bend(pipeline_class, current_bends, *, ceiling_hz: float | None = None,
                    repair_pitch_dropouts: bool = False, current_fills=lambda: ()) -> bool:
    """Wrap ``pipeline_class.get_f0`` so the F0 curve is bent by ``current_bends()``.

    Applio builds the F0 curve and its coarse version in ``get_f0``; the wrapper
    optionally repairs RMVPE dropouts before applying bends and rebuilding
    the coarse curve. It is installed only when ``get_f0(self, x, p_len, ...)`` looks as expected, so a
    changed Applio speaks without bends instead of failing. Returns True if active.
    Before bending, ``current_fills()`` spans may give pitch to a breathy word
    RMVPE dropped (#314, ``fill_voiced_gaps``).
    """
    original = getattr(pipeline_class, 'get_f0', None)
    if original is None or not callable(original):
        return False
    original = getattr(original, '__bend_original__', original)
    try:
        signature = inspect.signature(original)
        names = list(signature.parameters)[:3]
    except (TypeError, ValueError):
        return False
    if names != ['self', 'x', 'p_len']:
        return False

    def get_f0(pipe, x, p_len, *args, **kwargs):
        coarse, f0 = original(pipe, x, p_len, *args, **kwargs)
        bends, fills = current_bends(), current_fills()
        source = f0
        if repair_pitch_dropouts and pipe.sample_rate == 16000 and pipe.window == 160:
            options = signature.bind(pipe, x, p_len, *args, **kwargs)
            options.apply_defaults()
            params = options.arguments
            if (params.get('f0_method') == 'rmvpe' and 'pitch' in params
                    and not params.get('f0_autotune') and not params.get('proposed_pitch')):
                f0 = _repair_dropouts(x, f0, pipe.t_pad, params['pitch'])
        if not bends and not fills and f0 is source:
            return coarse, f0
        capped = []
        if fills:
            try:
                call = signature.bind(pipe, x, p_len, *args, **kwargs)
                call.apply_defaults()
                arguments = dict(call.arguments)
            except TypeError:
                arguments = {}
            filled, capped = fill_pitch(pipe, x, f0, fills, arguments)
            if filled is not None:
                f0 = filled
        if not bends:
            if f0 is source:
                return coarse, f0
            bends = ()
        step, offset = pipe.window / pipe.sample_rate, pipe.t_pad / pipe.sample_rate
        factors = bend_factors(len(f0), step, offset, [b for b in bends if len(b) < 5])
        for bend in bends:
            if len(bend) >= 5:
                fit_word_peak(f0, factors, step, offset, bend)
        if ceiling_hz is None:
            bent = [float(value) * factor for value, factor in zip(f0, factors)]
        else:
            bent = [limit_bend(float(value), factor, ceiling_hz) for value, factor in zip(f0, factors)]
        if capped:  # only words the fill changed (#314), measured on believable pitch
            pitched = sorted(float(v) for v in f0 if v > 0)
            median = pitched[len(pitched) // 2]
            def believable(i):
                return abs(12 * math.log2(float(f0[i]) / median)) <= FILL_RANGE if f0[i] > 0 else False
            for span in capped:
                cap_filled_rise(bent, span, lambda i: float(f0[i]), believable)
        new_coarse = coarse_pitch(bent, pipe.f0_mel_min, pipe.f0_mel_max)
        if hasattr(source, 'dtype'):  # Applio's numpy arrays; keep their types
            import numpy
            return (numpy.asarray(new_coarse, dtype=coarse.dtype),
                    numpy.asarray(bent, dtype=source.dtype))
        return new_coarse, bent

    get_f0.__bend_original__ = original
    pipeline_class.get_f0 = get_f0
    return True


class Pipeline:
    """Run Edge ahead of RVC while keeping RVC serial and in request order.

    ``edge(text, path)`` is a coroutine returning retries used; ``convert(source,
    output, pitch)`` is a blocking call run on one dedicated thread; ``pitch`` is
    the request's optional semitone shift (default 0). ``reply`` receives
    each result dict. Standard library only, so it can be tested without Applio.
    """

    def __init__(self, edge, convert, reply, edge_concurrency: int = EDGE_CONCURRENCY):
        self.edge, self.convert, self.reply = edge, convert, reply
        self.edge_slots = asyncio.Semaphore(edge_concurrency)
        self.rvc_thread = ThreadPoolExecutor(max_workers=1, thread_name_prefix='rvc')
        self.cancelled_runs: set[str] = set()
        self.previous: asyncio.Task | None = None
        self.tasks: set[asyncio.Task] = set()

    def submit(self, request: dict) -> None:
        task = asyncio.create_task(self._process(request, self.previous))
        self.previous = task
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def cancel(self, run: str) -> None:
        self.cancelled_runs.add(run)

    def _cancelled(self, request: dict) -> bool:
        return request.get('run') is not None and request['run'] in self.cancelled_runs

    async def _process(self, request: dict, previous: asyncio.Task | None) -> None:
        request_id = request.get('id')
        try:
            bends = request.get('bend', [])
            validate_bends(bends)
            fills = request.get('fill', [])
            validate_fills(fills)
            pitch = request.get('pitch', 0)
            # Per-sentence semitone shift from mood prosody; checked again here.
            if isinstance(pitch, bool) or not isinstance(pitch, int) or abs(pitch) > MAX_PITCH_SHIFT:
                raise ValueError(f'pitch must be an integer from -{MAX_PITCH_SHIFT} to {MAX_PITCH_SHIFT}')
            if self._cancelled(request):
                self.reply({'id': request_id, 'ok': False, 'cancelled': True})
                return
            started = time.perf_counter()
            async with self.edge_slots:
                retries = await self.edge(request['text'], request['source'])
            edge_seconds = time.perf_counter() - started
            # RVC strictly in request order: wait for the previous request to finish.
            if previous is not None:
                await asyncio.wait([previous])
            if self._cancelled(request):
                self.reply({'id': request_id, 'ok': False, 'cancelled': True})
                return
            started = time.perf_counter()
            await asyncio.get_running_loop().run_in_executor(
                self.rvc_thread, self.convert, request['source'], request['output'], pitch, bends,
                *((fills,) if fills else ()))
            self.reply({'id': request_id, 'ok': True, 'edgeSeconds': round(edge_seconds, 2),
                        'edgeRetries': retries, 'rvcSeconds': round(time.perf_counter() - started, 2)})
        except Exception as error:
            self.reply({'id': request_id, 'ok': False, 'error': f'{type(error).__name__}: {error}'[:800]})

    async def drain(self) -> None:
        if self.tasks:
            await asyncio.wait(set(self.tasks))
        self.rvc_thread.shutdown(wait=True)


async def serve_lines(lines: asyncio.Queue, pipeline: Pipeline, reply) -> None:
    """Dispatch protocol lines until end of input (None)."""
    while (line := await lines.get()) is not None:
        try:
            message = json.loads(line)
            if not isinstance(message, dict):
                raise ValueError('request must be an object')
            if 'cancel' in message:
                pipeline.cancel(str(message['cancel']))
            else:
                pipeline.submit(message)
        except Exception as error:
            reply({'id': None, 'ok': False, 'error': f'{type(error).__name__}: {error}'[:800]})
    await pipeline.drain()


def read_stdin(loop: asyncio.AbstractEventLoop, lines: asyncio.Queue) -> None:
    """Thread: forward stdin lines to the event loop, then None at end of input."""
    for line in sys.stdin:
        loop.call_soon_threadsafe(lines.put_nowait, line)
    loop.call_soon_threadsafe(lines.put_nowait, None)


def protocol_stream():
    """Keep the real stdout for replies; send everything else printed to stderr."""
    replies = os.fdopen(os.dup(sys.stdout.fileno()), 'w', encoding='utf-8', buffering=1)
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    return replies


def write_tone(path: str, seconds: float = 1.0, rate: int = 16000) -> None:
    """A short voiced tone for the warm-up conversion; no network needed."""
    frames = b''.join(
        struct.pack('<h', int(8000 * math.sin(2 * math.pi * 220 * i / rate)))
        for i in range(int(seconds * rate)))
    with wave.open(path, 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(frames)


class Worker:
    def __init__(self, settings: dict):
        sys.path.insert(0, os.getcwd())
        requested = settings.get('rvc_device', 'auto')
        if requested not in RVC_DEVICES:
            raise ValueError(f'rvc_device must be one of {RVC_DEVICES}')
        hide_gpus(os.environ, requested)
        import torch
        self.device = describe_device(torch)
        require_device(requested, self.device)
        if settings.get('rvc_threads'):
            torch.set_num_threads(int(settings['rvc_threads']))
        from rvc.infer.infer import VoiceConverter
        if settings.get('tts_provider', 'edge') == 'edge':
            import edge_tts
            from rvc.lib.tools.edge_tts_patch import apply_edge_tts_fix
            apply_edge_tts_fix()
            self.edge_tts = edge_tts
        self.settings = settings
        self.converter = VoiceConverter()
        self.current_bends, self.current_fills = (), ()
        from rvc.infer.pipeline import Pipeline as RvcPipeline
        if not install_f0_bend(RvcPipeline, lambda: self.current_bends,
                               ceiling_hz=settings.get('bend_ceiling_hz'),
                               repair_pitch_dropouts=settings.get('repair_pitch_dropouts', False),
                               current_fills=lambda: self.current_fills):
            print('Applio get_f0 changed; pitch bends, fills and dropout repair are disabled.',
                  file=sys.stderr)

    def convert(self, source: str, output: str, pitch: int = 0, bends=(), fills=()) -> None:
        """Convert with the configured pitch plus a per-sentence semitone ``pitch`` shift.

        ``bends`` ([start, end, semitones] in source seconds) are bent into the F0
        curve by the get_f0 wrapper while this conversion runs. ``fills``
        ([start, end]) may first give pitch to a breathy question word (#314).
        """
        self.current_bends, self.current_fills = bends, fills
        try:
            self._convert(source, output, pitch)
        finally:
            self.current_bends, self.current_fills = (), ()

    def _convert(self, source: str, output: str, pitch: int) -> None:
        s = self.settings
        self.converter.convert_audio(
            audio_input_path=source, audio_output_path=output,
            model_path=s['pth'], index_path=s['index'], pitch=s['pitch'] + pitch,
            index_rate=s['index_rate'], volume_envelope=s['volume_envelope'],
            protect=s['protect'], f0_method=s['f0_method'], export_format='WAV',
            embedder_model=s['embedder'], sid=s['sid'])

    def warm_up(self) -> float:
        started = time.perf_counter()
        with tempfile.TemporaryDirectory() as scratch:
            tone, output = os.path.join(scratch, 'tone.wav'), os.path.join(scratch, 'out.wav')
            write_tone(tone)
            self.convert(tone, output)
        return time.perf_counter() - started

    async def edge(self, text: str, path: str) -> int:
        """Synthesise with Edge TTS; retry its intermittent 429s. Returns retries used."""
        if self.settings.get('tts_provider') == 'kokoro':
            if not os.path.isfile(path):
                raise FileNotFoundError(f'Kokoro source WAV is missing: {path}')
            return 0
        rate = self.settings['rate']
        for attempt in range(EDGE_ATTEMPTS):
            try:
                await self.edge_tts.Communicate(
                    text, self.settings['voice'], rate=f'{rate:+d}%').save(path)
                return attempt
            except Exception as error:  # aiohttp raises WSServerHandshakeError for 429.
                if '429' not in str(error) or attempt == EDGE_ATTEMPTS - 1:
                    raise
                print(f'Edge TTS rate limited; retry {attempt + 1}', file=sys.stderr)
                await asyncio.sleep(1 + attempt)
        raise AssertionError('unreachable')


def main() -> None:
    replies = protocol_stream()
    def reply(message: dict) -> None:
        replies.write(json.dumps(message) + '\n')
    started = time.perf_counter()
    try:
        worker = Worker(json.loads(sys.argv[1]))
    except Exception as error:
        reply({'ready': False, 'error': f'{type(error).__name__}: {error}'[:800]})
        raise SystemExit(1)
    load_seconds = time.perf_counter() - started
    reply({'ready': True, 'loadSeconds': round(load_seconds, 2),
           'warmSeconds': round(worker.warm_up(), 2), 'device': worker.device})
    async def run() -> None:
        lines: asyncio.Queue = asyncio.Queue()
        threading.Thread(target=read_stdin, args=(asyncio.get_running_loop(), lines), daemon=True).start()
        await serve_lines(lines, Pipeline(worker.edge, worker.convert, reply), reply)
    asyncio.run(run())


if __name__ == '__main__':
    main()
