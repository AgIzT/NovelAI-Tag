import hashlib
import http.client
import io
import json
import ntpath
import socket
import tempfile
import threading
import time
import unittest
import urllib.error
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image

from tools import preview_server, sync_r2, publish_data_r2, publish_takedowns
from tools.test_publish_data_r2 import make_data, registry, use_registry, write_json


class MediaMimeTests(unittest.TestCase):
    def test_webp_and_unknown_types_without_system_mapping(self):
        with tempfile.TemporaryDirectory() as tmp, patch("mimetypes.guess_type", return_value=(None, None)):
            root = Path(tmp)
            originals = root / "originals"
            originals.mkdir()
            with patch.object(preview_server, "ROOT", str(root)), patch.object(preview_server, "ORIG", str(originals)):
                for filename, expected in (("sample.webp", "image/webp"), ("sample.WEBP", "image/webp"),
                                           ("sample.unknown", "application/octet-stream")):
                    with self.subTest(filename=filename):
                        source = originals / filename
                        source.write_bytes(b"original bytes")
                        self.assertEqual(sync_r2.guess_type(source), expected)
                        handler = object.__new__(preview_server.Handler)
                        handler.path = "/originals/" + filename
                        handler.wfile = io.BytesIO()
                        handler.send_response = Mock()
                        handler.send_header = Mock()
                        handler.end_headers = Mock()
                        self.assertEqual(handler.guess_type(str(source)), expected)
                        handler._serve_original()
                        handler.send_response.assert_called_once_with(200)
                        handler.send_header.assert_any_call("Content-Type", expected)
                        self.assertEqual(handler.wfile.getvalue(), source.read_bytes())


class CollectAssetsCoverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = self.root / "site" / "data"
        self.thumbs = self.root / "site" / "images"
        self.originals = self.root / "originals"
        self.data.mkdir(parents=True)
        self.thumbs.mkdir(parents=True)
        self.originals.mkdir()
        for name, value in (("DATA_DIR", self.data), ("THUMB_DIR", self.thumbs), ("ORIG_DIR", self.originals)):
            patcher = patch.object(sync_r2, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.write_json("codexes.json", [])

    def write_json(self, filename, value):
        path = self.data / filename
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def book(self, cid="demo", **extra):
        value = {"id": cid, "entryCount": 0, "imagedCount": 0, "entries": [], **extra}
        self.write_json(cid + ".json", value)
        return value

    def picture(self, cid, filename, original=False):
        path = (self.originals if original else self.thumbs) / cid / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (12, 18), "navy").save(path)
        return path

    def test_standalone_root_cover_is_collected_without_synthetic_entry_or_metadata_write(self):
        cover = self.picture("demo", "cover-winter.png")
        self.book(cover=cover.name, coverRev="manual-cover-revision")
        before = (self.data / "demo.json").read_bytes()
        assets, issues, changed, stats = sync_r2.collect_assets()
        self.assertEqual(assets, [("image", "demo", cover.name, cover, sync_r2.sha256_hex(cover))])
        self.assertEqual(issues, [])
        self.assertEqual(changed, [])
        self.assertEqual(stats, {"hit": 0, "miss": 1})
        self.assertEqual((self.data / "demo.json").read_bytes(), before)

    def test_only_opted_in_cover_revision_gets_a_card_even_when_root_already_collected_it(self):
        cover = self.picture("demo", "cover-winter.png")
        self.book(cover=cover.name, coverRev="winter")
        for rev in ("", "autumn", "winter"):
            with self.subTest(rev=rev):
                self.write_json("codexes.json", [{"id": "demo", "cover": cover.name,
                    "coverRev": "winter", "coverCardRev": rev}])
                jobs = []
                assets, issues, changed, _ = sync_r2.collect_assets(card_jobs=jobs)
                self.assertEqual((len(assets), issues, changed), (1, [], []))
                self.assertEqual([job[:4] for job in jobs],
                    [("demo", cover.name, cover, sync_r2.sha256_hex(cover))] if rev == "winter" else [])

    def test_index_only_cover_uses_borrowed_asset_owner(self):
        cover = self.picture("legacy", "selector.png")
        self.book()
        self.write_json("codexes.json", [{"id": "demo", "cover": cover.name, "coverCodexId": "legacy"}])
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual(assets[0][1:4], ("legacy", "selector.png", cover))
        self.assertEqual(len(assets), 1)
        self.assertEqual(issues, [])

    def test_distinct_root_and_index_covers_are_both_collected(self):
        self.picture("demo", "root.png")
        self.picture("demo", "selector.png")
        self.book(cover="root.png")
        self.write_json("codexes.json", [{"id": "demo", "cover": "selector.png"}])
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual([asset[2] for asset in assets], ["root.png", "selector.png"])
        self.assertEqual(issues, [])

    def test_cover_references_deduplicate_and_leave_entry_revision_unchanged(self):
        thumb = self.picture("demo", "demo-0001.jpg")
        original = self.picture("demo", "demo-0001.png", original=True)
        secondary = self.picture("demo", "demo-0001-02.jpg")
        secondary_original = self.picture("demo", "demo-0001-02.png", original=True)
        revision = sync_r2.rev_from_hashes([sync_r2.sha256_hex(p) for p in (thumb, original, secondary, secondary_original)])
        entry = {"id": "demo-0001", "tags": "coat", "image": thumb.name, "original": original.name,
                 "imageWidth": 12, "imageHeight": 18, "assetRev": revision,
                 "images": [{"path": thumb.name, "original": original.name, "width": 12, "height": 18},
                            {"path": secondary.name, "original": secondary_original.name, "width": 12, "height": 18}]}
        self.book(cover=thumb.name, coverRev=revision, entryCount=1, imagedCount=1, entries=[entry])
        self.write_json("codexes.json", [{"id": "demo", "entryCount": 1, "imagedCount": 1,
                                          "cover": secondary.name, "coverRev": revision},
                                         {"id": "borrower", "cover": thumb.name, "coverCodexId": "demo"}])
        assets, issues, changed, stats = sync_r2.collect_assets(apply_metadata=True)
        self.assertEqual(len(assets), 4)
        self.assertEqual(len({(a[0], a[1], a[2]) for a in assets}), 4)
        self.assertEqual(issues, [])
        self.assertEqual(changed, [])
        self.assertEqual(stats, {"hit": 0, "miss": 4})
        self.assertEqual(sync_r2.load_json(self.data / "demo.json")["entries"], [entry])
        self.assertEqual(sync_r2.load_json(self.data / "demo.json")["coverRev"], revision)

    def test_external_and_relative_mode_covers_are_not_local_uploads(self):
        self.book(cover="https://example.com/cover.png")
        self.write_json("codexes.json", [
            {"id": "a", "cover": "HTTP://example.com/cover.png"},
            {"id": "b", "cover": "data:image/png;base64,AA=="},
            {"id": "c", "cover": "//example.com/cover.png"},
            {"id": "d", "cover": "images/cover.png", "assetPathMode": "relative", "assetBaseUrl": "https://example.com"},
        ])
        assets, issues, _, stats = sync_r2.collect_assets()
        self.assertEqual(assets, [])
        self.assertEqual(issues, [])
        self.assertEqual(stats, {"hit": 0, "miss": 0})

    def test_index_data_url_implies_relative_cover_paths(self):
        self.book()
        self.write_json("codexes.json", [{"id": "demo", "cover": "images/cover.png",
                                          "dataUrl": "https://example.com/data.json"}])
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual(assets, [])
        self.assertEqual(issues, [])

    def test_index_external_metadata_applies_to_root_cover(self):
        self.book(cover="images/cover.png", assetPathMode="codex")
        self.write_json("codexes.json", [{"id": "demo", "assetPathMode": "relative",
                                          "assetBaseUrl": "https://example.com"}])
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual(assets, [])
        self.assertEqual(issues, [])

    def test_explicit_index_codex_mode_overrides_root_relative_and_data_url(self):
        cover = self.picture("demo", "cover.png")
        self.book(cover=cover.name, assetPathMode="relative")
        self.write_json("codexes.json", [{"id": "demo", "assetPathMode": "codex",
                                          "dataUrl": "https://example.com/data.json"}])
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual(assets[0][1:4], ("demo", cover.name, cover))
        self.assertEqual(len(assets), 1)
        self.assertEqual(issues, [])

    def test_missing_cover_reports_once_across_root_and_index(self):
        self.book(cover="missing.png")
        self.write_json("codexes.json", [{"id": "demo", "cover": "missing.png"}])
        assets, issues, changed, _ = sync_r2.collect_assets()
        self.assertEqual(assets, [])
        self.assertEqual(issues, ["missing cover: demo/missing.png"])
        self.assertEqual(changed, [])

    def test_cover_hash_cache_uses_configured_image_prefix(self):
        cover = self.picture("demo", "cover.png")
        self.book(cover=cover.name)
        sha = sync_r2.sha256_hex(cover)
        manifest = {"art/demo/cover.png": sync_r2.manifest_entry(cover, sha)}
        with patch.object(sync_r2, "sha256_hex", side_effect=AssertionError("cache was not used")):
            assets, issues, _, stats = sync_r2.collect_assets(cfg={"image_prefix": "art"}, manifest_objects=manifest)
        self.assertEqual(assets[0][-1], sha)
        self.assertEqual(issues, [])
        self.assertEqual(stats, {"hit": 1, "miss": 0})

    def test_unchanged_thumbnail_reuses_the_recorded_size(self):
        thumb = self.picture("demo", "demo-0001.jpg")
        original = self.picture("demo", "demo-0001.png", original=True)
        self.book(entryCount=1, entries=[{"id": "demo-0001", "image": thumb.name, "original": original.name}])
        key = "images/demo/demo-0001.jpg"
        manifest = {key: {**sync_r2.manifest_entry(thumb, sync_r2.sha256_hex(thumb)), "width": 12, "height": 18}}
        local = {}
        with patch.object(sync_r2, "image_dimensions", side_effect=AssertionError("thumbnail was reopened")):
            sync_r2.collect_assets(manifest_objects=manifest, local_meta=local)
        self.assertEqual((local[key]["width"], local[key]["height"]), (12, 18))
        self.assertEqual(local["originals/demo/demo-0001.png"]["sha256"], sync_r2.sha256_hex(original))

        # A thumbnail touched since the last sync is measured again and the entry follows it.
        manifest[key]["mtime_ns"] -= 1
        with patch.object(sync_r2, "image_dimensions", return_value=(40, 60)) as measure:
            sync_r2.collect_assets(apply_metadata=True, manifest_objects=manifest, local_meta=local)
        measure.assert_called_once_with(thumb)
        self.assertEqual((local[key]["width"], local[key]["height"]), (40, 60))
        entry = sync_r2.load_json(self.data / "demo.json")["entries"][0]
        self.assertEqual((entry["imageWidth"], entry["imageHeight"]), (40, 60))

    def test_cover_cannot_escape_its_local_cache_directory(self):
        self.book(cover="../../private.txt")
        assets, issues, _, _ = sync_r2.collect_assets()
        self.assertEqual(assets, [])
        self.assertEqual(issues, ["invalid cover path: demo/../../private.txt"])

    def test_album_dimensions_use_each_display_file_and_preserve_identity(self):
        # 展示图的存放册可以与词条归属不同，原图比例也不保证一样。
        a = self.picture("legacy", "a.jpg")
        b = self.picture("legacy", "b.jpg")
        Image.new("RGB", (31, 17), "teal").save(b)
        oa = self.picture("legacy", "a.png", original=True)
        ob = self.picture("legacy", "b.png", original=True)
        rev = sync_r2.file_rev([a, oa, b, ob])
        entry = {"id": "stable", "image": a.name, "original": oa.name, "assetRev": rev,
                 "assetCodexId": "legacy", "imageWidth": 12, "imageHeight": 18,
                 "images": [{"path": a.name, "original": oa.name, "width": 1, "height": 2},
                            {"path": b.name, "original": ob.name, "rawTag": "second", "negative": ""}]}
        self.book(entryCount=1, imagedCount=1, entries=[entry])
        path = self.data / "demo.json"
        before = path.read_bytes()
        local = {}
        jobs = []
        assets, issues, _, _ = sync_r2.collect_assets(local_meta=local, card_jobs=jobs)
        self.assertEqual((len(assets), len(jobs), issues, path.read_bytes()), (4, 2, [], before))
        self.assertEqual(local["images/legacy/b.jpg"].get("width"), 31)
        with patch.object(sync_r2, "image_dimensions", side_effect=AssertionError("unchanged image reopened")):
            _, _, changed, _ = sync_r2.collect_assets(apply_metadata=True, manifest_objects=local)
            self.assertEqual(changed, [path])
            entry["images"][0].update(width=12, height=18)
            entry["images"][1].update(width=31, height=17)
            self.assertEqual(sync_r2.load_json(path)["entries"], [entry])
            self.assertEqual(sync_r2.collect_assets(True, manifest_objects=local)[2], [])
        Image.new("RGB", (41, 13), "white").save(b)
        local["images/legacy/b.jpg"]["mtime_ns"] -= 1
        sync_r2.collect_assets(True, manifest_objects=local)
        updated = sync_r2.load_json(path)["entries"][0]
        self.assertEqual(updated["images"][1]["width"], 41)
        self.assertNotEqual(updated["assetRev"], rev)

    def test_metadata_keeps_book_format_and_final_newline(self):
        path = self.data / "book.json"
        for raw in (b'{"x":1}', b'{"x": 1}', b'{"x":1}\r\n', b'{\n  "x": 1\n}\n'):
            path.write_bytes(raw)
            sync_r2.write_json(path, {"x": 2})
            self.assertEqual(path.read_bytes(), raw.replace(b"1", b"2"))

    def test_missing_album_member_never_borrows_cover_dimensions(self):
        cover = self.picture("demo", "demo-0001.jpg")
        entry = {"id": "demo-0001", "image": cover.name,
                 "images": [{"path": cover.name}, {"path": "missing.jpg"}]}
        self.book(entryCount=1, imagedCount=1, entries=[entry])
        missing = set()
        sync_r2.collect_assets(True, missing_keys=missing)
        result = sync_r2.load_json(self.data / "demo.json")["entries"][0]
        self.assertEqual(result["images"][1], entry["images"][1])
        self.assertIn("images/demo/missing.jpg", missing)
        self.assertEqual(result["images"][0].get("height"), 18)

    def test_single_member_and_relative_album_do_not_gain_local_sizes(self):
        for name in ("a.png", "b.png"):
            self.picture("demo", name)
        for options, items in [({}, [{"path": "a.png"}]),
                               ({"assetPathMode": "relative"}, [{"path": "a.png"}, {"path": "b.png"}])]:
            self.book(entries=[{"id": "e", "image": "a.png", "images": items}], **options)
            sync_r2.collect_assets(True)
            self.assertEqual(sync_r2.load_json(self.data / "demo.json")["entries"][0]["images"], items)


    def test_primary_member_explicit_original_is_independent_of_shared_display(self):
        self.picture("legacy", "base.jpg")
        self.picture("legacy", "other.jpg")
        self.picture("legacy", "thumb.png", original=True)
        for primary in (None, "thumb.png"):
            with self.subTest(primary=primary):
                entry = {"id": "kept", "image": "base.jpg", "assetCodexId": "legacy",
                         "images": [{"path": "base.jpg", "original": "separate.png"}, {"path": "other.jpg"}]}
                if primary:
                    entry["original"] = primary
                self.book(entries=[entry])
                missing = set()
                sync_r2.collect_assets(missing_keys=missing)
                self.assertIn("originals/legacy/separate.png", missing)
        self.picture("legacy", "separate.png", original=True)
        assets, _, _, _ = sync_r2.collect_assets()
        keys = [(kind, owner, name) for kind, owner, name, *_ in assets]
        self.assertEqual(keys.count(("image", "legacy", "base.jpg")), 1)
        self.assertEqual(keys.count(("original", "legacy", "separate.png")), 1)
        self.assertEqual(keys.count(("original", "legacy", "thumb.png")), 1)

    def test_old_image_spellings_also_collect_the_matching_media(self):
        for secondary in ("more.jpg", {"url": "more.jpg"}, {"src": "more.jpg"}, {"image": "more.jpg"}):
            with self.subTest(secondary=secondary):
                self.book(entries=[{"id": "ok", "image": "base.jpg", "images": [secondary]}])
                missing = set()
                sync_r2.collect_assets(missing_keys=missing)
                self.assertIn("images/demo/more.jpg", missing)

    def test_member_only_book_keeps_entry_owner_and_primary_original_over_inferred_name(self):
        self.picture("owner", "display.jpg")
        self.picture("owner", "kept.png", original=True)
        self.picture("owner", "chosen.png", original=True)
        for top in ({}, {"image": "display.jpg"}):
            with self.subTest(top=top):
                self.book(entries=[{**top, "id": "kept", "assetCodexId": "owner",
                                    "images": [{"src": "display.jpg", "original": "chosen.png"}]}])
                assets, _, _, _ = sync_r2.collect_assets(apply_metadata=True)
                entry = sync_r2.load_json(self.data / "demo.json")["entries"][0]
                self.assertEqual(entry.get("assetCodexId"), "owner")
                self.assertEqual(entry.get("original", "chosen.png"), "chosen.png")
                self.assertEqual([(kind, name) for kind, _, name, *_ in assets],
                                 [("image", "display.jpg"), ("original", "chosen.png")])

    def test_local_original_is_checked_independently_of_external_preview(self):
        self.book(entries=[{"id": "ok", "image": "base.jpg",
                            "images": [{"path": "https://demo.invalid/extra.jpg", "original": "extra.png"}]}])
        missing = set()
        sync_r2.collect_assets(missing_keys=missing)
        self.assertIn("originals/demo/extra.png", missing)

    def test_source_only_data_url_does_not_change_a_local_cover_mode(self):
        self.picture("demo", "local.jpg")
        self.book(dataUrl="https://demo.invalid/sample.json", cover="local.jpg")
        self.write_json("codexes.json", [{"id": "demo"}])
        assets, _, _, _ = sync_r2.collect_assets()
        self.assertEqual([item[2] for item in assets], ["local.jpg"])


