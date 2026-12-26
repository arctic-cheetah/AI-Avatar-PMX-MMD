"""Opt in to avatar routing for one standalone Gemini / Antigravity CLI conversation (#363).

Run `python -m controller.gemini_chat` from inside that conversation (where
`ANTIGRAVITY_CONVERSATION_ID` is already set) or pass `--conversation <uuid>`.
It keeps a listening line open on the avatar bridge so the bridge's `gemini`
adapter delivers voice and typed messages with Paseo's #372 approval flow
(full note once, then a short tag).

Because standalone `agy` does not pass `ANTIGRAVITY_CONVERSATION_ID` to its
MCP server, Gemini's speech MCP server retains its own speech-only registration.
Pin this listener entry (`Yidhari Gemini · <branch> · <suffix>`) in **To** for
voice and typed follow-ups so Auto does not switch to the speech-only entry
after a reply (same pattern as `controller.codex_chat`).
"""

from __future__ import annotations

import argparse
import asyncio
import os
import secrets
import shutil
from pathlib import Path

from controller.agent import default_socket_path
from controller.mcp_server import BRANCH_CHECK, current_branch, listen_forever, registration
from controller.sisters import GEMINI_ID

SOURCE = "Gemini"


class GeminiChatError(Exception):
    """A safe diagnostic for attaching a Gemini conversation."""


def local_conversation(env, conversation=None):
    """Return the validated target Gemini conversation UUID, never guessing."""
    if env.get("PASEO_AGENT_ID"):
        raise GeminiChatError("Use the existing Paseo route for this session.")
    raw = (
        conversation
        if conversation is not None
        else env.get("GEMINI_CONVERSATION_ID") or env.get("ANTIGRAVITY_CONVERSATION_ID") or ""
    )
    if not isinstance(raw, str) or not GEMINI_ID.fullmatch(raw):
        raise GeminiChatError(
            "Run this from inside the target Gemini conversation or pass --conversation <uuid>."
        )
    return raw.lower()


async def attach(socket_path, conversation_id, source=SOURCE, branch=None, check_every=BRANCH_CHECK):
    """Register one Gemini conversation on the bridge until stopped."""
    session = secrets.token_hex(8)
    env = {"GEMINI_CONVERSATION_ID": conversation_id}

    def who():
        return registration(session, source, branch or current_branch(), env=env, channel=False)

    await listen_forever(socket_path, who, lambda _message: None, check_every=check_every)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--conversation", default=None, help="Target Antigravity conversation UUID.")
    parser.add_argument("--name", default=SOURCE, help="Label provider name (default: Gemini).")
    parser.add_argument("--socket", type=Path, default=None, help="Bridge agent socket override.")
    parser.add_argument("--check", action="store_true", help="Check conversation ID and agy binary without listening.")
    args = parser.parse_args()
    try:
        conversation_id = local_conversation(os.environ, conversation=args.conversation)
        agy = shutil.which("agy")
        if not agy:
            raise GeminiChatError("agy is not installed.")
        socket_path = args.socket or default_socket_path()
        if args.check:
            print(f"Ready to route Gemini conversation {conversation_id} via {agy} (socket: {socket_path}).")
            return
        asyncio.run(attach(socket_path, conversation_id, source=args.name))
    except GeminiChatError as error:
        parser.exit(1, f"{error}\n")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
