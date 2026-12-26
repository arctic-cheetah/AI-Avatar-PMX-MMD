"""#353 R1: the sister registry. Each mcp_server.py keeps one listening line to the bridge."""

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from controller import mcp_server
from controller.agent import MAX_LINE, AgentRouter, Stage, serve
from controller.bridge import load_catalog
from controller.sisters import (
    MAX_SISTERS,
    SisterRegistry,
    clean_registration,
    ticket_from_branch,
)
from controller.mcp_server import agent_cwd, listen_forever, registration, session_branch

TOKEN_A = "a" * 16
TOKEN_B = "b" * 16
PASEO_ID = "ae9348bb-ab04-47c4-99c4-5c4ccd3915ed"
MUSE_ID = "01a2b2fb-abed-7b60-a5d1-fa1648d9d35c"
GEMINI_ID = "5a55d0d2-8201-46cd-9328-2ecaed958812"


class TicketFromBranchTests(unittest.TestCase):
    def test_the_ticket_number_in_a_branch_name(self):
        for branch, ticket in (
            ("feat/352-wake-matcher", "352"),
            ("docs/353-delivery-spike", "353"),
            ("claude/327-certainty-signal-0352ef", "327"),
            ("fix/100-speech-owner", "100"),
            ("353-registry", "353"),
            ("issue_57_fix", "57"),
        ):
            self.assertEqual(ticket_from_branch(branch), ticket, branch)

    def test_a_project_key_is_kept_so_tickets_from_two_trackers_never_share_a_name(self):
        for branch, ticket in (
            ("alice/ops-1234-retry-banner", "OPS-1234"),
            ("claude/web-77-followup", "WEB-77"),
            ("OPS-1234", "OPS-1234"),
            ("sec-3608-audit-log", "SEC-3608"),
            # A commit type or a word in the middle of a branch is not a project key.
            ("feat-353-registry", "353"),
            ("issue-57", "57"),
            ("my-branch-353-x", "353"),
        ):
            self.assertEqual(ticket_from_branch(branch), ticket, branch)

    def test_no_ticket_without_a_clear_number(self):
        for branch in ("master", "main", "HEAD", "", None, "feat/v2-router", "release-2026.12",
                       "feat/0-nothing", "feat/1234567-too-long"):
            self.assertIsNone(ticket_from_branch(branch), branch)


class CleanRegistrationTests(unittest.TestCase):
    def good(self, **extra):
        return {"tool": "listen", "session": TOKEN_A, "source": "Claude Code",
                "ticket": "353", "label": "Yidhari-353", "paseo": PASEO_ID, "channel": False, **extra}

    def test_a_good_registration_is_kept(self):
        info = clean_registration(self.good())
        self.assertRegex(info.pop("sister"), r"^[0-9a-f]{16}$")  # #387
        self.assertEqual(info, {
            "session": TOKEN_A, "source": "Claude Code", "ticket": "353", "label": "Yidhari-353",
            "paseo": PASEO_ID, "channel": False, "muse": None, "copilot": None, "gemini": None,
        })

    def test_a_gemini_conversation_id_is_kept_in_lower_case(self):
        info = clean_registration(self.good(gemini=GEMINI_ID.upper()))
        self.assertEqual(info["gemini"], GEMINI_ID)

    def test_optional_fields_may_be_missing(self):
        info = clean_registration({"tool": "listen", "session": TOKEN_A})
        self.assertRegex(info.pop("sister"), r"^[0-9a-f]{16}$")  # #387: from the session alone
        self.assertEqual(info, {"session": TOKEN_A, "source": "Coding agent", "ticket": None,
                                "label": "Yidhari Coding agent · session aaaaaa",
                                "paseo": None, "channel": False, "muse": None, "copilot": None, "gemini": None})

    def test_a_project_ticket_is_accepted_in_capitals(self):
        self.assertEqual(clean_registration(self.good(ticket="web-77"))["ticket"], "WEB-77")

    def test_bad_fields_are_refused(self):
        for bad in (
            {"session": "nope"}, {"session": None}, {"ticket": "abc"}, {"ticket": "0"},
            {"ticket": "1234567"}, {"ticket": "A-1"}, {"ticket": "OPS-"}, {"paseo": "not-a-uuid"}, {"paseo": 7}, {"channel": "yes"},
            {"muse": "not-a-uuid"}, {"muse": 7},
            {"copilot": "not-a-uuid"}, {"copilot": 7},
            {"gemini": "not-a-uuid"}, {"gemini": 7},
            {"label": "x" * 81}, {"source": 3},
        ):
            with self.assertRaises(ValueError, msg=bad):
                clean_registration(self.good(**bad))

    def test_labels_are_cleaned_of_control_characters(self):
        info = clean_registration(self.good(label="Yidhari\u0000-353\n"))
        self.assertEqual(info["label"], "Yidhari-353")


