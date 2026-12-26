import asyncio
import json
import unittest
from argparse import Namespace
from unittest.mock import patch
from controller.bridge import (
    TagParser,
    load_catalog,
    system_prompt,
    llama_chunks,
    handle_connection,
    ORIGIN,
    DEMO,
)


class ParserTests(unittest.TestCase):
    def parse(self, chunks):
        parser = TagParser(load_catalog())
        events = [e for c in chunks for e in parser.feed(c)] + parser.finish()
        return "".join(e["text"] for e in events if e["type"] == "say"), [
            e for e in events if e["type"] == "expression"
        ]

    def test_default_weight_for_untagged_strength(self):
        # #351: a tag without :n takes default_weight; an explicit :n wins; 1.0 as before.
        def weights(**kw):
            parser = TagParser(load_catalog(), **kw)
            return [e["weight"] for e in parser.feed("[happy] a [happy:0.3] b [happy:0] c") if e["type"] == "expression"]
        self.assertEqual(weights(default_weight=0.5), [0.5, 0.3, 0.0])
        self.assertEqual(weights(), [1.0, 0.3, 0.0])

    def test_every_split(self):
        expected = self.parse([DEMO])
        for i in range(len(DEMO) + 1):
            self.assertEqual(self.parse([DEMO[:i], DEMO[i:]]), expected)
        self.assertEqual(self.parse(list(DEMO)), expected)
        self.assertEqual(
            [e["name"] for e in expected[1]], ["soft-smile", "thinking", "neutral"]
        )
        self.assertNotIn("[", expected[0])

    def test_invalid_and_clamp(self):
        text, events = self.parse(
            [
                "Hello [unknown][happy:nan][happy:inf][happy:2][sad:-1]",
                "[" + "x" * 500 + "] end [hap",
            ]
        )
        self.assertEqual(text, "Hello  end ")
        self.assertEqual([e["weight"] for e in events], [1, 0])

    def test_prompt(self):
        catalog = load_catalog()
        prompt = system_prompt(catalog)
        for name in catalog:
            self.assertIn("[" + name + "]", prompt)
        self.assertNotIn("笑い", prompt)


class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    # async def test_websocket_demo_origins(self):
    #     from websockets.asyncio.server import serve
    #     from websockets.asyncio.client import connect
    #     from websockets.exceptions import InvalidStatus

    #     async def fast_demo():
    #         yield "[soft-"
    #         yield "smile:0.6] Hello. [neutral]"

    #     args = Namespace(mode="demo")

    #     async def handler(ws):
    #         await handle_connection(ws, args, load_catalog())

    #     with patch("controller.bridge.demo_chunks", fast_demo):
    #         async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
    #             url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    #             for origin in [None, "https://example.com", "http://localhost:8770"]:
    #                 with self.assertRaises(InvalidStatus):
    #                     async with connect(url, origin=origin):
    #                         pass
    #             async with connect(url, origin=ORIGIN) as ws:
    #                 await ws.send("broken json")
    #                 await ws.send('{"type":"unknown"}')
    #                 for _ in range(2):
    #                     await ws.send('{"type":"start"}')
    #                     events = []
    #                     while True:
    #                         event = json.loads(await asyncio.wait_for(ws.recv(), 3))
    #                         events.append(event)
    #                         if event["type"] == "end":
    #                             break
    #                     self.assertEqual(
    #                         "".join(e["text"] for e in events if e["type"] == "say"),
    #                         " Hello. ",
    #                     )
    #                     self.assertEqual(events[-2]["name"], "neutral")

    async def test_llama_sse(self):
        import httpx

        chunks = ["[soft-", "smile:0.6]", " Hello"]
        body = (
            ": heartbeat\n\ndata: "
            + json.dumps(
                {"choices": [{"delta": {"reasoning_content": "private reasoning"}}]}
            )
            + "\n\n"
        )
        body += (
            "".join(
                "data: " + json.dumps({"choices": [{"delta": {"content": c}}]}) + "\n\n"
                for c in chunks
            )
            + "data: [DONE]"
        )

        def handler(request):
            self.assertEqual(request.url.path, "/v1/chat/completions")
            self.assertTrue(json.loads(request.content)["stream"])
            return httpx.Response(200, text=body)

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch("httpx.AsyncClient", return_value=client):
            self.assertEqual(
                [
                    c
                    async for c in llama_chunks(
                        "http://localhost:8080",
                        None,
                        [{"role": "user", "content": "Hi"}],
                    )
                ],
                chunks,
            )

    async def test_truncated_stream(self):
        import httpx

        client = httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda r: httpx.Response(200, text='data: {"choices":[]}\n\n')
            )
        )
        with patch("httpx.AsyncClient", return_value=client):
            with self.assertRaisesRegex(ValueError, "without"):
                _ = [
                    c
                    async for c in llama_chunks(
                        "http://localhost:8080",
                        None,
                        [{"role": "user", "content": "Hi"}],
                    )
                ]

    async def test_error_and_disconnect(self):
        from websockets.asyncio.server import serve
        from websockets.asyncio.client import connect

        async def broken(*args):
            raise ValueError("test upstream error")
            yield ""

        args = Namespace(
            mode="llm",
            llama_url="http://localhost:8080",
            model=None,
            prompt="Hi",
            context_tokens=65536,
        )

        async def handler(ws):
            await handle_connection(ws, args, load_catalog())

        with patch("controller.bridge.llama_chunks", broken):
            async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
                async with connect(
                    f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}",
                    origin=ORIGIN,
                ) as ws:
                    await ws.send('{"type":"start"}')
                    events = [
                        json.loads(await asyncio.wait_for(ws.recv(), 3))
                        for _ in range(4)
                    ]
                    self.assertEqual(events[-1]["type"], "error")
                    self.assertEqual(events[-2]["name"], "neutral")


class ChatPromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_chat_prompt_and_defaults(self):
        from websockets.asyncio.server import serve
        from websockets.asyncio.client import connect

        seen = []

        async def fake_llama(base_url, model, messages, on_reasoning=None, headers=None):
            seen.append(messages[-1]["content"])
            yield "[neutral] ok"

        args = Namespace(
            mode="llm",
            llama_url="http://localhost:8080",
            model=None,
            prompt="default prompt",
            context_tokens=65536,
        )

        async def handler(ws):
            await handle_connection(ws, args, load_catalog())

        with patch("controller.bridge.llama_chunks", fake_llama):
            async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
                url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
                async with connect(url, origin=ORIGIN) as ws:
                    # Invalid prompts are dropped without starting a response.
                    await ws.send(json.dumps({"type": "start", "prompt": ""}))
                    await ws.send(json.dumps({"type": "start", "prompt": "x" * 4001}))
                    await ws.send(json.dumps({"type": "start", "prompt": 42}))
                    # A chat prompt overrides the default; a bare start keeps it.
                    await ws.send(
                        json.dumps({"type": "start", "prompt": "hello yidhari"})
                    )
                    events = []
                    while True:
                        event = json.loads(await asyncio.wait_for(ws.recv(), 3))
                        events.append(event)
                        if event["type"] == "end":
                            break
                    self.assertEqual(
                        "".join(e["text"] for e in events if e["type"] == "say"), " ok"
                    )
                    await ws.send('{"type":"start"}')
                    while True:
                        event = json.loads(await asyncio.wait_for(ws.recv(), 3))
                        if event["type"] == "end":
                            break
        self.assertEqual(seen, ["hello yidhari", "default prompt"])


class GreetingSpeechTests(unittest.IsolatedAsyncioTestCase):
    """#129: the page-open greeting is spoken by the bridge, without the LLM."""

    async def test_greet_is_spoken_once_without_the_llm(self):
        from websockets.asyncio.server import serve
        from websockets.asyncio.client import connect

        spoken = []

        turns = []

        async def fake_speak(queue, send, worker, run=None, turn=None):
            turns.append(turn)
            while (segment := await queue.get()) is not None:
                spoken.append((segment.text.strip(), segment.expression))
            await send({"type": "spoken"})
            return len(spoken)

        async def no_llm(*args, **kwargs):
            raise AssertionError("a greeting must not reach the LLM")
            yield ""

        args = Namespace(
            mode="llm",
            llama_url="http://localhost:8080",
            model=None,
            prompt=None,
            context_tokens=65536,
            speech_worker=object(),
        )

        async def handler(ws):
            await handle_connection(ws, args, load_catalog())

        greet = {
            "type": "greet",
            "text": "Good evening! How was your day?",
            "mood": "soft-smile",
            "weight": 0.9,
        }
        with patch("controller.bridge.llama_chunks", no_llm), patch(
            "controller.bridge.speak_segments", fake_speak
        ):
            async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
                url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
                async with connect(url, origin=ORIGIN) as ws:
                    # Invalid greetings are dropped.
                    await ws.send(json.dumps({**greet, "mood": "evil"}))
                    await ws.send(json.dumps({**greet, "text": "x" * 501}))
                    await ws.send(json.dumps({**greet, "weight": "loud"}))
                    await ws.send(json.dumps(greet))
                    await ws.send(json.dumps(greet))  # once per connection
                    events = []
                    while not events or events[-1]["type"] != "spoken":
                        events.append(json.loads(await asyncio.wait_for(ws.recv(), 3)))
                    with self.assertRaises(asyncio.TimeoutError):
                        await asyncio.wait_for(ws.recv(), 0.3)
        self.assertEqual([e["type"] for e in events], ["turn", "spoken"])
        # #152: the greeting's turn is named so its bubble can be replayed.
        self.assertRegex(events[0]["id"], r"^[0-9a-f]{16}$")
        self.assertIs(events[0]["greeting"], True)
        self.assertEqual(turns, [events[0]["id"]])
        # The segmenter speaks it sentence by sentence, as with a chat reply.
        self.assertEqual(" ".join(text for text, _ in spoken), greet["text"])
        self.assertEqual({mood for _, mood in spoken}, {"soft-smile"})



