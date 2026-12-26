"""Streaming text/expression bridge; agent-only, demo or OpenAI-compatible LLM."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import math
import ipaddress
import os
import re
import secrets
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

if not __package__:
    # Support `python controller/bridge.py` as well as `python -m controller.bridge`.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from controller.actions import (
    MAX_ACTIONS,
    default_actions,
    resolve_action,
)  # noqa: E402
from controller.speech_buffer import (
    BUFFERING_MODES,
    DEFAULT_MAX_HOLD,
    SpeechHold,
    SynthesisRate,
)  # noqa: E402
from controller.replay_store import (  # noqa: E402
    DEFAULT_CAP_MB,
    MB,
    delete_turns,
    new_turn_id,
    open_turn,
    prune_turns,
    record_clip,
)
from controller.utterances import PLAYBACK_STATES  # noqa: E402
from controller.worker_health import WorkerUnavailable  # noqa: E402

CATALOG = Path(__file__).resolve().parents[1] / "renderer" / "expressions.json"
ORIGIN = "http://127.0.0.1:8770"
DEMO = (
    "[soft-smile:0.6] Good morning. [thinking:0.5] Let me think about that. [neutral]"
)
TAG = re.compile(r"([a-z][a-z0-9-]*)(?::([+-]?(?:\d+(?:\.\d*)?|\.\d+)))?")
THINKING, THINKING_WEIGHT = "thinking", 0.6
MAX_IN_FLIGHT = 3  # sentences being synthesised or aligned at once
MAX_RESET_TURNS = 1000  # turn IDs New chat may ask to delete (#152)
MAX_FRAME = 65536 * 2  # TODO: largest accepted browser message (bytes)
MAX_PROMPT = 4000  # TODO: longest accepted chat prompt (characters)
MAX_GREETING = 500  # longest accepted page-open greeting (characters)
WAKE_INTERVAL = 1.5  # seconds between spoken wake replies (#352)
MAX_TOKENS = 1024 * 2
MIN_CONTEXT = 65536  # smallest context window assumed or accepted (tokens)
CONTEXT_MARGIN = 512  # tokens kept spare beyond the estimate
MESSAGE_OVERHEAD = 8  # estimated chat-template tokens per message
TRIM_TO = (
    0.75  # trim history below this share of the budget to keep the prompt cache warm
)
MAX_TURNS = 100  # user/assistant pairs kept per connection
LOG = logging.getLogger(__name__)


def load_catalog(path=CATALOG):
    catalog = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(catalog, dict) or "neutral" not in catalog:
        raise ValueError("Catalog must contain neutral")
    for name, entry in catalog.items():
        if not re.fullmatch(r"[a-z][a-z0-9-]*", name) or not isinstance(entry, dict):
            raise ValueError("Invalid catalog entry")
        if (
            not isinstance(entry.get("description"), str)
            or not entry["description"].strip()
        ):
            raise ValueError(f"Missing description: {name}")
        morphs = entry.get("morphs")
        if not isinstance(morphs, dict) or any(
            not key.strip()
            or isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
            or not 0 <= value <= 1
            for key, value in morphs.items()
        ):
            raise ValueError(f"Invalid morphs: {name}")
    seen = set(catalog)
    for name, entry in catalog.items():
        aliases = entry.get("aliases", [])
        if not isinstance(aliases, list):
            raise ValueError(f"Invalid aliases: {name}")
        for alias in aliases:
            if (
                not isinstance(alias, str)
                or not re.fullmatch(r"[a-z][a-z0-9-]*", alias)
                or alias in seen
            ):
                raise ValueError(f"Invalid or duplicate alias: {name}")
            seen.add(alias)
    if catalog["neutral"]["morphs"]:
        raise ValueError("Neutral must have no morphs")
    return catalog


def resolve_mood(catalog, name):
    """Return the catalog name for a mood or one of its aliases (#99), else None."""
    if not isinstance(name, str):
        return None
    if name in catalog:
        return name
    for canonical, entry in catalog.items():
        if name in entry.get("aliases", ()):
            return canonical
    return None


class TagParser:
    """Preserve prose; discard reserved bracket controls unless allowlisted.

    Buffer at most 128 tag characters. Oversized blocks are discarded through
    their closing bracket. finish() discards an unfinished block.
    """

    def __init__(self, catalog, actions=None, default_weight=1.0):
        self.catalog = catalog
        # #351: strength of an inline [mood] with no :n; an explicit [mood:n] wins.
        self.default_weight = default_weight
        # Animation actions (#269): [@name] and [@pose:name], at most MAX_ACTIONS per reply.
        self.actions = default_actions() if actions is None else actions
        self.action_count = 0
        self.pending = None
        self.overflow = False

    def _action(self, events):
        ref = resolve_action(self.pending[1:], self.actions)
        if ref is None:
            LOG.warning("Dropped unknown or idle-only action tag")
        elif self.action_count >= MAX_ACTIONS:
            LOG.warning("Dropped an action tag past %d per reply", MAX_ACTIONS)
        else:
            self.action_count += 1
            events.append({"type": "action", "name": ref})

    def feed(self, chunk):
        events, text = [], []

        def flush():
            if text:
                events.append({"type": "say", "text": "".join(text)})
                text.clear()

        for char in chunk:
            if self.pending is None:
                if char == "[":
                    flush()
                    self.pending = ""
                else:
                    text.append(char)
            elif char == "]" and not self.overflow and self.pending.startswith("@"):
                self._action(events)
                self.pending = None
            elif char == "]":
                match = None if self.overflow else TAG.fullmatch(self.pending)
                name = match and resolve_mood(self.catalog, match[1])
                if name:
                    weight = float(match[2]) if match[2] is not None else self.default_weight
                    if math.isfinite(weight):
                        events.append(
                            {
                                "type": "expression",
                                "name": name,
                                "weight": max(0.0, min(1.0, weight)),
                            }
                        )
                else:
                    LOG.warning("Dropped invalid or unknown control tag")
                self.pending, self.overflow = None, False
            elif not self.overflow:
                self.pending += char
                if len(self.pending) > 128:
                    self.pending, self.overflow = "", True
        flush()
        return events

    def finish(self):
        if self.pending is not None:
            LOG.warning("Dropped unfinished control tag")
        self.pending, self.overflow = None, False
        return []


EMPHASIS_PROMPT = (
    "To stress one word aloud, wrap it in single asterisks, like *really*. "
    "Do this rarely: at most one word per sentence. "
)


def prompts_emphasis(settings):
    """Only Kokoro pauses for *word* emphasis, so only then teach the LLM to write it."""
    return bool(settings and settings.emphasis and settings.tts_provider == "kokoro")


def actions_prompt(actions):
    """Teach the chat LLM the speech-safe actions (#269, --chat-actions)."""
    return (
        f"You may add up to {MAX_ACTIONS} gesture tags per reply, atleast one per sentence, "
        "right before the words they go with, and only when they fit. "
        "Use [@pose:name] for a Blender pose the user named. Allowed gestures:\n"
        + "\n".join(
            f"[@{name}]: {entry['description']}"
            for name, entry in actions.items()
            if entry["speech"]
        )
        + "\n"
    )


def system_prompt(catalog, emphasis=False, actions=None):
    return (
        "You are Yidhari, a warm, lovable, concise companion. Answer the user. Act like a waifu. "
        "Place optional emotion tags BEFORE the text they affect, one mood at a time. "
        "Use [name] or [name:0.6], intensity 0 to 1. Use tags sparingly. "
        "Use [neutral] to clear the mood. Square brackets are reserved for controls; "
        "avoid them in ordinary prose. Never invent tags or output morph names. "
        + (EMPHASIS_PROMPT if emphasis else "")
        + "Allowed expressions:\n"
        + "\n".join(
            f'[{name}]: {entry["description"]}' for name, entry in catalog.items()
        )
        + ("\n" + actions_prompt(actions) if actions else "")
    )


def estimate_tokens(text):
    """Conservative token estimate: UTF-8 bytes / 3 over-counts English, and
    counts CJK and emoji as at least a token per character."""
    return math.ceil(len(text.encode("utf-8")) / 3)


class ContextOverflow(Exception):
    """llama-server rejected the request as larger than its context window."""


class Conversation:
    """Completed user/assistant pairs for one connection, trimmed to a token budget."""

    def __init__(self, window):
        self.budget = window - MAX_TOKENS - CONTEXT_MARGIN
        self.turns = []

    def commit(self, prompt, reply):
        self.turns.append((prompt, reply))
        del self.turns[:-MAX_TURNS]

    def clear(self):
        self.turns.clear()

    def shrink(self):
        """Drop the older half of history after an overflow; False if none is left."""
        if not self.turns:
            return False
        del self.turns[: max(1, len(self.turns) // 2)]
        return True

    def messages(self, system, prompt):
        """System prompt, earlier pairs, then ``prompt``. Over budget, the oldest
        pairs go until it fits in TRIM_TO of the budget, so the prefix stays
        stable for the next few turns."""

        def cost(text):
            return estimate_tokens(text) + MESSAGE_OVERHEAD

        used = cost(system) + cost(prompt)
        used += sum(cost(user) + cost(reply) for user, reply in self.turns)
        if used > self.budget:
            while self.turns and used > TRIM_TO * self.budget:
                user, reply = self.turns.pop(0)
                used -= cost(user) + cost(reply)
        history = [
            message
            for user, reply in self.turns
            for message in (
                {"role": "user", "content": user},
                {"role": "assistant", "content": reply},
            )
        ]
        return [
            {"role": "system", "content": system},
            *history,
            {"role": "user", "content": prompt},
        ]


def completions_url(base_url):
    """Chat-completions endpoint for a base URL that may already end in
    ``/v1`` or be the full endpoint (proxies often include ``/v1``)."""
    base = (base_url or "").strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.rsplit("/", 1)[-1] == "v1":
        return base + "/chat/completions"
    return base + "/v1/chat/completions"


def is_loopback_url(base_url):
    host = urlsplit(base_url or "").hostname
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def parse_llm_header(text):
    name, sep, value = text.partition(":")
    name, value = name.strip(), value.strip()
    if (
        not sep
        or not value
        or not re.fullmatch(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+", name)
        or name.lower() == "authorization"
        or any(c in value for c in "\r\n")
    ):
        raise argparse.ArgumentTypeError(
            "must be 'Name: Value' (Authorization comes from --api-key-env)"
        )
    return (name, value)


@dataclass
class LlmConfig:
    endpoint: str
    external: bool
    headers: dict = field(default_factory=dict)


def resolve_llm_config(
    base_url, model, api_key_env, extra_headers, allow_no_key=False, environ=None
):
    """Validate the upstream once at startup; fail fast rather than per-chat.
    The key value itself is never logged or returned beyond the header."""
    environ = os.environ if environ is None else environ
    parts = urlsplit((base_url or "").strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise argparse.ArgumentTypeError(
            "--llama-url must be an http(s) URL with a host"
        )
    if parts.username or parts.password:
        raise argparse.ArgumentTypeError(
            "--llama-url must not embed credentials; use --api-key-env"
        )
    external = not is_loopback_url(base_url)
    if external and not model:
        raise argparse.ArgumentTypeError("a non-loopback --llama-url requires --model")
    headers = {}
    for name, value in extra_headers or []:
        if name.lower() == "authorization":
            raise argparse.ArgumentTypeError(
                "Authorization must come from --api-key-env, not --llm-header"
            )
        headers[name] = value
    if not api_key_env or not api_key_env.strip():
        raise argparse.ArgumentTypeError("--api-key-env must name a variable")
    key = (environ.get(api_key_env) or "").strip()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    elif external and not allow_no_key:
        raise argparse.ArgumentTypeError(
            f"API key environment variable {api_key_env} is not set; export it, "
            "rename it with --api-key-env, or pass --allow-no-key for a keyless proxy"
        )
    return LlmConfig(completions_url(base_url), external, headers)


def context_tokens_arg(text):
    try:
        value = int(text)
    except ValueError:
        raise argparse.ArgumentTypeError("must be a whole number of tokens") from None
    if value < MIN_CONTEXT:
        raise argparse.ArgumentTypeError(f"must be at least {MIN_CONTEXT}")
    return value


async def context_window(base_url, override=None):
    """Tokens one request may use: ``override``, else llama-server's per-slot
    ``n_ctx`` from /props, else MIN_CONTEXT."""
    if override is not None:
        return override
    if not is_loopback_url(base_url):
        LOG.warning(
            "Not probing external %s/props; assuming %d tokens (set "
            "--context-tokens for your model)",
            base_url.rstrip("/"),
            MIN_CONTEXT,
        )
        return MIN_CONTEXT
    import httpx

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(10), trust_env=False
        ) as client:
            response = await client.get(base_url.rstrip("/") + "/props")
            response.raise_for_status()
            n_ctx = response.json()["default_generation_settings"]["n_ctx"]
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        n_ctx = None
    if not isinstance(n_ctx, int) or isinstance(n_ctx, bool) or n_ctx <= 0:
        LOG.warning(
            "Could not read the context window from %s/props; assuming %d tokens "
            "(set --context-tokens to override)",
            base_url.rstrip("/"),
            MIN_CONTEXT,
        )
        return MIN_CONTEXT
    if n_ctx < MIN_CONTEXT:
        LOG.warning(
            "llama-server context is %d tokens; start it with -c %d or more for chat history",
            n_ctx,
            MIN_CONTEXT,
        )
    return n_ctx


async def sse_data(lines):
    """Join SSE data lines; support comments, CRLF, and final EOF record."""
    data = []
    async for line in lines:
        if line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))
        elif not line and data:
            yield "\n".join(data)
            data.clear()
    if data:
        yield "\n".join(data)


async def completion_deltas(
    base_url, model, messages, on_reasoning=None, headers=None, tools=None
):
    """One SSE request. Tool fragments remain data until a complete stream."""
    import httpx

    payload = {"stream": True, "max_tokens": MAX_TOKENS, "messages": messages}
    if model:
        payload["model"] = model
    if tools:
        payload["tools"] = tools
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(120, connect=10), trust_env=False
    ) as client:
        async with client.stream(
            "POST", completions_url(base_url), json=payload, headers=headers or None
        ) as response:
            if response.status_code == 400:
                await response.aread()
                if any(
                    marker in response.text
                    for marker in ("exceed_context_size", "context_length_exceeded")
                ):
                    raise ContextOverflow(response.text[:200])
            response.raise_for_status()
            async for body in sse_data(response.aiter_lines()):
                if body == "[DONE]":
                    return
                event = json.loads(body)
                if not isinstance(event, dict) or "error" in event:
                    raise ValueError("Invalid LLM stream or upstream error")
                choices = event.get("choices", [])
                if choices:
                    if tools and choices[0].get("finish_reason") in (
                        "length",
                        "content_filter",
                    ):
                        raise ValueError(
                            "Tool-enabled completion was truncated or filtered"
                        )
                    delta = choices[0].get("delta", {})
                    if on_reasoning is not None and (
                        delta.get("reasoning_content") or delta.get("reasoning")
                    ):
                        await on_reasoning()
                    yield delta
            raise ValueError("LLM stream ended without [DONE]")


async def llama_chunks(
    base_url,
    model,
    messages,
    on_reasoning=None,
    headers=None,
    tool_session=None,
    on_tool=None,
):
    """Stream prose and validated moods, continuing bounded companion tool rounds."""
    from controller.tools import (
        FINAL_TOOL_PROMPT,
        MAX_TOOL_ROUNDS,
        TOOL_LIMIT_FALLBACK,
        ToolCalls,
        tool_status,
    )

    messages = [dict(message) for message in messages]
    for round_number in range(MAX_TOOL_ROUNDS + 1):
        finalizing = round_number == MAX_TOOL_ROUNDS
        if finalizing:
            if messages and messages[0]["role"] == "system":
                messages[0]["content"] += FINAL_TOOL_PROMPT
            else:
                messages.insert(0, {"role": "system", "content": FINAL_TOOL_PROMPT})
            if on_tool is not None:
                await on_tool(
                    {"type": "notice", "text": "Tool limit reached; finishing reply."}
                )
        calls, content = ToolCalls(), []
        final_calls = False
        async for delta in completion_deltas(
            base_url,
            model,
            messages,
            on_reasoning,
            headers,
            tools=(
                tool_session.definitions()
                if tool_session is not None and not finalizing
                else None
            ),
        ):
            text = delta.get("content")
            if isinstance(text, str) and text:
                content.append(text)
                if not finalizing:
                    yield text
            if delta.get("tool_calls"):
                if finalizing:
                    final_calls = True
                    continue
                if tool_session is None:
                    raise ValueError("Received tool calls while tools are disabled")
                calls.feed(delta["tool_calls"])
        if finalizing:
            # Buffer this one response so ignored tool limits cannot leak another
            # "one more attempt" promise into text, speech or saved history.
            answer = "".join(content)
            yield TOOL_LIMIT_FALLBACK if final_calls or not answer.strip() else answer
            return
        complete = calls.complete()
        if not complete:
            return
        messages.append(
            {
                "role": "assistant",
                "content": "".join(content) or None,
                "tool_calls": complete,
            }
        )
        for call in complete:
            function = call["function"]
            # Status strings are bridge-authored; never echo untrusted names/arguments.
            allowed = {t["function"]["name"] for t in tool_session.definitions()}
            if on_tool is not None:
                await on_tool(
                    {
                        "type": "notice",
                        "text": (
                            f"Using {function['name']}…"
                            if function["name"] in allowed
                            else "Rejecting unknown tool."
                        ),
                    }
                )
            result = await tool_session.execute(function["name"], function["arguments"])
            if on_tool is not None:
                await on_tool({"type": "notice", "text": tool_status(result)})
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": call["id"],
                    "content": json.dumps(result, ensure_ascii=False, allow_nan=False),
                }
            )
            if "expression" in result:
                expression = result["expression"]
                # Reuse tag parsing and speech mood timing; never send raw morphs.
                yield f"[{expression['name']}:{expression['weight']}]"


