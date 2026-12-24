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

    def test_a_crash_is_recorded_with_a_safe_error_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text("first line\n" + SECRET_LOG + "RuntimeError: " + "x" * 1000 + "\n\n")
            self.health.record("Kokoro", "crashed", code=3, log_path=log)
            event = self.health.recent()[-1]
        self.assertEqual((event["worker"], event["event"], event["code"]), ("Kokoro", "crashed", 3))
        self.assertEqual(event["error"], "RuntimeError")  # #350 review: a type, never log text
        self.assertLessEqual(len(event["error"]), MAX_LOG_LINE)
        self.assertIn("age_seconds", event)

    def test_secrets_and_paths_never_reach_the_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text(SECRET_LOG)
            self.health.record("Applio", "crashed", code=1, log_path=log)
        text = json.dumps(self.health.recent())
        self.assertNotIn("ghp_", text)
        self.assertNotIn("/home/someone", text)
        self.assertNotIn("boom", text, "unrecognised log text is left out (#350 review)")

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


# --- #350 review ---------------------------------------------------------------

LEAKS = ("SYNTHETIC_VALUE", "models/voice", "some one", "private dir", "model.pth", "LONGKEY_SECRET")


class ReviewSafeSummaryTests(unittest.TestCase):
    def event_for(self, text):
        health = WorkerHealth(Clock())
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text(text)
            health.record("Applio", "crashed", code=1, log_path=log)
        return health.recent()[-1]

    def test_unrecognised_log_text_never_reaches_diagnostics(self):
        for line in ('{"api_key": "SYNTHETIC_VALUE"}',
                     "could not open models/voice v2/model.pth",
                     "missing /home/some one/private dir/model.pth",
                     "LONGKEY_SECRET=" + "x" * 10000):
            with self.subTest(line=line[:30]):
                event = self.event_for(line + "\n")
                text = json.dumps(event)
                for leak in LEAKS:
                    self.assertNotIn(leak, text)
                self.assertNotIn("last_log", event)

    def test_only_an_exception_type_is_kept(self):
        event = self.event_for('Traceback (most recent call last):\n  File "/x/y.py"\n'
                               'FileNotFoundError: [Errno 2] models/voice v2/model.pth SYNTHETIC_VALUE\n')
        self.assertEqual(event["error"], "FileNotFoundError")
        for leak in LEAKS:
            self.assertNotIn(leak, json.dumps(event))

    def test_a_tail_that_starts_mid_line_is_not_read(self):
        # The exception name sits on a line that the 4 KiB tail cuts in half.
        event = self.event_for("OSError: " + "y" * 5000 + "\n")
        self.assertNotIn("error", event)


def counting_spawns(test):
    calls = []
    real = asyncio.create_subprocess_exec

    async def spawn(*args, **kwargs):
        calls.append(args)
        return await real(*args, **kwargs)

    patcher = patch("asyncio.create_subprocess_exec", spawn)
    patcher.start()
    test.addCleanup(patcher.stop)
    return calls


