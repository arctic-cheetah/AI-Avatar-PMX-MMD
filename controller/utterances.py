"""Speech playback status (#57): utterance IDs, their states and a bounded registry.

`say` and `report` return an utterance ID at once. The speech lane (agent.Stage)
moves it through queued -> synthesising -> ready, and only the renderer's
acknowledgements move it to playing and finished. Messages are fixed text, so a
status never repeats exception text, spoken words or renderer input.
See docs/agent-voice.md#playback-status-and-utterance-ids.
"""

from __future__ import annotations

import asyncio
import re
import secrets
import time
from collections import OrderedDict, deque

# Forward order; the final states end an utterance.
STATES = ("queued", "synthesising", "ready", "playing")
FINAL = ("finished", "cancelled", "failed", "text-only")
PLAYBACK_STATES = ("playing", "finished", "cancelled", "failed")  # what the page may report
UTTERANCE_ID = re.compile(r"u-[0-9a-f]{16}")
SESSION_ID = re.compile(r"[0-9a-f]{16,32}")
DEFAULT_SESSION = "default"
MAX_PER_SESSION = 64
MAX_SESSIONS = 16
RETENTION = 600.0  # seconds a final record is kept
MAX_PENDING_AGE = 900.0  # seconds before an unconfirmed record fails
MAX_FAILURES = 5
MAX_STATUS_WAIT = 30.0  # seconds get_utterance_status may wait

MESSAGES = {
    "synthesis-error": "Speech synthesis failed. Check the speech worker in the bridge terminal log.",
    "synthesis-empty": "No sentence produced a clip. Check the speech worker in the bridge "
    "terminal log, and that the text has words outside tags.",
    "playback": "The avatar page could not play any clip (audio failed to load or decode). "
    "Reload the page and check the browser console.",
    "renderer-closed": "The avatar page disconnected before playback finished. "
    "Reopen or reload the avatar page.",
    "renderer-silent": "The avatar page sent no playback confirmation in time. "
    "Reload the avatar page.",
    "stalled": "It waited too long before any clip was ready: a chat reply or the speech "
    "worker stalled. Check the bridge terminal log.",
    "worker-unavailable": "The speech worker kept crashing, so the bridge is backing off "
    "and spoke nothing. The text is in the chat. Check the bridge terminal log.",
    "evicted": "Too many utterances were unfinished at once, so the bridge dropped this one, "
    "the oldest. Send fewer lines, or check that the avatar page is playing them.",
}
CANCELLED = {
    "chat": "Interrupted by a chat reply or a new chat.",
    "page": "Stopped in the avatar page before playback finished.",
}
UNKNOWN = (
    "No utterance with this ID in this session. It may have expired: final "
    f"records are kept {RETENTION / 60:.0f} minutes."
)


def new_utterance_id():
    return "u-" + secrets.token_hex(8)


def session_of(request):
    """The request's session token, the shared default, or None if it is malformed."""
    session = request.get("session")
    if session is None:
        return DEFAULT_SESSION
    if isinstance(session, str) and SESSION_ID.fullmatch(session):
        return session
    return None


class Utterance:
    """One say or report, from acceptance to a final state."""

    def __init__(self, registry, session, tool):
        self.registry, self.session, self.tool = registry, session, tool
        self.id = new_utterance_id()
        self.state = "queued"
        self.stage = self.message = None
        self.clips = self.skipped = None
        self.played = self.playback_skipped = None  # the page's counts, once final
        self.counted = False  # whether a final page frame carried counts at all
        self.created = self.updated = registry.clock()
        self.done = asyncio.Event()
        self._on_final = []  # callbacks, such as the stage releasing its reference

    @property
    def final(self):
        return self.state in FINAL

    def on_final(self, callback):
        """Call callback(self) once this utterance is final (at once if it already is)."""
        if self.final:
            callback(self)
        else:
            self._on_final.append(callback)

    def _set(self, state):
        self.state = state
        self.updated = self.registry.clock()
        if self.final:
            self.done.set()
            callbacks, self._on_final = self._on_final, []
            for callback in callbacks:
                callback(self)

    def advance(self, state):
        """Move forward to synthesising, ready or playing; False if that is not forward."""
        if self.final or STATES.index(state) <= STATES.index(self.state):
            return False
        self._set(state)
        return True

    def synthesised(self, clips, sentences):
        """Every clip has been sent; the renderer now knows how many to expect."""
        self.clips = clips
        if sentences > clips:
            self.skipped = sentences - clips

    def count(self, counts):
        """Keep the page's played and skipped counts if they add up to the announced clips."""
        self.counted = True
        if not isinstance(counts, dict) or self.clips is None:
            return
        played, skipped = counts.get("played"), counts.get("skipped")
        if all(isinstance(n, int) and not isinstance(n, bool) and n >= 0 for n in (played, skipped)) \
                and played + skipped == self.clips:
            self.played, self.playback_skipped = played, skipped

    @property
    def delivery(self):
        if self.played is None:
            return "unknown"
        if self.played == 0:
            return "none"
        return "partial" if self.playback_skipped or self.skipped else "complete"

    def finish(self, counts=None):
        """Only the renderer calls this, after it played the item."""
        if self.state != "playing" or self.clips is None:
            return False
        self.count(counts)
        if self.played == 0:
            self.counted = False  # counts that claim nothing played contradict finished
            self.played = self.playback_skipped = None
        self._set("finished")
        return True

    def cancel(self, reason):
        if self.final:
            return False
        self.message = reason
        self._set("cancelled")
        return True

    def fail(self, stage, key):
        if self.final:
            return False
        self.stage, self.message = stage, MESSAGES[key]
        self._set("failed")
        self.registry.failed(self)
        return True

    def text_only(self):
        if not self.final:
            self._set("text-only")

    def as_dict(self):
        record = {"id": self.id, "tool": self.tool, "state": self.state}
        if self.clips is not None:
            record["clips"] = self.clips
        if self.skipped:
            record["skipped"] = self.skipped
        if self.counted and (self.state == "finished" or self.stage == "playback"):
            record["delivery"] = self.delivery
            if self.played is not None:
                record["played"] = self.played
                record["playback_skipped"] = self.playback_skipped
        if self.stage:
            record["stage"] = self.stage
        if self.message:
            record["message"] = self.message
        record["age_seconds"] = round(self.registry.clock() - self.created, 1)
        return record