async def demo_chunks():
    for chunk in [
        "[soft-",
        "smile:0.6]",
        " Good morning. ",
        "[think",
        "ing:0.5]",
        "Let me think about that. ",
        "[neutral]",
    ]:
        yield chunk
        await asyncio.sleep(
            2 if not chunk.startswith("[") and "]" not in chunk else 0.05
        )


async def speak_segments(queue, send, worker, run=None, turn=None):
    """Synthesise queued sentences with up to MAX_IN_FLIGHT in progress; announce in order.

    A failed sentence is skipped with a notice and never blocks later ones. On
    cancellation the remaining work is cancelled and the worker drops the run.
    With a ``turn`` ID (#152), clips go into that turn's folder, each announced
    clip is added to its manifest, and older turns are pruned to the replay cap.
    The worker's ``speech_buffering`` setting, read when the reply starts,
    decides when ready clips are announced (#278, docs/speech-buffering.md).
    Returns the number of clips announced.
    """
    from controller import speech

    settings = getattr(worker, "settings", None)
    directory = None
    if turn is not None:
        cap_mb = getattr(settings, "replay_cap_mb", DEFAULT_CAP_MB)
        directory = await asyncio.to_thread(open_turn, turn, cap_mb * MB)
    rate = getattr(worker, "synthesis_rate", None)
    if rate is None:
        # Kept on the worker so later replies start with a measured rate (#279 review).
        rate = SynthesisRate()
        try:
            worker.synthesis_rate = rate
        except AttributeError:
            pass
    hold = SpeechHold(
        getattr(settings, "speech_buffering", "stream"),
        getattr(settings, "speech_max_hold", DEFAULT_MAX_HOLD),
        rate=rate,
    )

    health = getattr(worker, "health", None)

    async def unavailable():
        raise WorkerUnavailable(health.message())

    def synthesise(segment):
        if health is not None and health.unavailable:
            return unavailable()  # #350 review: no synthesis attempts while backing off
        if directory is None:
            return speech.synthesise(segment, worker, run)
        return speech.synthesise(segment, worker, run, directory=directory)

    started = time.perf_counter()
    slots = asyncio.Semaphore(MAX_IN_FLIGHT)
    waiting = (
        asyncio.Queue()
    )  # every sentence received so far, so the hold knows what is left
    ordered = asyncio.Queue()
    known = {"chars": 0, "done": False}
    finished = {}  # task -> when it finished, for the throughput samples

    async def receive():
        try:
            while (segment := await queue.get()) is not None:
                known["chars"] += len(segment.text)
                waiting.put_nowait(segment)
            known["done"] = True
        finally:
            waiting.put_nowait(None)

    async def submit():
        try:
            while (segment := await waiting.get()) is not None:
                await slots.acquire()
                submitted = time.monotonic()
                task = asyncio.create_task(synthesise(segment))
                task.add_done_callback(
                    lambda done: finished.__setitem__(done, time.monotonic())
                )
                ordered.put_nowait((segment, task, submitted))
        finally:
            # Always end the ordered stream, so a submit failure surfaces instead of hanging.
            ordered.put_nowait(None)

    spoken = 0
    unavailable_noticed = False  # #349: one "speech unavailable" notice per reply

    async def announce(event):
        nonlocal spoken
        if directory is not None:
            await asyncio.to_thread(record_clip, directory, event)
            event["turn"] = turn
        await send(event)
        spoken += 1

    async def release():
        for event in hold.take():
            await announce(event)

    receiver = asyncio.create_task(receive())
    submitter = asyncio.create_task(submit())
    first = True
    thinking = False
    previous = None  # when the last good clip finished; None skips the next sample
    try:
        while True:
            if hold.held:
                # Clips are held while more text may come: the maximum hold still applies.
                try:
                    item = await asyncio.wait_for(ordered.get(), hold.time_left())
                except TimeoutError:
                    await release()
                    continue
            else:
                item = await ordered.get()
            if item is None:
                break
            segment, task, submitted = item
            if not hold.released:
                # Wait for this clip, but release what is held when the maximum hold ends.
                await asyncio.wait({task}, timeout=hold.time_left())
                if not task.done():
                    await release()
            try:
                clip_id, timings = await task
            except WorkerUnavailable as error:
                # The worker is backing off after repeated crashes: say so once, not per sentence.
                hold.skip(len(segment.text))
                previous = None
                if not unavailable_noticed:
                    LOG.warning("Speech unavailable for this reply: %s", error)
                    unavailable_noticed = True
                    await send({"type": "notice", "text": str(error)})
                continue
            except Exception:
                LOG.exception("Speech failed for: %s", segment.text)
                hold.skip(len(segment.text))
                previous = None
                await send(
                    {
                        "type": "notice",
                        "text": "Speech failed for one sentence; see bridge terminal.",
                    }
                )
                continue
            finally:
                slots.release()
            if first:
                timings["firstClipSeconds"] = round(time.perf_counter() - started, 2)
                first = False
            done_at = finished.pop(task, time.monotonic())
            if previous is not None and submitted <= previous:
                # Queued before the clip ahead finished, so the gap is synthesis alone,
                # not waiting for the LLM. The reply's first clip (warm-up) is never sampled.
                rate.sample(done_at - previous, len(segment.text))
            previous = done_at
            LOG.info("Speech %s %s: %s", clip_id, timings, segment.text)
            event = {
                "type": "speak",
                "id": clip_id,
                "expression": segment.expression,
                "weight": segment.weight,
                "text": segment.text,
            }
            if segment.action is not None:
                # #269: the renderer plays it when this clip reaches the action's word.
                event["action"] = segment.action
                if segment.action_word:
                    event["actionWord"] = segment.action_word
            if hold.released:
                hold.add(event, 0.0, len(segment.text))
                await announce(event)
                continue
            hold.add(event, float(timings.get("audioSeconds", 0.0)), len(segment.text))
            if hold.due(known["chars"] - hold.done_chars, known["done"]):
                await release()
            elif not thinking:
                # The silence while clips are held should look intentional.
                thinking = True
                await send(
                    {"type": "expression", "name": THINKING, "weight": THINKING_WEIGHT}
                )
        await release()
        await submitter
        return spoken
    except asyncio.CancelledError:
        if run is not None and hasattr(worker, "cancel"):
            worker.cancel(run)
        raise
    finally:
        receiver.cancel()
        submitter.cancel()
        leftovers = [receiver, submitter]
        while not ordered.empty():
            item = ordered.get_nowait()
            if item is not None:
                item[1].cancel()
                leftovers.append(item[1])
        await asyncio.gather(*leftovers, return_exceptions=True)


