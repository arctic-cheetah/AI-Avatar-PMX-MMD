"""Opt-in voice options the renderer can switch at run time (#314: question rise fill)."""

import asyncio
import json
import unittest
from argparse import Namespace

from controller.bridge import build_parser, handle_connection, load_catalog, speech_settings
from controller.speech import ApplioSettings

ORIGIN = "http://127.0.0.1:8000"


class VoiceFrameTests(unittest.IsolatedAsyncioTestCase):
    async def test_renderer_queries_sets_and_resets_the_fill_for_every_page(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve

        settings = ApplioSettings()
        args = Namespace(mode="demo", prompt=None, speech_settings=settings, question_pitch_fill=False)

        async def handler(ws):
            await handle_connection(ws, args, load_catalog())

        async def recv(ws):
            return json.loads(await asyncio.wait_for(ws.recv(), 3))

        async with serve(handler, "127.0.0.1", 0, origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as a, connect(url, origin=ORIGIN) as b:
                # No stored choice only asks: off by default, and nobody is reset.
                await b.send(json.dumps({"type": "voice"}))
                self.assertEqual(await recv(b), {"type": "voice", "questionPitchFill": False})

                # Switching it on reaches every page and the next sentence's settings.
                await a.send(json.dumps({"type": "voice", "questionPitchFill": True}))
                self.assertEqual(await recv(a), {"type": "voice", "questionPitchFill": True})
                self.assertEqual(await recv(b), {"type": "voice", "questionPitchFill": True})
                self.assertTrue(settings.question_pitch_fill)

                # Only booleans or null are accepted; others are dropped without a reply.
                for bad in ("on", 1, [True]):
                    await a.send(json.dumps({"type": "voice", "questionPitchFill": bad}))
                await b.send(json.dumps({"type": "voice"}))
                self.assertEqual(await recv(b), {"type": "voice", "questionPitchFill": True})

                # null returns everyone to the launch flag.
                await b.send(json.dumps({"type": "voice", "questionPitchFill": None}))
                self.assertEqual(await recv(a), {"type": "voice", "questionPitchFill": False})
                self.assertEqual(await recv(b), {"type": "voice", "questionPitchFill": False})
                self.assertFalse(settings.question_pitch_fill)

                # Speech buffering frames are unchanged by the new option.
                await a.send(json.dumps({"type": "settings"}))
                self.assertEqual(await recv(a), {"type": "settings", "speechBuffering": "stream"})

    async def test_null_returns_to_a_launch_flag_that_was_on(self):
        from websockets.asyncio.client import connect
        from websockets.asyncio.server import serve

        args = build_parser().parse_args(["--mode", "demo", "--speech", "--tts", "kokoro", "--question-pitch-fill"])
        settings = speech_settings(args)
        settings.question_pitch_fill = False
        args.speech_settings = settings

        async with serve(lambda ws: handle_connection(ws, args, load_catalog()), "127.0.0.1", 0,
                         origins=[ORIGIN]) as server:
            url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
            async with connect(url, origin=ORIGIN) as a:
                await a.send(json.dumps({"type": "voice", "questionPitchFill": None}))
                reply = json.loads(await asyncio.wait_for(a.recv(), 3))
                self.assertEqual(reply, {"type": "voice", "questionPitchFill": True})
                self.assertTrue(settings.question_pitch_fill)


if __name__ == "__main__":
    unittest.main()
