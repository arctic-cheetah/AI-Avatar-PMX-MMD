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

import asyncio
import hashlib
import logging
import os
import re
import time
import unicodedata
from pathlib import Path

from controller.utterances import SESSION_ID

LOG = logging.getLogger(__name__)
MAX_SISTERS = 16  # listening lines held at once; a seventeenth is refused
MAX_LABEL = 80  # characters in a sister's label, such as Yidhari-353
MAX_SOURCE = 40  # characters of agent name, as on chat bubbles
DEFAULT_SOURCE = "Coding agent"
# A ticket is a number, with a tracker's project key when it has one: 353, OPS-1234.
# The key keeps tickets from two trackers apart (OPS-1234 is not WEB-1234).
TICKET = re.compile(r"(?:[A-Za-z]{2,10}-)?[1-9]\d{0,5}")
# A ticket in a branch name stands alone between separators: feat/353-x,
# issue_57_fix, alice/ops-1234-x. A project key starts the branch or follows a
# slash, so a word in the middle (my-branch-353) is not a key.
BRANCH_TICKET = re.compile(
    r"(?:^|/)(?P<key>[A-Za-z]{2,10})-(?P<keyed>[1-9]\d{0,5})(?=$|[/_-])"
    r"|(?:^|[/_-])(?P<number>[1-9]\d{0,5})(?=$|[/_-])"
)
NOT_KEYS = {  # commit types and words that come before a plain ticket number
    "feat", "fix", "docs", "doc", "test", "tests", "chore", "refactor", "perf", "build",
    "ci", "style", "revert", "release", "hotfix", "bugfix", "bug", "issue", "wip",
}
PASEO_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
MUSE_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
# A Copilot resumeId is a UUID too (#363); COPILOT_SESSION_ID opts in.
COPILOT_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
# Antigravity / Gemini conversation IDs are UUIDs too (#363).
GEMINI_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
# Claude Code gives its MCP servers CLAUDE_CODE_SESSION_ID; a standalone Codex
# listener knows its CODEX_THREAD_ID (#387). Both are UUIDs.
CLAUDE_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
CODEX_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
# "sister" is her stable ID (#387). The raw claude and codex IDs only derive it
# and are never kept, so a resume ID never reaches the page or a saved chat.
FIELDS = ("session", "source", "ticket", "label", "paseo", "channel", "muse", "copilot", "gemini", "sister")
# Which ID names her, best first: the one that outlives the most restarts.
SISTER_ID_ORDER = ("paseo", "muse", "copilot", "gemini", "claude", "codex", "session")
SISTER_ID_LENGTH = 16  # hex digits of the hash: a key for the page, not a secret

# A running copilot-runtime claims its session with inuse.<pid>.hold in the
# session's dir; while the holder lives, the CLI refuses to resume it (#363).
COPILOT_SESSION_STATE = Path.home() / ".copilot" / "session-state"
INUSE_HOLD = re.compile(r"inuse\.(\d+)\.hold$")