class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        self.registry = SisterRegistry(clock=lambda: self.now)
        self.pushed = {TOKEN_A: [], TOKEN_B: []}

    def add(self, token, **info):
        base = {"session": token, "source": "Claude Code", "ticket": None, "label": None,
                "paseo": None, "channel": False}
        return self.registry.register({**base, **info}, self.pushed[token].append)

    def test_register_list_and_unregister(self):
        handle = self.add(TOKEN_A, ticket="353")
        self.assertEqual([s["session"] for s in self.registry.list()], [TOKEN_A])
        self.registry.unregister(handle)
        self.assertEqual(self.registry.list(), [])

    def test_a_reconnect_replaces_the_old_line_and_the_old_close_does_not_remove_it(self):
        old = self.add(TOKEN_A, ticket="352")
        self.add(TOKEN_A, ticket="353")
        self.registry.unregister(old)  # the old connection closing late
        self.assertEqual([s["ticket"] for s in self.registry.list()], ["353"])

    def test_updates_change_the_label_and_ticket_only(self):
        handle = self.add(TOKEN_A, ticket="352", paseo=PASEO_ID)
        self.registry.update(handle, {"ticket": "353", "label": "Yidhari-353", "paseo": None, "session": TOKEN_B})
        sister = self.registry.list()[0]
        self.assertEqual((sister["session"], sister["ticket"], sister["label"], sister["paseo"]),
                         (TOKEN_A, "353", "Yidhari-353", PASEO_ID))

    def test_spoken_marks_the_last_sister_who_spoke(self):
        self.add(TOKEN_A)
        self.add(TOKEN_B)
        self.now = 101.0
        self.registry.spoke(TOKEN_A)
        self.now = 102.0
        self.registry.spoke(TOKEN_B)
        self.registry.spoke("c" * 16)  # not registered: ignored
        self.assertEqual(self.registry.get(TOKEN_B)["last_spoke"], 102.0)
        self.assertEqual(self.registry.last_spoke()["session"], TOKEN_B)

    def test_push_reaches_only_that_sister(self):
        self.add(TOKEN_A)
        self.add(TOKEN_B)
        self.assertTrue(self.registry.push(TOKEN_B, {"text": "hi"}))
        self.assertFalse(self.registry.push("c" * 16, {"text": "lost"}))
        self.assertEqual(self.pushed, {TOKEN_A: [], TOKEN_B: [{"text": "hi"}]})

    def test_a_reconnect_closes_the_line_it_replaces(self):
        # Review #364: a superseded line left open would not count towards the cap.
        closed = []
        info = {"session": TOKEN_A, "source": "x", "ticket": None, "label": None,
                "paseo": None, "channel": False}
        self.registry.register(info, lambda m: None, lambda: closed.append("old"))
        self.registry.register(info, lambda m: None, lambda: closed.append("new"))
        self.assertEqual(closed, ["old"])

    def test_one_failing_watcher_does_not_stop_the_others(self):
        # Review #368: nor may it break registering or unregistering.
        heard = []

        def broken():
            raise RuntimeError("page gone")

        self.registry.watch(broken)
        self.registry.watch(lambda: heard.append(len(self.registry.list())))
        with self.assertLogs("controller.sisters", "ERROR"):
            handle = self.add(TOKEN_A)
            self.registry.unregister(handle)
        self.assertEqual(heard, [1, 0])

    def test_the_registry_is_capped(self):
        for i in range(MAX_SISTERS):
            self.registry.register({"session": f"{i:016x}", "source": "x", "ticket": None, "label": None,
                                    "paseo": None, "channel": False}, lambda m: None)
        with self.assertRaises(ValueError):
            self.add(TOKEN_A)