class WakeGreetingTests(unittest.IsolatedAsyncioTestCase):
    """#352: "Hi Yidhari!" gets a fixed spoken reply from the bridge, without the LLM."""

    WAKE = {
        "type": "wake",
        "text": "Yes? I'm listening.",
        "mood": "attentive",
        "weight": 0.6,
        "action": "lean-in",
    }

    async def exchange(self, frames, interval=None):
        """Send frames (waiting for each spoken reply) and return what was spoken, per turn."""
        from websockets.asyncio.server import serve
        from websockets.asyncio.client import connect

        spoken = []

        async def fake_speak(queue, send, worker, run=None, turn=None):
            clips = []
            while (segment := await queue.get()) is not None:
                clips.append((segment.text.strip(), segment.expression, segment.action))
            spoken.append(clips)
            await send({"type": "spoken"})
            return len(clips)

        async def no_llm(*args, **kwargs):
            raise AssertionError("a wake reply must not reach the LLM")
            yield ""

        args = Namespace(mode="llm", llama_url="http://localhost:8080", model=None, prompt=None,
                         context_tokens=65536, speech_worker=object())

        async def handler(ws):
            await handle_connection(ws, args, load_catalog())

        patches = [patch("controller.bridge.llama_chunks", no_llm),
                   patch("controller.bridge.speak_segments", fake_speak)]
        if interval is not None:
            patches.append(patch("controller.bridge.WAKE_INTERVAL", interval))
        for p in patches:
            p.start()
        self.addCleanup(lambda: [p.stop() for p in patches])
        events = []
        async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as ws:
                for frame, expect_speech in frames:
                    await ws.send(json.dumps(frame))
                    if expect_speech:
                        while True:
                            event = json.loads(await asyncio.wait_for(ws.recv(), 3))
                            events.append(event)
                            if event["type"] == "spoken":
                                break
                with self.assertRaises(asyncio.TimeoutError):
                    await asyncio.wait_for(ws.recv(), 0.3)
        return spoken, events

    async def test_a_wake_is_spoken_with_its_mood_and_gesture(self):
        spoken, events = await self.exchange([(self.WAKE, True)])
        # Spoken sentence by sentence, as a chat reply; the gesture starts with the first words.
        self.assertEqual(spoken, [[("Yes?", "attentive", "lean-in"), ("I'm listening.", "attentive", None)]])
        # Its turn is marked like the greeting's, so the page binds it to the wake bubble.
        self.assertEqual([e["type"] for e in events], ["turn", "spoken"])
        self.assertIs(events[0]["greeting"], True)

    async def test_the_gesture_is_optional(self):
        frame = {key: value for key, value in self.WAKE.items() if key != "action"}
        spoken, _ = await self.exchange([(frame, True)])
        self.assertEqual(spoken, [[("Yes?", "attentive", None), ("I'm listening.", "attentive", None)]])

    async def test_invalid_wakes_are_dropped(self):
        bad = [
            {**self.WAKE, "mood": "evil"},
            {**self.WAKE, "text": "x" * 501},
            {**self.WAKE, "text": "  "},
            {**self.WAKE, "weight": "loud"},
            {**self.WAKE, "action": "no-such-gesture"},
            {**self.WAKE, "action": "sneeze"},  # not speech-safe
            {**self.WAKE, "action": 7},
        ]
        spoken, _ = await self.exchange([(frame, False) for frame in bad])
        self.assertEqual(spoken, [])

    async def test_wakes_are_not_once_per_page_like_the_greeting(self):
        greet = {"type": "greet", "text": "Good evening!", "mood": "soft-smile", "weight": 0.9}
        spoken, _ = await self.exchange([(greet, True), (self.WAKE, True), (self.WAKE, True)], interval=0)
        self.assertEqual(len(spoken), 3)

    async def test_wakes_closer_together_than_the_interval_are_ignored(self):
        spoken, _ = await self.exchange([(self.WAKE, True), (self.WAKE, False)])
        self.assertEqual(len(spoken), 1)


if __name__ == "__main__":
    unittest.main()
