"""Pure fixture for the menu 5 preview and commit scope. Never starts a real Git process."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from tools import publish_program as program


class ProgramTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        (self.root / ".git").mkdir()
        self.index = self.root / ".git/index"
        self.index.write_bytes(b"original index")
        self.file = self.root / "源 !& (demo).js"
        self.file.write_text("reviewed", encoding="utf-8")
        self.changes = f" M {self.file.name}\0"
        self.staged = ""
        self.pending = ""
        self.existing = ""
        self.head = "a" * 40
        self.remote = "origin"
        self.calls = []
        self.changed_tree = False
        self.trees = 0
        self.staged_oid = "approved"
        self.hook_change = False
        self.guard = False
        self.answer = self.approve
        self.output = io.StringIO()
        for mock in (patch.object(program, "ROOT", self.root), patch.object(program, "git", self.git),
                     patch.dict(os.environ, {}, clear=False),
                     patch("subprocess.run", side_effect=AssertionError("real Git forbidden"))):
            mock.start()
            self.addCleanup(mock.stop)
        for name in ("GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"):
            os.environ.pop(name, None)

    def git(self, *args, index=None, stdin=None):
        self.calls.append((args, index, stdin))
        if args[0] == "rev-parse":
            queries = {"--show-toplevel": str(self.root), "--absolute-git-dir": str(self.root / ".git"),
                       "HEAD": self.head, "@{upstream}": "b" * 40, "c" * 40 + "^": "a" * 40,
                       "c" * 40 + "^{tree}": "unreviewed" if self.hook_change else "tree"}
            return queries[args[-1]]
        if args[0] == "diff":
            if "--quiet" in args:
                if self.guard:
                    raise RuntimeError("site/data")
                return ""
            return self.file.name + "\0" if index is not None else self.staged
        if args[0] == "symbolic-ref":
            return "refs/heads/main"
        if args[0] == "remote":
            return "https://test.invalid/demo.git"
        if args[0] == "config":
            return self.remote if args[-1].endswith(".remote") else "refs/heads/main"
        if args[0] == "log":
            return self.pending if "--name-only" in args else self.existing
        if args[0] == "status":
            return self.changes
        if args[0] == "write-tree":
            self.trees += 1
            return "unreviewed" if self.changed_tree and self.trees > 1 else "tree"
        if args[0] == "ls-files":
            return f"100644 {self.staged_oid} 0\t{self.file.name}\0"
        if args[0] == "hash-object":
            self.assertEqual(args[1], "--path=" + self.file.name)
            self.assertEqual(stdin, b"reviewed")
            return "approved"
        if args[0] == "commit":
            self.assertIsNotNone(index)
            self.head = "c" * 40
            return "synthetic commit"
        if args[0] == "add":
            (index or self.index).write_bytes(b"reviewed tree")
            return ""
        if args[0] in ("push", "merge-base"):
            return ""
        self.fail("unexpected Git operation: " + repr(args))

    def approve(self, prompt):
        return re.search(r"PUSH [0-9a-f]{8}", prompt).group()

    def run_program(self):
        with redirect_stdout(self.output), patch("builtins.input", side_effect=self.answer):
            return program.publish()

    def actions(self):
        return [(args, index, stdin) for args, index, stdin in self.calls
                if args[0] in ("add", "commit", "push", "restore", "reset")]

    def test_confirmation_names_exact_paths_and_pushes_only_the_reviewed_commit(self):
        self.assertEqual(self.run_program(), 0)
        self.assertIn(self.file.name, self.output.getvalue())
        actions = self.actions()
        self.assertEqual([args[0] for args, *_ in actions], ["add", "commit", "push"])
        args, index, stdin = actions[0]
        self.assertNotIn("-A", args)
        self.assertIn("--pathspec-file-nul", args)
        self.assertEqual(stdin, (self.file.name + "\0").encode())
        self.assertIsNotNone(index)
        self.assertEqual(actions[1][1], index)
        self.assertEqual(self.index.read_bytes(), b"reviewed tree")
        self.assertEqual(actions[-1][0][-1], "c" * 40 + ":refs/heads/main")

    def test_cancel_and_existing_staging_are_untouched(self):
        for answer in ("", "yes", "PUSH deadbeef"):
            self.answer = lambda _, a=answer: a
            self.assertEqual(self.run_program(), program.CANCELLED)
        self.staged = "site/data/private.json\0"
        with self.assertRaisesRegex(RuntimeError, "暂存"):
            self.run_program()
        self.assertEqual(self.actions(), [])

    def test_unapproved_change_before_staging_aborts_even_with_same_filename(self):
        def change(prompt):
            self.file.write_text("different", encoding="utf-8")
            return self.approve(prompt)
        self.answer = change
        with self.assertRaisesRegex(RuntimeError, "变化"):
            self.run_program()
        self.assertEqual(self.actions(), [])

    def test_changed_remote_and_extra_staging_cannot_be_included(self):
        def change(prompt):
            self.remote = "another"
            return self.approve(prompt)
        self.answer = change
        with self.assertRaisesRegex(RuntimeError, "变化"):
            self.run_program()
        self.assertEqual(self.actions(), [])
        self.answer = self.approve
        self.changed_tree = True
        with self.assertRaisesRegex(RuntimeError, "暂存结果"):
            self.run_program()
        self.assertEqual([op[0][0] for op in self.actions()], ["add"])
        self.assertEqual(self.index.read_bytes(), b"original index")

    def test_protected_paths_block_untracked_and_previously_committed_private_data(self):
        for path in ("site/data/xx.json", "SITE/Data/secret.json", "docs/记录.md", "r2_config.json",
                     "tools/data/image_takedowns.json", "AGENTS.md", "output/test.html", ".dev.vars",
                     "tools/githooks/blocklist.local.txt", "admin-ui/.env.local", "sub/.DEV.VARS.TEST",
                     "tools/R2_CONFIG.JSON", "sub/.r2_sync_manifest.json", "sub/.wrangler/state/work",
                     ".claude/config.json", "sub/CLAUDE.md", "local/publish.log", "copy/output/test"):
            with self.subTest(path=path):
                self.changes = f"?? {path}\0"
                with self.assertRaisesRegex(RuntimeError, "私有文件"):
                    self.run_program()
        self.changes = ""
        self.pending = "site/data/previously-committed.json\0"
        self.existing = "abc one"
        with self.assertRaisesRegex(RuntimeError, "私有文件"):
            self.run_program()
        self.assertEqual(self.actions(), [])

    def test_private_path_in_earlier_commit_is_checked_even_with_no_new_files(self):
        self.changes = ""
        self.existing = "abc existing"
        for name in ("tools/githooks/blocklist.local.txt", "admin-ui/.env", "tools/.dev.vars.preview"):
            self.pending = name + "\0"
            with self.assertRaisesRegex(RuntimeError, "私有文件"):
                self.run_program()
        program.protect(("r2_config.example.json", "workers/r2-data-compat/config.example.jsonc", "tools/store-test-env.mjs"))
        self.assertEqual(self.actions(), [])

    def test_concurrent_same_path_staging_survives_last_check(self):
        review = program.plan()
        def concurrent_stage():
            current = original()
            self.index.write_bytes(b"user staged a different copy")
            return current
        original = program.plan
        with patch.object(program, "plan", side_effect=concurrent_stage):
            with self.assertRaisesRegex(RuntimeError, "暂存"):
                program.commit_approved(review)
        self.assertEqual(self.index.read_bytes(), b"user staged a different copy")
        self.assertFalse(self.index.with_suffix(".lock").exists())
        self.assertFalse(any(args[0] in ("commit", "push") for args, *_ in self.calls))

    def test_late_exclusive_index_lock_is_never_removed_by_publisher(self):
        review = program.plan()
        lock = self.index.with_suffix(".lock")
        def concurrent_lock():
            current = original()
            lock.write_bytes(b"someone else's lock")
            return current
        original = program.plan
        with patch.object(program, "plan", side_effect=concurrent_lock):
            with self.assertRaisesRegex(RuntimeError, "暂存"):
                program.commit_approved(review)
        self.assertEqual(lock.read_bytes(), b"someone else's lock")
        self.assertEqual(self.index.read_bytes(), b"original index")

    def test_temporary_index_must_match_the_reviewed_blob(self):
        self.staged_oid = "unreviewed"
        with self.assertRaisesRegex(RuntimeError, "确认内容"):
            self.run_program()
        self.assertEqual(self.index.read_bytes(), b"original index")
        self.assertFalse(any(args[0] in ("commit", "push") for args, *_ in self.calls))

    def test_post_add_guard_and_post_hook_tree_check_stop_push(self):
        self.guard = True
        with self.assertRaisesRegex(RuntimeError, "site/data"):
            self.run_program()
        self.guard = False
        self.hook_change = True
        with self.assertRaisesRegex(RuntimeError, "未推送"):
            self.run_program()
        self.assertNotIn("push", [op[0][0] for op in self.actions()])

    def test_pending_commits_require_confirmation_and_noop_does_not_push(self):
        self.changes = ""
        self.assertEqual(self.run_program(), program.CANCELLED)
        self.pending = "site/a.js\0"
        self.existing = "abc reviewed"
        self.answer = lambda _: ""
        self.assertEqual(self.run_program(), program.CANCELLED)
        self.assertIn("abc reviewed", self.output.getvalue())
        self.assertIn("site/a.js", self.output.getvalue())
        self.assertTrue(any(args[0] == "log" and "-m" in args and "--name-only" in args
                            for args, *_ in self.calls))
        self.assertEqual(self.actions(), [])
        self.answer = self.approve
        self.assertEqual(self.run_program(), 0)
        self.assertEqual([op[0][0] for op in self.actions()], ["push"])
        self.assertEqual(self.actions()[0][0][-1], "a" * 40 + ":refs/heads/main")


if __name__ == "__main__":
    unittest.main()