class RegistrationPayloadTests(unittest.TestCase):
    def test_built_from_the_branch_and_paseo_environment(self):
        payload = registration(TOKEN_A, "Claude Code", branch="feat/353-registry",
                               env={"PASEO_AGENT_ID": PASEO_ID})
        self.assertEqual(payload, {"tool": "listen", "session": TOKEN_A, "source": "Claude Code",
                                   "ticket": "353", "label": "Yidhari Claude Code · feat/353-registry · ae9348",
                                   "paseo": PASEO_ID, "channel": False, "muse": None, "copilot": None, "gemini": None,
                                   "claude": None, "codex": None})

    def test_no_ticket_names_her_by_provider_and_session(self):
        payload = registration(TOKEN_A, "Codex", branch="master", env={})
        self.assertEqual((payload["ticket"], payload["label"], payload["paseo"]),
                         (None, "Yidhari Codex · session aaaaaa", None))

    def test_a_long_branch_is_shortened_to_fit_the_label(self):
        branch = "alice/ops-1234-" + "very-long-description-" * 6
        payload = registration(TOKEN_A, "Claude Code", branch=branch, env={})
        self.assertLessEqual(len(payload["label"]), 80)
        self.assertTrue(payload["label"].startswith("Yidhari Claude Code · alice/ops-1234-"))
        self.assertTrue(payload["label"].endswith("… · aaaaaa"), payload["label"])
        self.assertEqual(clean_registration(payload)["label"], payload["label"])

    def test_two_sisters_on_one_branch_get_different_labels(self):
        one = registration(TOKEN_A, "Claude Code", branch="feat/353-registry", env={})
        two = registration(TOKEN_B, "Claude Code", branch="feat/353-registry", env={})
        self.assertEqual(one["label"], "Yidhari Claude Code · feat/353-registry · aaaaaa")
        self.assertEqual(two["label"], "Yidhari Claude Code · feat/353-registry · bbbbbb")
        paseo = registration(TOKEN_A, "Claude Code", branch="feat/353-registry",
                             env={"PASEO_AGENT_ID": PASEO_ID.upper()})
        self.assertTrue(paseo["label"].endswith(" · ae9348"), "the Paseo prefix, lower case")

    def test_a_sister_without_a_ticket_is_not_given_the_id_twice(self):
        payload = registration(TOKEN_A, "Codex", branch="master", env={"PASEO_AGENT_ID": PASEO_ID})
        self.assertEqual(payload["label"], "Yidhari Codex · session aaaaaa · ae9348")
        self.assertEqual(registration(TOKEN_A, "Codex", branch="master", env={})["label"],
                         "Yidhari Codex · session aaaaaa")

    def test_a_muse_session_id_is_registered_from_the_environment(self):
        # #363: Muse sets MUSE_SESSION_ID for her MCP server; it is the exact target.
        payload = registration(TOKEN_A, "Muse", branch="feat/363-muse-live",
                               env={"MUSE_SESSION_ID": MUSE_ID.upper()})
        self.assertEqual(payload["muse"], MUSE_ID)
        self.assertEqual(clean_registration(payload)["muse"], MUSE_ID)
        self.assertEqual(payload["label"], "Yidhari Muse · feat/363-muse-live · d9d35c")

    def test_a_ticketless_muse_sister_is_named_by_her_muse_suffix(self):
        payload = registration(TOKEN_A, "Muse", branch="master", env={"MUSE_SESSION_ID": MUSE_ID})
        self.assertEqual(payload["label"], "Yidhari Muse · muse d9d35c")

    def test_muse_wins_the_label_when_she_also_has_paseo(self):
        # deliver() tries muse before paseo, so the shown ID is the muse one.
        payload = registration(TOKEN_A, "Muse", branch="feat/363-x",
                               env={"MUSE_SESSION_ID": MUSE_ID, "PASEO_AGENT_ID": PASEO_ID})
        self.assertTrue(payload["label"].endswith(" · d9d35c"), payload["label"])

    def test_the_default_label_uses_the_muse_id_when_none_is_sent(self):
        info = clean_registration({"tool": "listen", "session": TOKEN_A, "source": "Muse",
                                     "muse": MUSE_ID})
        self.assertEqual(info["label"], "Yidhari Muse · muse d9d35c")

    def test_the_default_label_uses_the_gemini_id_when_none_is_sent(self):
        # #394 review: omitting label in listen keeps the stable gemini suffix.
        info = clean_registration({"tool": "listen", "session": TOKEN_A, "source": "Gemini",
                                   "gemini": GEMINI_ID})
        self.assertEqual(info["label"], "Yidhari Gemini · gemini 958812")

    def test_an_older_server_without_a_muse_field_still_registers(self):
        registry = SisterRegistry()
        info = {"session": TOKEN_A, "source": "Muse", "ticket": None, "label": "Yidhari Muse",
                "paseo": None, "channel": False}  # no "muse" key, as before #363
        registry.register(info, lambda m: None)
        self.assertIsNone(registry.list()[0]["muse"])

    def test_a_malformed_muse_id_is_left_out(self):
        payload = registration(TOKEN_A, "Muse", branch=None, env={"MUSE_SESSION_ID": "$(rm -rf ~)"})
        self.assertIsNone(payload["muse"])

    def test_a_malformed_paseo_id_is_left_out(self):
        payload = registration(TOKEN_A, "Codex", branch=None, env={"PASEO_AGENT_ID": "$(rm -rf ~)"})
        self.assertIsNone(payload["paseo"])

    def test_a_gemini_conversation_id_from_env_registers_and_stabilises_her_label(self):
        for var in ("GEMINI_CONVERSATION_ID", "ANTIGRAVITY_CONVERSATION_ID"):
            with self.subTest(var=var):
                payload = registration(TOKEN_A, "Gemini", branch="feat/363-gemini-channel",
                                       env={var: GEMINI_ID.upper()})
                self.assertEqual(payload["gemini"], GEMINI_ID)
                self.assertEqual(payload["label"], "Yidhari Gemini · feat/363-gemini-channel · 958812")
                no_ticket = registration(TOKEN_A, "Gemini", branch="master", env={var: GEMINI_ID})
                self.assertEqual(no_ticket["label"], "Yidhari Gemini · gemini 958812")
        bad = registration(TOKEN_A, "Gemini", branch="master",
                           env={"GEMINI_CONVERSATION_ID": "$(rm -rf ~)"})
        self.assertIsNone(bad["gemini"])
        both = registration(TOKEN_A, "Gemini", branch="feat/363-gemini-channel",
                            env={"PASEO_AGENT_ID": PASEO_ID, "GEMINI_CONVERSATION_ID": GEMINI_ID})
        self.assertTrue(both["label"].endswith(" · ae9348"))



