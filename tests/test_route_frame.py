"""#353 R4a: the bridge side of routing. The page sends a route frame; the
bridge resolves it to one sister, delivers it and answers with a routed frame.
It also keeps the page's sister list current and labels sisters' bubbles."""

import asyncio
import json
import unittest
from argparse import Namespace

from controller.agent import AgentRouter, Stage
from controller.bridge import ORIGIN, handle_connection, load_catalog
from controller.delivery import route_message, sisters_frame
from controller.sisters import SisterRegistry

CATALOG = load_catalog()
A, B = "a" * 16, "b" * 16
PASEO_ID = "ae9348bb-ab04-47c4-99c4-5c4ccd3915ed"


def info(session, ticket, paseo=None, channel=False):
    return {"session": session, "source": "Claude Code", "ticket": ticket,
            "label": f"Yidhari Claude Code · feat/{ticket}-x", "paseo": paseo, "channel": channel}


class FakeStage:
    def __init__(self, asks=()):
        self.asks = {ask: object() for ask in asks}
        self.answers = []

    def answer(self, ask_id, text):
        self.answers.append((ask_id, text))
        return True


class RouteMessageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.registry = SisterRegistry(clock=lambda: 1.0)
        self.lines = {A: [], B: []}
        self.sent = []

    async def send_paseo(self, agent_id, prompt):
        self.sent.append((agent_id, prompt))

    def add(self, session, ticket, **kwargs):
        self.registry.register(info(session, ticket, **kwargs), self.lines[session].append)

    async def route(self, stage=None, **request):
        return await route_message({"type": "route", "ref": "r1", "via": "typed", **request},
                                   self.registry, stage or FakeStage(), send_paseo=self.send_paseo)

    async def test_an_addressed_message_reaches_only_that_sister(self):
        self.add(A, "352", channel=True)
        self.add(B, "353", channel=True)
        reply = await self.route(text="hi", address="353")
        self.assertEqual({k: reply[k] for k in ("type", "ref", "result", "adapter", "label", "session")},
                         {"type": "routed", "ref": "r1", "result": "sent", "adapter": "channel",
                          "label": "Yidhari Claude Code · feat/353-x", "session": B})
        self.assertEqual([m["text"] for m in self.lines[B]], ["hi"])
        self.assertEqual(self.lines[A], [])

    async def test_a_paseo_sister_is_queued(self):
        self.add(A, "353", paseo=PASEO_ID)
        reply = await self.route(text="hi", address="353", via="voice")
        self.assertEqual((reply["result"], reply["adapter"]), ("queued", "paseo"))
        self.assertEqual(len(self.sent), 1)

    async def test_two_matches_ask_which_and_send_nothing(self):
        self.add(A, "57", channel=True)
        self.add(B, "OPS-57", channel=True)
        reply = await self.route(text="hi", address="57")
        self.assertEqual(reply["result"], "choose")
        self.assertEqual([s["session"] for s in reply["sisters"]], [A, B])
        self.assertEqual((self.lines[A], self.lines[B]), ([], []))

    async def test_nobody_fits(self):
        reply = await self.route(text="hi")
        self.assertEqual((reply["result"], reply["reason"]), ("none", "no-sisters"))
        self.add(A, "352", channel=True)
        reply = await self.route(text="hi", address="99")
        self.assertEqual((reply["result"], reply["reason"]), ("none", "no-match"))
        reply = await self.route(text="hi", pinned=B)
        self.assertEqual((reply["result"], reply["reason"]), ("none", "gone"))

    async def test_the_pinned_sister_takes_an_unaddressed_message(self):
        self.add(A, "352", channel=True)
        self.add(B, "353", channel=True)
        reply = await self.route(text="hi", pinned=A)
        self.assertEqual((reply["result"], reply["session"]), ("sent", A))

    async def test_an_open_ask_is_answered(self):
        self.add(A, "352", channel=True)
        stage = FakeStage(asks=["ask1"])
        reply = await self.route(stage, text="yes please")
        self.assertEqual(reply["result"], "answered")
        self.assertEqual(stage.answers, [("ask1", "yes please")])
        self.assertEqual(self.lines[A], [])

    async def test_an_address_still_wins_over_an_open_ask(self):
        self.add(A, "352", channel=True)
        stage = FakeStage(asks=["ask1"])
        reply = await self.route(stage, text="hi", address="352")
        self.assertEqual(reply["result"], "sent")
        self.assertEqual(stage.answers, [])

    async def test_a_bad_route_frame_is_refused(self):
        for bad in ({"text": ""}, {"text": 3}, {"text": "hi", "via": "email"},
                    {"text": "hi", "address": "abc"}, {"text": "hi", "address": 57},
                    {"text": "hi", "pinned": "nope"}, {"text": "hi", "ref": "x" * 40},
                    {"text": "hi", "ref": "a b"}, {"text": "x" * 4001}):
            with self.assertRaises(ValueError, msg=bad):
                await self.route(**bad)


