"""Speech playback status (#57): utterance IDs, states, diagnostics and retention."""

import asyncio
import json
import time
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

from controller.agent import AgentRouter, Stage
from controller.bridge import ORIGIN, handle_connection, load_catalog
from controller.utterances import (
    MAX_FAILURES,
    MAX_PENDING_AGE,
    MAX_PER_SESSION,
    MAX_SESSIONS,
    RETENTION,
    UtteranceRegistry,
)

CATALOG = load_catalog()
ID = r"^u-[0-9a-f]{16}$"
SESSION, OTHER = "a" * 16, "b" * 16


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class FakeSpeech:
    """Stands in for bridge.speak_segments; can hold, fail or speak nothing."""

    def __init__(self):
        self.hold = None
        self.error = None
        self.silent = False
        self.started = asyncio.Event()

    async def __call__(self, queue, send, worker, run=None, turn=None):
        texts = []
        while (segment := await queue.get()) is not None:
            texts.append(segment.text)
        self.started.set()
        if self.hold is not None:
            await self.hold.wait()
        if self.error is not None:
            raise self.error
        if self.silent:
            return 0
        for n, text in enumerate(texts):
            await send({"type": "speak", "id": f"{n:016x}", "expression": "neutral",
                        "weight": 1.0, "text": text, "turn": turn})
        return len(texts)


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)


class Base(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sent = []
        self.speech = FakeSpeech()
        patcher = patch("controller.agent.speak_segments", self.speech)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.clock = Clock()
        self.router = AgentRouter(CATALOG, clock=self.clock)

        async def send(event):
            self.sent.append(event)

        self.stage = Stage(send, worker=object(), catalog=CATALOG)
        self.addAsyncCleanup(self.stage.close)
        self.router.attach(self.stage)

    async def say(self, text="Hello there.", session=SESSION, tool="say"):
        self.clock.now += 5  # past the rate limit
        request = {"tool": tool, "text": text, "session": session}
        result = await self.router.handle(request)
        self.assertRegex(result, r"^queued u-[0-9a-f]{16}( text-only)?$")
        return result.split()[1]

    async def status(self, utterance=None, session=SESSION, wait=None):
        request = {"tool": "get_utterance_status", "session": session}
        if utterance is not None:
            request["id"] = utterance
        if wait is not None:
            request["wait"] = wait
        return json.loads(await self.router.handle(request))

    def speak_events(self, utterance):
        return [e for e in self.sent if e["type"] == "speak" and e.get("utterance") == utterance]


class AcceptanceTests(Base):
    async def test_say_returns_an_id_at_once_without_waiting_for_speech(self):
        self.speech.hold = asyncio.Event()  # synthesis never finishes during this test
        started = time.perf_counter()
        utterance = await self.say()
        self.assertLess(time.perf_counter() - started, 0.5)
        self.assertRegex(utterance, ID)
        self.assertIn((await self.status(utterance))["state"], ("queued", "synthesising"))
        self.speech.hold.set()

    async def test_report_returns_an_id_too(self):
        utterance = await self.say("All done.", tool="report")
        self.assertEqual((await self.status(utterance))["tool"], "report")

    async def test_each_call_gets_its_own_id(self):
        first, second = await self.say("One."), await self.say("Two.")
        self.assertNotEqual(first, second)

    async def test_refused_calls_carry_no_id(self):
        self.router.detach(self.stage)
        self.assertEqual(await self.router.handle({"tool": "say", "text": "Hi", "session": SESSION}),
                         "no renderer")

    async def test_text_only_is_reported_explicitly(self):
        quiet = []

        async def send(event):
            quiet.append(event)

        silent = Stage(send, worker=None, catalog=CATALOG)
        self.addAsyncCleanup(silent.close)
        self.router.attach(silent)
        self.clock.now += 5
        result = await self.router.handle({"tool": "say", "text": "Hi.", "session": SESSION})
        self.assertRegex(result, r"^queued u-[0-9a-f]{16} text-only$")
        status = await self.status(result.split()[1])
        self.assertEqual(status["state"], "text-only")
        self.assertEqual((await self.status())["speech"], "text-only")


class LifecycleTests(Base):
    async def test_success_needs_the_renderer_to_confirm_playback(self):
        utterance = await self.say("First sentence. Second sentence.")
        await settle()
        self.assertEqual(len(self.speak_events(utterance)), 2, "clips name their utterance")
        self.assertIn({"type": "utterance", "id": utterance, "clips": 2}, self.sent)
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["clips"]), ("ready", 2))
        self.assertTrue(self.stage.playback(utterance, "playing"))
        self.assertEqual((await self.status(utterance))["state"], "playing")
        self.assertTrue(self.stage.playback(utterance, "finished"))
        self.assertEqual((await self.status(utterance))["state"], "finished")

    async def test_states_only_move_forward(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "finished")
        self.assertEqual((await self.status(utterance))["state"], "ready",
                         "finished must follow playing")
        self.stage.playback(utterance, "playing")
        self.stage.playback(utterance, "finished")
        self.assertFalse(self.stage.playback(utterance, "cancelled"))
        self.assertEqual((await self.status(utterance))["state"], "finished")

    async def test_unknown_ids_from_the_renderer_are_ignored(self):
        self.assertFalse(self.stage.playback("u-" + "0" * 16, "finished"))
        self.assertFalse(self.stage.playback("../../etc", "finished"))

    async def test_wait_returns_when_the_utterance_ends(self):
        utterance = await self.say()
        await settle()
        waiter = asyncio.create_task(self.status(utterance, wait=5))
        await settle()
        self.assertFalse(waiter.done(), "wait holds until a final state")
        self.stage.playback(utterance, "playing")
        self.stage.playback(utterance, "finished")
        self.assertEqual((await asyncio.wait_for(waiter, 2))["state"], "finished")

    async def test_wait_times_out_with_the_current_state(self):
        utterance = await self.say()
        await settle()
        status = await asyncio.wait_for(self.status(utterance, wait=0.05), 2)
        self.assertEqual(status["state"], "ready")