CLAUDE_ID = "d22a19b3-0000-4000-8000-00000000abcd"
CODEX_THREAD = "019b1a2c-3d4e-7f60-8a9b-0c1d2e3f4a5b"


class StableSisterIdTests(unittest.TestCase):
    """#387: one ID per sister that outlives her branch, label and MCP restarts."""

    def listen(self, session=TOKEN_A, **fields):
        return clean_registration({"tool": "listen", "session": session, "source": "Claude Code", **fields})

    def test_the_id_is_sixteen_hex_digits_and_never_a_raw_host_id(self):
        sister = self.listen(paseo=PASEO_ID, claude=CLAUDE_ID)["sister"]
        self.assertRegex(sister, r"^[0-9a-f]{16}$")
        for raw in (PASEO_ID, CLAUDE_ID, TOKEN_A):
            self.assertNotIn(raw.replace("-", "")[:16], sister)

    def test_a_restart_with_the_same_host_id_keeps_her_id(self):
        # A restarted MCP server has a new session token but the same conversation.
        self.assertEqual(self.listen(TOKEN_A, claude=CLAUDE_ID)["sister"],
                         self.listen(TOKEN_B, claude=CLAUDE_ID.upper())["sister"])

    def test_a_new_branch_or_label_keeps_her_id(self):
        self.assertEqual(self.listen(claude=CLAUDE_ID, ticket="353", label="Yidhari · feat/353-x")["sister"],
                         self.listen(claude=CLAUDE_ID, ticket="387", label="Yidhari · feat/387-y")["sister"])

    def test_two_sisters_on_one_branch_get_different_ids(self):
        other = "e178f25f-0000-4000-8000-00000000abcd"
        self.assertNotEqual(self.listen(TOKEN_A, ticket="387", claude=CLAUDE_ID)["sister"],
                            self.listen(TOKEN_B, ticket="387", claude=other)["sister"])
        self.assertNotEqual(self.listen(TOKEN_A, ticket="387")["sister"],
                            self.listen(TOKEN_B, ticket="387")["sister"])

    def test_paseo_wins_then_the_hosts_conversation_then_the_session(self):
        paseo = self.listen(TOKEN_A, paseo=PASEO_ID, claude=CLAUDE_ID)["sister"]
        self.assertEqual(paseo, self.listen(TOKEN_B, paseo=PASEO_ID)["sister"])
        claude = self.listen(TOKEN_A, claude=CLAUDE_ID)["sister"]
        self.assertNotEqual(paseo, claude)
        for host in ({"muse": MUSE_ID}, {"gemini": GEMINI_ID}, {"copilot": MUSE_ID}, {"codex": CODEX_THREAD}):
            with self.subTest(host=host):
                self.assertEqual(self.listen(TOKEN_A, **host)["sister"], self.listen(TOKEN_B, **host)["sister"])
        self.assertNotEqual(self.listen(TOKEN_A)["sister"], self.listen(TOKEN_B)["sister"])

    def test_the_same_uuid_from_two_hosts_is_two_sisters(self):
        self.assertNotEqual(self.listen(muse=MUSE_ID)["sister"], self.listen(copilot=MUSE_ID)["sister"])

    def test_bad_host_ids_are_refused(self):
        for bad in ({"claude": "not-a-uuid"}, {"claude": 7}, {"codex": "$(rm -rf ~)"}, {"codex": 7}):
            with self.assertRaises(ValueError, msg=bad):
                self.listen(**bad)

    def test_the_registry_keeps_her_id_but_never_the_raw_host_ids(self):
        registry = SisterRegistry()
        registry.register(self.listen(claude=CLAUDE_ID), lambda m: None)
        listed = registry.list()[0]
        self.assertRegex(listed["sister"], r"^[0-9a-f]{16}$")
        self.assertNotIn("claude", listed)
        self.assertNotIn("codex", listed)

    def test_the_mcp_server_sends_its_claude_code_session_id(self):
        payload = registration(TOKEN_A, "Claude Code", branch="feat/387-x",
                               env={"CLAUDE_CODE_SESSION_ID": CLAUDE_ID.upper()})
        self.assertEqual(payload["claude"], CLAUDE_ID)
        self.assertIsNone(registration(TOKEN_A, "Claude Code", env={"CLAUDE_CODE_SESSION_ID": "$(x)"})["claude"])
        self.assertIsNone(registration(TOKEN_A, "Claude Code", env={})["claude"])

    def test_a_standalone_codex_listener_sends_its_thread(self):
        payload = registration(TOKEN_A, "Codex CLI", env={}, codex=CODEX_THREAD)
        self.assertEqual(payload["codex"], CODEX_THREAD)
        self.assertIsNone(registration(TOKEN_A, "Codex CLI", env={})["codex"])


