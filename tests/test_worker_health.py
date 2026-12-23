"""Speech worker crashes, restarts and backoff (#349): recorded, bounded and never silent."""

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from controller.agent import AgentRouter, Stage
from controller.bridge import load_catalog, speak_segments
from controller.speech import ApplioSettings, ApplioWorker, Segment
from controller.worker_health import (
    BACKOFF,
    CRASH_WINDOW,
    MAX_CRASHES,
    MAX_EVENTS,
    MAX_LOG_LINE,
    WorkerHealth,
    WorkerUnavailable,
)

CATALOG = load_catalog()
SESSION = "a" * 16
SECRET_LOG = "boom: token=ghp_abcdefghijklmnopqrstuvwxyz0123 in /home/someone/private/model.pth\n"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class HealthTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.health = WorkerHealth(self.clock)

    def test_a_crash_is_recorded_with_a_redacted_capped_log_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text("first line\n" + SECRET_LOG + "x" * 1000 + " last words\n\n")
            self.health.record("Kokoro", "crashed", code=3, log_path=log)
            event = self.health.recent()[-1]
        self.assertEqual((event["worker"], event["event"], event["code"]), ("Kokoro", "crashed", 3))
        self.assertLessEqual(len(event["last_log"]), MAX_LOG_LINE)
        self.assertIn("age_seconds", event)

    def test_secrets_and_paths_never_reach_the_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text(SECRET_LOG)
            self.health.record("Applio", "crashed", code=1, log_path=log)
        text = json.dumps(self.health.recent())
        self.assertNotIn("ghp_", text)
        self.assertNotIn("/home/someone", text)
        self.assertIn("boom", text)

    def test_repeated_failures_back_off_then_recover(self):
        for _ in range(MAX_CRASHES - 1):
            self.health.record("Kokoro", "crashed", code=1)
        self.health.check("Kokoro")  # still allowed
        self.health.record("Kokoro", "start-failed")
        self.assertTrue(self.health.unavailable)
        with self.assertRaises(WorkerUnavailable) as caught:
            self.health.check("Kokoro")
        message = str(caught.exception)
        self.assertIn("Kokoro", message)
        self.assertIn("bridge terminal log", message)
        self.assertIn("backing-off", [e["event"] for e in self.health.recent()])
        self.clock.now += BACKOFF + 1
        self.assertFalse(self.health.unavailable)
        self.health.check("Kokoro")

    def test_spread_out_failures_do_not_back_off(self):
        for _ in range(MAX_CRASHES + 2):
            self.health.record("Kokoro", "crashed", code=1)
            self.clock.now += CRASH_WINDOW / (MAX_CRASHES - 1) + 1
        self.assertFalse(self.health.unavailable)

    def test_events_are_bounded(self):
        for n in range(MAX_EVENTS * 3):
            self.health.record("Applio", "restarted")
        self.assertEqual(len(self.health.recent()), MAX_EVENTS)


def crash_script(code):
    """A worker that starts, logs a line, and exits with code on its first request."""
    return (
        "import json,sys\n"
        f"sys.stderr.write({SECRET_LOG!r}); sys.stderr.flush()\n"
        'print(json.dumps({"ready": True}), flush=True)\n'
        "sys.stdin.readline()\n"
        f"sys.exit({code})\n"
    )


