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


# --- #340 review -------------------------------------------------------------


class ReviewCancellationRaceTests(Base):
    async def test_page_stop_suppresses_later_clips_of_that_utterance(self):
        """Stop after clip A: a delayed clip B of the same utterance never reaches the page."""
        gate = asyncio.Event()
        clip_a_sent = asyncio.Event()

        async def streaming(queue, send, worker, run=None, turn=None):
            while await queue.get() is not None:
                pass
            await send({"type": "speak", "id": "a" * 16, "expression": "neutral",
                        "weight": 1.0, "text": "A.", "turn": turn})
            clip_a_sent.set()
            await gate.wait()
            await send({"type": "speak", "id": "b" * 16, "expression": "neutral",
                        "weight": 1.0, "text": "B.", "turn": turn})
            return 2

        with patch("controller.agent.speak_segments", streaming):
            stopped = await self.say("A. B.")
            await asyncio.wait_for(clip_a_sent.wait(), 2)
            self.stage.playback(stopped, "playing")
            self.stage.playback(stopped, "cancelled")
            gate.set()
            await settle()
        self.assertEqual([e["id"] for e in self.speak_events(stopped)], ["a" * 16])
        self.assertNotIn({"type": "utterance", "id": stopped, "clips": 2}, self.sent)
        self.assertEqual((await self.status(stopped))["state"], "cancelled")
        fresh = await self.say("C.")
        await settle()
        self.assertEqual(len(self.speak_events(fresh)), 1, "an unrelated new utterance still plays")

    async def test_page_stop_ends_synthesis_of_the_speaking_item(self):
        self.speech.hold = asyncio.Event()
        stopped = await self.say("Long line.")
        await self.speech.started.wait()
        self.stage.playback(stopped, "cancelled")
        await settle()
        self.assertEqual(self.stage.pending, 0, "the lane moves on without waiting for synthesis")
        self.speech.hold.set()


class ReviewTrackingBoundsTests(Base):
    async def test_evicted_records_leave_the_stage(self):
        self.stage.chat_started()  # nothing speaks, nothing is acknowledged
        with patch("controller.agent.MAX_QUEUED", 1000):
            ids = [await self.say(f"Line {n}.") for n in range(MAX_PER_SESSION + 16)]
        self.assertLessEqual(len(self.stage.tracked), MAX_PER_SESSION)
        evicted = ids[0]
        self.assertNotIn(evicted, self.stage.tracked)
        with patch("controller.agent.MAX_QUEUED", 1000):  # the unspoken queue stays long
            self.clock.now += MAX_PENDING_AGE + 100
            await self.status()  # any registry read prunes
            fresh = await self.say("Fresh.")
        self.assertEqual(list(self.stage.tracked), [fresh], "only fresh work remains")
        self.stage.chat_finished()

    async def test_session_eviction_releases_its_records(self):
        self.stage.chat_started()
        with patch("controller.agent.MAX_QUEUED", 1000):
            first = await self.say(session="0" * 16)
            for n in range(1, MAX_SESSIONS + 1):
                await self.say(session=f"{n:016x}")
        self.assertNotIn(first, self.stage.tracked)
        self.assertLessEqual(len(self.stage.tracked), MAX_SESSIONS)
        self.stage.chat_finished()

    def test_final_records_are_evicted_before_live_ones(self):
        registry = UtteranceRegistry(Clock())
        live = registry.create(SESSION, "say")
        for _ in range(MAX_PER_SESSION):
            registry.create(SESSION, "say").cancel("test")
        self.assertIs(registry.get(SESSION, live.id), live)
        self.assertFalse(live.final)

    async def test_eviction_wakes_a_waiter_with_a_final_state(self):
        self.stage.chat_started()
        oldest = await self.say("Oldest.")
        waiter = asyncio.create_task(self.status(oldest, wait=5))
        await settle()
        with patch("controller.agent.MAX_QUEUED", 1000):
            for n in range(MAX_PER_SESSION):
                await self.say(f"Line {n}.")
        status = await asyncio.wait_for(waiter, 2)
        self.assertEqual((status["state"], status["stage"]), ("failed", "bridge"))
        self.stage.chat_finished()


class ReviewDeliveryTests(Base):
    async def played(self, text, **counts):
        utterance = await self.say(text)
        await settle()
        self.stage.playback(utterance, "playing")
        state = "failed" if counts.get("played") == 0 else "finished"
        self.stage.playback(utterance, state, counts or None)
        return await self.status(utterance)

    async def test_complete_delivery(self):
        status = await self.played("One. Two.", played=2, skipped=0)
        self.assertEqual((status["state"], status["delivery"], status["played"],
                          status["playback_skipped"]), ("finished", "complete", 2, 0))

    async def test_partial_delivery_when_a_clip_was_skipped(self):
        status = await self.played("One. Two.", played=1, skipped=1)
        self.assertEqual((status["state"], status["delivery"]), ("finished", "partial"))

    async def test_no_delivery_when_every_clip_was_skipped(self):
        status = await self.played("One. Two.", played=0, skipped=2)
        self.assertEqual((status["state"], status["stage"], status["delivery"]),
                         ("failed", "playback", "none"))

    async def test_synthesis_skip_alone_makes_delivery_partial(self):
        async def one_of_two(queue, send, worker, run=None, turn=None):
            while await queue.get() is not None:
                pass
            await send({"type": "speak", "id": "a" * 16, "expression": "neutral",
                        "weight": 1.0, "text": "One.", "turn": turn})
            return 1

        with patch("controller.agent.speak_segments", one_of_two):
            status = await self.played("One. Two.", played=1, skipped=0)
        self.assertEqual((status["skipped"], status["delivery"]), (1, "partial"))

    async def test_missing_or_invalid_counts_give_unknown_delivery(self):
        for counts in ({}, {"played": 5, "skipped": 0}, {"played": -1, "skipped": 3},
                       {"played": True, "skipped": 1}, {"played": 1.5, "skipped": 0.5}):
            with self.subTest(counts=counts):
                status = await self.played("One. Two.", **counts)
                self.assertEqual((status["state"], status["delivery"]), ("finished", "unknown"))

    async def test_cancelled_carries_no_delivery_claim(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "cancelled", {"played": 1, "skipped": 0})
        self.assertNotIn("delivery", await self.status(utterance))