def _git(cwd, *args):
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


@unittest.skipUnless(Path("/proc/self/cwd").exists(), "reads /proc (Linux only)")
class SessionBranchTests(unittest.TestCase):
    """27 Dec: hosts start MCP servers in the project root, so every sister in a
    worktree was labelled with the main checkout's branch."""

    def test_the_folder_of_a_running_process(self):
        with tempfile.TemporaryDirectory() as folder:
            child = subprocess.Popen(["sleep", "5"], cwd=folder)
            try:
                self.assertEqual(agent_cwd(child.pid), os.path.realpath(folder))
            finally:
                child.kill()
                child.wait()

    def test_a_gone_process_has_no_folder(self):
        child = subprocess.Popen(["true"])
        child.wait()
        self.assertIsNone(agent_cwd(child.pid))

    def test_by_default_the_folder_is_the_parents_not_the_servers_own(self):
        here = os.getcwd()
        with tempfile.TemporaryDirectory() as folder:
            done = subprocess.run(
                [sys.executable, "-c", "from controller.mcp_server import agent_cwd; print(agent_cwd())"],
                cwd=folder, capture_output=True, text=True, check=True,
                env={**os.environ, "PYTHONPATH": here},
            )
        self.assertEqual(done.stdout.strip(), os.path.realpath(here))

    def test_the_branch_comes_from_the_agents_worktree(self):
        with tempfile.TemporaryDirectory() as folder:
            _git(folder, "init", "-q", "-b", "feat/77-own-worktree")
            _git(folder, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                 "commit", "-q", "--allow-empty", "-m", "start")
            self.assertEqual(session_branch(lambda: folder), "feat/77-own-worktree")

    def test_an_unknown_agent_folder_falls_back_to_the_servers_own(self):
        own = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"],
                             capture_output=True, text=True, check=True).stdout.strip()
        self.assertEqual(session_branch(lambda: None), own)

    def test_an_agent_folder_without_a_branch_falls_back_to_the_servers_own(self):
        # Review #378: a deleted worktree, or a parent whose folder is not a repository.
        own = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"],
                             capture_output=True, text=True, check=True).stdout.strip()
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(session_branch(lambda: folder), own)
            self.assertEqual(session_branch(lambda: f"{folder}/gone (deleted)"), own)


class ListenSocketTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.path = Path(self.root.name) / "yidhari" / "agent.sock"
        self.router = AgentRouter(load_catalog())
        self.server = await serve(self.path, self.router)
        self.addAsyncCleanup(self._close)

    async def _close(self):
        self.server.close()
        await self.server.wait_closed()

    async def eventually(self, check, seconds=2.0):
        for _ in range(int(seconds / 0.02)):
            if check():
                return
            await asyncio.sleep(0.02)
        self.fail("condition not met in time")

    async def test_a_listening_sister_is_registered_until_her_line_closes(self):
        reader, writer = await asyncio.open_unix_connection(str(self.path))
        writer.write(json.dumps({"tool": "listen", "session": TOKEN_A, "source": "Claude Code",
                                 "ticket": "353"}).encode() + b"\n")
        await writer.drain()
        self.assertEqual(json.loads(await reader.readline()), {"result": "listening"})
        self.assertEqual([s["ticket"] for s in self.router.sisters.list()], ["353"])
        # The bridge can push to her down the same line.
        self.assertTrue(self.router.sisters.push(TOKEN_A, {"type": "message", "text": "hi"}))
        self.assertEqual(json.loads(await asyncio.wait_for(reader.readline(), 2)),
                         {"type": "message", "text": "hi"})
        # She can update her label on the line.
        writer.write(json.dumps({"tool": "update", "ticket": "354", "label": "Yidhari-354"}).encode() + b"\n")
        await writer.drain()
        await self.eventually(lambda: self.router.sisters.list()[0]["ticket"] == "354")
        writer.close()
        await self.eventually(lambda: self.router.sisters.list() == [])

    async def test_a_bad_registration_is_refused_and_closed(self):
        reader, writer = await asyncio.open_unix_connection(str(self.path))
        writer.write(json.dumps({"tool": "listen", "session": "nope"}).encode() + b"\n")
        await writer.drain()
        reply = json.loads(await reader.readline())
        self.assertTrue(reply["result"].startswith("error:"))
        self.assertEqual(await reader.read(), b"")
        self.assertEqual(self.router.sisters.list(), [])
        writer.close()

    async def listen(self, **extra):
        reader, writer = await asyncio.open_unix_connection(str(self.path))
        self.addCleanup(writer.close)
        writer.write(json.dumps({"tool": "listen", "session": TOKEN_A, **extra}).encode() + b"\n")
        await writer.drain()
        self.assertEqual(json.loads(await reader.readline()), {"result": "listening"})
        return reader, writer

    async def say(self):
        return await self.router.handle(
            {"tool": "say", "source": "Claude Code", "text": "Hi", "session": TOKEN_A})

    def attach(self, send):
        stage = Stage(send, worker=None, catalog=load_catalog())
        self.addAsyncCleanup(stage.close)
        self.router.attach(stage)

    async def test_saying_something_marks_her_as_the_last_to_speak(self):
        async def send(event):
            pass

        await self.listen()
        self.attach(send)
        self.assertTrue((await self.say()).startswith("queued"))
        self.assertIsNotNone(self.router.sisters.get(TOKEN_A)["last_spoke"])

    async def test_words_that_never_reached_the_page_do_not_mark_her(self):
        # Review #364: an unaddressed reply must not go to a sister nobody heard.
        async def send(event):
            raise ConnectionError("page closed")

        await self.listen()
        self.assertEqual(await self.say(), "no renderer")
        self.assertIsNone(self.router.sisters.get(TOKEN_A)["last_spoke"])
        self.attach(send)
        with self.assertLogs("controller.agent", "WARNING"):
            self.assertEqual(await self.say(), "no renderer")
        self.assertIsNone(self.router.sisters.get(TOKEN_A)["last_spoke"])

    async def test_a_reconnect_closes_the_old_socket(self):
        old, _ = await self.listen()
        await self.listen(ticket="353")
        self.assertEqual(await asyncio.wait_for(old.read(), 2), b"")
        self.assertEqual([s["ticket"] for s in self.router.sisters.list()], ["353"])

    async def test_a_line_that_is_closing_or_full_refuses_a_push(self):
        # Review #364: asyncio drops a write to a closing line without raising,
        # and buffers without a limit for a sister who has stopped reading.
        await self.listen()
        big = {"type": "message", "text": "x" * 60_000}
        results = [self.router.sisters.push(TOKEN_A, big) for _ in range(100)]
        self.assertTrue(results[0])
        self.assertFalse(results[-1])
        self.assertLess(results.count(True) * 60_000, 4 * MAX_LINE)

        reader, _ = await self.listen()
        self.server.close()  # closes the bridge's end; her entry is still there
        self.assertIsNotNone(self.router.sisters.get(TOKEN_A))
        self.assertFalse(self.router.sisters.push(TOKEN_A, {"type": "message", "text": "hi"}))

    async def test_the_mcp_server_listens_and_reconnects_after_a_bridge_restart(self):
        messages = []
        task = asyncio.create_task(listen_forever(
            self.path, lambda: registration(TOKEN_A, "Claude Code", branch="feat/353-x", env={}),
            messages.append, retry=0.05))
        self.addCleanup(task.cancel)
        await self.eventually(lambda: len(self.router.sisters.list()) == 1)
        self.router.sisters.push(TOKEN_A, {"type": "message", "text": "first"})
        await self.eventually(lambda: messages == [{"type": "message", "text": "first"}])
        # The bridge restarts: the old server goes away and a new one starts on the same path.
        await self._close()
        self.router = AgentRouter(load_catalog())
        self.server = await serve(self.path, self.router)
        await self.eventually(lambda: len(self.router.sisters.list()) == 1, seconds=3)

    async def test_a_branch_change_updates_her_ticket_on_the_open_line(self):
        branch = ["feat/352-wake-matcher"]
        task = asyncio.create_task(listen_forever(
            self.path, lambda: registration(TOKEN_A, "Claude Code", branch=branch[0], env={}),
            lambda message: None, retry=0.05, check_every=0.05))
        self.addCleanup(task.cancel)
        await self.eventually(lambda: [s["ticket"] for s in self.router.sisters.list()] == ["352"])
        branch[0] = "feat/353-registry"
        await self.eventually(lambda: [(s["ticket"], s["label"]) for s in self.router.sisters.list()]
                              == [("353", "Yidhari Claude Code · feat/353-registry · aaaaaa")])


class RefusedLineTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_bridge_that_refuses_the_line_is_retried_slowly(self):
        # An older bridge does not know "listen" and answers with an error.
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        path = Path(root.name) / "agent.sock"
        connections = []

        async def old_bridge(reader, writer):
            connections.append(await reader.readline())
            writer.write(b'{"result": "error: unknown tool listen"}\n')
            await writer.drain()
            writer.close()

        server = await asyncio.start_unix_server(old_bridge, str(path))
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        task = asyncio.create_task(listen_forever(
            path, lambda: registration(TOKEN_A, "Claude Code", branch=None, env={}),
            lambda message: None, retry=0.01, refused_retry=5))
        self.addCleanup(task.cancel)
        await asyncio.sleep(0.3)
        self.assertEqual(len(connections), 1)

    async def attempts(self, handler, **options):
        """How often listen_forever connects to this fake bridge within 0.4 s."""
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        path, connections = Path(root.name) / "agent.sock", []

        async def client(reader, writer):
            connections.append(await reader.readline())
            try:
                await handler(reader, writer)
            finally:
                writer.close()

        server = await asyncio.start_unix_server(client, str(path))
        self.addCleanup(server.close)
        heard = []
        task = asyncio.create_task(listen_forever(
            path, lambda: registration(TOKEN_A, "Claude Code", branch=None, env={}),
            heard.append, retry=0.01, refused_retry=5, **options))
        await asyncio.sleep(0.4)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return len(connections), heard

    async def test_a_bridge_that_closes_during_the_handshake_is_retried_soon(self):
        # Review #367: a restart is not a refusal, so no 60 s wait.
        async def restarting(reader, writer):
            pass

        connections, _ = await self.attempts(restarting)
        self.assertGreater(connections, 2)

    async def test_a_bridge_that_never_answers_the_handshake_is_retried(self):
        async def stalled(reader, writer):
            await reader.read()  # until she gives up

        with mock.patch.object(mcp_server, "HANDSHAKE_TIMEOUT", 0.05, create=True):
            connections, _ = await self.attempts(stalled)
        self.assertGreater(connections, 1)

    async def test_she_reads_a_line_as_long_as_the_bridge_may_send(self):
        text = "x" * 100_000  # over asyncio's 64 KiB default, under MAX_LINE

        async def chatty(reader, writer):
            writer.write(b'{"result": "listening"}\n')
            writer.write(json.dumps({"type": "message", "text": text}).encode() + b"\n")
            await writer.drain()
            await reader.read()

        _, heard = await self.attempts(chatty)
        self.assertEqual([len(message["text"]) for message in heard], [len(text)])


