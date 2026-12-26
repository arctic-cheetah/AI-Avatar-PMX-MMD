"""Fixed, on-demand speech for idle model taps (#391)."""

import asyncio
import json
import logging
from pathlib import Path
import secrets

from websockets.exceptions import ConnectionClosed

from controller.poke_cache import PokeCache

ROWS = json.loads((Path(__file__).resolve().parents[1] / "renderer" / "pokes.json").read_text(encoding="utf-8"))
LOG = logging.getLogger(__name__)


class Pokes:
    """One disposable request per page. Only successful clips enter the private cache."""

    def __init__(self, send, worker):
        self.send = send
        self.worker = worker
        self.cache = PokeCache(getattr(worker, "settings", None))
        self.subscribed = False
        self.task = None
        self.warmup = None

    async def status(self, idle):
        if not idle:
            self.cancel()
        elif self.subscribed:
            self.warm()
        if self.subscribed:
            await self.send({"type": "pokes", "ready": self.worker is not None and idle})

    def warm(self):
        # Only local Kokoro. Never send speculative requests to a network voice.
        settings = getattr(self.worker, "settings", None)
        if getattr(settings, "tts_provider", None) != "kokoro":
            return
        if not self.warmup or self.warmup.done() or self.warmup.cancelling():
            self.warmup = asyncio.create_task(self._warm())

    async def _warm(self):
        for region in ROWS:
            if not self.cache.lookup(ROWS[region]):
                await asyncio.sleep(0.5)
                if not await self.clip(region):
                    return  # a broken worker should not get nine consecutive attempts

    def cancel(self):
        for task in (self.task, self.warmup):
            if task and not task.done():
                task.cancel()

    async def request(self, request, idle):
        ref, region = request.get("ref"), request.get("region")
        if type(ref) is not int or not 0 < ref <= 2**53 - 1 or not isinstance(region, str) or region not in ROWS:
            raise ValueError("Invalid poke")
        if not self.subscribed or self.worker is None or not idle or (self.task and not self.task.done()):
            await self.send({"type": "poke", "ref": ref, "id": None})
            return
        if self.warmup and not self.cache.lookup(ROWS[region]):
            self.warmup.cancel()
        self.task = asyncio.create_task(self.prepare(ref, region))

    async def clip(self, region):
        from controller.speech import Segment, synthesise

        row = ROWS[region]
        clip = self.cache.lookup(row)
        if clip is None:
            run = secrets.token_hex(8)
            try:
                segment = Segment(row["text"], row["expression"])
                key = self.cache.key(row)
                clip, _ = await synthesise(segment, self.worker, run=run, directory=self.cache.directory)
                if key == self.cache.key(row):
                    self.cache.save(row, clip)
            except asyncio.CancelledError:
                if hasattr(self.worker, "cancel"):
                    self.worker.cancel(run)
                raise
            except Exception:
                LOG.exception("Poke speech unavailable for %s", region)
                return None
        return clip

    async def prepare(self, ref, region):
        clip = await self.clip(region)
        if clip:
            self.warm()
        try:
            await self.send({"type": "poke", "ref": ref, "id": clip})
        except ConnectionClosed:
            pass
