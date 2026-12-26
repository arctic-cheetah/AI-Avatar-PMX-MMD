"""Real-model probe for #314, run under Applio's Python from the Applio directory.

    <Applio>/.venv/bin/python tests/question_fill_probe.py <fixture.json>

The fixture names a saved Kokoro source WAV (beside it), the per-sentence pitch
shift, the bends and the question word's fill span. The probe converts it with
fixed seeds, once without and once with the fill. It then runs RMVPE on both
outputs at Applio's default threshold and prints one JSON line: voiced frames
and the semitone rise on the word, and whether the outputs are byte-identical.
"""
import json
import math
import os
import random
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(1, os.getcwd())

import librosa  # noqa: E402  (Applio's environment)
import numpy as np  # noqa: E402
import torch  # noqa: E402

from controller.applio_worker import Worker  # noqa: E402

FRAME = .01


def measure(detector, path, start, end):
    audio, _ = librosa.load(path, sr=16000)
    audio = audio / np.quantile(np.abs(audio), .999)
    f0 = detector.infer_from_audio(audio, thred=.03)
    times = np.arange(len(f0)) * FRAME
    word = f0[(times > start) & (times < end)]
    voiced = word[word > 0]
    rise = 12 * math.log2(voiced.max() / voiced[0]) if len(voiced) else 0.
    step = max((abs(12 * math.log2(b / a)) for a, b in zip(word, word[1:]) if a > 0 and b > 0), default=0.)
    return {'voiced': int(len(voiced)), 'frames': int(len(word)), 'riseSt': round(float(rise), 2),
            'maxStepSt': round(float(step), 2), 'hz': np.round(voiced).tolist()}


def main():
    fixture = Path(sys.argv[1])
    spec = json.loads(fixture.read_text())
    source = fixture.with_name(spec['source'])
    config = json.loads((fixture.parent / 'config.json').read_text())
    worker = Worker(config)
    worker.warm_up()
    from rvc.lib.predictors.RMVPE import RMVPE0Predictor
    detector = RMVPE0Predictor(os.path.join('rvc', 'models', 'predictors', 'rmvpe.pt'), device='cpu')
    start, end = spec['fill'][0]
    result = {}
    with tempfile.TemporaryDirectory() as scratch:
        for label, fills in (('off', ()), ('on', spec['fill'])):
            output = os.path.join(scratch, f'{label}.wav')
            random.seed(43)
            np.random.seed(43)
            torch.manual_seed(43)
            worker.convert(str(source), output, spec['pitch'], spec['bends'], fills)
            result[label] = measure(detector, output, start, end)
            result[label + 'Bytes'] = Path(output).read_bytes()
    result['identical'] = result.pop('offBytes') == result.pop('onBytes')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