class SyncTakedownTests(unittest.TestCase):
    def setUp(self):
        self.private = use_registry(self)
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch("socket.socket", side_effect=AssertionError("no network")))
        self.stack.enter_context(patch("urllib.request.urlopen", side_effect=AssertionError("no network")))
        self.stack.enter_context(redirect_stdout(io.StringIO()))
        self.stack.enter_context(redirect_stderr(io.StringIO()))

    def run_sync(self, entry, files, *, media=None, route=None, remote_headers=None, argv=(),
                 mutate_during_list=False, edit_during_probe=False, stale_cache=False,
                 freeze_input=False, card=False, remote=None, no_hash=False, warm=False,
                 edit_after_first=None, windows_lookup=False):
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            root = Path(tmp)
            data = root / "site/data"
            make_data(data)
            write_json(data / "demo.json", {"id": "demo", "entries": [entry]})
            write_json(data / "codexes.json", [{"id": "demo", **(route or {})}])
            write_json(data / "media.json", media or {})
            if edit_after_first:
                write_json(data / "second.json", {"id": "second", "entries": [{**entry, "id": "kept2", "assetCodexId": "demo"}]})
                write_json(data / "codexes.json", [{"id": "demo"}, {"id": "second"}])
            for name, body in files.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(body)
            if stale_cache:
                path = root / "originals/demo/ok.png"
                write_json(root / "sync.json", {"objects": {
                    "originals/demo/ok.png": sync_r2.manifest_entry(path, "a" * 64)
                }})
            if warm:
                image = root / "site/images/demo/one.jpg"
                write_json(root / "sync.json", {"objects": {
                    "images/demo/one.jpg": sync_r2.manifest_entry(image, sync_r2.sha256_hex(image))
                }})
            if freeze_input:
                write_json(self.private, {**registry(), "frozenReleases": [publish_data_r2.build_release_plan(data).release]})
            before = {p.name: p.read_bytes() for p in data.glob("*.json")}
            cfg = {"image_prefix": "images", "original_prefix": "originals", "upload_workers": 1}
            for key, value in (("ROOT", root), ("DATA_DIR", data), ("THUMB_DIR", root / "site/images"),
                               ("ORIG_DIR", root / "originals"), ("MANIFEST_PATH", root / "sync.json"),
                               ("MEDIA_PATH", data / "media.json")):
                stack.enter_context(patch.object(sync_r2, key, value))
            if windows_lookup:
                # POSIX 上只模拟 Windows 查找名称，不替代实际打开文件和摘要检查。
                class WindowsCache(type(Path())):
                    def __truediv__(self, name):
                        path = super().__truediv__(name)
                        if not path.exists() and self.is_dir():
                            return next((p for p in self.iterdir() if ntpath.normcase(p.name) == ntpath.normcase(str(name))), path)
                        return path
                stack.enter_context(patch.object(sync_r2, "THUMB_DIR", WindowsCache(root / "site/images")))
            if edit_after_first:
                original_write = sync_r2.write_json
                def interleave(path, *args, **kwargs):
                    result = original_write(path, *args, **kwargs)
                    if path == data / "demo.json":
                        changed = sync_r2.load_json(data / edit_after_first)
                        (changed[0] if isinstance(changed, list) else changed)["operator"] = "newer edit"
                        write_json(data / edit_after_first, changed)
                    return result
                stack.enter_context(patch.object(sync_r2, "write_json", side_effect=interleave))
            stack.enter_context(patch("sys.argv", ["sync_r2.py", *argv]))
            stack.enter_context(patch.object(sync_r2, "load_config", return_value=cfg))
            stack.enter_context(patch.object(sync_r2, "image_dimensions", return_value=(12, 18)))
            cards = [("demo", "one.webp", root / "site/cards/demo/one.webp")] if card else []
            stack.enter_context(patch.object(sync_r2.card_images, "ensure_cards", return_value=(cards, [], {"failed": 0})))
            client = stack.enter_context(patch.object(sync_r2, "R2Client")).return_value
            def probe(*_args, **_kwargs):
                if edit_during_probe:
                    write_json(data / "demo.json", {"id": "demo", "entries": [], "operator": "newer edit"})
                return 206, {"content-range": "bytes 0-0/32"} if remote_headers is None else remote_headers, b"x"
            client.get.side_effect = probe
            remote = remote or {}
            listed = {key: {"size": len(body)} for key, body in remote.items()}
            client.list_objects_v2.return_value = {k: v for k, v in listed.items() if k.startswith("images/strings/")}
            def head(key):
                headers = {"content-length": str(len(remote[key]))}
                if not no_hash:
                    headers["x-amz-meta-sha256"] = hashlib.sha256(remote[key]).hexdigest()
                return 200, headers, b""
            client.head.side_effect = head
            client.put_file.return_value = (200, {}, b"")
            def list_remote(*_args, **_kwargs):
                if mutate_during_list:
                    write_json(self.private, {**registry(), "updatedAt": "new decision"})
                return listed
            stack.enter_context(patch.object(sync_r2, "list_remote_objects", side_effect=list_remote))
            code = sync_r2.main()
            if edit_after_first:
                edited = sync_r2.load_json(data / edit_after_first)
                self.assertEqual((edited[0] if isinstance(edited, list) else edited).get("operator"), "newer edit")
            if edit_during_probe:
                self.assertEqual(sync_r2.load_json(data / "demo.json").get("operator"), "newer edit")
            unchanged = before == {p.name: p.read_bytes() for p in data.glob("*.json")}
            return code, client, unchanged

    def test_final_object_set_includes_inferred_originals_strings_cards_and_actual_prefix(self):
        normal = {"id": "ok", "image": "one.jpg"}
        selected = {"id": "ok", "image": "group.jpg"}
        for label, entry, files, options in (
            ("auto original", {"id": "group", "image": "one.jpg"}, {"originals/demo/group.png": b"any"}, {}),
            ("inferred secondary", {**normal, "images": [{"path": "sec.jpg"}]},
             {"originals/demo/sec.jpg": b"retired"}, {}),
            ("strings", normal, {"site/images/strings/other.jpg": b"removed"}, {}),
            ("card", normal, {"site/cards/demo/one.webp": b"removed"}, {"card": True}),
            ("actual prefix", selected, {"site/images/demo/group.jpg": b"any"}, {"media": {"imagePrefix": "moved"}}),
            ("external local copy", selected, {"site/images/demo/group.jpg": b"any"},
             {"route": {"assetPathMode": "relative", "assetBaseUrl": "https://fixture.invalid"}}),
            ("entry only", {**normal, "id": "lost"}, {}, {}),
        ):
            with self.subTest(label=label):
                code, client, unchanged = self.run_sync(entry, {"site/images/demo/one.jpg": b"safe", **files}, **options)
                self.assertEqual(code, 1)
                client.put_file.assert_not_called()
                client.get.assert_not_called()
                self.assertTrue(unchanged)

    def test_missing_object_without_length_or_digest_cannot_exclude_retired_media(self):
        for headers in ({}, {"content-range": "bytes 0-0/*"}, {"content-range": "invalid"},
                        {"content-range": "bytes 0-0/0"}, {"content-range": "bytes 0-1/123"}):
            with self.subTest(headers=headers):
                code, client, unchanged = self.run_sync({"id": "ok", "image": "missing.jpg"}, {}, remote_headers=headers)
                self.assertEqual(code, 1)
                self.assertTrue(unchanged)
                client.put_file.assert_not_called()
        for headers in ({"content-range": "bytes 0-0/100"}, {"x-amz-meta-sha256": hashlib.sha256(b"allowed").hexdigest()}):
            with self.subTest(headers=headers):
                code, client, _ = self.run_sync({"id": "ok", "image": "missing.jpg"}, {}, remote_headers=headers)
                self.assertEqual(code, 2)
                self.assertEqual(client.get.call_count, 1)

    def test_original_flag_uses_member_path_unless_disabled_or_overridden(self):
        for primary in (True, False):
            for flag in (False, True):
                with self.subTest(primary=primary, flag=flag):
                    rows = [{"path": "legacy.png", "_hasOriginal": flag}]
                    if not primary:
                        rows.insert(0, {"path": "main.jpg"})
                    entry = {"id": "ok", "image": rows[0]["path"], "images": rows}
                    code, client, _ = self.run_sync(entry, {})
                    requested = {c.args[0] for c in client.get.call_args_list}
                    self.assertEqual(code, 2)
                    self.assertEqual("originals/demo/legacy.png" in requested, flag)
                    if primary and flag:
                        code, client, _ = self.run_sync({**entry, "original": "actual.png"}, {})
                        checked = {c.args[0] for c in client.get.call_args_list}
                        self.assertIn("originals/demo/actual.png", checked)
                        self.assertNotIn("originals/demo/legacy.png", checked)

    def test_inferred_primary_does_not_override_legacy_same_name_original(self):
        entry = {"id": "ok", "original": "lead.png", "images": [
            {"path": "hero.jpg", "_hasOriginal": True}, {"path": "other.png"}]}
        code, client, _ = self.run_sync(entry, {})
        self.assertEqual(code, 2)
        checked = {call.args[0] for call in client.get.call_args_list}
        self.assertIn("originals/demo/lead.png", checked)
        self.assertIn("originals/demo/hero.jpg", checked)
        self.assertNotIn("originals/demo/other.png", checked)

    def test_case_variant_must_not_hide_a_removed_digest(self):
        code, client, _ = self.run_sync({"id": "ok", "image": "CASE.jpg"},
                                        {"site/images/demo/case.jpg": b"removed"}, windows_lookup=True)
        self.assertEqual(code, 1)
        client.put_file.assert_not_called()
        client.get.assert_not_called()

    def test_each_deferred_book_index_and_media_write_rechecks_original_bytes(self):
        for target in ("second.json", "codexes.json", "media.json"):
            with self.subTest(target=target):
                code, client, _ = self.run_sync({"id": "ok", "image": "one.jpg"}, {"site/images/demo/one.jpg": b"safe"},
                                                edit_after_first=target)
                self.assertEqual(code, 1)
                client.put_file.assert_not_called()

    def test_same_length_remote_cannot_hide_a_retired_or_unverified_object(self):
        entry = {"id": "ok", "image": "one.jpg", "original": "ok.png"}
        files = {"site/images/demo/one.jpg": b"allowed", "originals/demo/ok.png": b"safe"}
        normal = {"images/demo/one.jpg": b"allowed", "originals/demo/ok.png": b"safe"}
        for key, extra, opt in (
                ("images/demo/one.jpg", {}, {}),
                ("images/demo/one.jpg", {}, {"warm": True}),
                ("images/strings/a.jpg", {"site/images/strings/a.jpg": b"allowed"}, {}),
                ("cards/demo/one.webp", {"site/cards/demo/one.webp": b"allowed"}, {"card": True})):
            for missing in (False, True):
                with self.subTest(key=key, missing=missing, options=opt):
                    remote = {**normal, key: b"removed"}
                    code, client, _ = self.run_sync(entry, {**files, **extra}, remote=remote, no_hash=missing, **opt)
                    self.assertEqual(code, 1)
                    client.put_file.assert_not_called()
        code, client, _ = self.run_sync(entry, files, remote=normal, warm=True)
        self.assertEqual(code, 0)
        client.put_file.assert_not_called()
        client.head.assert_called_once_with("images/demo/one.jpg")

    def test_check_only_reports_a_missing_strings_object_when_books_are_current(self):
        files = {"site/images/demo/one.jpg": b"safe", "originals/demo/ok.png": b"safe",
                 "site/images/strings/new.jpg": b"missing"}
        media = {"images/demo/one.jpg": b"safe", "originals/demo/ok.png": b"safe"}
        entry = {"id": "ok", "image": "one.jpg", "original": "ok.png"}
        for remote, expected in ((media, 1), ({**media, "images/strings/new.jpg": b"missing"}, 0)):
            code, client, _ = self.run_sync(entry, files, remote=remote, argv=("--check-only",))
            client.put_file.assert_not_called()
            self.assertEqual(code, expected)

    def test_same_size_missing_cache_with_known_retired_length_requires_complete_digest(self):
        entry = {"id": "ok", "image": "missing.jpg"}
        code, client, _ = self.run_sync(entry, {}, remote_headers={"content-range": "bytes 0-0/7"})
        self.assertEqual(code, 1)
        client.put_file.assert_not_called()
        client.get.assert_called_once_with("images/demo/missing.jpg", byte_range="bytes=0-0")

    def test_serialization_and_late_card_prefix_cannot_cover_operator_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / "media.json"
            write_json(path, {})
            before = {"media.json": sync_r2.sha256_hex(path)}
            dump = json.dump
            def during_dump(*args, **kwargs):
                dump(*args, **kwargs)
                write_json(path, {"edited": True})
            with patch.object(sync_r2, "DATA_DIR", root), patch.object(sync_r2, "MEDIA_PATH", path):
                with patch.object(json, "dump", side_effect=during_dump), self.assertRaisesRegex(RuntimeError, "停止回写"):
                    sync_r2.write_media({}, revisions=before)
                self.assertEqual(json.loads(path.read_bytes()), {"edited": True})
                self.assertEqual(list(root.glob("*.tmp")), [])
                before["media.json"] = sync_r2.sha256_hex(path)
                self.assertTrue(sync_r2.write_media({}, revisions=before))
                write_json(path, {"newer": True})
                with self.assertRaisesRegex(RuntimeError, "停止回写"):
                    sync_r2.write_media({}, card_prefix="cards", revisions=before)
                self.assertEqual(json.loads(path.read_bytes()), {"newer": True})

    def test_cached_digest_cannot_hide_a_same_length_inferred_original(self):
        code, client, unchanged = self.run_sync({"id": "ok", "image": "one.jpg"},
                {"site/images/demo/one.jpg": b"safe", "originals/demo/ok.png": b"retired"}, stale_cache=True)
        self.assertEqual(code, 1)
        self.assertTrue(unchanged)
        client.put_file.assert_not_called()

    def test_frozen_source_rejected_before_automatic_metadata_rewrites(self):
        code, client, unchanged = self.run_sync({"id": "ok", "image": "one.jpg"},
                                                {"site/images/demo/one.jpg": b"safe"}, freeze_input=True)
        self.assertEqual(code, 1)
        self.assertTrue(unchanged)
        client.put_file.assert_not_called()

    def test_edit_during_missing_asset_check_is_never_overwritten(self):
        code, client, _ = self.run_sync({"id": "ok", "image": "one.jpg", "original": "missing.png"},
                                       {"site/images/demo/one.jpg": b"safe"}, edit_during_probe=True)
        self.assertEqual(code, 1)
        client.put_file.assert_not_called()

    def test_missing_local_reference_blocks_retired_key_or_remote_sha_without_an_extra_request(self):
        for image, headers, calls in (("group.jpg", {}, 0), ("missing.jpg",
                {"x-amz-meta-sha256": hashlib.sha256(b"removed").hexdigest()}, 1)):
            with self.subTest(image=image):
                code, client, unchanged = self.run_sync({"id": "ok", "image": image}, {}, remote_headers=headers)
                self.assertEqual(code, 1)
                self.assertEqual(client.get.call_count, calls)
                client.put_file.assert_not_called()
                self.assertTrue(unchanged)
        code, client, _ = self.run_sync({"id": "group", "image": "still-visible.jpg"}, {})
        self.assertEqual(code, 2)
        client.get.assert_called_once_with("images/demo/still-visible.jpg", byte_range="bytes=0-0")

    def test_out_of_scope_input_and_linked_cache_rejected_before_reading_assets(self):
        original = Path.lstat
        def linked(path):
            if path.parts[-2:] == ("site", "images"):
                return Mock(st_mode=0o40755, st_file_attributes=0x400)
            return original(path)
        files = {"site/images/demo/one.jpg": b"safe", "site/images/outside.jpg": b"elsewhere"}
        with patch.object(sync_r2, "sha256_hex", side_effect=AssertionError("must not read untrusted path")):
            for row in ({"id": "ok", "image": "../outside.jpg"}, {"id": "../outside", "image": "one.jpg"}):
                with self.subTest(row=row):
                    code, client, _ = self.run_sync(row, files)
                    self.assertEqual(code, 1)
                    client.put_file.assert_not_called()
            with patch.object(Path, "lstat", linked):
                code, client, _ = self.run_sync({"id": "ok", "image": "one.jpg"}, files)
                self.assertEqual(code, 1)
                client.put_file.assert_not_called()

    def test_missing_or_changed_registry_rejects_before_put_but_read_only_scan_remains_available(self):
        entry, files = {"id": "ok", "image": "one.jpg"}, {"site/images/demo/one.jpg": b"safe"}
        with patch.object(publish_takedowns, "REGISTRY_PATH", self.private.parent / "absent.json"):
            code, client, unchanged = self.run_sync(entry, files)
            self.assertEqual(code, 1)
            self.assertTrue(unchanged)
            client.put_file.assert_not_called()
            code, client, unchanged = self.run_sync(entry, files, argv=["--dry-run"])
            self.assertEqual(code, 2)
            self.assertTrue(unchanged)
            client.put_file.assert_not_called()
        code, client, _ = self.run_sync(entry, files, mutate_during_list=True)
        self.assertEqual(code, 1)
        client.put_file.assert_not_called()

    def test_direct_batch_helpers_recheck_actual_uploads(self):
        cfg = {"image_prefix": "images", "original_prefix": "originals"}
        args = SimpleNamespace(dry_run=False, check_only=False, verbose=False)
        path = self.private.parent / "renamed.jpg"
        path.write_bytes(b"removed")
        for fn, kind in ((sync_r2.sync_assets, "image"), (sync_r2.sync_strings_assets, "strings-image")):
            with self.subTest(kind=kind), patch.object(sync_r2, "R2Client") as clients, \
                    patch.object(sync_r2, "load_manifest", return_value={}), \
                    patch.object(sync_r2, "write_manifest"), patch.object(sync_r2, "list_remote_objects", return_value={}):
                clients.return_value.list_objects_v2.return_value = {}
                clients.return_value.put_file.return_value = (200, {}, b"")
                with self.assertRaisesRegex(RuntimeError, "下架"):
                    fn(args, cfg, [(kind, "demo", path.name, path, sync_r2.sha256_hex(path))])
                clients.return_value.put_file.assert_not_called()


