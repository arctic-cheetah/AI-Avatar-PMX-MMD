"""Certainty signal (#327): an optional confidence on say and report.

The value is checked by the bridge, rides on the chat bubble and on the turn
that speaks it, and is left out entirely when unset, so older clients behave
exactly as before.
"""

import asyncio
import unittest
from pathlib import Path
from unittest.mock import patch

from controller.agent import AgentError, AgentRouter, Stage, validate
from controller.bridge import load_catalog

CATALOG = load_catalog()
LEVELS = ("low", "medium", "high")


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


async def fake_speak(queue, send, worker, run=None, turn=None):
    while await queue.get() is not None:
        pass
    return 0


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)


class ValidateConfidenceTests(unittest.TestCase):
    def test_say_and_report_keep_a_valid_level(self):
        for level in LEVELS:
            with self.subTest(level=level):
                say = validate({"tool": "say", "text": "Hi", "confidence": level}, CATALOG)
                self.assertEqual(say["confidence"], level)
                report = validate(
                    {"tool": "report", "text": "Done.", "confidence": level}, CATALOG
                )
                self.assertEqual(report["confidence"], level)

    def test_unset_or_null_leaves_the_call_unchanged(self):
        for extra in ({}, {"confidence": None}):
            with self.subTest(extra=extra):
                say = validate({"tool": "say", "text": "Hi", **extra}, CATALOG)
                self.assertEqual(
                    say,
                    {"tool": "say", "source": "Agent", "text": "Hi", "mood": None,
                     "weight": 1.0},
                )
                report = validate({"tool": "report", "text": "Done.", **extra}, CATALOG)
                self.assertEqual(
                    report,
                    {"tool": "report", "source": "Agent", "text": "Done.", "kind": "done"},
                )

    def test_rejects_unknown_levels(self):
        for value in ("LOW", "unsure", "", 0.2, 1, True, ["low"], {"level": "low"}):
            for tool, key in (("say", "text"), ("report", "text")):
                with self.subTest(tool=tool, value=value), self.assertRaises(AgentError):
                    validate({"tool": tool, key: "Hi", "confidence": value}, CATALOG)


class RouterConfidenceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sent = []
        patcher = patch("controller.agent.speak_segments", fake_speak)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.clock = Clock()
        self.router = AgentRouter(CATALOG, clock=self.clock)

        async def send(event):
            self.sent.append(event)

        self.stage = Stage(send, worker=object(), catalog=CATALOG)
        self.addAsyncCleanup(self.stage.close)
        self.router.attach(self.stage)

    def events(self, kind):
        return [event for event in self.sent if event["type"] == kind]

    async def test_low_rides_on_the_bubble_and_its_turn(self):
        await self.router.handle({"tool": "say", "text": "Maybe it's the cache?",
                                  "confidence": "low"})
        self.clock.now += 5
        await self.router.handle({"tool": "report", "text": "Probably fixed.",
                                  "confidence": "low"})
        await settle()
        self.assertEqual([e["confidence"] for e in self.events("agent")], ["low", "low"])
        self.assertEqual([e["confidence"] for e in self.events("turn")], ["low", "low"])

    async def test_unset_sends_no_confidence_anywhere(self):
        await self.router.handle({"tool": "say", "text": "All tests pass."})
        self.clock.now += 5
        await self.router.handle({"tool": "report", "text": "Done."})
        await settle()
        self.assertEqual(len(self.events("turn")), 2)
        for event in self.sent:
            with self.subTest(event=event):
                self.assertNotIn("confidence", event)

    async def test_the_level_belongs_to_its_own_turn_only(self):
        await self.router.handle({"tool": "say", "text": "A guess.", "confidence": "low"})
        self.clock.now += 5
        await self.router.handle({"tool": "say", "text": "Checked.", "confidence": "high"})
        self.clock.now += 5
        await self.router.handle({"tool": "say", "text": "Plain."})
        await settle()
        self.assertEqual([e.get("confidence") for e in self.events("turn")],
                         ["low", "high", None])


class McpConfidenceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        try:
            import mcp  # noqa: F401
        except ImportError:
            self.skipTest("mcp is not installed")
        from controller import mcp_server

        self.calls = []

        async def fake_call(path, request, timeout=None):
            self.calls.append(request)
            return "queued"

        self.server = mcp_server.build_server(Path("/tmp/x.sock"), "Claude Code")
        patcher = patch("controller.mcp_server.call_bridge", fake_call)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.tools = {tool.name: tool for tool in await self.server.list_tools()}

    async def test_confidence_is_forwarded_when_given(self):
        await self.server.call_tool("say", {"text": "Maybe?", "confidence": "low"})
        await self.server.call_tool(
            "report", {"text": "Done.", "spoken_text": "Done.", "confidence": "high"}
        )
        self.assertEqual(self.calls[0]["confidence"], "low")
        self.assertEqual(self.calls[1]["confidence"], "high")

    async def test_unset_confidence_is_not_sent(self):
        await self.server.call_tool("say", {"text": "Hi"})
        await self.server.call_tool("report", {"text": "Done."})
        for call in self.calls:
            self.assertNotIn("confidence", call)

    async def test_schema_offers_exactly_the_three_levels(self):
        for name in ("say", "report"):
            with self.subTest(tool=name):
                prop = self.tools[name].inputSchema["properties"]["confidence"]
                enums = [
                    value
                    for option in prop.get("anyOf", [prop])
                    for value in option.get("enum", [])
                ]
                self.assertEqual(sorted(enums), sorted(LEVELS))
                self.assertNotIn("confidence", self.tools[name].inputSchema.get("required", []))

    async def test_descriptions_say_when_low_is_honest(self):
        for name in ("say", "report"):
            with self.subTest(tool=name):
                text = self.tools[name].description.lower()
                self.assertIn("confidence", text)
                self.assertIn("guess", text)
                self.assertIn("decoration", text)

    async def test_an_unknown_level_is_refused_before_the_bridge(self):
        for name in ("say", "report"):
            with self.subTest(tool=name), self.assertRaises(Exception):
                await self.server.call_tool(name, {"text": "Hi", "confidence": "unsure"})
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