class UtteranceRegistry:
    """Every session's recent utterances, bounded in count and age."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self._sessions = OrderedDict()  # session -> OrderedDict(id -> Utterance)
        self._failures = {}  # session -> deque of failed Utterances

    def create(self, session, tool):
        self._prune()
        records = self._sessions.pop(session, None)
        if records is None:
            records = OrderedDict()
            while len(self._sessions) >= MAX_SESSIONS:
                dropped, old = self._sessions.popitem(last=False)
                for record in old.values():
                    record.fail("bridge", "evicted")  # releases the stage's reference too
                self._failures.pop(dropped, None)
        self._sessions[session] = records  # most recently used last
        record = Utterance(self, session, tool)
        records[record.id] = record
        while len(records) > MAX_PER_SESSION:
            # Final records go first; an unfinished one is failed, never dropped silently.
            oldest = next((u for u, r in records.items() if r.final), None)
            if oldest is None:
                oldest = next(iter(records))
                records[oldest].fail("bridge", "evicted")
            del records[oldest]
        return record

    def get(self, session, utterance):
        self._prune()
        return self._sessions.get(session, {}).get(utterance)

    def count(self, session):
        return len(self._sessions.get(session, {}))

    def sessions(self):
        return len(self._sessions)

    def failed(self, record):
        if record.session in self._sessions:
            failures = self._failures.setdefault(record.session, deque(maxlen=MAX_FAILURES))
            failures.append(record)

    def status(self, session, utterance):
        record = self.get(session, utterance) if isinstance(utterance, str) else None
        if record is None:
            shown = utterance if isinstance(utterance, str) and UTTERANCE_ID.fullmatch(utterance) else None
            return {"id": shown, "state": "unknown", "message": UNKNOWN}
        return record.as_dict()

    async def wait(self, session, utterance, timeout):
        """Wait until the utterance is final or timeout seconds pass, then return its status.

        A record dropped while waiting still reports the final state it ended in."""
        record = self.get(session, utterance) if isinstance(utterance, str) else None
        if record is None:
            return self.status(session, utterance)
        if timeout > 0 and not record.final:
            try:
                await asyncio.wait_for(record.done.wait(), min(timeout, MAX_STATUS_WAIT))
            except asyncio.TimeoutError:
                pass
        return record.as_dict()

    def current(self, session):
        """The session's utterance that is playing, else synthesising, ready or queued."""
        self._prune()
        live = [r for r in self._sessions.get(session, {}).values() if not r.final]
        for state in ("playing", "synthesising", "ready", "queued"):
            for record in live:
                if record.state == state:
                    return record
        return None

    def recent_failures(self, session):
        self._prune()
        return [
            {"id": r.id, "stage": r.stage, "message": r.message,
             "age_seconds": round(self.clock() - r.updated, 1)}
            for r in self._failures.get(session, ())
            if self.clock() - r.updated <= RETENTION
        ]

    def _prune(self):
        now = self.clock()
        for session, records in list(self._sessions.items()):
            for utterance, record in list(records.items()):
                if not record.final and now - record.created > MAX_PENDING_AGE:
                    if record.state in ("queued", "synthesising"):
                        record.fail("synthesis", "stalled")
                    else:
                        record.fail("renderer", "renderer-silent")
                if record.final and now - record.updated > RETENTION:
                    del records[utterance]
            if not records:
                del self._sessions[session]
                self._failures.pop(session, None)