class R2IncompleteResponseTests(unittest.TestCase):
    def config(self):
        return {"account_id": "test", "access_key_id": "test", "secret_access_key": "test",
                "bucket": "test", "image_prefix": "images", "original_prefix": "originals",
                "request_retries": 2, "retry_base_delay": 0, "http_pool_enabled": False}

    def response(self, body, truncate=False):
        # Exercise the same HTTPResponse.read() failure seen on the real R2 request.
        wire_body = body[:-7] if truncate else body
        wire = b"HTTP/1.1 200 OK\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n" + wire_body
        response = http.client.HTTPResponse(Mock(makefile=Mock(return_value=io.BytesIO(wire))))
        response.begin()
        return response

    def page(self, name, token=""):
        return (f'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                f'<Contents><Key>images/{name}.jpg</Key><Size>10</Size></Contents>'
                f'<IsTruncated>{str(bool(token)).lower()}</IsTruncated>'
                f'<NextContinuationToken>{token}</NextContinuationToken></ListBucketResult>').encode()

    def test_incomplete_second_page_retries_same_cursor_and_keeps_all_objects(self):
        first, second = self.page("first", "next-page"), self.page("second")
        with patch.object(sync_r2.urllib.request, "urlopen", side_effect=[
            self.response(first), self.response(second, truncate=True), self.response(second),
        ]) as urlopen, redirect_stdout(io.StringIO()) as output:
            objects = sync_r2.R2Client(self.config()).list_objects_v2("images")
        self.assertEqual(set(objects), {"images/first.jpg", "images/second.jpg"})
        requests = [call.args[0] for call in urlopen.call_args_list]
        self.assertEqual(len(requests), 3)
        self.assertNotIn("continuation-token", requests[0].full_url)
        self.assertIn("continuation-token=next-page", requests[1].full_url)
        self.assertEqual(requests[1].full_url, requests[2].full_url)
        self.assertTrue(all(request.get_method() == "GET" for request in requests))
        self.assertIn("request retry 1/2", output.getvalue())
        self.assertIn("IncompleteRead", output.getvalue())

    def test_repeated_incomplete_listing_stops_before_upload_or_manifest_write(self):
        body = self.page("first")
        args = SimpleNamespace(dry_run=False, check_only=False, verbose=False)
        with patch.object(sync_r2.urllib.request, "urlopen",
                          side_effect=lambda *_args, **_kwargs: self.response(body, truncate=True)) as urlopen, \
                patch.object(sync_r2.R2Client, "put_file") as upload, \
                patch.object(sync_r2, "write_manifest") as manifest, redirect_stdout(io.StringIO()):
            with self.assertRaises(http.client.IncompleteRead):
                sync_r2.sync_assets(args, self.config(), [], manifest_objects={})
        # images/ and originals/ are listed side by side. The first range to give up after its
        # 3 attempts cancels the other unless that one already started its own 3 attempts.
        self.assertIn(urlopen.call_count, (3, 4, 5, 6))
        upload.assert_not_called()
        manifest.assert_not_called()