class ReviewStartFailureTests(unittest.IsolatedAsyncioTestCase):
    def worker(self, tmp, command, clock, name="Kokoro", health=None):
        return ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name=name, command=command,
                            log_path=Path(tmp) / f"{name}.log", health=health or WorkerHealth(clock))

    async def test_spawn_errors_count_and_trip_the_backoff(self):
        calls = counting_spawns(self)
        with tempfile.TemporaryDirectory() as tmp:
            clock = Clock()
            worker = self.worker(tmp, [str(Path(tmp) / "no-such-python")], clock)
            for _ in range(MAX_CRASHES - 1):
                with self.assertRaises(OSError):
                    await worker.start()
            with self.assertRaises(WorkerUnavailable, msg="the triggering start says unavailable"):
                await worker.start()
            with self.assertRaises(WorkerUnavailable):
                await worker.start()
            self.assertEqual(len(calls), MAX_CRASHES, "the fourth launch is suppressed")
            kinds = [e["event"] for e in worker.health.recent()]
            self.assertEqual(kinds.count("start-failed"), MAX_CRASHES)
            clock.now += BACKOFF + 1
            worker.command = [sys.executable, "-c", crash_script(0)]
            try:
                await worker.start()
                self.assertTrue(worker.alive(), "recovers after the backoff")
            finally:
                await worker.close()

    async def test_the_third_bad_handshake_raises_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp, [sys.executable, "-c", 'print(\'{"ready": false}\')'], Clock())
            for _ in range(MAX_CRASHES - 1):
                with self.assertRaises(RuntimeError) as caught:
                    await worker.start()
                self.assertNotIsInstance(caught.exception, WorkerUnavailable)
            with self.assertRaises(WorkerUnavailable):
                await worker.request("hello", Path(tmp) / "in.wav", Path(tmp) / "out.wav")
            self.assertIsNone(worker.process)

    async def test_a_nested_kokoro_failure_is_counted_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock = Clock()
            parent = self.worker(tmp, [sys.executable, "-c", crash_script(0)], clock, name="Applio")
            parent.kokoro = self.worker(tmp, [str(Path(tmp) / "no-such-python")], clock,
                                        health=parent.health)
            with self.assertRaises(OSError):
                await parent.start()
            events = parent.health.recent()
            self.assertEqual([(e["worker"], e["event"]) for e in events], [("Kokoro", "start-failed")])
            await parent.close()

    async def test_a_cancelled_start_is_not_a_failure_and_reaps_the_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = "import sys; sys.stdin.readline()"  # silent: never says ready
            worker = self.worker(tmp, [sys.executable, "-c", script], Clock())
            task = asyncio.create_task(worker.start())
            for _ in range(100):
                if worker.process is not None:
                    break
                await asyncio.sleep(0.02)
            child = worker.process
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(worker.health.recent(), [])
            self.assertIsNone(worker.process, "the partial process is dropped")
            self.assertIsNotNone(child.returncode, "the silent child is reaped, not left running")
            worker.command = [sys.executable, "-c", crash_script(0)]
            try:
                await worker.start()
                self.assertTrue(worker.alive(), "a later start succeeds")
            finally:
                await worker.close()

    async def test_a_silent_child_hits_the_startup_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = "import sys; sys.stdin.readline()"
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Kokoro",
                                  command=[sys.executable, "-c", script],
                                  log_path=Path(tmp) / "Kokoro.log", start_timeout=0.3)
            with self.assertRaisesRegex(RuntimeError, "did not become ready"):
                await asyncio.wait_for(worker.start(), 5)
            self.assertIsNone(worker.process)
            self.assertEqual([e["event"] for e in worker.health.recent()], ["start-failed"])

    def test_the_default_startup_deadline_allows_cold_model_loads(self):
        from controller.speech import START_TIMEOUT
        self.assertGreaterEqual(START_TIMEOUT, 120)

    async def test_an_oversized_ready_line_counts_as_a_failed_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = "print('x' * 300000, flush=True)"
            worker = self.worker(tmp, [sys.executable, "-c", script], Clock())
            for _ in range(MAX_CRASHES - 1):
                with self.assertRaises(RuntimeError):
                    await worker.start()
            with self.assertRaises(WorkerUnavailable):
                await worker.start()
            self.assertEqual([e["event"] for e in worker.health.recent()].count("start-failed"), MAX_CRASHES)


class ReviewReaderTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_malformed_reply_id_settles_the_request_and_counts_the_crash(self):
        script = ("import json,sys\n"
                  'print(json.dumps({"ready": True}), flush=True)\n'
                  "sys.stdin.readline()\n"
                  'print(json.dumps({"id": []}), flush=True)\n'
                  'print("not json", flush=True)\n'
                  'print(json.dumps([1, 2]), flush=True)\n')
        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", script],
                                  log_path=Path(tmp) / "worker.log")
            try:
                with self.assertRaises(RuntimeError):
                    await asyncio.wait_for(
                        worker.request("hello", Path(tmp) / "in.wav", Path(tmp) / "out.wav"), 5)
                self.assertEqual(worker.pending, {})
                self.assertEqual([e["event"] for e in worker.health.recent()], ["crashed"])
            finally:
                await worker.close()

    async def test_an_oversized_reply_settles_the_request_and_counts_the_crash(self):
        script = ("import json,sys\n"
                  'print(json.dumps({"ready": True}), flush=True)\n'
                  "sys.stdin.readline()\n"
                  "print('y' * 300000, flush=True)\n"
                  "sys.stdin.readline()\n")
        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", script],
                                  log_path=Path(tmp) / "worker.log")
            try:
                with self.assertRaises(RuntimeError):
                    await asyncio.wait_for(
                        worker.request("hello", Path(tmp) / "in.wav", Path(tmp) / "out.wav"), 5)
                self.assertEqual(worker.pending, {})
                self.assertIn("crashed", [e["event"] for e in worker.health.recent()])
            finally:
                await worker.close()

    async def test_a_read_error_settles_pending_requests(self):
        async def broken():
            raise ValueError("Separator is not found, and chunk exceed the limit")

        async def exited():
            return 1

        class Process:
            returncode = 1
            stdout = type("Stdout", (), {"readline": staticmethod(broken)})()
            wait = staticmethod(exited)

        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", crash_script(0)],
                                  log_path=Path(tmp) / "worker.log")
            future = asyncio.get_running_loop().create_future()
            pending = {"abc": future}
            await worker._read(Process(), pending)
        self.assertTrue(future.done())
        self.assertIsInstance(future.exception(), RuntimeError)
        self.assertEqual(pending, {})
        self.assertEqual([e["event"] for e in worker.health.recent()], ["crashed"])


class ReviewMcpDisclosureTests(DiagnosticsTests):
    async def test_the_marker_never_reaches_the_mcp_response(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            log.write_text('{"api_key": "SYNTHETIC_VALUE"}\nmissing models/voice v2/model.pth\n')
            self.health.record("Applio", "crashed", code=1, log_path=log)
        raw = await self.router.handle({"tool": "get_utterance_status", "session": SESSION})
        for leak in LEAKS:
            self.assertNotIn(leak, raw)


# Round 2 of the #350 review: a live worker that never answers a request.
REPLYING = (
    "import json,sys,time\n"
    "delay = float(sys.argv[1]) if len(sys.argv) > 1 else 0\n"
    'print(json.dumps({"ready": True}), flush=True)\n'
    "for line in sys.stdin:\n"
    "    request = json.loads(line)\n"
    '    if "id" not in request: continue\n'
    '    if request["text"] == "garble":\n'
    '        print(json.dumps({"id": []}), flush=True); continue\n'
    '    if request["text"] == "silent": continue\n'
    "    time.sleep(delay)\n"
    '    print(json.dumps({"id": request["id"], "ok": True, "said": request["text"]}), flush=True)\n'
)


class ReviewReplyDeadlineTests(unittest.IsolatedAsyncioTestCase):
    def worker(self, tmp, delay=0, timeout=0.3, clock=None):
        return ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                            command=[sys.executable, "-c", REPLYING, str(delay)],
                            log_path=Path(tmp) / "worker.log", reply_timeout=timeout,
                            health=WorkerHealth(clock or Clock()))

    async def ask(self, worker, tmp, text):
        return await asyncio.wait_for(
            worker.request(text, Path(tmp) / "in.wav", Path(tmp) / "out.wav"), 5)

    async def assert_gives_up(self, text):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp)
            try:
                with self.assertRaisesRegex(RuntimeError, "did not reply"):
                    await self.ask(worker, tmp, text)
                self.assertEqual(worker.pending, {})
                self.assertEqual([e["event"] for e in worker.health.recent()], ["unresponsive"],
                                 "counted once, not also as a crash")
                self.assertFalse(worker.alive(), "the stuck worker is stopped")
                message = await self.ask(worker, tmp, "hello")
                self.assertEqual(message["said"], "hello", "the next request restarts it")
            finally:
                await worker.close()

    async def test_a_malformed_reply_from_a_live_worker_times_out(self):
        await self.assert_gives_up("garble")

    async def test_no_reply_from_a_live_worker_times_out(self):
        await self.assert_gives_up("silent")

    async def test_repeated_timeouts_trip_the_backoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp)
            try:
                for _ in range(MAX_CRASHES - 1):
                    with self.assertRaisesRegex(RuntimeError, "did not reply"):
                        await self.ask(worker, tmp, "silent")
                with self.assertRaises(WorkerUnavailable):
                    await self.ask(worker, tmp, "silent")
            finally:
                await worker.close()

    async def test_queued_requests_get_the_deadline_from_the_last_reply(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp, delay=0.2, timeout=0.35)
            try:
                replies = await asyncio.gather(*(self.ask(worker, tmp, t) for t in ("a", "b", "c")))
                self.assertEqual([r["said"] for r in replies], ["a", "b", "c"])
                self.assertEqual(worker.health.recent(), [])
            finally:
                await worker.close()

    async def test_a_cancelled_request_is_cleaned_up_and_its_late_reply_is_not_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp, delay=0.2, timeout=2)
            try:
                await worker.start()
                first = asyncio.create_task(self.ask(worker, tmp, "first"))
                await asyncio.sleep(0.05)
                first.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await first
                self.assertEqual(worker.pending, {}, "the cancelled entry is removed")
                second = await self.ask(worker, tmp, "second")
                self.assertEqual(second["said"], "second")
                self.assertEqual(worker.health.recent(), [], "a caller cancel is not a crash")
                self.assertTrue(worker.alive())
            finally:
                await worker.close()

    def test_the_default_reply_deadline_allows_slow_sentences(self):
        from controller.speech import REPLY_TIMEOUT
        self.assertGreaterEqual(REPLY_TIMEOUT, 60)


