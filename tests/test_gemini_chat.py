"""#363: opt-in avatar listener for a standalone Gemini / Antigravity CLI conversation."""

import asyncio
import tempfile
import unittest
from pathlib import Path

from controller.agent import AgentRouter, serve
from controller.bridge import load_catalog
from controller.delivery import sisters_frame
from controller.gemini_chat import GeminiChatError, attach, local_conversation

GEMINI_ID = "5a55d0d2-8201-46cd-9328-2ecaed958812"
PASEO_ID = "ae9348bb-ab04-47c4-99c4-5c4ccd3915ed"


class LocalConversationTests(unittest.TestCase):
    def test_reads_gemini_or_antigravity_conversation_id(self):
        self.assertEqual(
            local_conversation({"ANTIGRAVITY_CONVERSATION_ID": GEMINI_ID.upper()}),
            GEMINI_ID,
        )
        self.assertEqual(
            local_conversation({"GEMINI_CONVERSATION_ID": GEMINI_ID.upper()}),
            GEMINI_ID,
        )
        other = "11111111-2222-4333-8444-555555555555"
        self.assertEqual(
            local_conversation({"GEMINI_CONVERSATION_ID": other, "ANTIGRAVITY_CONVERSATION_ID": GEMINI_ID}),
            other,
        )

    def test_explicit_argument_overrides_environment(self):
        self.assertEqual(local_conversation({}, conversation=GEMINI_ID.upper()), GEMINI_ID)

    def test_refuses_when_running_under_paseo(self):
        with self.assertRaises(GeminiChatError) as caught:
            local_conversation({"PASEO_AGENT_ID": PASEO_ID, "ANTIGRAVITY_CONVERSATION_ID": GEMINI_ID})
        self.assertIn("Paseo", str(caught.exception))

    def test_refuses_missing_or_malformed_id(self):
        for env, arg in (({}, None), ({"ANTIGRAVITY_CONVERSATION_ID": "nope"}, None), ({}, "bad")):
            with self.assertRaises(GeminiChatError, msg=(env, arg)):
                local_conversation(env, conversation=arg)

    def test_explicit_empty_conversation_does_not_fall_back_to_env(self):
        # #394 review: --conversation "" must fail validation, not silently use env.
        with self.assertRaises(GeminiChatError):
            local_conversation({"ANTIGRAVITY_CONVERSATION_ID": GEMINI_ID}, conversation="")

    def test_main_check_prints_ready_message_without_listening(self):
        import io
        from unittest import mock
        from controller import gemini_chat

        buf = io.StringIO()
        with mock.patch("sys.argv", ["gemini_chat", "--check", "--conversation", GEMINI_ID]), \
                mock.patch.dict("os.environ", {}, clear=True), \
                mock.patch("shutil.which", return_value="/usr/bin/agy"), \
                mock.patch("sys.stdout", buf):
            gemini_chat.main()
        out = buf.getvalue()
        self.assertIn(GEMINI_ID, out)
        self.assertIn("/usr/bin/agy", out)


class AttachTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.socket = Path(self.root.name) / "yidhari" / "agent.sock"
        self.router = AgentRouter(load_catalog())
        self.server = await serve(self.socket, self.router)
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

    async def test_registers_the_gemini_sister_until_cancelled(self):
        task = asyncio.create_task(
            attach(self.socket, GEMINI_ID, branch="feat/363-gemini-channel", check_every=0.05)
        )
        self.addCleanup(task.cancel)
        await self.eventually(lambda: len(self.router.sisters.list()) == 1)
        sister = self.router.sisters.list()[0]
        self.assertEqual(sister["source"], "Gemini")
        self.assertEqual(sister["gemini"], GEMINI_ID)
        self.assertEqual(sister["ticket"], "363")
        self.assertEqual(sister["label"], "Yidhari Gemini · feat/363-gemini-channel · 958812")
        self.assertEqual(sisters_frame(self.router.sisters, chat=False)["sisters"][0]["adapter"], "gemini")

        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        await self.eventually(lambda: self.router.sisters.list() == [])


if __name__ == "__main__":
    unittest.main()
