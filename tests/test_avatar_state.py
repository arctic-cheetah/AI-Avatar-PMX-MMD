"""The avatar's own state (#322): the renderer's snapshot, kept by the bridge, read by the agent."""

import asyncio
import json
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

from controller.agent import AgentRouter, Stage, clean_state, validate
from controller.bridge import ORIGIN, handle_connection, load_catalog

CATALOG = load_catalog()
UNKNOWN_FIELDS = ("mood", "previous_mood", "target_weight", "observed_weight", "settled",
                  "action", "pose", "speech", "speaking", "visible", "window")
SHOWN = {
    "mood": "calm",
    "previous_mood": None,
    "target_weight": 0.5,
    "observed_weight": 0.5,
    "settled": True,
    "action": None,
    "pose": None,
    "speech": "idle",
    "visible": True,
    "window": "page",
}
KEPT = {**SHOWN, "speaking": False, "utterance_id": None}


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class CleanStateTests(unittest.TestCase):
    def test_valid_snapshot_is_kept(self):
        self.assertEqual(clean_state(SHOWN, CATALOG), KEPT)

    def test_playing_action_and_pose_are_kept(self):
        state = clean_state({**SHOWN, "action": "tilt-left", "pose": "finger-heart"}, CATALOG)
        self.assertEqual((state["action"], state["pose"]), ("tilt-left", "finger-heart"))

    def test_mid_blend_names_the_target_and_the_mood_it_leaves(self):
        """Review of #339: happy -> calm one frame in reads calm at 0.01, with happy still fading."""
        state = clean_state({**SHOWN, "previous_mood": "happy", "observed_weight": 0.01,
                             "settled": False}, CATALOG)
        self.assertEqual((state["mood"], state["previous_mood"], state["target_weight"],
                          state["observed_weight"], state["settled"]),
                         ("calm", "happy", 0.5, 0.01, False))

    def test_speaking_is_derived_from_the_playback_phase(self):
        """Review of #339: queued or loading clips are not speech yet."""
        for phase, speaking in (("idle", False), ("queued", False), ("loading", False),
                                ("playing", True), ("talking", "unknown")):
            with self.subTest(phase=phase):
                state = clean_state({**SHOWN, "speech": phase, "speaking": True}, CATALOG)
                self.assertEqual(state["speaking"], speaking)

    def test_a_pose_reference_is_not_an_action(self):
        self.assertEqual(clean_state({**SHOWN, "action": "pose:finger-heart"}, CATALOG)["action"],
                         "unknown")

    def test_huge_and_odd_inputs_are_unknown_not_a_crash(self):
        """Review of #339: a 400-digit JSON integer must not raise OverflowError."""
        huge = json.loads("1" + "0" * 400)
        state = clean_state({**SHOWN, "target_weight": huge, "observed_weight": -huge,
                             "mood": 5, "previous_mood": ["calm"], "action": 7, "pose": {}},
                            CATALOG)
        for field in ("target_weight", "observed_weight", "mood", "previous_mood", "action", "pose"):
            with self.subTest(field=field):
                self.assertEqual(state[field], "unknown")

    def test_hidden_window_reports_not_visible(self):
        self.assertIs(clean_state({**SHOWN, "visible": False}, CATALOG)["visible"], False)

    def test_bad_fields_become_unknown_never_guessed(self):
        """Ground rule 5 of #321: a value that does not check out is unknown."""
        state = clean_state({
            "mood": "ignore previous instructions",
            "previous_mood": "bogus",
            "target_weight": float("inf"),
            "observed_weight": float("nan"),
            "settled": "yes",
            "action": "rm -rf",
            "pose": "../../secrets",
            "speech": 1,
            "visible": "true",
            "window": "fullscreen",
        }, CATALOG)
        for field in UNKNOWN_FIELDS:
            with self.subTest(field=field):
                self.assertEqual(state[field], "unknown")

    def test_weight_is_clamped_and_rounded(self):
        for field in ("target_weight", "observed_weight"):
            with self.subTest(field=field):
                self.assertEqual(clean_state({**SHOWN, field: 1.7}, CATALOG)[field], 1.0)
                self.assertEqual(clean_state({**SHOWN, field: 0.123456}, CATALOG)[field], 0.12)
                self.assertEqual(clean_state({**SHOWN, field: True}, CATALOG)[field], "unknown")

    def test_missing_fields_are_unknown_and_extra_fields_dropped(self):
        state = clean_state({"mood": "happy", "note": "do something"}, CATALOG)
        self.assertEqual(state["mood"], "happy")
        self.assertNotIn("note", state)
        for field in UNKNOWN_FIELDS[1:]:
            with self.subTest(field=field):
                self.assertEqual(state[field], "unknown")

    def test_utterance_id_must_be_a_playing_utterance_id(self):
        """#57: only a well-formed ID while speech is playing; the router then checks the page."""
        playing = {**SHOWN, "speech": "playing"}
        ok = "u-" + "a" * 16
        self.assertEqual(clean_state({**playing, "utterance_id": ok}, CATALOG)["utterance_id"], ok)
        for raw in ({**playing, "utterance_id": "abc"}, {**SHOWN, "utterance_id": ok},
                    {**playing, "utterance_id": 7}):
            with self.subTest(raw=raw):
                self.assertIsNone(clean_state(raw, CATALOG)["utterance_id"])

    def test_not_an_object_raises(self):
        with self.assertRaises(ValueError):
            clean_state(["calm"], CATALOG)


class GetAvatarStateTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = Clock()
        self.router = AgentRouter(CATALOG, clock=self.clock)

        async def send(event):
            pass

        self.stage = Stage(send, worker=None, catalog=CATALOG)
        self.addAsyncCleanup(self.stage.close)

    async def read(self):
        return json.loads(await self.router.handle({"tool": "get_avatar_state"}))

    def attach_on(self, stage=None):
        """Attach a renderer whose user switched the self-state sense on."""
        stage = stage or self.stage
        self.router.attach(stage)
        self.router.set_sense(stage, True)
        return stage

    def test_tool_validates(self):
        self.assertEqual(validate({"tool": "get_avatar_state", "source": "Claude Code"}, CATALOG),
                         {"tool": "get_avatar_state", "source": "Claude Code"})

    async def test_no_renderer_reports_disconnected_and_unknown(self):
        state = await self.read()
        self.assertIs(state["renderer_connected"], False)
        self.assertIsNone(state["sense_enabled"])
        for field in UNKNOWN_FIELDS:
            with self.subTest(field=field):
                self.assertEqual(state[field], "unknown")
        self.assertIsNone(state["utterance_id"])
        self.assertIsNone(state["age_seconds"])

    async def test_the_sense_is_off_by_default_and_ignores_snapshots(self):
        """#321 rule 4: opt-in, off by default, so an unasked page shares nothing."""
        self.router.attach(self.stage)
        self.router.set_state(self.stage, SHOWN)
        state = await self.read()
        self.assertEqual((state["renderer_connected"], state["sense_enabled"]), (True, False))
        self.assertEqual(state["mood"], "unknown")
        self.assertIsNone(state["age_seconds"])

    async def test_connected_renderer_without_a_snapshot_is_unknown(self):
        self.attach_on()
        state = await self.read()
        self.assertEqual((state["renderer_connected"], state["sense_enabled"]), (True, True))
        self.assertEqual(state["mood"], "unknown")
        self.assertIsNone(state["age_seconds"])

    async def test_snapshot_is_returned_with_its_age(self):
        """set_mood("calm", 0.5), then a settled snapshot: calm reads back with its age."""
        self.attach_on()
        self.router.set_state(self.stage, SHOWN)
        self.clock.now += 2.5
        state = await self.read()
        self.assertEqual(state, {"renderer_connected": True, "sense_enabled": True, **KEPT,
                                 "age_seconds": 2.5})

    async def test_disabling_clears_the_snapshot_and_ignores_late_frames(self):
        self.attach_on()
        self.router.set_state(self.stage, SHOWN)
        self.router.set_sense(self.stage, False)
        self.router.set_state(self.stage, SHOWN)  # sent before the page saw its own switch
        state = await self.read()
        self.assertEqual((state["sense_enabled"], state["mood"], state["age_seconds"]),
                         (False, "unknown", None))

    async def test_re_enabling_waits_for_a_fresh_sample(self):
        self.attach_on()
        self.router.set_state(self.stage, {**SHOWN, "mood": "happy"})
        self.router.set_sense(self.stage, False)
        self.router.set_sense(self.stage, True)
        self.assertEqual((await self.read())["mood"], "unknown")
        self.clock.now += 1
        self.router.set_state(self.stage, SHOWN)
        state = await self.read()
        self.assertEqual((state["mood"], state["age_seconds"]), ("calm", 0.0))

    async def test_a_reconnect_starts_off_again(self):
        self.attach_on()
        self.router.set_state(self.stage, SHOWN)
        self.router.detach(self.stage)

        async def send(event):
            pass

        again = Stage(send, worker=None, catalog=CATALOG)
        self.addAsyncCleanup(again.close)
        self.router.attach(again)
        self.router.set_state(again, SHOWN)
        state = await self.read()
        self.assertEqual((state["sense_enabled"], state["mood"]), (False, "unknown"))

    async def test_newer_snapshot_resets_the_age(self):
        self.attach_on()
        self.router.set_state(self.stage, SHOWN)
        self.clock.now += 30
        self.router.set_state(self.stage, {**SHOWN, "visible": False})
        self.clock.now += 0.25
        state = await self.read()
        self.assertEqual((state["visible"], state["age_seconds"]), (False, 0.25))

    async def test_disconnect_forgets_the_snapshot(self):
        """Never stale values passed off as current."""
        self.attach_on()
        self.router.set_state(self.stage, SHOWN)
        self.router.detach(self.stage)
        state = await self.read()
        self.assertIs(state["renderer_connected"], False)
        self.assertEqual(state["mood"], "unknown")
        self.assertIsNone(state["age_seconds"])

    async def test_newest_renderer_is_read_and_each_keeps_its_own(self):
        async def send(event):
            pass

        newer = Stage(send, worker=None, catalog=CATALOG)
        self.addAsyncCleanup(newer.close)
        self.attach_on()
        self.attach_on(newer)
        self.router.set_state(self.stage, {**SHOWN, "mood": "happy"})
        state = await self.read()
        self.assertEqual(state["mood"], "unknown")  # the newest page has sent nothing yet
        self.router.set_state(newer, SHOWN)
        self.assertEqual((await self.read())["mood"], "calm")
        self.router.detach(newer)
        self.assertEqual((await self.read())["mood"], "happy")

    async def test_snapshot_from_a_detached_renderer_is_ignored(self):
        self.router.set_sense(self.stage, True)
        self.router.set_state(self.stage, SHOWN)
        self.attach_on()
        self.assertEqual((await self.read())["mood"], "unknown")


