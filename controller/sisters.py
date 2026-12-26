"""The sister registry (#353 R1): which agent sessions are listening to the bridge.

Each mcp_server.py process keeps one listening line open on the agent socket.
Its first line registers the session: its token, its source name, the ticket
taken from its git branch, its label and its Paseo agent ID when it has one.
The bridge can then push a message down that line to that one sister. The
line closing unregisters her. Docs: docs/talk-with-yidhari.md (Router design).

Everything a sister sends is untrusted: fields are checked and cleaned here,
and nothing in a registration can name another session or another host.
"""

from __future__ import annotations

import re
import time
import unicodedata

from controller.utterances import SESSION_ID

MAX_SISTERS = 16  # listening lines held at once; a seventeenth is refused
MAX_LABEL = 80  # characters in a sister's label, such as Yidhari-353
MAX_SOURCE = 40  # characters of agent name, as on chat bubbles
DEFAULT_SOURCE = "Coding agent"
TICKET = re.compile(r"[1-9]\d{0,5}")
# A ticket in a branch name stands alone between separators: feat/353-x, issue_57_fix.
BRANCH_TICKET = re.compile(r"(?:^|[/_-])([1-9]\d{0,5})(?=$|[/_-])")
PASEO_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
FIELDS = ("session", "source", "ticket", "label", "paseo", "channel")
UPDATABLE = ("ticket", "label")


def ticket_from_branch(branch):
    """The ticket number in a git branch name, or None when there is no clear one."""
    if not isinstance(branch, str):
        return None
    match = BRANCH_TICKET.search(branch)
    return match.group(1) if match else None


def _clean(text):
    """Drop control and format characters, then collapse whitespace."""
    kept = "".join(char for char in text if not unicodedata.category(char).startswith("C"))
    return " ".join(kept.split())


def _ticket(value):
    if value is None:
        return None
    if not isinstance(value, str) or not TICKET.fullmatch(value):
        raise ValueError("ticket must be a number from 1 to 999999")
    return value


def _label(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("label must be text")
    label = _clean(value)
    if len(label) > MAX_LABEL:
        raise ValueError(f"label must be at most {MAX_LABEL} characters")
    return label or None


def clean_registration(request):
    """Check a listen request; return its six fields or raise ValueError."""
    session = request.get("session")
    if not isinstance(session, str) or not SESSION_ID.fullmatch(session):
        raise ValueError("session must be 16 to 32 lowercase hex digits")
    source = request.get("source", DEFAULT_SOURCE)
    if not isinstance(source, str):
        raise ValueError("source must be text")
    source = _clean(source)[:MAX_SOURCE] or DEFAULT_SOURCE
    paseo = request.get("paseo")
    if paseo is not None:
        if not isinstance(paseo, str) or not PASEO_ID.fullmatch(paseo):
            raise ValueError("paseo must be a Paseo agent ID")
        paseo = paseo.lower()
    channel = request.get("channel", False)
    if not isinstance(channel, bool):
        raise ValueError("channel must be true or false")
    return {
        "session": session,
        "source": source,
        "ticket": _ticket(request.get("ticket")),
        "label": _label(request.get("label")),
        "paseo": paseo,
        "channel": channel,
    }


def clean_update(request):
    """The ticket and label from an update line; anything else is ignored."""
    return {
        "ticket": _ticket(request.get("ticket")),
        "label": _label(request.get("label")),
    }


class SisterRegistry:
    """Listening sessions by token. One line per session: a reconnect replaces it."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.sisters = {}  # session -> {"info", "push", "handle", "last_spoke"}

    def register(self, info, push):
        """Hold a cleaned registration; return the handle that removes it."""
        session = info["session"]
        if session not in self.sisters and len(self.sisters) >= MAX_SISTERS:
            raise ValueError(f"at most {MAX_SISTERS} sisters can listen at once")
        handle = object()
        previous = self.sisters.get(session)
        self.sisters[session] = {
            "info": {key: info[key] for key in FIELDS},
            "push": push,
            "handle": handle,
            "last_spoke": previous["last_spoke"] if previous else None,
            "since": self.clock(),
        }
        return handle

    def _find(self, handle):
        for session, entry in self.sisters.items():
            if entry["handle"] is handle:
                return session, entry
        return None, None

    def unregister(self, handle):
        """Remove the line this handle registered, unless a newer line replaced it."""
        session, _ = self._find(handle)
        if session is not None:
            del self.sisters[session]

    def update(self, handle, fields):
        """Change a sister's ticket and label (her branch changed); nothing else."""
        _, entry = self._find(handle)
        if entry is not None:
            for key in UPDATABLE:
                if key in fields:
                    entry["info"][key] = fields[key]

    def spoke(self, session):
        """She just spoke or reported: the user's next unaddressed reply may be hers."""
        entry = self.sisters.get(session)
        if entry is not None:
            entry["last_spoke"] = self.clock()

    def _public(self, entry):
        return {**entry["info"], "last_spoke": entry["last_spoke"], "since": entry["since"]}

    def get(self, session):
        entry = self.sisters.get(session)
        return self._public(entry) if entry is not None else None

    def list(self):
        return [self._public(entry) for entry in self.sisters.values()]

    def last_spoke(self):
        """The sister who spoke most recently, or None if none has spoken."""
        spoken = [entry for entry in self.sisters.values() if entry["last_spoke"] is not None]
        if not spoken:
            return None
        return self._public(max(spoken, key=lambda entry: entry["last_spoke"]))

    def push(self, session, message):
        """Send one message down that sister's line; False if she is not listening."""
        entry = self.sisters.get(session)
        if entry is None:
            return False
        try:
            entry["push"](message)
        except (ConnectionError, OSError, RuntimeError):
            return False
        return True