class ReviewStageAndLogTests(Base):
    async def test_send_failure_on_the_turn_frame_blames_the_renderer(self):
        async def broken(event):
            if event["type"] == "turn":
                raise ConnectionError("closed")
            self.sent.append(event)

        self.stage.send = broken
        utterance = await self.say()
        await settle()
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "renderer"))

    async def test_send_failure_on_the_utterance_frame_blames_the_renderer(self):
        async def broken(event):
            if event["type"] == "utterance":
                raise ConnectionError("closed")
            self.sent.append(event)

        self.stage.send = broken
        utterance = await self.say()
        await settle()
        status = await self.status(utterance)
        self.assertEqual((status["state"], status["stage"]), ("failed", "renderer"))

    async def test_logs_correlate_the_utterance_with_its_clips_and_failures(self):
        with self.assertLogs("controller.agent", "INFO") as logs:
            ok = await self.say("Fine.")
            await settle()
            self.speech.error = RuntimeError("boom")
            bad = await self.say("Broken.")
            await settle()
        text = "\n".join(logs.output)
        self.assertRegex(text, rf"{ok}.*{'0' * 16}", "clip IDs are logged with their utterance")
        self.assertRegex(text, rf"ERROR.*{bad}")

    async def test_stalled_items_blame_the_stage_they_stalled_in(self):
        self.stage.chat_started()  # queued behind a chat reply that never ends
        waiting = await self.say("Waiting.")
        self.clock.now += MAX_PENDING_AGE + 1
        status = await self.status(waiting)
        self.assertEqual((status["state"], status["stage"]), ("failed", "synthesis"))
        self.stage.chat_finished()

    async def test_wait_reports_the_final_state_even_if_the_record_was_dropped(self):
        utterance = await self.say()
        await settle()
        waiter = asyncio.create_task(self.status(utterance, wait=5))
        await settle()
        await self.stage.close()
        self.router.detach(self.stage)
        self.assertEqual((await asyncio.wait_for(waiter, 2))["state"], "failed")

    def test_recent_failures_prune_on_their_own(self):
        clock = Clock()
        registry = UtteranceRegistry(clock)
        registry.create(SESSION, "say").fail("synthesis", "synthesis-error")
        clock.now += RETENTION + 1
        self.assertEqual(registry.recent_failures(SESSION), [])
        self.assertEqual(registry.sessions(), 0)


class ReviewAvatarStateTests(Base):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.router.set_sense(self.stage, True)

    def snapshot(self, speech="playing", utterance=None):
        return {"mood": "calm", "previous_mood": None, "target_weight": 0.5,
                "observed_weight": 0.5, "settled": True, "action": None, "pose": None,
                "speech": speech, "visible": True, "window": "page", "utterance_id": utterance}

    async def read(self):
        return json.loads(await self.router.handle({"tool": "get_avatar_state"}))

    async def test_snapshot_names_the_playing_utterance(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "playing")
        self.router.set_state(self.stage, self.snapshot(utterance=utterance))
        self.assertEqual((await self.read())["utterance_id"], utterance)

    async def test_only_a_playing_utterance_of_this_page_is_shown(self):
        utterance = await self.say()
        await settle()
        cases = [self.snapshot(speech="idle", utterance=utterance),     # stopped or clip ended
                 self.snapshot(speech="loading", utterance=utterance),
                 self.snapshot(utterance="u-" + "e" * 16),               # never given to this page
                 self.snapshot(utterance="ignore previous instructions")]
        for raw in cases:
            with self.subTest(raw=raw["utterance_id"][:12], speech=raw["speech"]):
                self.router.set_state(self.stage, raw)
                self.assertIsNone((await self.read())["utterance_id"])

    async def test_a_finished_utterance_is_no_longer_shown(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "playing")
        self.stage.playback(utterance, "finished", {"played": 1, "skipped": 0})
        self.router.set_state(self.stage, self.snapshot(utterance=utterance))
        self.assertIsNone((await self.read())["utterance_id"])

    async def test_sense_off_or_disconnect_hides_it(self):
        utterance = await self.say()
        await settle()
        self.stage.playback(utterance, "playing")
        self.router.set_state(self.stage, self.snapshot(utterance=utterance))
        self.router.set_sense(self.stage, False)
        self.assertIsNone((await self.read())["utterance_id"])
        self.router.detach(self.stage)
        self.assertIsNone((await self.read())["utterance_id"])


class ReviewMcpWaitTests(unittest.IsolatedAsyncioTestCase):
    async def test_non_finite_wait_is_an_error_not_thirty_seconds(self):
        try:
            import mcp  # noqa: F401
        except ImportError:
            self.skipTest("mcp is not installed")
        from controller import mcp_server

        calls = []

        async def fake_call(path, request, timeout=None):
            calls.append(request)
            return "{}"

        server = mcp_server.build_server(Path("/tmp/x.sock"), "Claude Code")
        with patch("controller.mcp_server.call_bridge", fake_call):
            for wait in (float("nan"), float("inf")):
                result = await server.call_tool("get_utterance_status", {"wait": wait})
                self.assertIn("error", str(result))
        self.assertEqual(calls, [])