class ServeLifecycleTests(unittest.IsolatedAsyncioTestCase):
    """Review #366: when the listening line may push into the MCP session."""

    async def run_server(self, drive):
        import anyio
        from contextlib import asynccontextmanager
        from mcp.shared.message import SessionMessage
        from mcp.types import JSONRPCMessage

        to_server, server_in = anyio.create_memory_object_stream(10)
        server_out, from_server = anyio.create_memory_object_stream(10)

        @asynccontextmanager
        async def fake_stdio():
            yield server_in, server_out

        state = {"started": 0, "stopped": 0}

        async def fake_listen(path, who, on_message):
            state["started"] += 1
            state["on_message"] = on_message
            try:
                await asyncio.Event().wait()
            finally:
                await asyncio.sleep(0)  # cleaning up takes a turn of the loop
                state["stopped"] += 1

        async def send(**message):
            await to_server.send(SessionMessage(JSONRPCMessage.model_validate(
                {"jsonrpc": "2.0", **message})))
            await asyncio.sleep(0.05)

        server = mcp_server.build_server("/nonexistent", "Claude Code", channel=True)
        with mock.patch("mcp.server.stdio.stdio_server", fake_stdio), \
                mock.patch.object(mcp_server, "listen_forever", fake_listen):
            task = asyncio.create_task(
                mcp_server._run(server, "/nonexistent", TOKEN_A, "Claude Code", True))
            await asyncio.sleep(0.05)
            await drive(send, state)
            to_server.close()
            await asyncio.wait_for(task, 2)
        from_server.close()
        return state

    async def test_she_listens_only_once_the_session_is_initialised(self):
        async def drive(send, state):
            self.assertEqual(state["started"], 0)
            await send(id=1, method="initialize", params={
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": {"name": "test", "version": "1"}})
            self.assertEqual(state["started"], 0)
            await send(method="notifications/initialized")
            self.assertEqual(state["started"], 1)

        state = await self.run_server(drive)
        self.assertEqual(state["stopped"], 1)  # awaited before the server returns


class CopilotSessionLiveTests(unittest.TestCase):
    """#363: a session dir a live process holds cannot take `copilot --resume`."""

    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.session = Path(self.root.name) / "c33a719b-b3cb-4e56-96cc-b7bb0c53531e"

    def test_no_state_or_session_dir_means_not_live(self):
        from controller.sisters import copilot_session_live
        session_id = "c33a719b-b3cb-4e56-96cc-b7bb0c53531e"
        self.assertFalse(copilot_session_live(session_id, state_root=Path(self.root.name) / "none"))
        self.session.mkdir()
        self.assertFalse(copilot_session_live(session_id, state_root=Path(self.root.name)))

    def test_only_a_live_hold_counts(self):
        from controller.sisters import copilot_session_live
        session_id = "c33a719b-b3cb-4e56-96cc-b7bb0c53531e"
        self.session.mkdir()
        (self.session / "inuse.999999.hold").write_text("copilot-runtime")
        self.assertFalse(copilot_session_live(session_id, state_root=Path(self.root.name)))
        (self.session / f"inuse.{os.getpid()}.hold").write_text("copilot-runtime")
        self.assertTrue(copilot_session_live(session_id, state_root=Path(self.root.name)))

    def test_other_files_and_bad_ids_are_ignored(self):
        from controller.sisters import copilot_session_live
        self.session.mkdir()
        (self.session / "inuse.hold").write_text("copilot-runtime")  # no pid
        (self.session / f"inuse.{os.getpid()}.hold.bak").write_text("copilot-runtime")
        session_id = "c33a719b-b3cb-4e56-96cc-b7bb0c53531e"
        self.assertFalse(copilot_session_live(session_id, state_root=Path(self.root.name)))
        for bad in ("../..", "", "not-a-session"):
            self.assertFalse(copilot_session_live(bad, state_root=Path(self.root.name)), bad)


if __name__ == "__main__":
    unittest.main()
