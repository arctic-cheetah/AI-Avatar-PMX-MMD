"""Speech worker crashes, restarts and backoff (#349).

ApplioWorker restarts a dead Kokoro or Applio worker on the next sentence. This
records each crash, failed start and restart, bounded and in memory only, and
stops restarting for a while after repeated failures, so a broken worker
reports a clear unavailable state instead of restart-looping. Log lines are
redacted like speech before they are kept. See docs/agent-voice.md.
"""

from __future__ import annotations

import math
import time
import unicodedata
from collections import deque

MAX_EVENTS = 10
MAX_CRASHES = 3  # failures within CRASH_WINDOW that start a backoff
CRASH_WINDOW = 60.0  # seconds
BACKOFF = 60.0  # seconds without restarts
MAX_LOG_LINE = 200  # characters kept from the log
LOG_TAIL = 4096  # bytes read from the end of the log
FAILURES = ("crashed", "start-failed")


class WorkerUnavailable(RuntimeError):
    """The worker kept failing, so the bridge is backing off instead of restarting it."""


def last_log_line(path):
    """The log's last non-empty line, redacted and capped; None if there is none."""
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
    lines = [line.strip() for line in tail.splitlines() if line.strip()]
    if not lines:
        return None
    from controller.agent import redact  # lazy: agent imports the bridge, which imports speech

    line = "".join(" " if unicodedata.category(c).startswith("C") else c for c in lines[-1])
    line = " ".join(redact(line).split())
    return line[:MAX_LOG_LINE] or None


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

    def record(self, worker, event, code=None, log_path=None):
        now = self.clock()
        entry = {"worker": worker, "event": event, "at": now}
        if code is not None:
            entry["code"] = code
        line = last_log_line(log_path)
        if line:
            entry["last_log"] = line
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