def greeting_segments(request, catalog, action=None):
    """Validate a page-open greeting (#129) and turn it into speech segments.

    action is an already-resolved gesture that starts with the words (#352).
    """
    from controller.speech import Segmenter

    text, mood, weight = request.get("text"), request.get("mood"), request.get("weight")
    if (
        not isinstance(text, str)
        or not text.strip()
        or len(text) > MAX_GREETING
        or not isinstance(mood, str)
        or mood not in catalog
        or isinstance(weight, bool)
        or not isinstance(weight, (int, float))
        or not math.isfinite(weight)
    ):
        raise ValueError("Invalid greeting")
    segmenter = Segmenter()
    segments = segmenter.feed(
        {"type": "expression", "name": mood, "weight": max(0.0, min(1.0, weight))}
    )
    if action is not None:
        segments += segmenter.feed({"type": "action", "name": action})
    segments += segmenter.feed({"type": "say", "text": text})
    return segments + segmenter.finish()


def wake_segments(request, catalog):
    """Validate a reply to "Hi Yidhari!" (#352): a greeting with an optional speech-safe gesture."""
    action = request.get("action")
    if action is not None:
        action = resolve_action(action)
        if action is None:
            raise ValueError("Invalid wake")
    return greeting_segments(request, catalog, action)