def pid_alive(pid):
    """True while that process exists; a dead hold does not claim a session."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # owned by someone else: it exists
    except OSError:
        return False
    return True


def copilot_session_live(session_id, state_root=None, alive=pid_alive):
    """#363: is a copilot-runtime holding this session open right now?

    True means `copilot --resume` would fail with SessionInUseError: delivery
    answers "live" instead of starting a headless turn that cannot run."""
    if not isinstance(session_id, str) or not COPILOT_ID.fullmatch(session_id):
        return False
    root = Path(state_root) if state_root is not None else COPILOT_SESSION_STATE
    try:
        holds = list((root / session_id.lower()).iterdir())
    except OSError:
        return False
    for hold in holds:
        match = INUSE_HOLD.match(hold.name)
        if match and alive(int(match.group(1))):
            return True
    return False
UPDATABLE = ("ticket", "label")


def ticket_from_branch(branch):
    """The ticket number in a git branch name, or None when there is no clear one."""
    if not isinstance(branch, str):
        return None
    for match in BRANCH_TICKET.finditer(branch):
        if match["number"]:
            return match["number"]
        if match["key"].lower() not in NOT_KEYS:
            return f"{match['key'].upper()}-{match['keyed']}"
        return match["keyed"]
    return None


SHORT_ID = 6  # display only, never a routing key


def sister_label(source, session, branch=None, paseo=None, muse=None, gemini=None, *, thread_suffix=None):
    """How a sister is shown: provider plus branch, then a short ID so two
    sisters on one branch never look alike, keeping the ID when the label is
    clipped, for example "Yidhari Claude Code · feat/353-registry · ae9348".
    The ID is the end of her Muse session ID (#363) if she has one, else her
    Paseo agent ID's prefix, else the end of her Gemini conversation ID (#363),
    else a standalone Codex thread suffix, else her session's. Without a
    ticket, Muse, Gemini and standalone Codex sisters are shown by their
    stable suffixes; anyone else is shown by a short session, plus her Paseo
    prefix if she has one."""
    paseo_id = paseo.lower()[:SHORT_ID] if paseo else None
    muse_id = muse.lower()[-SHORT_ID:] if muse else None
    gemini_id = gemini.lower()[-SHORT_ID:] if gemini else None
    if ticket_from_branch(branch):
        head, short = (f"Yidhari {source} · {branch}",
                       muse_id or paseo_id or gemini_id or thread_suffix or session[:SHORT_ID])
    elif muse_id:
        head, short = f"Yidhari {source} · muse {muse_id}", None
    elif gemini_id and not paseo_id:
        head, short = f"Yidhari {source} · gemini {gemini_id}", None
    elif thread_suffix and not paseo_id:
        head, short = f"Yidhari {source} · thread {thread_suffix}", None
    else:
        head, short = f"Yidhari {source} · session {session[:SHORT_ID]}", paseo_id
    tail = f" · {short}" if short else ""
    if len(head) + len(tail) > MAX_LABEL:
        head = head[: MAX_LABEL - len(tail) - 1] + "…"  # the ID at the end is always kept
    return head + tail


def sister_id(ids):
    """#387: her stable ID, an opaque hash of the best host ID she has.

    Paseo first, then the host's own conversation (Muse, Copilot, Gemini,
    Claude Code, Codex), else the session token, which is new each time her
    MCP server starts. The kind is hashed in, so one UUID from two hosts names
    two sisters. Hashing keeps resume IDs out of the page and saved chats."""
    for kind in SISTER_ID_ORDER:
        value = ids.get(kind)
        if value:
            digest = hashlib.sha256(f"yidhari-sister:{kind}:{value}".encode()).hexdigest()
            return digest[:SISTER_ID_LENGTH]
    raise ValueError("a sister needs at least a session")


def _host_id(request, name, pattern, what):
    value = request.get(name)
    if value is None:
        return None
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"{name} must be a {what}")
    return value.lower()


def clean(text):
    """Drop control and format characters, then collapse whitespace. Line breaks
    and tabs are control characters too, but they separate words."""
    kept = "".join(char for char in text
                   if char.isspace() or not unicodedata.category(char).startswith("C"))
    return " ".join(kept.split())


def _ticket(value):
    if value is None:
        return None
    if not isinstance(value, str) or not TICKET.fullmatch(value):
        raise ValueError("ticket must be a number from 1 to 999999, with an optional project key")
    return value.upper()


def _label(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("label must be text")
    label = clean(value)
    if len(label) > MAX_LABEL:
        raise ValueError(f"label must be at most {MAX_LABEL} characters")
    return label or None


def clean_registration(request):
    """Check a listen request; return its ten fields or raise ValueError."""
    session = request.get("session")
    if not isinstance(session, str) or not SESSION_ID.fullmatch(session):
        raise ValueError("session must be 16 to 32 lowercase hex digits")
    source = request.get("source", DEFAULT_SOURCE)
    if not isinstance(source, str):
        raise ValueError("source must be text")
    source = clean(source)[:MAX_SOURCE] or DEFAULT_SOURCE
    paseo = request.get("paseo")
    if paseo is not None:
        if not isinstance(paseo, str) or not PASEO_ID.fullmatch(paseo):
            raise ValueError("paseo must be a Paseo agent ID")
        paseo = paseo.lower()
    channel = request.get("channel", False)
    if not isinstance(channel, bool):
        raise ValueError("channel must be true or false")
    muse = request.get("muse")
    if muse is not None:
        if not isinstance(muse, str) or not MUSE_ID.fullmatch(muse):
            raise ValueError("muse must be a Muse session ID")
        muse = muse.lower()
    copilot = request.get("copilot")
    if copilot is not None:
        if not isinstance(copilot, str) or not COPILOT_ID.fullmatch(copilot):
            raise ValueError("copilot must be a Copilot session ID")
        copilot = copilot.lower()
    gemini = request.get("gemini")
    if gemini is not None:
        if not isinstance(gemini, str) or not GEMINI_ID.fullmatch(gemini):
            raise ValueError("gemini must be a Gemini conversation ID")
        gemini = gemini.lower()
    claude = _host_id(request, "claude", CLAUDE_ID, "Claude Code session ID")
    codex = _host_id(request, "codex", CODEX_ID, "Codex thread ID")
    sister = sister_id({"paseo": paseo, "muse": muse, "copilot": copilot, "gemini": gemini,
                        "claude": claude, "codex": codex, "session": session})
    return {
        "session": session,
        "source": source,
        "ticket": _ticket(request.get("ticket")),
        "label": _label(request.get("label")) or sister_label(source, session, paseo=paseo, muse=muse, gemini=gemini),
        "paseo": paseo,
        "channel": channel,
        "muse": muse,
        "copilot": copilot,
        "gemini": gemini,
        "sister": sister,
    }


def clean_update(request):
    """The ticket and label from an update line; anything else is ignored.
    An empty label keeps the one she has, so she is never left unnamed."""
    fields = {"ticket": _ticket(request.get("ticket"))}
    label = _label(request.get("label"))
    if label:
        fields["label"] = label
    return fields


def updated_notes(notes, key):
    """Keep acknowledged input sources only for the current approval setting."""
    return {had for had in notes if had[1] == key[1]} | {key}


class SisterRegistry:
    """Listening sessions by token. One line per session: a reconnect replaces it."""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.sisters = {}  # session -> {"info", "push", "handle", "last_spoke"}
        self.watchers = []  # called with no arguments when the list changes (#353 R4)

    def watch(self, callback):
        """Call back whenever a sister joins, leaves or changes; returns the stop function."""
        self.watchers.append(callback)
        return lambda: self.watchers.remove(callback) if callback in self.watchers else None

    def _changed(self):
        for callback in list(self.watchers):
            try:
                callback()
            except Exception:  # one page's trouble is not another's, nor the registry's
                LOG.exception("A sister list watcher failed")

    def register(self, info, push, close=None):
        """Hold a cleaned registration; return the handle that removes it.
        close() ends this line when a newer line for the same session replaces it."""
        session = info["session"]
        if session not in self.sisters and len(self.sisters) >= MAX_SISTERS:
            raise ValueError(f"at most {MAX_SISTERS} sisters can listen at once")
        handle = object()
        previous = self.sisters.get(session)
        self.sisters[session] = {
            "info": {key: info.get(key) for key in FIELDS},  # older servers omit newer adapter keys
            "push": push,
            "close": close,
            "handle": handle,
            "last_spoke": previous["last_spoke"] if previous else None,
            "since": self.clock(),
            # One message at a time, in order, kept across a reconnect (delivery.py).
            "lock": previous["lock"] if previous else asyncio.Lock(),
            "notes": set(),  # #372: the full notes she has had, by (via, approval), for one approval
        }
        if previous and previous["close"] is not None:
            previous["close"]()  # else it would stay open without counting towards the cap
        self._changed()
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
            self._changed()

    def update(self, handle, fields):
        """Change a sister's ticket and label (her branch changed); nothing else."""
        _, entry = self._find(handle)
        if entry is not None:
            for key in UPDATABLE:
                if key in fields:
                    entry["info"][key] = fields[key]
            self._changed()

    def lock(self, session):
        """Held while a message is on its way to a listening sister, so the next waits."""
        return self.sisters[session]["lock"]

    def has_note(self, session, key):
        """#372: has she had the full note for this (via, approval) yet?"""
        entry = self.sisters.get(session)
        return entry is not None and key in entry["notes"]

    def add_note(self, session, key):
        """Remember it. Notes for the other approval setting are forgotten, so the
        full note comes again each time the user changes the setting."""
        entry = self.sisters.get(session)
        if entry is not None:
            entry["notes"] = updated_notes(entry["notes"], key)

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