class ReviewThreadTests(unittest.IsolatedAsyncioTestCase):
    async def test_an_applio_restart_keeps_a_healthy_kokoro_running(self):
        with tempfile.TemporaryDirectory() as tmp:
            health = WorkerHealth(Clock())
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", REPLYING],
                                  log_path=Path(tmp) / "applio.log", health=health)
            worker.kokoro = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Kokoro",
                                         command=[sys.executable, "-c", REPLYING],
                                         log_path=Path(tmp) / "kokoro.log", health=health)
            try:
                await worker.start()
                kokoro = worker.kokoro.process
                worker.process.kill()
                await asyncio.wait_for(worker.reader, 5)
                await worker.start()
                self.assertIs(worker.kokoro.process, kokoro, "Kokoro was not restarted")
                self.assertEqual([(e["worker"], e["event"]) for e in health.recent()],
                                 [("Applio", "crashed"), ("Applio", "restarted")])
            finally:
                await worker.close()

    async def test_a_failed_start_keeps_the_exit_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", "import sys; sys.exit(4)"],
                                  log_path=Path(tmp) / "worker.log", health=WorkerHealth(Clock()))
            with self.assertRaises(RuntimeError):
                await worker.start()
            self.assertEqual(worker.health.recent()[0]["code"], 4)

    async def test_a_close_after_the_worker_closed_its_output_is_a_crash(self):
        async def eof():
            return b""

        async def exited():
            return 6

        class Stdin:
            def close(self):
                pass

        class Process:
            returncode = None  # not reaped yet, but its output has already ended
            stdin = Stdin()
            stdout = type("Stdout", (), {"readline": staticmethod(eof),
                                         "at_eof": staticmethod(lambda: True)})()
            wait = staticmethod(exited)

            def kill(self):
                pass

        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", REPLYING],
                                  log_path=Path(tmp) / "worker.log", health=WorkerHealth(Clock()))
            process = Process()
            worker.process = process
            worker.reader = asyncio.create_task(worker._read(process, {}))
            await worker.close()
        self.assertEqual([e["event"] for e in worker.health.recent()], ["crashed"])

    async def test_sentences_skip_synthesis_while_backing_off(self):
        health = WorkerHealth(Clock())
        for _ in range(MAX_CRASHES):
            health.record("Kokoro", "crashed")
        worker = type("Worker", (), {"health": health})()
        calls, sent = [], []

        async def send(event):
            sent.append(event)

        async def synthesise(segment, worker, run=None):
            calls.append(segment.text)
            raise WorkerUnavailable(health.message())

        queue = asyncio.Queue()
        for text in ("One.", "Two.", "Three."):
            queue.put_nowait(Segment(text))
        queue.put_nowait(None)
        with patch("controller.speech.synthesise", synthesise), \
             self.assertLogs("controller.bridge", "WARNING") as logs:
            await speak_segments(queue, send, worker, "run-1")
        self.assertEqual(calls, [], "no synthesis is attempted while backing off")
        self.assertEqual(len([e for e in sent if e["type"] == "notice"]), 1)
        self.assertEqual(len(logs.records), 1, "one warning per reply, not one per sentence")