async def handle_connection(socket, args, catalog):
    from websockets.exceptions import ConnectionClosed

    worker = getattr(args, "speech_worker", None)
    speech_settings = getattr(args, "speech_settings", None)
    system = system_prompt(
        catalog,
        emphasis=prompts_emphasis(speech_settings),
        actions=default_actions() if getattr(args, "chat_actions", False) else None,
    )
    tool_session = None
    if getattr(args, "tools", False):
        from controller.tools import ToolSession, TOOL_PROMPT

        tool_session = ToolSession(
            catalog,
            search_key=getattr(args, "search_key", None),
            search_provider=(
                getattr(args, "search_provider", "bing")
                if getattr(args, "web_search", False)
                else None
            ),
        )
        system += TOOL_PROMPT
    conversation = None  # created on the first LLM request, once the window is known

    from controller.pokes import Pokes

    async def send(event):
        if event.get("type") == "agent" and event.get("kind") in ("ask", "say", "report"):
            await pokes.status(False)
        await socket.send(json.dumps(event, ensure_ascii=False, allow_nan=False))

    pokes = Pokes(send, worker, vars(args).setdefault("poke_clips", {}))

    # Every connected page, so a speech buffering change reaches them all (#279 review).
    pages = vars(args).setdefault("connected_pages", set())

    # Agent voice (#27): this renderer's speech lane, shared by chat and agent.
    router = getattr(args, "agent_router", None)
    stage = None
    if router is not None:
        from controller.agent import Stage

        fallback = (
            "fixed"
            if args.mode == "agent"
            else getattr(args, "report_fallback", None) or "summarise"
        )
        llm = None
        if args.mode == "llm" and fallback == "summarise":
            # Report summaries use the same upstream as chat: local llama-server or a cloud LLM.
            def llm(messages, on_reasoning=None):
                return llama_chunks(
                    args.llama_url,
                    args.model,
                    messages,
                    on_reasoning,
                    headers=getattr(args, "llm_headers", None),
                )

        stage = Stage(send, worker, catalog, llm, report_fallback=fallback)
        router.attach(stage)

    async def chat_chunks(prompt, on_reasoning, reply):
        """Stream a reply with history; after an overflow before any text, retry once
        with the older half of history dropped."""
        nonlocal conversation
        if conversation is None:
            conversation = Conversation(
                await context_window(
                    args.llama_url, getattr(args, "context_tokens", None)
                )
            )
        if tool_session is not None:
            tool_session.executed = False
        for attempt in range(2):
            messages = conversation.messages(system, prompt)
            try:
                async for chunk in llama_chunks(
                    args.llama_url,
                    args.model,
                    messages,
                    on_reasoning,
                    headers=getattr(args, "llm_headers", None),
                    **(
                        {"tool_session": tool_session, "on_tool": send}
                        if tool_session is not None
                        else {}
                    ),
                ):
                    reply.append(chunk)
                    yield chunk
                return
            except ContextOverflow:
                if (
                    reply
                    or attempt
                    or (tool_session is not None and tool_session.executed)
                    or not conversation.shrink()
                ):
                    raise
                LOG.warning("Context overflow; retrying with older history dropped")

    async def generate(prompt):
        parser = TagParser(catalog)
        reply = []
        speaker = None
        thinking = False

        async def on_reasoning():
            # Show the thinking mood once while the model reasons. With speech it
            # stays until the first clip applies its own mood.
            nonlocal thinking
            if not thinking and THINKING in catalog:
                thinking = True
                await send(
                    {"type": "expression", "name": THINKING, "weight": THINKING_WEIGHT}
                )
                filler_id = getattr(args, "filler_id", None)
                if filler_id is not None:
                    await send(
                        {
                            "type": "filler",
                            "id": filler_id,
                            "expression": THINKING,
                            "weight": THINKING_WEIGHT,
                        }
                    )

        if stage is not None:
            stage.chat_started()
        # #152: the reply bubble, its turn and its clips share one turn ID.
        turn = new_turn_id() if worker is not None else None
        try:
            await send({"type": "start", **({"turn": turn} if turn else {})})
            await send({"type": "expression", "name": "neutral", "weight": 1})
            chunks = (
                demo_chunks()
                if args.mode == "demo"
                else chat_chunks(prompt, on_reasoning, reply)
            )
            if worker is not None:
                from controller.speech import Segmenter

                segmenter, queue = Segmenter(), asyncio.Queue()
                run = secrets.token_hex(8)
                await send({"type": "turn", "id": turn})
                speaker = asyncio.create_task(
                    speak_segments(queue, send, worker, run, turn=turn)
                )
            async for chunk in chunks:
                if thinking and worker is None:
                    # Text-only: the answer has started, so drop the thinking face.
                    thinking = False
                    await send({"type": "expression", "name": "neutral", "weight": 1})
                for event in parser.feed(chunk):
                    if worker is None:
                        await send(event)
                        continue
                    # With speech, moods change when each clip starts playing, not on arrival.
                    if event["type"] == "say":
                        await send(event)
                    for segment in segmenter.feed(event):
                        queue.put_nowait(segment)
            if conversation is not None:
                # Only a reply that reached [DONE] is remembered, paired with its prompt.
                conversation.commit(prompt, "".join(reply))
            parser.finish()
            if speaker is not None:
                for segment in segmenter.finish():
                    queue.put_nowait(segment)
                queue.put_nowait(None)
                if await speaker == 0 and thinking:
                    # Nothing was spoken, so no clip will replace the thinking face.
                    await send({"type": "expression", "name": "neutral", "weight": 1})
            await send({"type": "end"})
        except ConnectionClosed:
            pass
        except Exception:
            LOG.exception("Generation failed")
            try:
                await send({"type": "expression", "name": "neutral", "weight": 1})
                await send(
                    {"type": "error", "text": "Generation failed; see bridge terminal."}
                )
            except ConnectionClosed:
                pass
        finally:
            if speaker is not None and not speaker.done():
                speaker.cancel()
                await asyncio.gather(speaker, return_exceptions=True)
            if stage is not None:
                stage.chat_finished()
            if pokes.subscribed and not (stage and stage.pending):
                pokes.warm()

    greeting_busy = False

    async def agent_idle():
        try:
            await pokes.status(not greeting_busy)
        except ConnectionClosed:
            pass

    async def speak_greeting(segments):
        nonlocal greeting_busy
        greeting_busy = True
        try:
            await pokes.status(False)
            queue = asyncio.Queue()
            for segment in segments:
                queue.put_nowait(segment)
            queue.put_nowait(None)
            turn = new_turn_id()
            await send({"type": "turn", "id": turn, "greeting": True})
            await speak_segments(queue, send, worker, secrets.token_hex(8), turn=turn)
        except (ConnectionClosed, asyncio.CancelledError):
            raise
        except Exception:
            LOG.exception("Greeting speech failed")
        finally:
            greeting_busy = False
            await pokes.status(not stage or not stage.pending)

    task = None
    greeting = None
    greeted = False
    last_wake = -math.inf
    routing = set()  # #353 R4: route frames being delivered (Paseo can take seconds)
    listing = set()  # the sister list being sent again
    stop_watching = None
    pages.add(send)

    async def send_sisters():
        from controller.delivery import sisters_frame

        try:
            await send(sisters_frame(router.sisters, chat=args.mode == "llm"))
        except ConnectionClosed:
            pass

    def sisters_changed():
        listing_task = asyncio.create_task(send_sisters())
        listing.add(listing_task)
        listing_task.add_done_callback(listing.discard)

    async def send_route_error(request, message):
        try:
            await send({"type": "routed", "ref": request.get("ref"), "result": "error",
                        "message": message})
        except ConnectionClosed:
            pass

    async def route(request):
        from controller.delivery import route_message

        try:
            await send(await route_message(request, router.sisters, stage))
        except ConnectionClosed:
            pass
        except Exception:
            LOG.exception("Routing a message failed")
            await send_route_error(request, "routing failed")  # else the page waits for ever

    try:
        if router is not None and stage is not None:
            # #353 R4: the page's sister list, now and whenever it changes.
            stop_watching = router.sisters.watch(sisters_changed)
            await send_sisters()
        async for raw in socket:
            try:
                if not isinstance(raw, str):
                    raise ValueError("Unknown request")
                request = json.loads(raw)
                if not isinstance(request, dict) or request.get("type") not in (
                    "start",
                    "reset",
                    "answer",
                    "greet",
                    "wake",
                    "pokes",
                    "poke",
                    "settings",
                    "voice",
                    "playback",
                    "state",
                    "senses",
                    "route",
                ):
                    raise ValueError("Unknown request")
                if request["type"] in ("pokes", "poke"):
                    idle = not ((greeting and not greeting.done()) or (stage and stage.pending))
                    if request["type"] == "pokes":
                        pokes.subscribed = True
                        if stage:
                            stage.on_idle = agent_idle
                        await pokes.status(idle)
                    else:
                        await pokes.request(request, idle and (task is None or task.done()))
                    continue
                if request["type"] == "route":
                    # #353 R4: a voice or typed message for one sister, resolved and
                    # delivered without holding up this page's other frames.
                    from controller.delivery import MAX_ROUTING, parse_route

                    if stage is None:
                        raise ValueError("Routing needs the agent socket")
                    parse_route(request)
                    if len(routing) >= MAX_ROUTING:
                        await send_route_error(request, "too many messages are still on their way")
                        continue
                    routing_task = asyncio.create_task(route(request))
                    routing.add(routing_task)
                    routing_task.add_done_callback(routing.discard)
                    continue
                if request["type"] == "playback":
                    # #57: the page confirms what it played. The stage accepts only IDs it
                    # gave this page, and only as a forward step.
                    if (
                        stage is None
                        or not isinstance(request.get("id"), str)
                        or request.get("state") not in PLAYBACK_STATES
                    ):
                        raise ValueError("Invalid playback")
                    stage.playback(request["id"], request["state"],
                                   {"played": request.get("played"), "skipped": request.get("skipped")}
                                   if "played" in request or "skipped" in request else None)
                    continue
                if request["type"] == "senses":
                    # #321 rule 4: the page's own opt-in for the self-state sense (#322).
                    enabled = request.get("self_state")
                    if not isinstance(enabled, bool):
                        raise ValueError("Invalid senses")
                    if stage is not None:
                        router.set_sense(stage, enabled)
                    continue
                if request["type"] == "state":
                    # #322: the page's own state, kept for the agent's get_avatar_state.
                    if stage is not None:
                        router.set_state(stage, request.get("state"))
                    continue
                if request["type"] == "settings":
                    # Speech buffering (#278): a mode, null for the launch flag's mode,
                    # or no key to ask which mode is in use.
                    if speech_settings is None:
                        continue
                    if "speechBuffering" not in request:
                        await send(
                            {
                                "type": "settings",
                                "speechBuffering": speech_settings.speech_buffering,
                            }
                        )
                        continue
                    mode = request["speechBuffering"]
                    if mode is None:
                        mode = getattr(args, "speech_buffering", "stream")
                    if mode not in BUFFERING_MODES:
                        raise ValueError("Invalid speech buffering")
                    speech_settings.speech_buffering = mode
                    LOG.info("Speech buffering: %s", mode)
                    # One voice, one mode: every page hears the change (#279 review).
                    reply = {"type": "settings", "speechBuffering": mode}
                    for page in list(pages):
                        try:
                            await page(reply)
                        except ConnectionClosed:
                            pass
                    continue
                if request["type"] == "voice":
                    # Opt-in voice options (#314): true/false, null for the launch flag,
                    # or no key to ask which value is in use.
                    if speech_settings is None:
                        continue
                    if "questionPitchFill" not in request:
                        await send({"type": "voice", "questionPitchFill": speech_settings.question_pitch_fill})
                        continue
                    value = request["questionPitchFill"]
                    if value is None:
                        value = bool(getattr(args, "question_pitch_fill", False))
                    if not isinstance(value, bool):
                        raise ValueError("Invalid voice option")
                    speech_settings.question_pitch_fill = value
                    LOG.info("Question pitch fill: %s", "on" if value else "off")
                    reply = {"type": "voice", "questionPitchFill": value}
                    for page in list(pages):
                        try:
                            await page(reply)
                        except ConnectionClosed:
                            pass
                    continue
                if request["type"] == "greet":
                    # Page-open greeting (#129): a fixed phrase, spoken without the LLM.
                    segments = greeting_segments(request, catalog)
                    if greeted or worker is None:
                        continue
                    greeted = True
                    greeting = asyncio.create_task(speak_greeting(segments))
                    continue
                if request["type"] == "wake":
                    # #352: a fixed reply to "Hi Yidhari!", spoken without the LLM. Unlike the
                    # page-open greeting it may come again, but not over a reply or too often.
                    segments = wake_segments(request, catalog)
                    now = asyncio.get_running_loop().time()
                    if (
                        worker is None
                        or now - last_wake < WAKE_INTERVAL
                        or (task is not None and not task.done())
                        or (greeting is not None and not greeting.done())
                    ):
                        continue
                    last_wake = now
                    greeting = asyncio.create_task(speak_greeting(segments))
                    continue
                if request["type"] == "answer":
                    # The user's reply to an agent's ask (#27); never starts a chat reply.
                    text = request.get("text")
                    if (
                        stage is None
                        or not isinstance(request.get("id"), str)
                        or not isinstance(text, str)
                        or not text.strip()
                        or len(text) > MAX_PROMPT
                    ):
                        raise ValueError("Invalid answer")
                    if not stage.answer(request["id"], text):
                        LOG.warning(
                            "Dropped answer for an ask that is no longer pending"
                        )
                    continue
                if request["type"] == "reset":
                    prompt = None
                elif "prompt" in request:
                    prompt = request["prompt"]
                    if (
                        not isinstance(prompt, str)
                        or not prompt.strip()
                        or len(prompt) > MAX_PROMPT
                    ):
                        raise ValueError("Invalid prompt")
                else:
                    prompt = getattr(args, "prompt", None)
            except (ValueError, TypeError):
                LOG.warning("Dropped invalid browser request")
                continue
            pokes.cancel()
            if request["type"] == "start" and args.mode == "agent":
                await send(
                    {
                        "type": "error",
                        "text": "Heard you, but chat is unavailable in agent-only mode "
                        "and no sister session is listening. Start a session with "
                        "Yidhari's MCP server, or restart with --mode llm.",
                    }
                )
                continue
            if greeting is not None and not greeting.done():
                # A chat reply or new chat takes the voice from the greeting.
                greeting.cancel()
                await asyncio.gather(greeting, return_exceptions=True)
            if request["type"] == "reset":
                # New chat: stop any reply and forget every turn.
                if task is not None:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                if stage is not None:
                    stage.cancel_agent()
                    stage.close_asks()
                if conversation is not None:
                    conversation.clear()
                if tool_session is not None:
                    tool_session.clear()
                turns = request.get("turns")
                if isinstance(turns, list):
                    # #152: the cleared bubbles' audio can no longer be replayed.
                    await asyncio.to_thread(delete_turns, turns[:MAX_RESET_TURNS])
                await send({"type": "reset"})
                if pokes.subscribed:
                    pokes.warm()
                continue
            if task is not None and not task.done():
                LOG.warning("Dropped start request while generation is active")
                continue
            task = asyncio.create_task(generate(prompt))
    except ConnectionClosed:
        pass
    finally:
        pages.discard(send)
        if stop_watching is not None:
            stop_watching()
        pokes.subscribed = False
        for pending in (task, greeting, pokes.task, pokes.warmup, *routing, *listing):
            if pending is not None:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
        if stage is not None:
            router.detach(stage)
            await stage.close()


