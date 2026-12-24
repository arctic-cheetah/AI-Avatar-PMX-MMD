"""Speech worker crashes, restarts and backoff (#349).

ApplioWorker restarts a dead Kokoro or Applio worker on the next sentence. This
records each crash, failed start and restart, bounded and in memory only, and
stops restarting for a while after repeated failures, so a broken worker
reports a clear unavailable state instead of restart-looping. Log lines are
reduced to an exception type before they are kept. See docs/agent-voice.md.
"""

from __future__ import annotations

import math
import re
import time
from collections import deque

MAX_EVENTS = 10
MAX_CRASHES = 3  # failures within CRASH_WINDOW that start a backoff
CRASH_WINDOW = 60.0  # seconds
BACKOFF = 60.0  # seconds without restarts
MAX_LOG_LINE = 80  # characters of an exception type name
LOG_TAIL = 4096  # bytes read from the end of the log
FAILURES = ("crashed", "start-failed", "unresponsive")


class WorkerUnavailable(RuntimeError):
    """The worker kept failing, so the bridge is backing off instead of restarting it."""


# Only a Python exception type is kept from a log (#350 review): free text can hold
# API keys, model paths or user words that redaction cannot reliably recognise.
ERROR_TYPE = re.compile(r"(?:[A-Za-z_][\w]*\.)*([A-Za-z_]\w*(?:Error|Exception|Exit|Interrupt))(?::|$)")


def error_type(path):
    """The exception type named on the log's last complete line, or None.

    A tail that starts mid-file drops its first, partial line, so a type is never
    taken from a truncated line.
    """
    if path is None:
        return None
    try:
        with open(path, "rb") as log:
            log.seek(0, 2)
            size = log.tell()
            log.seek(max(0, size - LOG_TAIL))
            tail = log.read().decode("utf-8", "replace")
    except OSError:
        return None
    lines = tail.splitlines()
    if size > LOG_TAIL and lines:
        lines = lines[1:]
    lines = [line.strip() for line in lines if line.strip()]
    if not lines:
        return None
    match = ERROR_TYPE.match(lines[-1])
    return match.group(1)[:MAX_LOG_LINE] if match else None


class WorkerHealth:
    """Recent worker events and the restart backoff, shared by a worker and its Kokoro child."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.events = deque(maxlen=MAX_EVENTS)
        self.failures = deque()
        self.until = -math.inf
        self.blamed = None  # the worker whose failures started the backoff

    @property
    def unavailable(self):
        return self.clock() < self.until

    def record(self, worker, event, code=None, log_path=None, error=None):
        """error is an exception type name; without one, it is read from the log."""
        now = self.clock()
        entry = {"worker": worker, "event": event, "at": now}
        if code is not None:
            entry["code"] = code
        name = error if error is not None and ERROR_TYPE.fullmatch(error) else error_type(log_path)
        if name:
            entry["error"] = name
        self.events.append(entry)
        if event not in FAILURES:
            return
        self.failures.append(now)
        while self.failures and now - self.failures[0] > CRASH_WINDOW:
            self.failures.popleft()
        if len(self.failures) >= MAX_CRASHES:
            self.failures.clear()
            self.until, self.blamed = now + BACKOFF, worker
            self.events.append({"worker": worker, "event": "backing-off", "at": now})

    def message(self, worker=None):
        seconds = max(1, math.ceil(self.until - self.clock()))
        return (
            f"Speech is unavailable: the {self.blamed or worker} speech worker failed "
            f"{MAX_CRASHES} times within {CRASH_WINDOW:.0f} seconds, so the bridge is backing "
            f"off for {seconds} s. Replies continue as text. Check the bridge terminal log."
        )

    def check(self, worker):
        """Raise WorkerUnavailable while backing off; otherwise a (re)start may go ahead."""
        if self.unavailable:
            raise WorkerUnavailable(self.message(worker))

    def recent(self):
        now = self.clock()
        return [
            {**{k: v for k, v in event.items() if k != "at"}, "age_seconds": round(now - event["at"], 1)}
            for event in self.events
        ]
