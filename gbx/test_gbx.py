import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gbx


class TestGBX(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        overrides = patch.multiple(gbx, ROOT=root, STATE=root)
        overrides.start()
        self.addCleanup(overrides.stop)

    def test_scope(self):
        p = gbx.project("專案 A", True)
        self.assertEqual(gbx.project(p.name), p)
        (p.parent / "link").symlink_to(p)
        for name in ["..", "link", "/tmp", "a/b", "-v", "a\nb"]:
            with self.assertRaises(ValueError):
                gbx.project(name)

    def test_resume(self):
        gbx.remember("a", gbx.BASE + "/abc?unneeded=1")
        self.assertEqual(gbx.resume("a"), gbx.BASE + "/abc")
        self.assertEqual(gbx.resume("b"), gbx.BASE)
        gbx.session_path("a").write_text('{"url":"https://example.org/app/abc"}')
        with self.assertRaises(ValueError):
            gbx.resume("a")

    def test_draft_local_only(self):
        from io import StringIO
        gbx.project("demo", True)
        with patch.object(sys, "argv", ["gbx", "draft", "demo"]), \
             patch.object(sys, "stdin", StringIO("first\n/shell\nlast\n")), \
             patch.object(sys, "stdout", StringIO()) as out, \
             patch.object(gbx, "subprocess") as process:
            gbx.main()
            self.assertIn("first\n/shell\nlast", out.getvalue())
            self.assertFalse(process.mock_calls)

    def test_open_only(self):
        gbx.project("demo", True)
        gbx.remember("demo", gbx.BASE + "/abc")
        with patch.object(sys, "argv", ["gbx", "chat", "demo", "private prompt"]), \
             patch.object(sys, "stdout"), patch.object(gbx, "watch") as watch, \
             patch.object(gbx.subprocess, "run") as run:
            gbx.main()
            run.assert_called_once_with(["xdg-open", gbx.BASE + "/abc"], check=True)
            watch.assert_called_once_with("demo")

    def test_log_scope(self):
        line = '{"ts":"time","path":"/v1/shell","status":200,"detail":{"cwd":"demo","command":"secret","rc":1}}'
        self.assertEqual(gbx.event(line, "demo"), "time shell_exec demo HTTP 200 rc=1")
        self.assertIsNone(gbx.event(line, "dem"))
        self.assertIsNone(gbx.event("invalid", "demo"))
        self.assertIsNone(gbx.event('{"path":"/oauth/token"}', "demo"))
        with self.assertRaises(ValueError):
            gbx.remember("demo", "https://example.org/app/abc")


if __name__ == "__main__":
    unittest.main()