class SistersFrameTests(unittest.TestCase):
    def test_the_page_sees_who_is_listening_and_how_to_reach_them(self):
        registry = SisterRegistry()
        registry.register(info(A, "352", channel=True), lambda m: None)
        registry.register(info(B, "OPS-57", paseo=PASEO_ID), lambda m: None)
        frame = sisters_frame(registry, chat=False)
        self.assertEqual(frame, {"type": "sisters", "chat": False, "sisters": [
            {"session": A, "label": "Yidhari Claude Code · feat/352-x", "ticket": "352",
             "source": "Claude Code", "adapter": "channel"},
            {"session": B, "label": "Yidhari Claude Code · feat/OPS-57-x", "ticket": "OPS-57",
             "source": "Claude Code", "adapter": "paseo"},
        ]})

    def test_watchers_hear_every_change_until_they_stop(self):
        registry = SisterRegistry()
        changes = []
        stop = registry.watch(lambda: changes.append(len(registry.list())))
        handle = registry.register(info(A, "352"), lambda m: None)
        registry.update(handle, {"ticket": "353"})
        registry.spoke(A)  # speaking is not a change to the list
        registry.unregister(handle)
        stop()
        registry.register(info(B, "353"), lambda m: None)
        self.assertEqual(changes, [1, 1, 0])


class BubbleLabelTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_listening_sister_s_bubbles_carry_her_label(self):
        ticks = iter(range(0, 10_000, 60))  # a minute apart, clear of the rate limit
        router = AgentRouter(CATALOG, clock=lambda: next(ticks))
        events = []

        async def send(event):
            events.append(event)

        stage = Stage(send, worker=None, catalog=CATALOG)
        self.addAsyncCleanup(stage.close)
        router.attach(stage)
        router.sisters.register(info(A, "353"), lambda m: None)
        await router.handle({"tool": "say", "source": "Claude Code", "text": "Hi", "session": A})
        await router.handle({"tool": "say", "source": "Codex", "text": "Hi", "session": B})
        says = [e for e in events if e.get("kind") == "say"]
        self.assertEqual(says[0]["label"], "Yidhari Claude Code · feat/353-x")
        self.assertNotIn("label", says[1])


class RouteFrameOverWebSocketTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_page_routes_a_message_to_a_listening_sister(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve as ws_serve

        router = AgentRouter(CATALOG)
        args = Namespace(mode="agent", agent_router=router)

        async def handler(ws):
            await handle_connection(ws, args, CATALOG)

        async def next_frame(ws, kind):
            while True:
                frame = json.loads(await asyncio.wait_for(ws.recv(), 2))
                if frame.get("type") == kind:
                    return frame

        async with ws_serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as ws:
                self.assertEqual(await next_frame(ws, "sisters"),
                                 {"type": "sisters", "chat": False, "sisters": []})
                pushed = []
                router.sisters.register(info(A, "353", channel=True), pushed.append)
                frame = await next_frame(ws, "sisters")
                self.assertEqual([s["label"] for s in frame["sisters"]], ["Yidhari Claude Code · feat/353-x"])
                await ws.send(json.dumps({"type": "route", "ref": "r7", "text": "Hi there",
                                          "via": "voice", "address": "353"}))
                routed = await next_frame(ws, "routed")
                self.assertEqual((routed["ref"], routed["result"]), ("r7", "sent"))
                self.assertEqual([(m["text"], m["via"]) for m in pushed], [("Hi there", "voice")])
                await ws.send(json.dumps({"type": "route", "text": ""}))  # dropped, not fatal
                await ws.send(json.dumps({"type": "route", "ref": "r8", "text": "again", "via": "typed"}))
                self.assertEqual((await next_frame(ws, "routed"))["ref"], "r8")


if __name__ == "__main__":
    unittest.main()