class FakeListing:
    """Serves ListObjectsV2 pages over a fixed key set, honouring start-after and tokens."""

    def __init__(self, keys, page_size):
        self.keys = sorted(keys)
        self.page_size = page_size
        self.queries = []
        self.lock = threading.Lock()

    def __call__(self, method, key, query=None, **_kwargs):
        with self.lock:
            self.queries.append(dict(query))
        after = query.get("continuation-token") or query.get("start-after") or ""
        rest = [k for k in self.keys if k.startswith(query["prefix"]) and k > after]
        page = rest[:self.page_size]
        more = len(rest) > self.page_size
        contents = "".join(f"<Contents><Key>{k}</Key><Size>{len(k)}</Size></Contents>" for k in page)
        body = (f'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">{contents}'
                f'<IsTruncated>{str(more).lower()}</IsTruncated>'
                f'<NextContinuationToken>{page[-1] if more else ""}</NextContinuationToken></ListBucketResult>')
        return 200, {}, body.encode()


class ParallelListingTests(unittest.TestCase):
    def client(self, listing):
        client = sync_r2.R2Client({"account_id": "test", "access_key_id": "test",
                                   "secret_access_key": "test", "bucket": "test"})
        client._request = listing
        return client

    def test_key_ranges_cover_the_whole_prefix(self):
        known = [f"images/a/{n:04d}.jpg" for n in range(1, 11)] + ["originals/a/0001.png"]
        self.assertEqual(sync_r2.list_key_ranges("images", known, per_range=4), [
            ("images", None, "images/a/0004.jpg"),
            ("images", "images/a/0004.jpg", "images/a/0008.jpg"),
            ("images", "images/a/0008.jpg", None),
        ])
        self.assertEqual(sync_r2.list_key_ranges("originals/", [], per_range=4), [("originals", None, None)])

    def test_parallel_ranges_return_exactly_the_sequential_listing(self):
        local = [f"images/a/{n:04d}.jpg" for n in range(1, 11)] + [f"originals/a/{n:04d}.png" for n in range(1, 6)]
        # Remote-only keys before, between and after the local boundaries, plus other prefixes.
        remote = local + ["images/a/0000.jpg", "images/a/0004.jpg-old", "images/a/0005x.jpg", "images/zz/9.jpg",
                          "images.bak/a.jpg", "originals/b/1.png", "data/current.json"]
        sequential = self.client(FakeListing(remote, page_size=2))
        expected = {}
        with redirect_stdout(io.StringIO()):
            for prefix in ("images", "originals"):
                expected.update(sequential.list_objects_v2(prefix))
        listing = FakeListing(remote, page_size=2)
        with patch.object(sync_r2, "LIST_PAGE_SIZE", 4), redirect_stdout(io.StringIO()) as output:
            objects = sync_r2.list_remote_objects(self.client(listing), ["images", "originals"], local, workers=4)
        self.assertEqual(objects, expected)
        self.assertEqual(len(objects), len(remote) - 2)
        # Each range stops at its upper bound instead of paging on through the prefix:
        # images 3 + 3 + 2 pages, originals 2 + 1.
        self.assertEqual(len(listing.queries), 11)
        self.assertEqual(sum("start-after" in query for query in listing.queries), 3)
        self.assertIn("listed 20 remote objects (5/5 ranges)", output.getvalue())

    def test_failed_range_stops_the_listing(self):
        def broken(method, key, query=None, **_kwargs):
            if query.get("start-after"):
                raise RuntimeError("range failed")
            return FakeListing(["images/a/1.jpg"], page_size=1000)(method, key, query=query)

        with patch.object(sync_r2, "LIST_PAGE_SIZE", 1), redirect_stdout(io.StringIO()), \
                self.assertRaisesRegex(RuntimeError, "range failed"):
            sync_r2.list_remote_objects(self.client(broken), ["images"], ["images/a/1.jpg"], workers=2)


