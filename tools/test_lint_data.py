"""Read-only data doctor, with no real books, images, registry, browser or network."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools import build_share_index as share, build_updates_index as updates
from tools import build_tag_zh, lint_data as doctor
from tools.test_publish_data_r2 import make_data, registry, write_json


class HealthTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.data = self.root / "site/data"
        self.private = self.root / "tools/data/image_takedowns.json"
        make_data(self.data)
        self.private.parent.mkdir(parents=True)
        write_json(self.private, registry())
        self.meta = {"id": "demo", "type": "codex", "aliases": ["former"], "isDefault": True,
                     "entryCount": 1, "imagedCount": 1, "entryAliases": {"old": "current"}}
        self.row = {"id": "current", "path": ["A", "B"], "title": "example", "rating": "safe",
                    "image": "a.jpg", "imageWidth": 32, "imageHeight": 64, "assetCodexId": "former"}
        self.book = {**self.meta, "entries": [self.row], "tree": [
            {"name": "A", "count": 1, "children": [{"name": "B", "count": 1, "children": []}]}]}
        self.image = self.root / "site/images/former/a.jpg"
        self.image.parent.mkdir(parents=True)
        self.image.write_bytes(b"synthetic")
        self.save()
        self.derive()

    def save(self):
        write_json(self.data / "codexes.json", [self.meta])
        write_json(self.data / "demo.json", self.book)

    def derive(self):
        index, shards, _ = share.build(self.data)
        write_json(self.data / "share-index.json", index)
        share.clean_share_dir(self.data / "share")
        for name, value in share.split_share_shards(shards).items():
            write_json(self.data / "share" / name, value)
        write_json(self.data / "updates.json", updates.build(self.data)[0])

    def scan(self):
        with patch("socket.socket", side_effect=AssertionError("network")), \
                patch.object(doctor.publisher, "load_config", side_effect=AssertionError("config")):
            return doctor.audit(self.root)

    def test_good_tree_borrowed_image_and_original_bytes_unchanged(self):
        def contents():
            return {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.root.rglob("*") if p.is_file()}
        before = contents()
        result = self.scan()
        self.assertTrue(result["ok"], result["errors"])
        self.assertEqual(result["counts"]["entries"], 1)
        self.assertEqual(result["counts"]["entryAliases"], 1)
        self.assertEqual(result["counts"]["missing"], 0)
        self.assertEqual(result["counts"]["borrowed"], 1)
        self.assertEqual(before, contents())

    def test_book_and_path_guards(self):
        for bad in ("../other", "community", "bad/id", " bad"):
            self.meta["id"] = bad
            self.save()
            self.assertFalse(self.scan()["ok"], bad)
        self.meta["id"] = "demo"
        self.meta["aliases"] = ["demo"]
        self.save()
        self.assertIn("别名", str(self.scan()["errors"]))

    def test_duplicate_members_tree_and_rating_diagnostics_are_independent(self):
        self.row["rating"] = "typo"
        self.book["entries"].append(self.row)
        self.book["tree"][0]["name"] = "missing"
        self.save()
        errors = str(self.scan()["errors"])
        for token in ("重复", "目录", "分级", "entryCount"):
            self.assertIn(token, errors)

    def test_alias_targets_and_cached_media(self):
        self.meta["entryAliases"] = {"old": "absent"}
        self.save()
        self.assertIn("entryAlias", str(self.scan()["errors"]))
        self.meta["entryAliases"] = self.book["entryAliases"]
        self.row.update(image="missing.jpg", original="https://example.invalid/remote.png")
        self.save()
        self.derive()
        report = self.scan()
        self.assertTrue(report["ok"], report)
        self.assertGreater(report["counts"]["missing"], 0)
        self.assertGreater(report["counts"]["external"], 0)
        self.assertTrue(report["warnings"])

    def test_media_and_single_member_dimensions(self):
        self.row["images"] = [{"path": "a.jpg"}, {"path": "b.jpg", "width": True, "height": 1}]
        self.save()
        self.assertIn("尺寸", str(self.scan()["errors"]))
        self.row["images"] = [{"path": "a.jpg"}]
        self.save()
        self.derive()
        self.assertTrue(self.scan()["ok"])

    def test_empty_registry_and_frozen_snapshots_are_blocked(self):
        plan = doctor.publisher.build_release_plan(self.data)
        write_json(self.private, {**registry(), "frozenReleases": [plan.release]})
        self.assertIn("冻结", str(self.scan()["errors"]))
        self.private.write_bytes(b"{}")
        self.assertFalse(self.scan()["ok"])

    def test_changed_share_updates_and_extra_heads_never_fixed_in_place(self):
        write_json(self.data / "share/demo.json", {})
        write_json(self.data / "updates.json", {})
        write_json(self.data / "heads/demo.json", {})
        report = self.scan()
        for token in ("share/demo.json", "updates.json", "heads/"):
            self.assertIn(token, str(report["errors"]))
        self.assertEqual(json.loads((self.data / "share/demo.json").read_bytes()), {})

    def test_heads_match_generated_cards_and_views_even_with_correct_source_hash(self):
        self.row["padding"] = "x" * 1_000_000
        self.row["note"] = [0, "test"]
        self.book["noteTemplates"] = [["note ", ""]]
        self.save()
        self.derive()
        subprocess.run(["node", str(doctor.HEADS), "--data", str(self.data)],
                       check=True, capture_output=True, timeout=30)
        path = self.data / "heads/demo.json"
        self.assertTrue(self.scan()["ok"])
        raw = path.read_bytes()
        head = json.loads(raw)
        self.assertEqual(head["entries"][0]["note"], "note test")
        for field, value in (("title", "outdated"), ("rating", "r18"), ("imageWidth", 91)):
            with self.subTest(field=field):
                head = json.loads(raw)
                head["entries"][0][field] = value
                write_json(path, head)
                self.assertNotIn("heads/demo.json", doctor.publisher.build_v2_release_plan(self.data).manifest["files"])
                self.assertIn("heads/", str(self.scan()["errors"]))
        head = json.loads(raw)
        head["tiers"]["safe"]["members"] = []
        write_json(path, head)
        self.assertIn("heads/", str(self.scan()["errors"]))

    def test_every_declared_rating_and_whole_book_gate_must_agree(self):
        self.book["nsfw"] = True
        self.save()
        self.derive()
        self.assertIn("整书", str(self.scan()["errors"]))
        del self.book["nsfw"]
        self.meta["nsfw"] = True
        self.save()
        self.derive()
        self.assertTrue(self.scan()["ok"], "整书只在书目声明受限是合法的")
        del self.meta["nsfw"]
        for rating, level in (("safe", "r18g"), ("r18g", "safe"), ("safe", "unknown"), ("r18", "r18g"), ("safe", False)):
            with self.subTest(rating=rating, level=level):
                self.row.update(rating=rating, level=level)
                self.save()
                self.derive()
                self.assertIn("分级", str(self.scan()["errors"]))
        self.row.update(rating="R18", level="restricted")
        self.save()
        self.derive()
        self.assertTrue(self.scan()["ok"])

    def test_translation_search_buckets(self):
        base = self.data / "tag_zh"
        payload = {"schema": 1, "m": {"word": "词条"}, "d": {}, "a": {}, "shards": []}
        write_json(base / "core.json", payload)
        for name, body in build_tag_zh.build_search_shards([payload]).items():
            write_json(base / name, body)
        self.assertTrue(self.scan()["ok"])
        write_json(base / "search-v1/00.json", {})
        self.assertIn("tag_zh/search-v1/00.json", str(self.scan()["errors"]))

    def test_bad_json_and_non_finite_json_do_not_leak_source_content(self):
        for body in (b'{"secret":1,"secret":2}', b'{"secret":Infinity}', b'"secret"oops'):
            (self.data / "about.json").write_bytes(body)
            result = self.scan()
            self.assertFalse(result["ok"])
            self.assertIn("about.json", str(result["errors"]))
            self.assertNotIn("secret", str(result))

    def test_early_warnings_are_distinct_from_the_protocol_limit(self):
        mib = 1024 ** 2
        self.assertIsNone(doctor.capacity_notice(24 * mib - 1))
        for size, expected in ((24, "试验"), (28, "兼容"), (32, "兼容")):
            self.assertIn(expected, doctor.capacity_notice(size * mib))
        with self.assertRaises(ValueError):
            doctor.capacity_notice(32 * mib + 1)

    def test_no_links_and_stable_read(self):
        original = doctor.verify_heads
        def drift(*args):
            write_json(self.data / "about.json", {"new": 1})
            return original(*args)
        with patch.object(doctor, "verify_heads", side_effect=drift):
            self.assertIn("变化", str(self.scan()["errors"]))
        with patch.object(doctor, "no_links", side_effect=ValueError("unsafe link")):
            self.assertFalse(self.scan()["ok"])

    def test_json_output_and_exit_status(self):
        for ok in (True, False):
            if not ok:
                write_json(self.private, {})
            buf = io.StringIO()
            with patch.object(doctor, "ROOT", self.root), redirect_stdout(buf):
                code = doctor.main(["--json"])
            self.assertEqual(code, 0 if ok else 1)
            self.assertEqual(json.loads(buf.getvalue())["ok"], ok)


if __name__ == "__main__":
    unittest.main()