# Round 3 of the #350 review: every request has a finite bound, whatever else the worker sends.
CHATTY = (
    "import json,sys,threading,time\n"
    'print(json.dumps({"ready": True}), flush=True)\n'
    "lock = threading.Lock()\n"
    "def chatter():\n"
    "    while True:\n"
    "        with lock: print(json.dumps({'id': 'unrelated', 'ok': True}), flush=True)\n"
    "        time.sleep(0.04)\n"
    "threading.Thread(target=chatter, daemon=True).start()\n"
    "for line in sys.stdin:\n"
    "    request = json.loads(line)\n"
    '    if request.get("text") == "silent": continue\n'
    "    with lock: print(json.dumps({'id': request['id'], 'ok': True}), flush=True)\n"
)


class ReviewFiniteBoundTests(unittest.IsolatedAsyncioTestCase):
    def worker(self, tmp, script):
        return ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                            command=[sys.executable, "-c", script],
                            log_path=Path(tmp) / "worker.log", reply_timeout=0.2,
                            health=WorkerHealth(Clock()))

    async def test_unrelated_replies_do_not_extend_the_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp, CHATTY)
            try:
                with self.assertRaisesRegex(RuntimeError, "did not reply"):
                    await asyncio.wait_for(
                        worker.request("silent", Path(tmp) / "in.wav", Path(tmp) / "out.wav"), 3)
            finally:
                await worker.close()

    async def test_sibling_replies_do_not_keep_a_silent_request_waiting(self):
        with tempfile.TemporaryDirectory() as tmp:
            worker = self.worker(tmp, CHATTY)
            await worker.start()
            stop = asyncio.Event()

            async def siblings():
                while not stop.is_set():
                    try:
                        await worker.request("hello", Path(tmp) / "in.wav", Path(tmp) / "out.wav")
                    except Exception:
                        pass
                    await asyncio.sleep(0.05)

            chatter = asyncio.create_task(siblings())
            try:
                with self.assertRaisesRegex(RuntimeError, "did not reply"):
                    await asyncio.wait_for(
                        worker.request("silent", Path(tmp) / "in.wav", Path(tmp) / "out.wav"), 3)
            finally:
                stop.set()
                await chatter
                await worker.close()


class ReviewReapTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_killed_worker_with_a_full_output_pipe_is_reaped(self):
        # The worker floods its output without a newline, so the pipe stays paused.
        script = ("import sys\n"
                  "sys.stdout.write('{\"ready\": true}' + ' ' * 400000); sys.stdout.flush()\n"
                  "import time; time.sleep(30)\n")
        with tempfile.TemporaryDirectory() as tmp:
            worker = ApplioWorker(ApplioSettings(applio_dir=Path(tmp)), name="Applio",
                                  command=[sys.executable, "-c", script],
                                  log_path=Path(tmp) / "worker.log", health=WorkerHealth(Clock()))
            with self.assertRaises(RuntimeError):
                await asyncio.wait_for(worker.start(), 10)
            self.assertIsNone(worker.process)