async def run(args):
    from websockets.asyncio.server import serve

    catalog = load_catalog()
    args.speech_worker = None
    args.filler_id = None
    if args.speech_settings is not None:
        from controller.speech import ApplioWorker, ready_summary

        args.speech_settings.check()
        from controller.speech import clear_live_clips

        # #152: clips now live per turn; drop the old live folder, then fit the cap.
        clear_live_clips()
        pruned = prune_turns(None, args.speech_settings.replay_cap_mb * MB)
        if pruned:
            LOG.info("Replay cap: deleted %d old turn(s)", len(pruned))
        print("Starting Applio worker (loads the voice model once)…", flush=True)
        args.speech_worker = ApplioWorker(args.speech_settings)
        try:
            ready = await args.speech_worker.start()
        except BaseException:
            await args.speech_worker.close()
            raise
        summary = ready_summary(ready)
        print(
            "Applio worker ready"
            + (" " if summary.startswith("on ") else ": ")
            + summary,
            flush=True,
        )
        kokoro = getattr(args.speech_worker, "kokoro", None)
        if kokoro is not None and isinstance(kokoro.ready, dict):
            from controller.kokoro_runtime import ready_summary as kokoro_summary

            print("Kokoro worker ready " + kokoro_summary(kokoro.ready), flush=True)
        if args.thinking_filler:
            from controller.filler import prepare_filler

            args.filler_id = await prepare_filler(args.speech_worker)

    async def handler(socket):
        await handle_connection(socket, args, catalog)

    agent_server = None
    if getattr(args, "agent", False):
        from controller.agent import AgentError, AgentRouter, serve as serve_agent

        args.agent_router = AgentRouter(catalog)
        try:
            agent_server = await serve_agent(args.agent_socket, args.agent_router)
        except AgentError as error:
            if args.speech_worker is not None:
                await args.speech_worker.close()
            raise SystemExit(f"bridge: error: {error}") from None
        print(f"Agent socket: {args.agent_socket}", flush=True)
        if (
            args.mode == "llm"
            and getattr(args, "llm_external", False)
            and getattr(args, "report_fallback", None) != "fixed"
        ):
            print(
                "Agent reports without spoken_text are summarised by the external LLM: "
                "report text (obvious secrets redacted) leaves this machine.",
                flush=True,
            )

    try:
        async with serve(
            handler,
            "127.0.0.1",
            args.port,
            origins=[ORIGIN],
            max_size=MAX_FRAME,
            max_queue=4,
        ):
            speech = "speech on" if args.speech_worker is not None else "text only"
            upstream = ""
            if args.mode == "llm":
                host = urlsplit(args.llama_url).netloc or args.llama_url
                auth = (
                    "key sent"
                    if getattr(args, "llm_headers", {}).get("Authorization")
                    else "no key"
                )
                place = "external" if getattr(args, "llm_external", False) else "local"
                upstream = (
                    f"; LLM {host} model={args.model or 'server default'} "
                    f"({place}, {auth})"
                )
                if getattr(args, "llm_external", False):
                    upstream += " — prompts and history leave this machine"
                if getattr(args, "tools", False):
                    upstream += "; companion tools on"
                if getattr(args, "web_search", False):
                    upstream += f"; {args.search_provider} web search on — queries leave this machine"
            print(
                f"Bridge: ws://127.0.0.1:{args.port} ({args.mode}, {speech}){upstream}; open {ORIGIN}/renderer/",
                flush=True,
            )
            await asyncio.Future()
    finally:
        if agent_server is not None:
            agent_server.close()
            await agent_server.wait_closed()
            args.agent_socket.unlink(missing_ok=True)
        if args.speech_worker is not None:
            await args.speech_worker.close()


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--mode",
        choices=["demo", "llm", "agent"],
        default="demo",
        help="agent: MCP voice/presentation only, with no chat or summary LLM.",
    )
    parser.add_argument(
        "--report-fallback",
        choices=("summarise", "fixed"),
        default=None,
        help="Missing report narration: summarise with the chat LLM, or speak a fixed line. "
        "Default: fixed in agent mode, summarise otherwise (fixed if no LLM is available).",
    )
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--llama-url", default="http://127.0.0.1:8080")
    parser.add_argument("--model", default=None)
    parser.add_argument(
        "--tools",
        action="store_true",
        help="Enable allowlisted companion tool calling.",
    )
    parser.add_argument(
        "--chat-actions",
        action="store_true",
        help="Teach the chat LLM [@action] gesture tags (#269; docs/speech-actions.md).",
    )
    parser.add_argument(
        "--web-search",
        action="store_true",
        help="Enable web_search (requires --mode llm --tools; Bing RSS needs no key).",
    )
    parser.add_argument(
        "--search-provider",
        choices=("bing", "duckduckgo", "brave"),
        default="bing",
        help="Web search provider (default: keyless Bing RSS; Brave needs BRAVE_SEARCH_API_KEY).",
    )
    parser.add_argument(
        "--api-key-env",
        default="OPENAI_API_KEY",
        help="Environment variable holding the upstream API key (default: OPENAI_API_KEY).",
    )
    parser.add_argument(
        "--llm-header",
        type=parse_llm_header,
        action="append",
        default=[],
        metavar="NAME: VALUE",
        help="Extra header for the LLM request; repeatable. Authorization comes from --api-key-env.",
    )
    parser.add_argument(
        "--allow-no-key",
        action="store_true",
        help="Allow a non-loopback --llama-url with no API key (keyless proxies only).",
    )
    parser.add_argument(
        "--context-tokens",
        type=context_tokens_arg,
        default=None,
        help=f"Model context window in tokens (at least {MIN_CONTEXT}); default reads llama-server /props.",
    )
    parser.add_argument(
        "--prompt", default="Say good morning, then think about what we could work on."
    )
    parser.add_argument(
        "--speech",
        action="store_true",
        help="Speak each sentence with the selected TTS source, Applio RVC and lip sync.",
    )
    parser.add_argument(
        "--replay-cap-mb",
        type=int,
        default=DEFAULT_CAP_MB,
        help="Keep at most this many MB of spoken turns on disk for bubble replay; "
        "the oldest whole turns are deleted first (default: %(default)s, #152).",
    )
    parser.add_argument(
        "--thinking-filler",
        action="store_true",
        help="Cache a short 'Hmm…' clip at startup and play it once when reasoning starts (requires --speech).",
    )
    parser.add_argument(
        "--applio-dir",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "Applio",
        help="Applio installation to launch (default: ../Applio; use ../Applio-rocm for ROCm).",
    )
    parser.add_argument(
        "--pth",
        type=Path,
        help="Applio voice model (.pth); default is the Yidhari model under --applio-dir.",
    )
    parser.add_argument(
        "--index",
        type=Path,
        help="Applio voice index (.index); default is the Yidhari index under --applio-dir.",
    )
    parser.add_argument("--tts", choices=["edge", "kokoro"], default="edge")
    parser.add_argument("--kokoro-voice", default="af_heart:0.7,af_bella:0.3")
    parser.add_argument("--kokoro-speed", type=float, default=1.0)
    parser.add_argument(
        "--kokoro-clause-pause",
        type=float,
        default=0.25,
        help="Seconds Kokoro pauses at commas and other clause breaks (0-0.5).",
    )
    parser.add_argument("--kokoro-threads", type=int, default=2)
    parser.add_argument(
        "--kokoro-device", choices=("cpu", "gpu", "auto"), default="cpu"
    )
    parser.add_argument(
        "--kokoro-backend", choices=("auto", "onnx", "native"), default="auto"
    )
    parser.add_argument(
        "--kokoro-python", type=Path, help="Override the Kokoro worker interpreter"
    )
    parser.add_argument(
        "--sentence-tail",
        type=float,
        default=0.4,
        help="Seconds of silence kept after a full sentence; the gap between clips (0-0.8).",
    )
    parser.add_argument(
        "--fragment-tail",
        type=float,
        default=0.1,
        help="Seconds kept after a fragment split by a mood tag (0-0.8).",
    )
    parser.add_argument(
        "--plain-voice",
        action="store_true",
        help="Turn every expressive voice part off (mood prosody, cadence, emphasis, contours, lifts).",
    )
    parser.add_argument(
        "--punctuation-cadence",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Shape delivery by punctuation: per-ending gaps, louder !, slower ellipses, dashes as pauses.",
    )
    for flag, default, what in (
        ("--ellipsis-tail", 0.6, "an ellipsis"),
        ("--exclaim-tail", 0.3, "an exclamation"),
        ("--question-tail", 0.4, "a question"),
    ):
        parser.add_argument(
            flag,
            type=float,
            default=default,
            help=f"Seconds kept after {what} with --punctuation-cadence (0-0.8).",
        )
    parser.add_argument(
        "--interjection-contours",
        action=argparse.BooleanOptionalAction,
        default=True,
        help='Kokoro: give "Aww"/"Ooh" a rise-then-fall pitch contour (RVC F0 bend).',
    )
    parser.add_argument(
        "--repair-pitch-dropouts", action="store_true",
        help="Repair brief RMVPE pitch drops when the source supports a higher pitch. Off by default.",
    )
    parser.add_argument(
        "--bend-ceiling-hz",
        type=float,
        help="Limit combined upward bends to one octave and this frequency in Hz. "
        "Preserves higher source pitches. Off by default.",
    )
    parser.add_argument(
        "--interjection-bend",
        type=float,
        default=8.0,
        help="Semitones at the interjection contour's peak (-12 to 12).",
    )
    parser.add_argument(
        "--word-lifts",
        action=argparse.BooleanOptionalAction,
        default=True,
        help='Kokoro: lift endearments and target 340 Hz on the final word before ! or ?.',
    )
    parser.add_argument(
        "--word-lift-bend",
        type=float,
        default=4.0,
        help="Word lift in semitones (-12 to 12). A non-default value overrides the 340 Hz exclamation target.",
    )
    parser.add_argument(
        "--surprise-bend",
        type=float,
        default=5.0,
        help='Semitones a surprised "what"/"really" rises (-12 to 12).',
    )
    parser.add_argument(
        "--hesitation-bend",
        type=float,
        default=-1.0,
        help='Semitones of a thinking "hmmm"/"umm" dip (-12 to 12).',
    )
    parser.add_argument(
        "--hesitation-question-bend",
        type=float,
        default=10.0,
        help='Semitones a questioning "Hmm?" rises to its end (-12 to 12).',
    )
    parser.add_argument(
        "--affection-bend",
        type=float,
        default=5.0,
        help='Semitones of a fond word\'s warm rise-fall ("sooo cute", -12 to 12).',
    )
    parser.add_argument(
        "--affection-intensifier-bend",
        type=float,
        default=7.0,
        help='Semitones of the fond "so"/"too" before a fond word (-12 to 12).',
    )
    parser.add_argument(
        "--endearment-bend",
        type=float,
        default=9.0,
        help='Semitones at an endearment\'s lift ("sweetheart!", -12 to 12).',
    )
    parser.add_argument(
        "--dynamic-emphasis",
        action=argparse.BooleanOptionalAction,
        default=True,
        help='Kokoro: say "But…", skeptical "sure" and such deeper and drawn out; brighten *word*.',
    )
    parser.add_argument(
        "--drawl-bend",
        type=float,
        default=-2.0,
        help="Semitones at a drawled word's dip (-12 to 12).",
    )
    parser.add_argument(
        "--drawl-hold",
        type=float,
        default=0.0,
        help="Seconds a drawled word's own vowel is held (0-0.45); only used with --drawl-stretch 0.",
    )
    parser.add_argument(
        "--drawl-stretch",
        type=float,
        default=0.125,
        help="Seconds Kokoro draws each stressed sound of a drawl out to (0-0.125; 0 is off).",
    )
    parser.add_argument(
        "--quote-voice",
        action=argparse.BooleanOptionalAction,
        default=True,
        help='Kokoro: a pause before a "quote" and a slight pitch dip across it.',
    )
    parser.add_argument(
        "--quote-bend",
        type=float,
        default=-2.0,
        help="Semitones at a quotation's pitch dip (-12 to 12).",
    )
    parser.add_argument(
        "--quote-pace",
        type=float,
        default=0.8,
        help="A quotation's speed as a factor of the sentence's (0.5 to 1.5; 1 turns it off).",
    )
    parser.add_argument(
        "--question-rise-bend",
        type=float,
        default=9.0,
        help="Question lift in semitones (-12 to 12). A non-default value overrides the 340 Hz target.",
    )
    parser.add_argument(
        "--question-pitch-fill",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="Kokoro: give pitch to a breathy last question word that RVC's pitch detector "
             "dropped, so its rise can act (#314; opt-in pending listening).",
    )
    parser.add_argument(
        "--interjection-hold",
        type=float,
        default=0.0,
        help='Seconds an "aww" is held with --interjection-contours (0-1.2; 0 keeps Kokoro\'s length).',
    )
    parser.add_argument(
        "--emphasis",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Kokoro: let the LLM stress one word per sentence as *word*, with a pause before it.",
    )
    parser.add_argument(
        "--emphasis-pause",
        type=float,
        default=0.12,
        help="Seconds of pause before an emphasised word with --emphasis (0-0.3).",
    )
    parser.add_argument(
        "--exclaim-gain",
        type=float,
        default=3.0,
        help="dB louder for a clip ending in ! with --punctuation-cadence (0-6; peak-limited).",
    )
    parser.add_argument(
        "--voice-profiles", action="store_true",
        help="Audition mood-specific Kokoro accents and pacing (requires mood prosody).",
    )
    parser.add_argument(
        "--mood-prosody",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Let mood tags nudge Kokoro speed/pauses and RVC pitch per sentence (clamped).",
    )
    parser.add_argument("--rvc-threads", type=int, default=0)
    parser.add_argument(
        "--rvc-device",
        choices=("auto", "gpu", "cpu"),
        default="auto",
        help="RVC device: auto (GPU if Applio's PyTorch sees one), gpu (stop if none) or cpu (hide the GPU).",
    )
    parser.add_argument(
        "--speech-buffering",
        choices=BUFFERING_MODES,
        default="stream",
        help="When ready clips are spoken (#278): stream each one, wait for the full reply, "
        "or adaptive (wait just long enough to avoid gaps). The Chat panel can change it.",
    )
    parser.add_argument(
        "--speech-max-hold",
        type=float,
        default=DEFAULT_MAX_HOLD,
        help="Longest a reply's clips are held before she starts speaking anyway (seconds).",
    )
    parser.add_argument(
        "--agent",
        action="store_true",
        help="Let a coding agent speak through Yidhari via controller/mcp_server.py (owner-only Unix socket).",
    )
    parser.add_argument(
        "--agent-socket",
        type=Path,
        default=None,
        help="Agent socket path (default: $XDG_RUNTIME_DIR/yidhari/agent.sock).",
    )
    return parser