def _fits(address, ticket):
    """57 fits 57 and OPS-57; OPS-57 fits only OPS-57."""
    if ticket is None:
        return False
    if address == ticket:
        return True
    return address.isdigit() and ticket.rpartition("-")[2] == address


def _one(entry):
    return {"route": "sister", "session": entry["session"], "label": entry["label"]}


def _choose(entries):
    return {"route": "choose", "sisters": [
        {"session": entry["session"], "label": entry["label"], "ticket": entry["ticket"]}
        for entry in entries
    ]}


def resolve(address, sisters, pinned=None, asking=False):
    """#353 R2: pick exactly one sister for a message, or say why not.

    address is the ticket the user named ("57", "OPS-57") or None; sisters is
    SisterRegistry.list(); pinned is the session the page pinned; asking says
    whether an ask is open. Returns {"route": "ask"}, {"route": "sister", ...},
    {"route": "choose", "sisters": [...]} or {"route": "none", "reason": ...}.
    A message is never sent to a sister other than the one these rules pick.
    """
    if address:
        wanted = address.upper()
        matches = [entry for entry in sisters if _fits(wanted, entry["ticket"])]
        if len(matches) == 1:
            return _one(matches[0])
        if matches:
            return _choose(matches)
        return {"route": "none", "reason": "no-match"}
    if asking:
        return {"route": "ask"}
    if pinned is not None:
        for entry in sisters:
            if entry["session"] == pinned:
                return _one(entry)
        return {"route": "none", "reason": "gone"}
    spoken = [entry for entry in sisters if entry["last_spoke"] is not None]
    if spoken:
        latest = max(entry["last_spoke"] for entry in spoken)
        spoken = [entry for entry in spoken if entry["last_spoke"] == latest]
        return _one(spoken[0]) if len(spoken) == 1 else _choose(spoken)
    if len(sisters) == 1:
        return _one(sisters[0])
    if sisters:
        return _choose(sisters)
    return {"route": "none", "reason": "no-sisters"}