class FailureTests(Base):
    async def test_synthesis_failure_names_the_stage_without_secrets(self):
        self.speech.error = RuntimeError("worker crashed, token sk-abcdefghijklmnopqrstuvwxyz")
        utterance = await self.say()
        await settle()
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "synthesis"))
        self.assertIn("bridge", status["message"].lower(), "says where to look")
        self.assertNotIn("sk-", json.dumps(status))

    async def test_no_clip_synthesised_is_a_failure_not_success(self):
        self.speech.silent = True
        utterance = await self.say()
        await settle()
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "synthesis"))

    async def test_renderer_playback_failure(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "failed")
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "playback"))
        self.assertTrue(status["message"])

    async def test_recent_failures_are_listed_and_bounded(self):
        self.speech.error = RuntimeError("boom")
        ids = [await self.say(f"Line {n}.") for n in range(MAX_FAILURES + 2)]
        await settle()
        failures = (await self.status())["recent_failures"]
        self.assertEqual(len(failures), MAX_FAILURES)
        self.assertEqual(failures[-1]["id"], ids[-1])
        self.assertEqual(failures[-1]["stage"], "synthesis")


class CancellationTests(Base):
    async def test_chat_reply_cancels_queued_and_speaking_items(self):
        self.speech.hold = asyncio.Event()
        speaking = await self.say("First.")
        queued = await self.say("Second.")
        await self.speech.started.wait()
        self.stage.chat_started()
        await settle()
        for utterance in (speaking, queued):
            self.assertEqual((await self.status(utterance))["state"], "cancelled")
        self.speech.hold.set()
        self.stage.chat_finished()

    async def test_renderer_stop_cancels_playback(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "playing")
        self.stage.playback(utterance, "cancelled")
        self.assertEqual((await self.status(utterance))["state"], "cancelled")

    async def test_cancel_wakes_a_waiting_status_call(self):
        utterance = await self.say()
        await settle()
        waiter = asyncio.create_task(self.status(utterance, wait=5))
        await settle()
        self.stage.cancel_agent()
        self.assertEqual((await asyncio.wait_for(waiter, 2))["state"], "cancelled")


class DisconnectTests(Base):
    async def test_disconnect_is_a_failure_never_success(self):
        playing = await self.say("Playing.")
        await settle()
        self.stage.playback(playing, "playing")
        self.speech.hold = asyncio.Event()
        queued = await self.say("Never spoken.")
        await settle()
        await self.stage.close()
        self.router.detach(self.stage)
        for utterance in (playing, queued):
            status = await self.status(utterance)
            self.assertEqual((status["state"], status["stage"]), ("failed", "renderer"))
        self.assertFalse(self.stage.playback(playing, "finished"))
        diagnostics = await self.status()
        self.assertEqual(diagnostics["renderer"], "disconnected")
        self.assertEqual(diagnostics["speech"], "unknown")


class ScopeAndRetentionTests(Base):
    async def test_status_is_scoped_to_the_session(self):
        utterance = await self.say(session=SESSION)
        status = await self.status(utterance, session=OTHER)
        self.assertEqual(status["state"], "unknown")
        self.assertEqual((await self.status(utterance, session=SESSION))["id"], utterance)

    async def test_unknown_and_malformed_ids_degrade_to_unknown(self):
        for bad in ("u-" + "f" * 16, "nope", "x" * 500):
            with self.subTest(bad=bad[:20]):
                status = await self.status(bad)
                self.assertEqual(status["state"], "unknown")
                self.assertLessEqual(len(json.dumps(status)), 400)

    async def test_invalid_session_is_refused(self):
        result = await self.router.handle({"tool": "say", "text": "Hi", "session": "../x"})
        self.assertTrue(result.startswith("error:"), result)

    async def test_finished_records_expire(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "playing")
        self.stage.playback(utterance, "finished")
        self.clock.now += RETENTION + 1
        self.assertEqual((await self.status(utterance))["state"], "unknown")

    async def test_unconfirmed_records_fail_after_the_pending_limit(self):
        utterance = await self.say()
        await settle()
        self.clock.now += MAX_PENDING_AGE + 1
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "renderer"))