class LocalServer:
    """Loopback TCP server; each accepted connection runs `handle(conn)` in its own thread."""

    def __init__(self, test, handle, receive_buffer=None):
        self.listener = socket.socket()
        if receive_buffer:
            self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, receive_buffer)
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen(8)
        self.port = self.listener.getsockname()[1]
        self.connections = []
        self.handle = handle
        threading.Thread(target=self._accept, daemon=True).start()
        test.addCleanup(self.close)

    def _accept(self):
        while True:
            try:
                conn, _ = self.listener.accept()
            except OSError:
                return
            self.connections.append(conn)
            threading.Thread(target=self._run, args=(conn,), daemon=True).start()

    def _run(self, conn):
        try:
            self.handle(conn)
        except OSError:
            pass  # the client gave up and cleanup closed the socket

    def close(self):
        self.listener.close()
        for conn in self.connections:
            conn.close()


class R2NetworkStallTests(unittest.TestCase):
    def setUp(self):
        use_registry(self)

    def config(self, **extra):
        return {"account_id": "test", "access_key_id": "test", "secret_access_key": "test",
                "bucket": "test", "image_prefix": "images", "original_prefix": "originals",
                "retry_base_delay": 0, "http_pool_enabled": False, **extra}

    def client(self, endpoint, **extra):
        client = sync_r2.R2Client(self.config(**extra))
        client.endpoint = endpoint
        return client

    def test_defaults_give_up_on_a_stall_quickly_and_retry_more(self):
        client = sync_r2.R2Client({"account_id": "test", "access_key_id": "test",
                                   "secret_access_key": "test", "bucket": "test"})
        self.assertEqual((client.request_timeout, client.request_retries), (30.0, 8))
        self.assertEqual(sync_r2.DEFAULT_UPLOAD_RETRIES, 6)
        self.assertEqual([sync_r2.retry_delay(1.0, n) for n in range(1, 8)], [1, 2, 4, 8, 10, 10, 10])
        self.assertEqual(sync_r2.retry_delay(0, 5), 0)

    def test_dropped_connection_is_not_reported_as_a_missing_file(self):
        dropped = urllib.error.URLError(FileNotFoundError(2, "No such file or directory"))
        self.assertIn("connection dropped by network or proxy", sync_r2.describe_request_error(dropped))
        stalled = urllib.error.URLError(TimeoutError("_ssl.c:990: The handshake operation timed out"))
        self.assertIn("network stalled past the request timeout", sync_r2.describe_request_error(stalled))
        local = FileNotFoundError(2, "No such file or directory", "originals/demo/demo-0001.png")
        self.assertEqual(sync_r2.describe_request_error(local), str(local))

    def test_silent_tls_handshake_is_abandoned_at_the_request_timeout(self):
        # Accept TCP but never answer the TLS ClientHello, like a stalled direct route.
        server = LocalServer(self, lambda conn: None)
        client = self.client(f"https://127.0.0.1:{server.port}", request_timeout=0.3, request_retries=1)
        started = time.monotonic()
        with redirect_stdout(io.StringIO()) as output, self.assertRaises(urllib.error.URLError):
            client.head("images/demo/demo-0001.jpg")
        self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(len(server.connections), 2)
        self.assertIn("request retry 1/1 HEAD images/demo/demo-0001.jpg: network stalled", output.getvalue())

    def test_connection_closed_mid_handshake_is_named_as_a_network_drop(self):
        def close_after_client_hello(conn):
            conn.recv(4096)
            conn.close()

        server = LocalServer(self, close_after_client_hello)
        client = self.client(f"https://127.0.0.1:{server.port}", request_timeout=5, request_retries=1)
        with redirect_stdout(io.StringIO()) as output, self.assertRaises(urllib.error.URLError):
            client.head("images/demo/demo-0001.jpg")
        self.assertIn("connection dropped by network or proxy", output.getvalue())

    def test_upload_slower_than_the_request_timeout_still_completes(self):
        body = b"x" * (1024 * 1024)
        received = []

        def drain_slowly(conn):
            data = b""
            while b"\r\n\r\n" not in data:
                data += conn.recv(4096)
            head, _, rest = data.partition(b"\r\n\r\n")
            length = int(next(line.split(b":")[1] for line in head.split(b"\r\n")
                              if line.lower().startswith(b"content-length:")))
            got = len(rest)
            while got < length:
                chunk = conn.recv(16 * 1024)
                if not chunk:
                    break
                got += len(chunk)
                time.sleep(len(chunk) / (512 * 1024))
            received.append(got)
            conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")

        # Small socket buffers on both ends make loopback behave like a slow uplink:
        # the client can only write as fast as the server reads.
        server = LocalServer(self, drain_slowly, receive_buffer=16 * 1024)
        client = self.client(f"http://127.0.0.1:{server.port}", request_timeout=0.5)
        connect = socket.create_connection

        def connect_with_small_send_buffer(*args, **kwargs):
            sock = connect(*args, **kwargs)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 16 * 1024)
            return sock

        started = time.monotonic()
        with patch("socket.create_connection", connect_with_small_send_buffer):
            status, _headers, _body = client.put_bytes(
                "originals/demo/demo-0001.png", body, hashlib.sha256(body).hexdigest(), "image/png", "no-store")
        self.assertEqual((status, received), (200, [len(body)]))
        # One sendall() of the whole body would have hit the 0.5s timeout long before this.
        self.assertGreater(time.monotonic() - started, 1.0)

    def test_upload_progress_is_reported_in_small_steps(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets = []
            for index in range(30):
                path = root / f"demo-{index:04d}.jpg"
                path.write_bytes(b"image %d" % index)
                assets.append(("image", "demo", path.name, path, sync_r2.sha256_hex(path)))
            args = SimpleNamespace(dry_run=False, check_only=False, verbose=False, workers=4, retries=0,
                                   retry_base_delay=0, request_timeout=None, request_retries=None)
            with patch.object(sync_r2, "R2Client") as client_class, \
                    patch.object(sync_r2, "list_remote_objects", return_value={}), \
                    patch.object(sync_r2, "MANIFEST_PATH", root / "manifest.json"), \
                    redirect_stdout(io.StringIO()) as output:
                client_class.return_value.put_file.return_value = (200, {}, b"")
                counts, failures = sync_r2.sync_assets(args, self.config(), assets, manifest_objects={})
        self.assertEqual((counts["upload"], failures), (30, []))
        progress = [line for line in output.getvalue().splitlines() if line.startswith("upload progress")]
        self.assertEqual(progress, ["upload progress: 25/30, fail 0", "upload progress: 30/30, fail 0"])

    def test_manifest_keeps_the_scan_entry_for_skipped_and_uploaded_objects(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            assets, local = [], {}
            for name in ("same.jpg", "new.jpg"):
                path = root / name
                path.write_bytes(name.encode())
                sha = sync_r2.sha256_hex(path)
                assets.append(("image", "demo", name, path, sha))
                local["images/demo/" + name] = {**sync_r2.manifest_entry(path, sha), "width": 7, "height": 9}
            remote = {"images/demo/same.jpg": {"size": len(b"same.jpg")}}
            args = SimpleNamespace(dry_run=False, check_only=False, verbose=False, workers=2, retries=0,
                                   retry_base_delay=0, request_timeout=None, request_retries=None)
            with patch.object(sync_r2, "R2Client") as client_class, \
                    patch.object(sync_r2, "list_remote_objects", return_value=remote) as listing, \
                    patch.object(sync_r2, "MANIFEST_PATH", root / "manifest.json"), \
                    redirect_stdout(io.StringIO()):
                client_class.return_value.put_file.return_value = (200, {}, b"")
                counts, failures = sync_r2.sync_assets(args, self.config(), assets, manifest_objects={},
                                                       local_meta=local)
            written = json.loads((root / "manifest.json").read_text(encoding="utf-8"))["objects"]
        self.assertEqual((counts["skip"], counts["upload"], failures), (1, 1, []))
        self.assertEqual(written, local)
        # The listing is cut at the keys this sync will compare.
        self.assertEqual(sorted(listing.call_args.args[2]), sorted(local))


class CardImageSyncTests(unittest.TestCase):
    def setUp(self):
        use_registry(self)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = self.root / "site" / "data"
        self.thumbs = self.root / "site" / "images"
        self.data.mkdir(parents=True)
        self.thumbs.mkdir(parents=True)
        for name, value in (("DATA_DIR", self.data), ("THUMB_DIR", self.thumbs),
                            ("ORIG_DIR", self.root / "originals"), ("MEDIA_PATH", self.data / "media.json"),
                            ("MANIFEST_PATH", self.root / "manifest.json")):
            patcher = patch.object(sync_r2, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def write_json(self, filename, value):
        (self.data / filename).write_text(json.dumps(value), encoding="utf-8")

    def picture(self, cid, filename):
        path = self.thumbs / cid / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (12, 18), "navy").save(path)
        return path

    def config(self):
        return {"account_id": "test", "access_key_id": "test", "secret_access_key": "test",
                "bucket": "test", "image_prefix": "images", "original_prefix": "originals"}

    def args(self):
        return SimpleNamespace(dry_run=False, check_only=False, verbose=False, workers=2, retries=0,
                               retry_base_delay=0, request_timeout=None, request_retries=None)

    def test_card_jobs_cover_every_image_of_local_books_only(self):
        main, second = self.picture("demo", "demo-0001.jpg"), self.picture("demo", "demo-0001-02.jpg")
        self.picture("ext", "ext-0001.jpg")
        self.write_json("codexes.json", [{"id": "demo"}, {"id": "ext", "dataUrl": "https://example.com/data.json"}])
        self.write_json("demo.json", {"id": "demo", "entries": [{
            "id": "demo-0001", "image": main.name,
            "images": [{"path": main.name}, {"path": second.name}]}]})
        self.write_json("ext.json", {"id": "ext", "entries": [{"id": "ext-0001", "image": "ext-0001.jpg"}]})
        jobs = []
        with redirect_stdout(io.StringIO()):
            sync_r2.collect_assets(card_jobs=jobs)
        self.assertEqual([(cid, image, path, dims) for cid, image, path, _sha, dims in jobs],
                         [("demo", main.name, main, (12, 18)), ("demo", second.name, second, (12, 18))])
        self.assertEqual([job[3] for job in jobs], [sync_r2.sha256_hex(main), sync_r2.sha256_hex(second)])

    def test_card_failures_are_reported_apart_and_do_not_block_the_manifest(self):
        thumb = self.root / "demo-0001.jpg"
        card = self.root / "demo-0001.webp"
        thumb.write_bytes(b"thumb")
        card.write_bytes(b"card")
        assets = [("image", "demo", thumb.name, thumb, sync_r2.sha256_hex(thumb)),
                  ("card", "demo", card.name, card, sync_r2.sha256_hex(card))]

        def put_file(key, *_args, **_kwargs):
            return (500, {}, b"down") if key.startswith("cards/") else (200, {}, b"")

        report = {}
        with patch.object(sync_r2, "R2Client") as client_class, \
                patch.object(sync_r2, "list_remote_objects", return_value={}) as listing, \
                redirect_stdout(io.StringIO()):
            client_class.return_value.put_file.side_effect = put_file
            counts, failures = sync_r2.sync_assets(self.args(), self.config(), assets, manifest_objects={},
                                                   card_report=report)
        self.assertEqual(listing.call_args.args[1], ["cards", "images", "originals"])
        self.assertEqual((counts["upload"], counts["fail"], failures), (1, 0, []))
        self.assertEqual((report["planned"], report["upload"], report["fail"]), (1, 1, 1))
        self.assertIn("cards/demo/demo-0001.webp", report["failures"][0])
        written = json.loads((self.root / "manifest.json").read_text(encoding="utf-8"))["objects"]
        self.assertEqual(list(written), ["images/demo/demo-0001.jpg"])

    def test_listing_skips_the_card_prefix_when_there_are_no_cards(self):
        with patch.object(sync_r2, "R2Client"), \
                patch.object(sync_r2, "list_remote_objects", return_value={}) as listing, \
                redirect_stdout(io.StringIO()):
            sync_r2.sync_assets(self.args(), self.config(), [], manifest_objects={}, card_report={})
        self.assertEqual(listing.call_args.args[1], ["images", "originals"])

    def test_card_prefix_is_written_only_when_asked_and_then_kept(self):
        self.assertNotIn("cardPrefix", sync_r2.media_from_config(self.config()))
        self.assertTrue(sync_r2.write_media(self.config(), card_prefix="cards"))
        self.assertEqual(sync_r2.load_json(self.data / "media.json")["cardPrefix"], "cards")
        # Later syncs without a complete card upload keep the switch as it is.
        self.assertFalse(sync_r2.write_media(self.config()))
        self.assertEqual(sync_r2.media_from_config(self.config())["cardPrefix"], "cards")


if __name__ == "__main__":
    unittest.main()
