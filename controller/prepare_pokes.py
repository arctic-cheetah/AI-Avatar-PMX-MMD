"""Precompile the nine local tap reactions without opening a bridge or clearing live speech."""

import asyncio

from controller.bridge import build_parser, speech_settings
from controller.pokes import Pokes, ROWS
from controller.speech import ApplioWorker


async def prepare(settings):
    worker = ApplioWorker(settings)
    pokes = Pokes(None, worker)
    missing = [name for name, row in ROWS.items() if not pokes.cache.lookup(row)]
    print(f"{len(ROWS) - len(missing)} cached, {len(missing)} to prepare")
    if not missing:
        return
    settings.check()
    try:
        await worker.start()
        for region in missing:
            if not await pokes.clip(region):
                raise SystemExit(f"Could not prepare {region}")
            print(f"Prepared {region}", flush=True)
    finally:
        await worker.close()


if __name__ == "__main__":
    parser = build_parser()
    parser.set_defaults(tts="kokoro")
    asyncio.run(prepare(speech_settings(parser.parse_args())))