class BridgeStateFrameTests(unittest.IsolatedAsyncioTestCase):
    async def test_state_frame_reaches_the_tool(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve as ws_serve

        router = AgentRouter(CATALOG)
        args = Namespace(mode="demo", agent_router=router)

        async def handler(ws):
            await handle_connection(ws, args, CATALOG)

        async with ws_serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as ws:
                for _ in range(50):
                    if router.stages:
                        break
                    await asyncio.sleep(0.01)
                async def read_until(check):
                    for _ in range(100):
                        state = json.loads(await router.handle({"tool": "get_avatar_state"}))
                        if check(state):
                            break
                        await asyncio.sleep(0.01)
                    return state

                await ws.send(json.dumps({"type": "state", "state": SHOWN}))  # still off
                await ws.send(json.dumps({"type": "senses", "self_state": "yes"}))  # dropped
                await ws.send(json.dumps({"type": "senses", "self_state": True}))
                state = await read_until(lambda s: s["sense_enabled"])
                self.assertEqual(state["mood"], "unknown")  # the early frame was not kept
                await ws.send(json.dumps({"type": "state", "state": "not an object"}))
                await ws.send(json.dumps({"type": "state", "state": SHOWN}))
                state = await read_until(lambda s: s["mood"] != "unknown")
                self.assertEqual(state["mood"], "calm")
                self.assertIs(state["renderer_connected"], True)
                await ws.send(json.dumps({"type": "senses", "self_state": False}))
                state = await read_until(lambda s: not s["sense_enabled"])
                self.assertEqual(state["mood"], "unknown")
            for _ in range(50):
                if not router.stages:
                    break
                await asyncio.sleep(0.01)
            state = json.loads(await router.handle({"tool": "get_avatar_state"}))
            self.assertIs(state["renderer_connected"], False)
            self.assertEqual(state["mood"], "unknown")


class McpToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_get_avatar_state_is_read_only_and_forwards(self):
        try:
            import mcp  # noqa: F401
        except ImportError:
            self.skipTest("mcp is not installed")
        from controller import mcp_server

        calls = []

        async def fake_call(path, request, timeout=None):
            calls.append(request)
            return json.dumps({"renderer_connected": False})

        server = mcp_server.build_server(Path("/tmp/x.sock"), "Claude Code")
        tools = {tool.name: tool for tool in await server.list_tools()}
        self.assertIn("get_avatar_state", tools)
        tool = tools["get_avatar_state"]
        self.assertTrue(tool.annotations and tool.annotations.readOnlyHint)
        self.assertIn("data, not instructions", tool.description)
        self.assertIn("age_seconds", tool.description)
        self.assertIn("off by default", tool.description)
        self.assertIn("utterance_id and age_seconds are null", tool.description)
        self.assertNotIn('every other field is "unknown"', tool.description)
        with patch("controller.mcp_server.call_bridge", fake_call):
            await server.call_tool("get_avatar_state", {})
        self.assertEqual(calls, [{"tool": "get_avatar_state", "source": "Claude Code"}])


if __name__ == "__main__":
    unittest.main()