class WorkerCrashTests(unittest.IsolatedAsyncioTestCase):
    async def test_crash_restart_and_backoff_with_a_real_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock = Clock()
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Kokoro",
                                  command=[sys.executable, "-c", crash_script(3)],
                                  log_path=Path(tmp) / "worker.log",
                                  health=WorkerHealth(clock))
            try:
                for _ in range(MAX_CRASHES):
                    with self.assertRaises(RuntimeError):
                        await worker.request("hello", Path(tmp) / "in.wav", Path(tmp) / "out.wav")
                events = worker.health.recent()
                kinds = [e["event"] for e in events]
                self.assertEqual(kinds.count("crashed"), MAX_CRASHES)
                self.assertEqual(kinds.count("restarted"), MAX_CRASHES - 1)
                self.assertEqual(events[0]["code"], 3)
                self.assertNotIn("ghp_", json.dumps(events))
                self.assertTrue(worker.health.unavailable)
                with self.assertRaises(WorkerUnavailable):
                    await worker.start()
                self.assertIsNone(worker.process, "no restart while backing off")
                clock.now += BACKOFF + 1
                await worker.start()
                self.assertTrue(worker.alive(), "the first request after the backoff tries again")
            finally:
                await worker.close()

    async def test_a_clean_close_is_not_a_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", crash_script(0)],
                                  log_path=Path(tmp) / "worker.log")
            await worker.start()
            await worker.close()
            self.assertEqual(worker.health.recent(), [])

    async def test_the_nested_kokoro_worker_shares_the_parent_health(self):
        with tempfile.TemporaryDirectory() as tmp:
            settings = ApplioSettings(applio_dir=Path(tmp), tts_provider="kokoro")
            worker = ApplioWorker(settings)
            self.assertIs(worker.kokoro.health, worker.health)


class NoticeTests(unittest.IsolatedAsyncioTestCase):
    async def test_one_unavailable_notice_per_reply(self):
        sent = []

        async def send(event):
            sent.append(event)

        async def unavailable(segment, worker, run=None):
            raise WorkerUnavailable("Speech is unavailable: the Kokoro speech worker kept failing.")

        queue = asyncio.Queue()
        for text in ("One.", "Two.", "Three."):
            queue.put_nowait(Segment(text))
        queue.put_nowait(None)
        with patch("controller.speech.synthesise", unavailable), \
             self.assertLogs("controller.bridge", "WARNING"):
            spoken = await speak_segments(queue, send, object(), "run-1")
        notices = [e["text"] for e in sent if e["type"] == "notice"]
        self.assertEqual(spoken, 0)
        self.assertEqual(notices, ["Speech is unavailable: the Kokoro speech worker kept failing."])


class DiagnosticsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clock = Clock()
        self.health = WorkerHealth(self.clock)

        class Worker:
            health = self.health

        self.router = AgentRouter(CATALOG, clock=self.clock)

        async def send(event):
            pass

        self.stage = Stage(send, worker=Worker(), catalog=CATALOG)
        self.addAsyncCleanup(self.stage.close)
        self.router.attach(self.stage)

    async def diagnostics(self):
        return json.loads(await self.router.handle(
            {"tool": "get_utterance_status", "session": SESSION}))

    async def test_worker_events_and_unavailable_speech(self):
        self.health.record("Kokoro", "restarted")
        view = await self.diagnostics()
        self.assertEqual(view["speech"], "on")
        self.assertEqual([e["event"] for e in view["worker_events"]], ["restarted"])
        for _ in range(MAX_CRASHES):
            self.health.record("Kokoro", "crashed", code=1)
        view = await self.diagnostics()
        self.assertEqual(view["speech"], "unavailable")
        self.assertIn("backing-off", [e["event"] for e in view["worker_events"]])

    async def test_an_utterance_lost_to_backoff_names_the_worker(self):
        for _ in range(MAX_CRASHES):
            self.health.record("Kokoro", "crashed", code=1)

        async def silent(queue, send, worker, run=None, turn=None):
            while await queue.get() is not None:
                pass
            return 0

        with patch("controller.agent.speak_segments", silent):
            result = await self.router.handle({"tool": "say", "text": "Hi.", "session": SESSION})
            for _ in range(20):
                await asyncio.sleep(0)
        status = json.loads(await self.router.handle(
            {"tool": "get_utterance_status", "session": SESSION, "id": result.split()[1]}))
        self.assertEqual((status["state"], status["stage"]), ("failed", "synthesis"))
        self.assertIn("worker", status["message"])
        self.assertIn("backing off", status["message"])


if __name__ == "__main__":
    unittest.main()