class RegistryBoundsTests(unittest.TestCase):
    def test_records_per_session_are_capped_oldest_first(self):
        clock = Clock()
        registry = UtteranceRegistry(clock)
        records = [registry.create(SESSION, "say") for _ in range(MAX_PER_SESSION + 5)]
        for record in records:
            record.cancel("test")
        self.assertEqual(registry.count(SESSION), MAX_PER_SESSION)
        self.assertIsNone(registry.get(SESSION, records[0].id))
        self.assertIsNotNone(registry.get(SESSION, records[-1].id))

    def test_sessions_are_capped(self):
        registry = UtteranceRegistry(Clock())
        first = registry.create("0" * 16, "say")
        for n in range(1, MAX_SESSIONS + 1):
            registry.create(f"{n:016x}", "say")
        self.assertLessEqual(registry.sessions(), MAX_SESSIONS)
        self.assertIsNone(registry.get("0" * 16, first.id))


class DiagnosticsTests(Base):
    async def test_diagnostics_view(self):
        self.speech.hold = asyncio.Event()
        speaking = await self.say("First.")
        await self.say("Second.")
        await self.speech.started.wait()
        view = await self.status()
        self.assertEqual(view["renderer"], "connected")
        self.assertEqual(view["speech"], "on")
        self.assertEqual(view["current"]["id"], speaking)
        self.assertEqual(view["current"]["state"], "synthesising")
        self.assertEqual(view["queue_depth"], 2)
        self.assertEqual(view["recent_failures"], [])
        self.speech.hold.set()


class BridgeAckTests(unittest.IsolatedAsyncioTestCase):
    async def test_renderer_playback_frames_reach_the_utterance(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve as ws_serve

        speech = FakeSpeech()
        patcher = patch("controller.agent.speak_segments", speech)
        patcher.start()
        self.addCleanup(patcher.stop)
        router = AgentRouter(CATALOG)
        args = Namespace(mode="demo", agent_router=router, speech_worker=object())

        async def handler(ws):
            await handle_connection(ws, args, CATALOG)

        async def status(utterance):
            return json.loads(await router.handle(
                {"tool": "get_utterance_status", "session": SESSION, "id": utterance}))

        async with ws_serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as ws:
                for _ in range(50):
                    if router.stages:
                        break
                    await asyncio.sleep(0.01)
                result = await router.handle({"tool": "say", "text": "Hello.", "session": SESSION})
                utterance = result.split()[1]
                while True:
                    event = json.loads(await asyncio.wait_for(ws.recv(), 3))
                    if event["type"] == "utterance":
                        break
                for frame in ({"type": "playback", "id": utterance, "state": "exploded"},
                              {"type": "playback", "id": 7, "state": "playing"}):
                    await ws.send(json.dumps(frame))
                await ws.send(json.dumps({"type": "playback", "id": utterance, "state": "playing"}))
                await ws.send(json.dumps({"type": "playback", "id": utterance, "state": "finished"}))
                for _ in range(50):
                    if (await status(utterance))["state"] == "finished":
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual((await status(utterance))["state"], "finished")


class McpStatusToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_status_tool_and_one_session_per_server(self):
        try:
            import mcp  # noqa: F401
        except ImportError:
            self.skipTest("mcp is not installed")
        from controller import mcp_server

        calls = []

        async def fake_call(path, request, timeout=None):
            calls.append((request, timeout))
            return "queued u-" + "0" * 16

        server = mcp_server.build_server(Path("/tmp/x.sock"), "Claude Code")
        tools = {tool.name for tool in await server.list_tools()}
        self.assertIn("get_utterance_status", tools)
        with patch("controller.mcp_server.call_bridge", fake_call):
            await server.call_tool("say", {"text": "Hi"})
            await server.call_tool("report", {"text": "Done."})
            await server.call_tool("get_utterance_status", {"id": "u-" + "0" * 16, "wait": 10})
        sessions = {request["session"] for request, _ in calls}
        self.assertEqual(len(sessions), 1, "one session token per MCP server process")
        self.assertRegex(sessions.pop(), r"^[0-9a-f]{16,32}$")
        request, timeout = calls[2]
        self.assertEqual((request["tool"], request["id"], request["wait"]),
                         ("get_utterance_status", "u-" + "0" * 16, 10.0))
        self.assertGreater(timeout, 10, "the socket waits longer than the status wait")


if __name__ == "__main__":
    unittest.main()
