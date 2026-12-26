"""#353 R3: deliver a routed message to one sister, by channel or by Paseo."""

import json
import os
import tempfile
import unittest
from pathlib import Path

from controller.delivery import MAX_MESSAGE, PaseoError, clean_message, deliver, framed, run_paseo
from controller.mcp_server import (
    CHANNEL_INSTRUCTIONS,
    channel_enabled,
    channel_notification,
    push_channel,
    registration,
)
from controller.sisters import SisterRegistry

A, B = "a" * 16, "b" * 16
PASEO_ID = "ae9348bb-ab04-47c4-99c4-5c4ccd3915ed"


def info(session, paseo=None, channel=False):
    return {"session": session, "source": "Claude Code", "ticket": "353",
            "label": "Yidhari Claude Code · feat/353-x", "paseo": paseo, "channel": channel}


class CleanMessageTests(unittest.TestCase):
    def test_text_is_cleaned_and_via_is_checked(self):
        self.assertEqual(clean_message("  Hi\u0000 there\n ", "voice"), ("Hi there", "voice"))
        self.assertEqual(clean_message("Hi", "typed"), ("Hi", "typed"))

    def test_bad_messages_are_refused(self):
        for text, via in (("", "voice"), ("   ", "voice"), (None, "voice"), (7, "typed"),
                          ("x" * (MAX_MESSAGE + 1), "voice"), ("Hi", "email"), ("Hi", None)):
            with self.assertRaises(ValueError, msg=(text, via)):
                clean_message(text, via)

    def test_the_paseo_prompt_explains_where_it_came_from(self):
        prompt = framed("push the fix", "voice")
        first, _, rest = prompt.partition("\n\n")
        self.assertTrue(first.startswith("[") and first.endswith("]"))
        for words in ("Yidhari", "voice", "misheard", "not an approval", "confirm", "say"):
            self.assertIn(words, first)
        self.assertEqual(rest, "push the fix")
        self.assertIn("typed", framed("hi", "typed").partition("\n\n")[0])


class DeliverTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.registry = SisterRegistry(clock=lambda: 1.0)
        self.lines = {A: [], B: []}
        self.sent = []

    async def send_paseo(self, agent_id, prompt):
        self.sent.append((agent_id, prompt))

    def add(self, session, **kwargs):
        self.registry.register(info(session, **kwargs), self.lines[session].append)

    async def test_a_channel_sister_gets_it_down_her_line(self):
        self.add(A, channel=True, paseo=PASEO_ID)
        self.add(B, channel=True)
        result = await deliver(self.registry, A, "hello", "voice", send_paseo=self.send_paseo)
        self.assertEqual((result["result"], result["adapter"]), ("sent", "channel"))
        self.assertEqual(self.lines[A], [{"type": "message", "id": result["id"],
                                          "text": "hello", "via": "voice", "approval": False}])
        self.assertTrue(result["id"].startswith("m-"))
        self.assertEqual((self.lines[B], self.sent), ([], []))

    async def test_a_paseo_sister_gets_a_queued_prompt(self):
        self.add(A, paseo=PASEO_ID)
        result = await deliver(self.registry, A, "hello", "typed", send_paseo=self.send_paseo)
        self.assertEqual((result["result"], result["adapter"]), ("queued", "paseo"))
        self.assertEqual(self.sent, [(PASEO_ID, framed("hello", "typed"))])
        self.assertEqual(self.lines[A], [])

    async def test_a_paseo_failure_is_reported_not_rerouted(self):
        self.add(A, paseo=PASEO_ID)
        self.add(B, channel=True)

        async def failing(agent_id, prompt):
            raise PaseoError("agent not found")

        result = await deliver(self.registry, A, "hello", "voice", send_paseo=failing)
        self.assertEqual(result["result"], "error")
        self.assertIn("agent not found", result["message"])
        self.assertEqual(self.lines[B], [])

    async def test_a_sister_with_no_adapter(self):
        self.add(A)
        result = await deliver(self.registry, A, "hello", "voice", send_paseo=self.send_paseo)
        self.assertEqual(result["result"], "no-adapter")
        self.assertEqual((self.lines[A], self.sent), ([], []))

    async def test_a_sister_who_has_gone(self):
        result = await deliver(self.registry, A, "hello", "voice", send_paseo=self.send_paseo)
        self.assertEqual(result["result"], "gone")

    async def test_a_bad_message_is_refused_before_any_adapter(self):
        self.add(A, channel=True)
        result = await deliver(self.registry, A, "", "voice", send_paseo=self.send_paseo)
        self.assertEqual(result["result"], "error")
        self.assertEqual(self.lines[A], [])


FAKE_PASEO = """#!/bin/sh
out="$(dirname "$0")/record.json"
python3 -I - "$out" "$@" <<'PY'
import json, os, stat, sys
out, args = sys.argv[1], sys.argv[2:]
path = args[args.index("--prompt-file") + 1]
json.dump({"args": args, "prompt": open(path).read(),
           "mode": oct(stat.S_IMODE(os.stat(path).st_mode)), "path": path,
           "agent_env": os.environ.get("PASEO_AGENT_ID")}, open(out, "w"))
PY
[ -n "$FAIL" ] && { echo "agent not found" >&2; exit 3; }
exit 0
"""


class RunPaseoTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.paseo = Path(self.root.name) / "paseo"
        self.paseo.write_text(FAKE_PASEO)
        self.paseo.chmod(0o700)
        self.record = Path(self.root.name) / "record.json"

    async def test_the_prompt_goes_in_a_private_file_not_on_the_command_line(self):
        env = {**os.environ, "PASEO_AGENT_ID": "ffffffff-ffff-ffff-ffff-ffffffffffff"}
        await run_paseo(PASEO_ID, "-rf secret words", paseo=str(self.paseo), env=env)
        record = json.loads(self.record.read_text())
        self.assertEqual(record["args"][:4], ["send", "--behavior", "queue", "--no-wait"])
        self.assertEqual(record["args"][-1], PASEO_ID)
        self.assertNotIn("-rf secret words", " ".join(record["args"]))
        self.assertEqual(record["prompt"], "-rf secret words")
        self.assertEqual(record["mode"], "0o600")
        self.assertIsNone(record["agent_env"])
        self.assertFalse(Path(record["path"]).exists())

    async def test_a_failure_raises_with_paseos_message(self):
        env = {**os.environ, "FAIL": "1"}
        with self.assertRaises(PaseoError) as caught:
            await run_paseo(PASEO_ID, "hi", paseo=str(self.paseo), env=env)
        self.assertIn("agent not found", str(caught.exception))
        self.assertFalse(Path(json.loads(self.record.read_text())["path"]).exists())

    async def test_a_missing_paseo_raises(self):
        with self.assertRaises(PaseoError):
            await run_paseo(PASEO_ID, "hi", paseo=str(Path(self.root.name) / "nope"))

    async def test_a_hung_paseo_times_out(self):
        self.paseo.write_text("#!/bin/sh\nexec sleep 5\n")
        with self.assertRaises(PaseoError) as caught:
            await run_paseo(PASEO_ID, "hi", paseo=str(self.paseo), timeout=0.2)
        self.assertIn("time", str(caught.exception))


class ChannelDetectionTests(unittest.TestCase):
    FLAG = "--dangerously-load-development-channels"

    def test_the_environment_decides_first(self):
        self.assertTrue(channel_enabled({"YIDHARI_CHANNEL": "1"}, []))
        self.assertFalse(channel_enabled({"YIDHARI_CHANNEL": "0"},
                                         [["claude", self.FLAG, "server:yidhari"]]))

    def test_a_parent_claude_started_with_the_flag(self):
        for argv in (["claude", self.FLAG, "server:yidhari"],
                     ["/home/u/.local/bin/claude", f"{self.FLAG}=server:yidhari"],
                     ["claude", self.FLAG, "server:other,server:yidhari", "--model", "x"],
                     ["claude", "--channels", "server:yidhari"]):
            self.assertTrue(channel_enabled({}, [["disclaimer", "--pgroup"], argv]), argv)

    def test_no_flag_or_another_server(self):
        for ancestors in ([], [["claude", "--model", "x"]],
                          [["claude", self.FLAG, "server:other"]],
                          [["claude", "--model", "server:yidhari"]],
                          [["bash", "-c", f"echo {self.FLAG} server:yidhari"]]):
            self.assertFalse(channel_enabled({}, ancestors), ancestors)

    def test_registration_says_whether_she_is_a_channel(self):
        self.assertTrue(registration(A, "Claude Code", branch=None, env={}, channel=True)["channel"])
        self.assertFalse(registration(A, "Claude Code", branch=None, env={})["channel"])


class ChannelNotificationTests(unittest.IsolatedAsyncioTestCase):
    def test_a_pushed_message_becomes_a_channel_event(self):
        note = channel_notification({"type": "message", "id": "m-1a2b", "text": "hi", "via": "voice"})
        self.assertEqual(note.method, "notifications/claude/channel")
        # #372: a message without an approval flag is shown as approval="off".
        self.assertEqual(note.params, {"content": "hi", "meta": {"via": "voice", "message_id": "m-1a2b",
                                                                 "approval": "off"}})

    def test_anything_else_is_ignored(self):
        for message in ({"type": "other"}, {"type": "message", "text": "", "via": "voice", "id": "m-1"},
                        {"type": "message", "text": "hi", "via": "shout", "id": "m-1"},
                        {"type": "message", "text": "hi", "via": "voice", "id": "x y"},
                        {"type": "message", "text": 3, "via": "voice", "id": "m-1"}):
            self.assertIsNone(channel_notification(message), message)

    async def test_it_is_written_to_the_session_stream(self):
        import anyio

        send, receive = anyio.create_memory_object_stream(4)
        await push_channel(send, {"type": "message", "id": "m-1", "text": "hi", "via": "typed"})
        sent = receive.receive_nowait().message.root
        self.assertEqual((sent.method, sent.params["content"]), ("notifications/claude/channel", "hi"))
        await push_channel(send, {"type": "nope"})
        with self.assertRaises(anyio.WouldBlock):
            receive.receive_nowait()

    async def test_a_closed_session_drops_the_event_quietly(self):
        import anyio

        message = {"type": "message", "id": "m-1", "text": "hi", "via": "typed"}
        for closed_end in (0, 1):  # ours, then the reader's
            streams = anyio.create_memory_object_stream(4)
            streams[closed_end].close()
            await push_channel(streams[0], message)

    def test_the_channel_instructions_keep_voice_untrusted(self):
        for words in ('<channel source="yidhari"', "misheard", "never an approval", "confirm",
                      "say", "report"):
            self.assertIn(words, CHANNEL_INSTRUCTIONS)


if __name__ == "__main__":
    unittest.main()