def speech_settings(args):
    """Build ``ApplioSettings`` from parsed bridge flags."""
    from controller.speech import ApplioSettings

    plain = getattr(args, "plain_voice", False)

    return ApplioSettings(
        applio_dir=args.applio_dir.expanduser().resolve(),
        tts_provider=args.tts,
        kokoro_voice=args.kokoro_voice,
        kokoro_speed=args.kokoro_speed,
        kokoro_clause_pause=args.kokoro_clause_pause,
        kokoro_threads=args.kokoro_threads,
        kokoro_device=args.kokoro_device,
        kokoro_backend=args.kokoro_backend,
        kokoro_python=args.kokoro_python,
        sentence_tail=args.sentence_tail,
        fragment_tail=args.fragment_tail,
        voice_profiles=args.voice_profiles and not plain,
        mood_prosody=args.mood_prosody and not plain,
        punctuation_cadence=args.punctuation_cadence and not plain,
        ellipsis_tail=args.ellipsis_tail,
        exclaim_tail=args.exclaim_tail,
        question_tail=args.question_tail,
        exclaim_gain=args.exclaim_gain,
        emphasis=args.emphasis and not plain,
        interjection_contours=args.interjection_contours and not plain,
        repair_pitch_dropouts=args.repair_pitch_dropouts,
        bend_ceiling_hz=args.bend_ceiling_hz,
        interjection_bend=args.interjection_bend,
        interjection_hold=args.interjection_hold,
        word_lifts=args.word_lifts and not plain,
        word_lift_bend=args.word_lift_bend,
        endearment_bend=args.endearment_bend,
        surprise_bend=args.surprise_bend,
        affection_bend=args.affection_bend,
        hesitation_bend=args.hesitation_bend,
        quote_pace=args.quote_pace,
        hesitation_question_bend=args.hesitation_question_bend,
        affection_intensifier_bend=args.affection_intensifier_bend,
        question_rise_bend=args.question_rise_bend,
        question_pitch_fill=args.question_pitch_fill,
        quote_voice=args.quote_voice and not plain,
        dynamic_emphasis=args.dynamic_emphasis and not plain,
        drawl_bend=args.drawl_bend,
        drawl_hold=args.drawl_hold,
        drawl_stretch=args.drawl_stretch,
        quote_bend=args.quote_bend,
        emphasis_pause=args.emphasis_pause,
        rvc_threads=args.rvc_threads,
        rvc_device=args.rvc_device,
        replay_cap_mb=getattr(args, "replay_cap_mb", DEFAULT_CAP_MB),
        speech_buffering=getattr(args, "speech_buffering", "stream"),
        speech_max_hold=getattr(args, "speech_max_hold", DEFAULT_MAX_HOLD),
        **({"pth": args.pth.expanduser().resolve()} if args.pth else {}),
        **({"index": args.index.expanduser().resolve()} if args.index else {}),
    )


