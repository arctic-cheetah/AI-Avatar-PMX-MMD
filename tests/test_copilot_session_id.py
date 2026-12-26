import os
import tempfile
import unittest
from pathlib import Path

from controller.mcp_server import copilot_session_id

SESSION = "1139b8ff-1c28-46eb-bff4-ea26b9a46ca3"
OTHER = "22222222-3333-4444-5555-666666666666"


def write_session(root, session_id, cwd, holds=(2222,)):
    """Make one session dir: a workspace.yaml and live/dead inuse holds."""
    folder = Path(root) / session_id
    folder.mkdir(parents=True)
    (folder / "workspace.yaml").write_text(
        f"id: {session_id}\ncwd: {cwd}\nrepository: o/r\n", encoding="utf-8")
    for pid in holds:
        (folder / f"inuse.{pid}.hold").touch()
    return folder


class CopilotSessionIdTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "session-state"
        self.root.mkdir()
        self.work = Path(self.tmp.name) / "work"
        self.work.mkdir()
        self.alive = {2222, 1111}  # pids treated as still running

    def detect(self, cwd=None):
        return copilot_session_id(
            cwd=str(cwd or self.work),
            state_root=self.root,
            pid_alive=self.alive.__contains__,
        )

    def test_no_match_returns_none(self):
        self.assertIsNone(self.detect())

    def test_an_ancestor_hold_names_my_session_exactly(self):
        """#363: a session whose inuse.<pid>.hold names one of my ancestors is
        claimed exactly — this is how a copilot-runtime-spawned server finds
        itself even when several chats share one working folder."""
        write_session(self.root, SESSION, str(self.root), holds=(8888,))
        write_session(self.root, OTHER, str(self.work), holds=(9999,))
        found = copilot_session_id(
            cwd=str(self.work), state_root=self.root,
            pid_alive=self.alive.__contains__, self_pids=[8888])
        self.assertEqual(found, SESSION)

    def test_ancestor_match_beats_folder_fallback(self):
        """When an ancestor claims a session elsewhere, that is exact — the
        cwd fallback must not override it with a same-folder session."""
        write_session(self.root, SESSION, "/somewhere/else", holds=(8888,))
        write_session(self.root, OTHER, str(self.work), holds=(9999,))
        found = copilot_session_id(
            cwd=str(self.work), state_root=self.root,
            pid_alive=self.alive.__contains__, self_pids=[8888])
        self.assertEqual(found, SESSION)

    def test_no_ancestors_falls_back_to_folder(self):
        write_session(self.root, SESSION, str(self.work))
        found = copilot_session_id(
            cwd=str(self.work), state_root=self.root,
            pid_alive=self.alive.__contains__, self_pids=[])
        self.assertEqual(found, SESSION)

    def test_live_session_in_this_folder_wins(self):
        write_session(self.root, SESSION, str(self.work))
        self.assertEqual(self.detect(), SESSION)

    def test_a_dead_hold_does_not_claim_the_session(self):
        write_session(self.root, SESSION, str(self.work), holds=(9999,))
        self.assertIsNone(self.detect())

    def test_a_different_folder_does_not_match(self):
        write_session(self.root, SESSION, str(self.root))
        self.assertIsNone(self.detect())

    def test_the_newest_matching_session_wins(self):
        write_session(self.root, SESSION, str(self.work))
        write_session(self.root, OTHER, str(self.work))
        older = self.root / SESSION / "workspace.yaml"
        newer = self.root / OTHER / "workspace.yaml"
        os.utime(older, (1000, 1000))
        os.utime(newer, (2000, 2000))
        self.assertEqual(self.detect(), OTHER)

    def test_a_hold_without_a_yaml_match_is_ignored(self):
        folder = write_session(self.root, SESSION, str(self.work))
        (folder / "workspace.yaml").unlink()
        self.assertIsNone(self.detect())


if __name__ == "__main__":
    unittest.main()
