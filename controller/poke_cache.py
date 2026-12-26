"""Private, persistent fixed-phrase audio and visemes (#391)."""

import hashlib
import json
from pathlib import Path

from controller.speech import CLIP_ID, LIVE_DIR

DIRECTORY = LIVE_DIR.parent / "pokes"
# Bump on incompatible synthesis or alignment changes.
VERSION = 1
NON_VOICE = {"speech_buffering", "speech_max_hold", "replay_cap_mb", "rvc_threads", "kokoro_threads"}


class PokeCache:
    def __init__(self, settings, directory=DIRECTORY):
        self.settings = settings
        self.directory = directory

    def key(self, row):
        voice = {k: v for k, v in vars(self.settings).items() if k not in NON_VOICE}
        files = [voice.get("pth"), voice.get("index")]
        if voice.get("tts_provider") == "kokoro":
            from controller.kokoro_worker import MODEL_DIR

            files.extend(MODEL_DIR.glob("*.onnx"))
            files.append(MODEL_DIR / "voices-v1.0.bin")
        models = {str(f): Path(f).stat().st_mtime_ns for f in files if f and Path(f).is_file()}
        data = [VERSION, voice, models, row["text"], row["expression"]]
        return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()

    def _checksums(self, clip):
        return [hashlib.sha256((self.directory / f"{clip}.{ext}").read_bytes()).hexdigest()
                for ext in ("wav", "visemes.json")]

    def lookup(self, row):
        try:
            manifest = self.directory / f"{self.key(row)}.json"
            entry = json.loads(manifest.read_text(encoding="utf-8"))
            clip = entry["clip"]
            if CLIP_ID.fullmatch(clip) and self._checksums(clip) == entry["checksums"]:
                return clip
        except (OSError, KeyError, TypeError, ValueError):
            pass  # absent, incomplete or corrupt: synthesise a new pair
        return None

    def save(self, row, clip):
        # Publish only once both files exist. No local paths or settings in the manifest.
        entry = {"clip": clip, "checksums": self._checksums(clip)}
        temporary = self.directory / f"{clip}.tmp"
        temporary.write_text(json.dumps(entry), encoding="utf-8")
        temporary.replace(self.directory / f"{self.key(row)}.json")