def main():
    args = build_parser().parse_args()
    if args.mode == "agent":
        if args.report_fallback == "summarise" or args.tools or args.web_search:
            raise SystemExit(
                "bridge: error: agent-only mode cannot use LLM summaries, "
                "--tools or --web-search"
            )
        args.agent = True
    args.report_fallback = args.report_fallback or (
        "fixed" if args.mode == "agent" else "summarise"
    )
    if args.agent and args.agent_socket is None:
        from controller.agent import default_socket_path

        args.agent_socket = default_socket_path()
    args.search_key = None
    if args.web_search:
        if args.mode != "llm" or not args.tools:
            raise SystemExit("bridge: error: --web-search requires --mode llm --tools")
        if args.search_provider == "brave":
            args.search_key = os.environ.get("BRAVE_SEARCH_API_KEY", "").strip()
            if not args.search_key:
                raise SystemExit(
                    "bridge: error: Brave --web-search requires BRAVE_SEARCH_API_KEY"
                )
    if args.thinking_filler and not args.speech:
        raise SystemExit("bridge: error: --thinking-filler requires --speech")
    args.llm_headers, args.llm_external = {}, False
    if args.mode == "llm":
        try:
            config = resolve_llm_config(
                args.llama_url,
                args.model,
                args.api_key_env,
                args.llm_header,
                allow_no_key=args.allow_no_key,
            )
        except argparse.ArgumentTypeError as error:
            raise SystemExit(f"bridge: error: {error}") from None
        args.llm_headers, args.llm_external = config.headers, config.external
    args.speech_settings = None
    if args.speech:
        args.speech_settings = speech_settings(args)
    logging.basicConfig(level=logging.INFO)
    try:
        asyncio.run(run(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
