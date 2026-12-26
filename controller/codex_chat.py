"""Opt in to avatar chat from one running Codex CLI thread (#363).

Run python -m controller.codex_chat from a command in that thread. The
avatar sees a channel listener. Only this process knows its Codex UUID.
"""

import argparse
import asyncio
import json
import os
import secrets
import stat
from pathlib import Path
from uuid import uuid4

from websockets.asyncio.client import unix_connect
from websockets.exceptions import WebSocketException

from controller.agent import call_bridge, default_socket_path
from controller.delivery import clean_message, framed
from controller.mcp_server import BRANCH_CHECK, MESSAGE_ID, _session_line, current_branch, registration
from controller.sisters import PASEO_ID, SHORT_ID, updated_notes

SOURCE = "Codex CLI"
TIMEOUT = 8.0


class CodexError(Exception):
    """A safe diagnostic. Never include prompt text or daemon replies."""


def local_thread(env):
    if env.get("PASEO_AGENT_ID"):
        raise CodexError("Use the existing Paseo route for this session.")
    thread = env.get("CODEX_THREAD_ID", "")
    if not PASEO_ID.fullmatch(thread):
        raise CodexError("Run this from inside the target Codex CLI thread.")
    return thread.lower()


def control_socket():
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    return home / "app-server-control" / "app-server-control.sock"


def private_socket(path):
    # Codex links its control socket into a private directory under /tmp.
    target = path.resolve(strict=True)
    for item, check in ((target.parent, stat.S_ISDIR), (target, stat.S_ISSOCK)):
        info = item.stat()
        if not check(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise CodexError("Expected an owner-only local socket and directory.")
    return str(target)


async def rpc(ws, method, params):
    ident = secrets.token_hex(8)
    await ws.send(json.dumps({"id": ident, "method": method, "params": params}))
    async for line in ws:
        reply = json.loads(line)
        if not isinstance(reply, dict) or "method" in reply or reply.get("id") != ident:
            continue  # notifications and server requests (including approvals) get no reply
        if "error" in reply or not isinstance(reply.get("result"), dict):
            raise CodexError(f"Codex refused {method}.")
        return reply["result"]
    raise CodexError("Codex closed the connection.")


async def require_loaded(ws, thread):
    cursor = None
    while True:
        page = await rpc(ws, "thread/loaded/list", {"cursor": cursor})
        if isinstance(page.get("data"), list) and thread in page["data"]:
            return
        cursor = page.get("nextCursor")
        if not isinstance(cursor, str) or not cursor:
            raise CodexError("This Codex thread is no longer loaded.")


async def codex_request(socket, thread, prompt=None):
    """Check readiness, or append one text turn. No resume, steering or retries."""
    try:
        async with asyncio.timeout(TIMEOUT):
            async with unix_connect(private_socket(socket), close_timeout=1) as ws:
                await rpc(ws, "initialize", {
                    "clientInfo": {"name": "yidhari", "version": "0.1.0"},
                    "capabilities": {"experimentalApi": True},
                })
                await ws.send(json.dumps({"method": "initialized", "params": {}}))
                await require_loaded(ws, thread)
                if prompt is None:
                    await rpc(ws, "thread/queue/list", {"threadId": thread, "limit": 1})
                    return
                ident = str(uuid4())
                result = await rpc(ws, "thread/queue/add", {
                    "threadId": thread,
                    "clientUserMessageId": ident,
                    "input": [{"type": "text", "text": prompt}],
                })
                queued = result.get("queuedSubmission")
                if not isinstance(queued, dict) or queued.get("clientUserMessageId") != ident:
                    raise CodexError("Codex did not confirm this message.")
    except (OSError, ValueError, WebSocketException, TimeoutError):
        raise CodexError("Could not confirm delivery on the local Codex socket.") from None


async def attach(bridge, socket, thread, branch=None):
    """Keep a single listener for the lifetime of this bridge and loaded thread."""
    await codex_request(socket, thread)
    session = secrets.token_hex(8)
    sent_notes = set()  # per listener, just like the Paseo registry entry

    def who():
        return registration(session, SOURCE, branch or current_branch(), env={}, channel=True,
                            thread_suffix=thread[-SHORT_ID:], codex=thread)

    async def receive(message):
        nonlocal sent_notes
        ident = message.get("id")
        if (message.get("type") != "message" or not isinstance(ident, str)
                or not MESSAGE_ID.fullmatch(ident)):
            return
        try:
            text, via = clean_message(message.get("text"), message.get("via"))
            approval = message.get("approval") is True
            key = (via, approval)
            short = message.get("note", "once") == "once" and key in sent_notes
            await codex_request(socket, thread, framed(text, via, approval, short=short))
            sent_notes = updated_notes(sent_notes, key)  # only after Codex confirms
        except (CodexError, ValueError):
            # The bridge already acknowledged the channel write. Report the
            # separate failure without echoing, retrying or rerouting the prompt.
            await call_bridge(bridge, {
                "tool": "report", "kind": "error", "source": SOURCE, "session": session,
                "text": "I couldn't confirm delivery to Codex CLI. Check the thread before retrying.",
                "spoken_text": "[worried][@tilt-left] I couldn't confirm delivery to Codex.",
            })
            raise CodexError("Could not confirm delivery. Check the thread before retrying.") from None

    line = asyncio.create_task(_session_line(bridge, who, receive, BRANCH_CHECK))
    try:
        while True:
            done, _ = await asyncio.wait({line}, timeout=BRANCH_CHECK)
            if done:
                if not line.result():
                    raise CodexError("The avatar bridge refused registration.")
                return
            await codex_request(socket, thread)
    finally:
        line.cancel()
        await asyncio.gather(line, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check this thread without listening.")
    args = parser.parse_args()
    try:
        thread = local_thread(os.environ)
        socket = control_socket()
        if args.check:
            asyncio.run(codex_request(socket, thread))
            print("This Codex thread is loaded and its queue is available.")
        else:
            asyncio.run(attach(private_socket(default_socket_path()), socket, thread))
    except CodexError as error:
        parser.exit(1, f"{error}\n")
    except (OSError, ValueError):
        parser.exit(1, "Could not connect to the local avatar or Codex socket.\n")


if __name__ == "__main__":
    main()
