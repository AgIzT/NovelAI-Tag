import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name == "nt", "Windows maintenance batch files")
class PublishBatchTests(unittest.TestCase):
    """Run the real entrypoints with fake executables; never call real Git/Node/Python/R2.

    程序发布和两种预览先检查各自产物。发布程序不碰数据，发布数据按顺序同步图片、生成索引、发布。
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.batch_dir = self.root / "single"
        self.batch_dir.mkdir()
        source = Path(__file__).resolve().parents[1] / "单项工具"
        for name in ("发布.bat", "发布数据.bat", "回滚数据.bat", "后台反馈预览.bat", "共创联调预览.bat"):
            shutil.copy2(source / name, self.batch_dir / name)
        self.log = self.root / "calls.log"
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + str(Path(os.environ["SystemRoot"]) / "System32"),
                        CALL_LOG=str(self.log))
        (self.root / "r2_config.json").write_text("{}", encoding="utf-8")
        (self.bin / "git.cmd").write_text('@echo off\necho git %*>>"%CALL_LOG%"\nexit /b 0\n', encoding="ascii")
        (self.bin / "node.cmd").write_text(
            '@echo off\necho node %*>>"%CALL_LOG%"\n'
            'if "%~1"=="tools\\test_performance_budget.mjs" if defined BUDGET_EXIT exit /b %BUDGET_EXIT%\n'
            'if "%~1"=="admin-ui\\build-site.mjs" if defined SITE_BUILD_EXIT exit /b %SITE_BUILD_EXIT%\n'
            'if "%~2"=="--submissions" if defined SUBMISSIONS_BUILD_EXIT exit /b %SUBMISSIONS_BUILD_EXIT%\n'
            'if defined ADMIN_BUILD_EXIT exit /b %ADMIN_BUILD_EXIT%\n'
            'exit /b 0\n', encoding="ascii")
        (self.bin / "python.cmd").write_text(
            '@echo off\necho python %*>>"%CALL_LOG%"\n'
            'if "%~1"=="tools\\publish_program.py" if "%~2"=="--check-index" exit /b 0\n'
            'if "%~1"=="tools\\publish_program.py" if defined ACTION_EXIT exit /b %ACTION_EXIT%\n'
            'if "%~1"=="tools\\publish_data_r2.py" if defined ACTION_EXIT exit /b %ACTION_EXIT%\n'
            'if "%~1"=="tools\\publish_takedowns.py" if defined REGISTRY_EXIT exit /b %REGISTRY_EXIT%\n'
            'if "%~1"=="tools\\sync_r2.py" if defined SYNC_EXIT exit /b %SYNC_EXIT%\n'
            'if "%~1"=="tools\\build_share_index.py" if defined BUILD_EXIT exit /b %BUILD_EXIT%\n'
            'if "%~1"=="tools\\build_artist_styles.py" if defined STYLE_EXIT exit /b %STYLE_EXIT%\n'
            'exit /b 0\n', encoding="ascii")

    def run_batch(self, name, arg="--inner"):
        wrapper = self.root / "run.cmd"
        wrapper.write_text('@echo off\nchcp 936 >nul\ncall "' + str(self.batch_dir / name) + '" ' + arg + '\n'
                           'set "RESULT=%ERRORLEVEL%"\nchcp > codepage.txt\nexit /b %RESULT%\n', encoding="gbk")
        completed = subprocess.run([str(Path(os.environ["SystemRoot"]) / "System32" / "cmd.exe"),
                                    "/d", "/c", str(wrapper)],
                                   cwd=self.root, env=self.env, capture_output=True, timeout=15)
        return completed.returncode, self.log.read_text(encoding="utf-8")

    def test_program_publish_never_uploads_data(self):
        code, calls = self.run_batch("发布.bat")
        self.assertEqual(code, 0)
        self.assertLess(calls.index("--check-index"), calls.index("node admin-ui\\build.mjs"))
        # 合并主站脚本要用到刚生成的投稿面板，排在它后面。
        self.assertLess(calls.index(r"node admin-ui\build.mjs --submissions"), calls.index(r"node admin-ui\build-site.mjs"))
        budget = calls.index(r"node tools\test_performance_budget.mjs")
        self.assertLess(calls.index(r"node admin-ui\build-site.mjs"), budget)
        self.assertLess(budget, calls.rindex("publish_program.py"))
        self.assertNotIn("git ", calls)
        self.assertNotIn("publish_data_r2", calls)
        self.assertNotIn("sync_r2", calls)
        self.assertNotIn("4 hours", (self.batch_dir / "发布.bat").read_text("ascii"))
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_program_and_rollback_restore_gbk_and_preserve_cancellation_and_failure(self):
        for name in ("回滚数据.bat", "发布.bat"):
            for rc in (0, 3, 1):
                with self.subTest(name=name, rc=rc):
                    self.log.write_text("", encoding="utf-8")
                    self.env["ACTION_EXIT"] = str(rc)
                    code, calls = self.run_batch(name)
                    self.assertEqual(code, rc)
                    self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())
                    if name == "回滚数据.bat":
                        self.assertEqual(calls.splitlines(), [
                            "python --version", r'python "tools\publish_data_r2.py" --rollback-menu'])
                    else:
                        self.assertEqual(calls.splitlines()[-1], r'python "tools\publish_program.py"')
                        self.assertNotIn("git ", calls)

    def test_takedown_guard_stops_before_sync(self):
        self.env["REGISTRY_EXIT"] = "1"
        code, calls = self.run_batch("发布数据.bat")
        self.assertEqual(code, 1)
        self.assertIn("publish_takedowns.py", calls)
        self.assertNotIn("sync_r2.py", calls)
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_failed_admin_build_stops_before_staging(self):
        self.env["ADMIN_BUILD_EXIT"] = "1"
        code, calls = self.run_batch("发布.bat")
        self.assertEqual(code, 1)
        self.assertIn("node admin-ui\\build.mjs", calls)
        self.assertNotIn("git", calls)
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_failed_submissions_build_stops_publish_and_preview(self):
        self.env["SUBMISSIONS_BUILD_EXIT"] = "1"
        for name in ("发布.bat", "共创联调预览.bat"):
            with self.subTest(name=name):
                code, calls = self.run_batch(name)
                self.assertEqual(code, 1)
                self.assertIn(r"node admin-ui\build.mjs --submissions", calls)
                self.assertNotIn("git", calls)
                self.assertNotIn("community_hub_preview", calls)
                self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_failed_site_bundle_stops_before_staging(self):
        self.env["SITE_BUILD_EXIT"] = "1"
        code, calls = self.run_batch("发布.bat")
        self.assertEqual(code, 1)
        self.assertIn(r"node admin-ui\build-site.mjs", calls)
        self.assertNotIn("test_performance_budget.mjs", calls)
        self.assertNotIn("git", calls)
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_failed_budget_stops_before_publish_confirmation(self):
        self.env["BUDGET_EXIT"] = "1"
        code, calls = self.run_batch("发布.bat")
        self.assertEqual(code, 1)
        self.assertEqual(calls.splitlines()[-1], r"node tools\test_performance_budget.mjs")
        self.assertEqual(calls.count("publish_program.py"), 1)  # --check-index only
        self.assertNotIn("git ", calls)
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_community_preview_checks_only_submissions_then_opens(self):
        code, calls = self.run_batch("共创联调预览.bat")
        self.assertEqual(code, 0)
        self.assertEqual(calls.splitlines(), [
            r"node admin-ui\build.mjs --submissions",
            r"node tools\community_hub_preview.mjs --port 0 --atlas --open --site-fonts",
        ])
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_feedback_preview_only_builds_and_opens_local_demo(self):
        code, calls = self.run_batch("后台反馈预览.bat")
        self.assertEqual(code, 0)
        self.assertEqual(calls.splitlines(), [
            r"node admin-ui\build.mjs",
            r"node tools\community_hub_preview.mjs --feedback --port 0 --open",
        ])
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_gallery_preview_only_builds_and_opens_local_demo(self):
        code, calls = self.run_batch("后台反馈预览.bat", "--picks-demo")
        self.assertEqual(code, 0)
        self.assertEqual(calls.splitlines(), [
            r"node admin-ui\build.mjs",
            r"node tools\community_hub_preview.mjs --picks-demo --port 0 --open",
        ])
        self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())

    def test_data_entrypoint_preserves_the_upload_order(self):
        code, calls = self.run_batch("发布数据.bat")
        self.assertEqual(code, 0)
        positions = [calls.index(action) for action in
                     ("build_artist_styles.py", "publish_takedowns.py", "sync_r2.py", "build_updates_index.py", "build_share_index.py",
                      "build_tag_zh.py", "build_artist_index.py", "--publish")]
        self.assertEqual(positions, sorted(positions))
        self.assertNotIn("git", calls)
        self.assertNotIn("admin-ui", calls)

    def test_invalid_artist_styles_stop_before_any_upload(self):
        self.env["STYLE_EXIT"] = "1"
        code, calls = self.run_batch("发布数据.bat")
        self.assertEqual(code, 1)
        self.assertNotIn("sync_r2.py", calls)
        self.assertNotIn("--publish", calls)

    def test_missing_remote_media_exit_stops_all_publish_steps(self):
        self.env["SYNC_EXIT"] = "1"
        code, calls = self.run_batch("发布数据.bat")
        self.assertEqual(code, 1)
        self.assertNotIn("build_updates_index.py", calls)
        self.assertNotIn("--publish", calls)

    def test_metadata_warning_still_publishes(self):
        self.env["SYNC_EXIT"] = "2"
        code, calls = self.run_batch("发布数据.bat")
        self.assertEqual(code, 0)
        self.assertIn("--publish", calls)

    def test_data_entrypoint_restores_gbk_on_success_and_failures(self):
        for sync_exit, build_exit in (("0", "0"), ("1", "0"), ("2", "1")):
            with self.subTest(sync_exit=sync_exit, build_exit=build_exit):
                self.env.update(SYNC_EXIT=sync_exit, BUILD_EXIT=build_exit)
                code, _calls = self.run_batch("发布数据.bat")
                self.assertEqual(code, 1 if "1" in (sync_exit, build_exit) else 0)
                self.assertIn(b"936", (self.root / "codepage.txt").read_bytes())


if __name__ == "__main__":
    unittest.main()
