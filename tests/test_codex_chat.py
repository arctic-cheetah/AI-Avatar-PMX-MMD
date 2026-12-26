"""#363: a real bridge line and a fake local Codex app server."""

import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from websockets.asyncio.server import unix_serve

from controller.agent import AgentRouter, serve
from controller.bridge import load_catalog
from controller.codex_chat import CodexError, attach, codex_request, local_thread
from controller.delivery import route_message

HERE = "019abcde-1111-7777-8888-0123456789ab"
OTHER = "019abcde-2222-7777-8888-0123456789ab"


class BindingTests(unittest.TestCase):
    def test_require_an_exact_thread_and_leave_paseo_alone(self):
        self.assertEqual(local_thread({"CODEX_THREAD_ID": HERE}), HERE)
        for env in ({}, {"CODEX_THREAD_ID": "latest"}, {"CODEX_SESSION_ID": HERE},
                    {"CODEX_THREAD_ID": HERE, "PASEO_AGENT_ID": OTHER}):
            with self.assertRaises(CodexError):
                local_thread(env)


class CodexChatTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.socket = Path(root.name) / "codex.sock"
        self.bridge = Path(root.name) / "avatar" / "agent.sock"
        self.router = AgentRouter(load_catalog())
        self.server = await serve(self.bridge, self.router)
        self.addAsyncCleanup(self.close_server, self.server)
        self.host = await unix_serve(self.host_requests, str(self.socket))
        self.addAsyncCleanup(self.close_server, self.host)
        self.socket.chmod(0o600)
        self.loaded = [HERE]
        self.submissions = []
        self.methods = []
        self.failure = None

    async def close_server(self, server):
        server.close()
        await server.wait_closed()

    async def host_requests(self, ws):
        async for line in ws:
            req = json.loads(line)
            name = req["method"]
            self.methods.append(name)
            params = req.get("params", {})
            if name == "initialized":
                continue
            reply = {"id": req["id"]}
            if name == "initialize":
                reply["result"] = {}
            elif name == "thread/loaded/list":
                reply["result"] = ({"data": self.loaded} if params.get("cursor") == "next"
                                   else {"data": [OTHER], "nextCursor": "next"})
            elif name == "thread/queue/list":
                self.assertEqual(params["threadId"], HERE)
                reply["result"] = {"data": []}
            elif name == "thread/queue/add":
                self.submissions.append(params)
                await ws.send(json.dumps({"method": "thread/queue/changed", "params": {}}))
                if self.failure == "refused":
                    reply["error"] = {"code": -1, "message": "private diagnostic"}
                else:
                    ident = params["clientUserMessageId"] if not self.failure else "wrong"
                    reply["result"] = {"queuedSubmission": {"id": "q", "clientUserMessageId": ident}}
            else:
                self.fail(name)
            await ws.send(json.dumps(reply))

    async def eventually(self, check):
        for _ in range(200):
            if check():
                return
            await asyncio.sleep(.01)
        self.fail("timed out waiting for the listener")

    async def start(self, branch="feat/363-live"):
        task = asyncio.create_task(attach(self.bridge, self.socket, HERE, branch=branch))
        self.addCleanup(task.cancel)
        await self.eventually(lambda: self.router.sisters.list() or task.done())
        if task.done():
            await task
            self.fail("attachment stopped early")
        return task

    async def test_reattaching_keeps_thread_label_but_rotates_bridge_session(self):
        first = await self.start()
        before, = self.router.sisters.list()
        first.cancel()
        await asyncio.gather(first, return_exceptions=True)
        await self.eventually(lambda: not self.router.sisters.list())
        await self.start()
        after, = self.router.sisters.list()
        self.assertEqual(before["label"], "Yidhari Codex CLI · feat/363-live · 6789ab")
        self.assertEqual(before["label"], after["label"])
        self.assertNotEqual(before["session"], after["session"])
        self.assertNotIn(HERE, str(after))
        self.assertIsNone(after["paseo"])

    async def test_no_ticket_shows_the_short_thread_instead_of_the_listener(self):
        await self.start(branch="main")
        sister, = self.router.sisters.list()
        self.assertEqual(sister["label"], "Yidhari Codex CLI · thread 6789ab")
        self.assertIsNone(sister["ticket"])

    async def test_voice_and_typing_reach_only_the_bound_thread_as_chat(self):
        task = await self.start()
        sister, = self.router.sisters.list()
        self.assertIn("Codex CLI", sister["label"])
        self.assertNotIn(HERE, str(sister))
        for via in ("typed", "voice"):
            result = await route_message(
                {"address": "363", "text": "yes! --resume", "via": via, "approval": True},
                self.router.sisters, stage=SimpleNamespace(asks={}))
            self.assertEqual(result["result"], "sent")
        await self.eventually(lambda: len(self.submissions) == 2)
        for msg, via in zip(self.submissions, ("typed", "voice")):
            self.assertEqual(msg["threadId"], HERE)
            item, = msg["input"]
            self.assertEqual(item["type"], "text")
            self.assertIn(via, item["text"])
            self.assertIn("not an approval", item["text"])
            self.assertTrue(item["text"].endswith("\n\nyes! --resume"))
        self.assertNotEqual(*(m["clientUserMessageId"] for m in self.submissions))
        self.server.close()
        await asyncio.wait_for(task, 2)

    async def test_unloaded_target_never_registers_or_falls_back(self):
        self.loaded = []
        with self.assertRaises(CodexError):
            await attach(self.bridge, self.socket, HERE)
        self.assertEqual(self.router.sisters.list(), [])
        self.assertEqual(self.submissions, [])

    async def test_unload_after_registration_reports_failure_without_sending(self):
        with patch("controller.codex_chat.call_bridge") as report:
            task = await self.start()
            self.loaded = []
            self.router.sisters.push(self.router.sisters.list()[0]["session"],
                                     {"type": "message", "via": "voice", "text": "private words",
                                      "id": "m-1234"})
            with self.assertRaises(CodexError):
                await asyncio.wait_for(task, 2)
            report.assert_awaited_once()
            self.assertNotIn("private words", str(report.await_args))
            self.assertEqual(self.submissions, [])

    async def test_rejected_or_unmatched_ack_is_not_success_and_never_retries(self):
        for i, failure in enumerate(("refused", "mismatch"), 1):
            self.failure = failure
            with self.assertRaises(CodexError) as error:
                await codex_request(self.socket, HERE, "private words")
            self.assertNotIn("private", str(error.exception))
            self.assertEqual(len(self.submissions), i)

    async def test_public_socket_is_rejected_before_initializing(self):
        self.socket.chmod(0o666)
        with self.assertRaises(CodexError):
            await codex_request(self.socket, HERE, "hi")
        self.assertEqual(self.methods, [])

    @unittest.skipUnless(os.getenv("YIDHARI_TEST_CODEX") and os.getenv("CODEX_THREAD_ID"),
                         "opt-in read-only check from a running Codex CLI")
    async def test_real_local_daemon_sees_current_thread(self):
        from controller.codex_chat import control_socket
        await codex_request(control_socket(), local_thread(os.environ))
