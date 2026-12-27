"""Offline snapshot tests. Only synthetic files and fresh, isolated destinations."""
from contextlib import redirect_stderr, redirect_stdout
import io
from pathlib import Path
import os
import tempfile
import unittest
from unittest.mock import Mock, patch

from tools import data_backup as backup
from tools.test_publish_data_r2 import make_data, registry, write_json


class BackupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.root = self.base / "repo"
        self.target = self.base / "drive" / "snapshot"
        self.drill = self.root / "output" / "drill"
        self.data = self.root / backup.DATA
        make_data(self.data)
        write_json(self.data / "sub" / "not-public.JSON", {"value": "原样\n"})
        (self.data / "excluded.txt").write_text("ignore", encoding="utf-8")
        write_json(self.root / backup.PRIVATE, registry())
        self.image = self.root / "site/images/demo/a.jpg"
        self.original = self.root / "originals/demo/b.png"
        for path in (self.image, self.original):
            path.parent.mkdir(parents=True)
            path.write_bytes(b"fake image content")
        (self.root / "r2_config.json").write_text("not a real config", encoding="utf-8")
        for mock in (patch.object(backup, "ROOT", self.root),
                     patch("socket.socket", side_effect=AssertionError("no network"))):
            mock.start()
            self.addCleanup(mock.stop)
        for capture in (redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO())):
            capture.__enter__()
            self.addCleanup(capture.__exit__, None, None, None)

    def baseline(self):
        return {p.relative_to(self.root): (p.read_bytes(), p.stat().st_mtime_ns)
                for p in self.root.rglob("*") if p.is_file() and self.root / "output" not in p.parents}

    def cache(self):
        meta = self.image.stat()
        row = {"size": meta.st_size, "mtime_ns": meta.st_mtime_ns, "sha256": backup.protocol.sha256(self.image.read_bytes())}
        write_json(self.root / ".r2_sync_manifest.json",
                   {"version": 2, "objects": {"images/demo/a.jpg": row, "originals/demo/b.png": {**row, "mtime_ns": 1}}})

    def test_default_snapshot_reuses_only_valid_cache_and_restores_exact_bytes(self):
        self.cache()
        baseline = self.baseline()
        doc = backup.create(self.target)
        self.assertFalse(doc["withMedia"])
        self.assertTrue(doc["media"]["site/images/demo/a.jpg"]["cached"])
        self.assertFalse(doc["media"]["originals/demo/b.png"]["cached"])
        self.assertFalse((self.target / "site/images").exists())
        self.assertFalse((self.target / "r2_config.json").exists())
        self.assertFalse((self.target / "site/data/excluded.txt").exists())
        self.assertIn("site/data/sub/not-public.JSON", doc["files"])
        self.assertEqual(backup.verify(self.target, check_live_media=True), doc)
        self.assertEqual(backup.restore(self.target, self.drill), doc)
        for name in doc["files"]:
            self.assertEqual((self.drill / name).read_bytes(), (self.root / name).read_bytes())
        self.assertTrue((self.drill / backup.DRILL).is_file())
        self.assertFalse((self.drill / backup.COMPLETE).exists())
        self.assertEqual(self.baseline(), baseline)

    def test_full_copy_is_verified_without_cache_or_live_source(self):
        self.cache()
        doc = backup.create(self.target, with_media=True)
        self.assertTrue(doc["withMedia"])
        self.assertFalse(any(row["cached"] for row in doc["media"].values()))
        self.image.write_bytes(b"live content changed")
        self.assertEqual(backup.verify(self.target), doc)
        with self.assertRaisesRegex(ValueError, "当前媒体"):
            backup.verify(self.target, check_live_media=True)
        backup.restore(self.target, self.drill)
        self.assertEqual((self.drill / "site/images/demo/a.jpg").read_bytes(), b"fake image content")
        self.assertEqual(self.image.read_bytes(), b"live content changed")
        (self.target / "originals/demo/b.png").write_bytes(b"broken")
        with self.assertRaisesRegex(ValueError, "校验失败"):
            backup.verify(self.target)

    def test_full_live_media_check_does_not_trust_even_a_matching_timestamp(self):
        self.cache()
        original = self.image.stat()
        self.image.write_bytes(b"x" * original.st_size)
        os.utime(self.image, ns=(original.st_atime_ns, original.st_mtime_ns))
        doc = backup.create(self.target)
        self.assertTrue(doc["media"]["site/images/demo/a.jpg"]["cached"])
        with self.assertRaisesRegex(ValueError, "当前媒体"):
            backup.verify(self.target, check_live_media=True)

    def test_source_inventory_never_traverses_a_reparse_directory(self):
        real = os.scandir
        def fake(path):
            if Path(path) == self.root / "site/images":
                entry = Mock()
                entry.name = "untrusted"
                entry.stat.return_value = Mock(st_mode=0o40755, st_file_attributes=0x400)
                from contextlib import nullcontext
                return nullcontext([entry])
            return real(path)
        with patch.object(backup.os, "scandir", side_effect=fake):
            with self.assertRaisesRegex(ValueError, "重解析"):
                backup.create(self.target)
        self.assertFalse(self.target.exists())

    def test_existing_backup_restore_and_live_paths_always_refused(self):
        backup.create(self.target)
        backup.restore(self.target, self.drill)
        baseline = self.baseline()
        for destination in (self.root, self.root / "site/data/new", self.root / "originals/new",
                            self.root / "tools/data/new", self.target, self.drill, self.target / "nested",
                            self.drill / "nested", self.base / "bad" / ".." / "target"):
            with self.subTest(destination=destination):
                with self.assertRaises(ValueError):
                    backup.restore(self.target, destination)
                with self.assertRaises(ValueError):
                    backup.create(destination)
        self.assertEqual(self.baseline(), baseline)

    def test_no_complete_marker_on_partial_copy_interruption_or_source_change(self):
        original = backup.write_new
        def mutate(path, *args, **kwargs):
            original(path, *args, **kwargs)
            if path.name == backup.MANIFEST:
                (self.data / "new.json").write_bytes(b"{}")
        with patch.object(backup, "write_new", side_effect=mutate), self.assertRaisesRegex(RuntimeError, "变化"):
            backup.create(self.target)
        self.assertFalse((self.target / backup.COMPLETE).exists())
        with self.assertRaises(OSError):
            backup.verify(self.target)
        second = self.base / "second"
        with patch.object(backup, "write_new", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            backup.create(second)
        self.assertFalse((second / backup.COMPLETE).exists())
        with self.assertRaises(ValueError):
            backup.create(second)

    def test_same_stat_json_edit_detected_by_source_rehash(self):
        original = backup.write_new
        path = self.data / "about.json"
        before = path.stat()
        def edit(destination, *args, **kwargs):
            original(destination, *args, **kwargs)
            if destination.name == backup.MANIFEST:
                path.write_bytes(b"[]")
                os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        with patch.object(backup, "write_new", side_effect=edit), self.assertRaisesRegex(RuntimeError, "变化"):
            backup.create(self.target)
        self.assertFalse((self.target / backup.COMPLETE).exists())

    def test_corrupt_copy_or_unexpected_payload_never_marked_restored(self):
        backup.create(self.target)
        (self.target / backup.PRIVATE).write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "校验失败"):
            backup.restore(self.target, self.drill)
        self.assertFalse((self.drill / backup.DRILL).exists())
        (self.target / "unrelated").write_bytes(b"secret")
        with self.assertRaisesRegex(ValueError, "集合"):
            backup.verify(self.target)

    def test_tampered_manifest_even_with_recomputed_digest_stays_in_allowed_paths(self):
        doc = backup.create(self.target)
        marker = self.target / backup.COMPLETE
        marker.write_bytes(b"invalid")
        with self.assertRaisesRegex(ValueError, "清单已变化"):
            backup.verify(self.target)
        for unsafe in ("site/data/../../escape.json", "site/data/./bad.json", "site/data/C:payload.json",
                       "site/data/a\\b.json", "site/data/con.json", "/absolute.json", "tools/secret.json",
                       "site/data/CODEXES.json", "site/data/ /data.json"):
            row = doc["files"]["site/data/codexes.json"]
            payload = {**doc, "files": {**doc["files"], unsafe: row}}
            raw = backup.protocol.json_bytes(payload)
            (self.target / backup.MANIFEST).write_bytes(raw)
            marker.write_bytes((backup.protocol.sha256(raw) + "\n").encode("ascii"))
            with self.subTest(unsafe=unsafe), self.assertRaises(ValueError):
                backup.restore(self.target, self.drill)
            self.assertFalse(self.drill.exists())
        self.assertFalse((self.base / "escape.json").exists())

    def test_reparse_links_and_network_rejected_before_copy(self):
        with self.assertRaisesRegex(ValueError, "重解析"):
            backup.check_info(Mock(st_mode=0o100600, st_file_attributes=0x400))
        for path in ("//server/share/data", r"\\host\path", "https://example.invalid/data"):
            with self.assertRaisesRegex(ValueError, "网络"):
                backup.local_path(path)
        original = Path.lstat
        def linked(path):
            if path == self.image.parent:
                return Mock(st_mode=0o40755, st_file_attributes=0x400)
            return original(path)
        with patch.object(Path, "lstat", linked), self.assertRaisesRegex(ValueError, "重解析"):
            backup.local_path(self.image)
        with patch.object(backup, "check_info", side_effect=ValueError("重解析")):
            self.assertEqual(backup.main(["create", "--out", str(self.target)]), 1)
        self.assertFalse(self.target.exists())

    def test_menu_cancel_and_exclusive_target(self):
        for answers in ([""], ["1", ""], ["4", ""]):
            with patch("builtins.input", side_effect=answers):
                self.assertEqual(backup.main(["menu"]), 3)
        self.assertFalse(self.target.exists())
        with patch("builtins.input", side_effect=["1", f'"{self.base}"']):
            self.assertEqual(backup.main(["menu"]), 0)
        snapshot, = list(self.base.glob("法典备份-*"))
        self.assertEqual(backup.main(["verify", "--backup", str(snapshot)]), 0)
        self.assertEqual(backup.main(["restore", "--backup", str(snapshot), "--out", str(self.drill)]), 0)
        self.assertEqual(backup.main(["restore", "--backup", str(snapshot), "--out", str(self.drill)]), 1)

    def test_invalid_registry_bad_cache_and_low_space(self):
        write_json(self.root / backup.PRIVATE, {})
        self.assertEqual(backup.main(["create", "--out", str(self.target)]), 1)
        self.assertFalse(self.target.exists())
        write_json(self.root / backup.PRIVATE, registry())
        with patch.object(backup.shutil, "disk_usage", return_value=Mock(free=0)):
            with self.assertRaisesRegex(ValueError, "可用空间"):
                backup.create(self.target)
        self.assertFalse(self.target.exists())
        (self.root / ".r2_sync_manifest.json").write_bytes(b"bad")
        doc = backup.create(self.target)
        self.assertFalse(any(row["cached"] for row in doc["media"].values()))


if __name__ == "__main__":
    unittest.main()
