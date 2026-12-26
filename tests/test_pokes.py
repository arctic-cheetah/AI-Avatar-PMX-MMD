"""#391. Exercise the real bridge loop with a local, queue-backed page."""

import asyncio
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from argparse import Namespace
from unittest.mock import AsyncMock, patch

from controller.bridge import handle_connection, load_catalog


class Page:
    def __init__(self):
        self.requests = asyncio.Queue()
        self.events = asyncio.Queue()

    def __aiter__(self):
        return self

    async def __anext__(self):
        frame = await self.requests.get()
        if frame is None:
            raise StopAsyncIteration
        return json.dumps(frame)

    async def send(self, frame):
        self.events.put_nowait(json.loads(frame))

    async def next(self):
        return await asyncio.wait_for(self.events.get(), 0.5)


class PokeTests(unittest.IsolatedAsyncioTestCase):
    async def connect(self, worker):
        from controller.poke_cache import PokeCache

        self.directory = Path(self.enterContext(TemporaryDirectory()))
        if worker:
            worker = Namespace(settings=Namespace(tts_provider="edge"))
            self.enterContext(patch("controller.pokes.PokeCache", return_value=PokeCache(worker.settings, self.directory)))
        page = Page()
        args = Namespace(mode="demo", speech_worker=worker)
        task = asyncio.create_task(handle_connection(page, args, load_catalog()))

        async def close():
            page.requests.put_nowait(None)
            await task

        self.addAsyncCleanup(close)
        page.requests.put_nowait({"type": "pokes"})
        return page

    async def test_no_speech_no_pokes(self):
        page = await self.connect(None)
        self.assertEqual(await page.next(), {"type": "pokes", "ready": False})

    async def test_only_fixed_lines_retry_after_failure_then_reuse_the_clip(self):
        page = await self.connect(object())
        self.assertTrue((await page.next())["ready"])
        clip = "abcd012345678901"
        for ext in ("wav", "visemes.json"):
            (self.directory / f"{clip}.{ext}").write_bytes(b"test")
        with patch("controller.speech.synthesise", side_effect=[RuntimeError(), (clip, {})]) as synth:
            page.requests.put_nowait({"type": "poke", "region": "invalid", "ref": 9})
            for ref, expected in enumerate([None, clip, clip], 1):
                page.requests.put_nowait({"type": "poke", "region": "nose", "ref": ref, "text": "ignored"})
                self.assertEqual(await page.next(), {"type": "poke", "ref": ref, "id": expected})
            self.assertEqual(synth.await_count, 2)
            segment = synth.await_args.args[0]
            self.assertEqual((segment.text, segment.expression), ("Hey!", "surprised"))

    async def test_reset_cancels_preparation_and_does_not_play_late(self):
        page = await self.connect(object())
        await page.next()
        started, cancelled = asyncio.Event(), asyncio.Event()

        async def slow(*args, **kwargs):
            started.set()
            try:
                await asyncio.Future()
            finally:
                cancelled.set()

        with patch("controller.speech.synthesise", slow):
            page.requests.put_nowait({"type": "poke", "region": "cheek", "ref": 1})
            await asyncio.wait_for(started.wait(), 0.5)
            page.requests.put_nowait({"type": "reset"})
            self.assertEqual((await page.next())["type"], "reset")
            await asyncio.wait_for(cancelled.wait(), 0.5)

    async def test_agent_queue_releases_even_after_failed_synthesis(self):
        from controller.agent import Stage

        idle = asyncio.Event()
        stage = Stage(AsyncMock(), object(), load_catalog())
        self.addAsyncCleanup(stage.close)
        stage.on_idle = AsyncMock(side_effect=idle.set)
        stage._speak = AsyncMock(side_effect=RuntimeError())
        stage.enqueue({"tool": "say"})
        stage.enqueue({"tool": "say"})
        await asyncio.wait_for(idle.wait(), 0.5)
        self.assertEqual(stage.pending, 0)
        stage.on_idle.assert_awaited_once()

    async def test_only_local_voice_warms_in_background_and_yields_to_chat(self):
        from controller.pokes import Pokes

        started = asyncio.Event()

        async def slow(*args, **kwargs):
            started.set()
            await asyncio.Future()

        worker = Namespace(settings=Namespace(tts_provider="kokoro"))
        with patch("controller.speech.synthesise", slow):
            pokes = Pokes(AsyncMock(), worker)
            pokes.subscribed = True
            await pokes.status(True)
            await asyncio.wait_for(started.wait(), 2)
            await pokes.status(False)
            await asyncio.sleep(0)
            self.assertTrue(pokes.warmup.cancelled())
            worker.settings.tts_provider = "edge"
            await pokes.status(True)
            self.assertTrue(pokes.warmup.cancelled())

    async def test_greeting_blocks_requests_until_synthesis_finishes(self):
        page = await self.connect(object())
        await page.next()
        release = asyncio.Event()

        async def speak(*args, **kwargs):
            await release.wait()

        with patch("controller.bridge.speak_segments", speak):
            page.requests.put_nowait({"type": "greet", "text": "Hi", "mood": "happy", "weight": 1})
            self.assertEqual(await page.next(), {"type": "pokes", "ready": False})
            self.assertEqual((await page.next())["type"], "turn")
            page.requests.put_nowait({"type": "poke", "region": "hand", "ref": 8})
            self.assertEqual(await page.next(), {"type": "poke", "ref": 8, "id": None})
            release.set()
            self.assertEqual(await page.next(), {"type": "pokes", "ready": True})
