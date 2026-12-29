"""Synthetic public tests for the private registry and the history gate."""
from contextlib import redirect_stdout
import io
import json
import ntpath
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from tools import publish_data_r2 as pub, publish_takedowns as guard, r2_data_protocol as cas
from tools.test_publish_data_r2 import FakeClient, make_data, write_json, registry, use_registry


class TakedownTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = self.root / "site" / "data"
        self.private = self.root / "private.json"
        write_json(self.private, registry())
        make_data(self.data)

    def check(self):
        return guard.audit_local_data(self.data, registry_path=self.private, media_root=self.root)

    def test_frozen_input_stops_before_metadata_or_index_rebuild_can_change_its_release(self):
        for build in (pub.build_release_plan, pub.build_v2_release_plan):
            value = {**registry(), "frozenReleases": [build(self.data).release]}
            write_json(self.private, value)
            with self.subTest(version=build.__name__), patch.object(guard, "REGISTRY_PATH", self.private):
                with self.assertRaisesRegex(RuntimeError, "冻结"):
                    guard.before_sync(self.root)
                result = self.check()
                self.assertFalse(result["ok"])
                self.assertIn("冻结", str(result["errors"]))

    def test_linked_data_or_registry_never_opened_even_with_a_valid_fixture(self):
        original = Path.lstat
        for forbidden in (self.data, self.private):
            def linked(path):
                if path == forbidden:
                    return Mock(st_mode=0o40755, st_file_attributes=0x400)
                return original(path)
            with self.subTest(name=forbidden.name), patch.object(Path, "lstat", linked):
                self.assertFalse(self.check()["ok"])

    def test_local_windows_filename_case_does_not_hide_retired_bytes(self):
        write_json(self.data / "demo.json", {"id": "demo", "entries": [
            {"id": "kept", "image": "UPPER.jpg"}
        ]})
        path = self.root / "site/images/demo/upper.jpg"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"removed")
        # 即使测试主机是 POSIX，也执行 Windows 的文件名比较，真实目录、大小和摘要仍走原流程。
        with patch.object(guard.os.path, "normcase", ntpath.normcase):
            self.assertFalse(self.check()["ok"])

    def test_registry_missing_corrupt_or_unrecognized_fails_closed(self):
        for releases in (None, [], ["bad"], ["r-" + "a" * 20] * 2):
            write_json(self.private, {**registry(), "frozenReleases": releases})
            self.assertFalse(self.check()["ok"])
        for value in (None, {}, {**registry(), "cases": []}, {**registry(), "schemaVersion": True}):
            write_json(self.private, value)
            self.assertFalse(self.check()["ok"])
        for field, value in (("scope", "unknown"), ("entryId", ""), ("assets", [])):
            bad = registry()
            bad["cases"][0]["members"][0][field] = value
            write_json(self.private, bad)
            self.assertFalse(self.check()["ok"])
        for field, value in (("sha256", "deadbeef"), ("r2Key", "images/../x"), ("kind", "other")):
            bad = registry()
            bad["cases"][0]["members"][0]["assets"][0][field] = value
            write_json(self.private, bad)
            self.assertFalse(self.check()["ok"])
        self.private = self.root / "absent.json"
        self.assertFalse(self.check()["ok"])

    def test_removed_entry_and_exact_keys_in_all_read_paths(self):
        for name, payload in (
            ("demo.json", {"id": "demo", "entries": [{"id": "lost"}]}),
            ("demo.json", {"id": "demo", "entries": [{"id": "other", "image": "group.jpg"}]}),
            ("demo.json", {"id": "demo", "entries": [{"id": "other", "images": [{"path": "group.jpg"}]}]}),
            ("demo.json", {"id": "demo", "entries": [{"id": "other", "original": "group.png"}]}),
            ("codexes.json", [{"id": "demo", "coverCodexId": "demo", "cover": "group.jpg"}]),
            ("share/demo.json", {"id": "demo", "entries": {"lost": {"title": "removed"}}}),
            ("share/demo/01.json", {"entries": {"other": {"image": {"url": "https://fixture.invalid/images/demo/gr%6Fup.jpg?v=1"}}}}),
            ("heads/demo.json", {"id": "demo", "rows": [[0, {"id": "other", "image": "group.jpg"}]]}),
            ("updates.json", {"previews": {"demo": [{"image": "group.jpg"}]}}),
        ):
            with self.subTest(name=name, payload=payload):
                make_data(self.data)
                write_json(self.data / name, payload)
                self.assertFalse(self.check()["ok"])
                write_json(self.data / name, {})
        make_data(self.data)
        write_json(self.data / "demo.json", {"id": "demo", "entries": [
            {"id": "group", "image": "other.jpg", "images": [{"path": "other.jpg"}]},
            {"id": "other", "assetCodexId": "other", "image": "group.jpg"},
        ]})
        result = self.check()
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["warnings"])

    def test_independent_cover_card_belongs_to_the_same_media_inventory(self):
        docs = {"codexes.json": [{"id": "demo", "cover": "front.jpg", "coverCodexId": "other",
                                  "coverRev": "new", "coverCardRev": "new"}],
                "demo.json": {"id": "demo", "entries": []}, "media.json": {"cardPrefix": "cards"}}
        private = guard.load_registry(self.private)
        self.assertEqual(guard.inspect_documents(set(docs), docs.get, private).media,
                         {"images/other/front.jpg", "cards/other/front.webp"})
        docs["codexes.json"][0]["coverRev"] = "changed"
        self.assertEqual(guard.inspect_documents(set(docs), docs.get, private).media, {"images/other/front.jpg"})

    def test_member_cards_follow_the_registry_but_stay_out_of_the_rollback_inventory(self):
        docs = {"codexes.json": [{"id": "demo"}], "media.json": {"cardPrefix": "cards"},
                "demo.json": {"id": "demo", "entries": [
                    {"id": "a", "image": "a.jpg", "images": [{"path": "a.jpg"}, {"path": "b.jpg"}, "c.png"]}]}}
        found = guard.inspect_documents(set(docs), docs.get, guard.load_registry(self.private))
        self.assertEqual(found.media - {"images/demo/a.jpg", "images/demo/b.jpg", "images/demo/c.png"}, {"cards/demo/a.webp"} | {
            key for key in found.media if key.startswith("originals/")})
        self.assertLessEqual({"cards/demo/b.webp", "cards/demo/c.webp"}, found.side_cards)
        self.assertFalse(found.errors)
        blocked = registry()
        blocked["cases"][0]["members"][0]["assets"][0].update(kind="card", r2Key="cards/demo/b.webp")
        write_json(self.private, blocked)
        found = guard.inspect_documents(set(docs), docs.get, guard.load_registry(self.private))
        self.assertTrue(found.errors)

    def test_redundant_codex_id_cannot_change_the_book_route(self):
        row = {"id": "kept", "codexId": "other", "image": "group.jpg"}
        for name, field, rows in (("demo.json", "entries", [row]), ("heads/demo.json", "entries", [row]),
                                  ("heads/demo.p1-0.json", "rows", [[0, row]])):
            with self.subTest(name=name):
                write_json(self.data / name, {"id": "demo", field: rows})
                self.assertFalse(self.check()["ok"])
                write_json(self.data / name, {"id": "demo", field: []})
        write_json(self.data / "demo.json", {"id": "demo", "entries": [{**row, "assetCodexId": "other"}]})
        self.assertTrue(self.check()["ok"])

    def test_member_original_flag_falls_back_to_path_for_visible_originals(self):
        for primary in (False, True):
            for flag in (False, True):
                with self.subTest(primary=primary, flag=flag):
                    rows = [{"path": "group.png", "_hasOriginal": flag}]
                    if not primary:
                        rows.insert(0, {"path": "front.jpg"})
                    row = {"id": "kept", "image": rows[0]["path"], "images": rows}
                    write_json(self.data / "demo.json", {"id": "demo", "entries": [row], "hasOriginal": True})
                    self.assertEqual(self.check()["ok"], not flag)

    def test_updates_sample_uses_parent_book_and_trimmed_filename(self):
        for sample, ok in (({"image": "group.jpg", "codexId": "other"}, False),
                           ({"image": " group.jpg "}, False),
                           ({"image": "group.jpg", "assetCodexId": "other"}, True)):
            for data in ({"previews": {"demo": [sample]}},
                         {"batches": [{"books": [{"codexId": " demo ", "samples": [sample]}]}]}):
                with self.subTest(data=data):
                    write_json(self.data / "updates.json", data)
                    self.assertEqual(self.check()["ok"], ok)

    def test_cross_book_renamed_bytes_and_missing_local_cache(self):
        write_json(self.data / "demo.json", {"id": "demo", "entries": [
            {"id": "new-id", "assetCodexId": "owner", "image": "renamed.jpg"}
        ]})
        path = self.root / "site/images/owner/renamed.jpg"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"removed")
        self.assertFalse(self.check()["ok"])
        path.write_bytes(b"unrelated")
        self.assertTrue(self.check()["ok"])
        write_json(self.data / "demo.json", {"id": "demo", "entries": [
            {"id": "other", "image": "../owner/renamed.jpg"},
        ]})
        self.assertFalse(self.check()["ok"])

    def test_compact_artist_samples_and_strings_consume_their_physical_media(self):
        for name, info in (
            ("artist_index.json", {"book": "demo", "samples": {"x": ["group", "", "", 0]}}),
            ("artist_index.json", {"book": "other", "samples": {"x": ["kept", "group.jpg", "", 0, "demo"]}}),
            ("artist_strings.json", {"books": ["demo"], "strings": [[[0, 1], 0, "kept", "group.jpg"]]}),
            ("artist_strings.json", {"books": ["other"], "strings": [[[0, 1], 0, "group", "", "", "demo"]]}),
        ):
            with self.subTest(name=name, info=info):
                write_json(self.data / name, {"schema": 1, "versions": {"n5": info}})
                self.assertIn("下架", str(self.check()["errors"]))
                write_json(self.data / name, {"schema": 1, "versions": {}})
        write_json(self.data / "artist_strings.json", {"schema": 1, "versions": {"n5":
                   {"books": ["demo"], "strings": [[[0, 1]], [[1, 2], 0, "group", "other.jpg"]]}}})
        self.assertTrue(self.check()["ok"])
        self.assertEqual(self.check()["counts"]["media"], 1)

    def test_legacy_members_inherit_entry_owner_and_book_routing(self):
        for member in ("group.jpg", {"image": "group.jpg"}, {"url": "group.jpg"}, {"src": "group.jpg"},
                       {"path": "group.jpg", "assetCodexId": "former"},
                       {"path": "safe.jpg", "original": "group.png", "assetCodexId": "former"}):
            with self.subTest(member=member):
                write_json(self.data / "demo.json", {"id": "demo", "entries": [
                    {"id": "ok", "image": "front.jpg", "images": [member]}]})
                self.assertIn("下架", str(self.check()["errors"]))
        write_json(self.data / "codexes.json", [{"id": "demo", "assetPathMode": "relative",
                   "baseUrl": "https://fixture.invalid/images/demo"}])
        write_json(self.data / "demo.json", {"id": "demo", "entries": [
            {"id": "ok", "assetCodexId": "other", "image": "group.jpg"}]})
        self.assertIn("下架", str(self.check()["errors"]))
        # 分书 dataUrl 不等于书目 dataUrl，不能据此把站内路径当成站外而漏查。
        write_json(self.data / "codexes.json", [{"id": "demo"}])
        write_json(self.data / "demo.json", {"id": "demo", "dataUrl": "https://source.invalid",
                   "entries": [{"id": "ok", "image": "group.jpg"}]})
        self.assertIn("下架", str(self.check()["errors"]))

    def test_glossary_tags_and_tutorial_images_are_not_codex_media(self):
        write_json(self.data / "tag_zh/core.json", {"d": {"cover": "封面", "image": "图片"}})
        write_json(self.data / "tutorials.json", {"tutorials": [{"cover": "example.jpg"}]})
        write_json(self.data / "tutorials/book.json", {"slides": [{"image": "local.jpg"}]})
        self.assertTrue(self.check()["ok"])
        self.assertEqual(self.check()["counts"]["media"], 0)


class MemoryStore(FakeClient):
    def head_metadata(self, key):
        meta = super().head_metadata(key)
        if meta:
            meta.update(content_type=cas.JSON_TYPE, etag='"seen"')
        return meta

    def create_bytes(self, key, body, cache):
        if key in self.objects:
            return 412
        self.put_bytes(key, body, cache)
        return 200


class HistoryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.private = use_registry(self)
        self.data = self.root / "data"
        self.store = MemoryStore()
        make_data(self.data)
        self.stdout = io.StringIO()
        for mock in (patch.object(guard, "ROOT", self.root), patch.object(pub, "load_config", return_value={
                "data_release_format": "dual"}), patch.object(pub, "R2DataClient", return_value=self.store),
                patch("socket.socket", side_effect=AssertionError("real network forbidden")),
                patch("urllib.request.urlopen", side_effect=AssertionError("real public access forbidden"))):
            mock.start()
            self.addCleanup(mock.stop)
        capture = redirect_stdout(self.stdout)
        capture.__enter__()
        self.addCleanup(capture.__exit__, None, None, None)

    def publish(self, entry=None, *, value=0):
        write_json(self.data / "demo.json", {"id": "demo", "entries": [entry] if entry else []})
        write_json(self.data / "about.json", {"value": value})
        return pub.publish_dual_release(self.store, pub.build_release_plan(self.data), pub.build_v2_release_plan(self.data))

    def frozen(self):
        return {key: self.store.get_bytes(key) for key in ("data/current.json", cas.CURRENT_KEY)}

    def test_artist_sample_blocks_new_release_and_prior_rollback(self):
        write_json(self.data / "artist_index.json", {"schema": 1, "versions": {"n5": {
            "book": "demo", "samples": {"x": ["group", "", "", 0]}}}})
        with self.assertRaisesRegex(RuntimeError, "下架"):
            self.publish()
        self.assertEqual(self.store.operations, [])
        previous = registry()
        previous["cases"][0]["status"] = "withdrawn"
        write_json(self.private, previous)
        self.publish()
        write_json(self.private, registry())
        write_json(self.data / "artist_index.json", {"schema": 1, "versions": {}})
        self.publish(value=2)
        before = self.frozen()
        for version in ("v1", "v2"):
            with self.assertRaisesRegex(RuntimeError, "下架"):
                pub.main(["--format", version, "--rollback", "--preview"])
        self.assertEqual(self.frozen(), before)

    def historical_files(self, version, book, head=None):
        # 用旧版本的字节直接建立内存对象，避免先被当前发布器拦截或剔除首屏。
        blobs = {p.relative_to(self.data).as_posix(): p.read_bytes() for p in self.data.rglob("*.json")}
        blobs["demo.json"] = pub.json_bytes(book)
        if head is not None:
            blobs["heads/demo.json"] = pub.json_bytes({
                "source": {"demo.json": cas.sha256(blobs["demo.json"])},
                "id": "demo", "headSchema": 1, "book": {"id": "demo"}, "entries": [head],
                "tiers": {"safe": {"members": [0]}},
            })
        files = {name: {"size": len(body), "sha256": cas.sha256(body)} for name, body in blobs.items()}
        if version == "v1":
            digest = guard.v1_content_hash(files)
            release = "r-" + digest[:20]
            prefix = f"data/releases/{release}/"
            data = {"schemaVersion": 1, "release": release, "files": files, "contentHash": digest}
            self.store.put_bytes(prefix + "manifest.json", pub.json_bytes(data), cas.IMMUTABLE_CACHE)
            for name, body in blobs.items():
                self.store.put_bytes(prefix + name, body, cas.IMMUTABLE_CACHE)
        else:
            data = cas.make_manifest(files)
            release = data["release"]
            self.store.put_bytes(cas.manifest_key(release), cas.json_bytes(data), cas.IMMUTABLE_CACHE)
            for body in blobs.values():
                self.store.put_bytes(cas.object_key(cas.sha256(body)), body, cas.IMMUTABLE_CACHE)
        return release

    def test_old_release_must_meet_book_rating_and_head_contracts_before_activation(self):
        self.publish()
        before = self.frozen()
        safe = {"id": "a", "rating": "safe"}
        for version in ("v1", "v2"):
            for label, change, head in (
                ("整书", {"nsfw": True, "entries": [safe]}, None),
                ("分级", {"entries": [{**safe, "level": "r18"}]}, None),
                ("首屏", {"entries": [{**safe, "rating": "r18"}]}, safe),
            ):
                with self.subTest(version=version, case=label):
                    target = self.historical_files(version, {"id": "demo", **change}, head)
                    self.store.operations.clear()
                    with self.assertRaisesRegex(RuntimeError, "禁止激活目标"):
                        pub.history.change_release(self.store, "data", version, target)
                    self.assertEqual(self.store.operations, [])
                    self.assertEqual(before, self.frozen())

    def test_can_leave_invalid_old_release_and_activate_matching_head(self):
        self.publish()
        row = {"id": "a", "rating": "safe"}
        for version, key in (("v1", "data/current.json"), ("v2", cas.CURRENT_KEY)):
            with self.subTest(version=version):
                bad = self.historical_files(version, {"id": "demo", "entries": [row], "nsfw": True})
                good = self.historical_files(version, {"id": "demo", "entries": [row]}, row)
                pointer = self.store.get_json(key)
                manifest = pub.history.load_manifest(self.store, "data", version, bad)
                pointer.update(release=bad, contentHash=manifest["contentHash"],
                               manifest=pointer["manifest"].replace(pointer["release"], bad))
                self.store.put_bytes(key, pub.json_bytes(pointer), "no-cache")
                answer = pub.history.change_release(self.store, "data", version, good)
                self.assertEqual(answer["pointer"]["release"], good)
                self.assertEqual(self.store.get_json(key)["previousRelease"], bad)
                with self.assertRaisesRegex(RuntimeError, "禁止激活目标"):
                    pub.history.change_release(self.store, "data", version)

    def test_shared_small_v2_objects_are_verified_once_per_inventory_not_once_per_path(self):
        from collections import Counter
        self.publish()
        for version, pointer in (("v1", "data/current.json"), ("v2", cas.CURRENT_KEY)):
            manifest = pub.history.load_manifest(self.store, "data", version, self.store.get_json(pointer)["release"])
            files = manifest["files"]
            self.assertLess(len({row["sha256"] for row in files.values()}), len(files))
            for attempt in range(2):
                with (self.subTest(version=version, attempt=attempt),
                      patch.object(self.store, "head_metadata", wraps=self.store.head_metadata) as heads,
                      patch.object(self.store, "get_bytes", wraps=self.store.get_bytes) as bodies):
                    result = pub.history.read_inventory(self.store, "data", version, manifest, guard.load_registry())
                    self.assertFalse(result.errors)
                    self.assertEqual(result.books, {"demo": 0})
                    expected = {cas.object_key(row["sha256"]) for row in files.values()} if version == "v2" else {
                        f"data/releases/{manifest['release']}/{name}" for name in files}
                    for requests in (heads, bodies):
                        self.assertEqual(Counter(call.args[0] for call in requests.call_args_list), Counter(expected))

    def test_shared_budget_includes_exact_limit_and_falls_back_above_it(self):
        self.publish()
        rid = self.store.get_json(cas.CURRENT_KEY)["release"]
        manifest = pub.history.load_manifest(self.store, "data", "v2", rid)
        media = manifest["files"]["media.json"]
        key = cas.object_key(media["sha256"])
        uses = sum(row == media for row in manifest["files"].values())
        self.assertGreater(uses, 1)
        for budget, expected in ((media["size"] - 1, uses), (media["size"], 1)):
            with (self.subTest(budget=budget), patch.object(pub.history, "SHARED_BYTES", budget),
                  patch.object(self.store, "get_bytes", wraps=self.store.get_bytes) as bodies):
                inventory = pub.history.read_inventory(self.store, "data", "v2", manifest, guard.load_registry())
                self.assertFalse(inventory.errors)
                self.assertEqual(sum(call.args[0] == key for call in bodies.call_args_list), expected)

    def test_shared_body_reuse_cannot_hide_size_mismatch_or_skip_validation(self):
        self.publish()
        rid = self.store.get_json(cas.CURRENT_KEY)["release"]
        manifest = pub.history.load_manifest(self.store, "data", "v2", rid)
        body = manifest["files"]["media.json"]
        self.assertEqual(body, manifest["files"]["strings.json"])
        manifest["files"]["strings.json"] = {**body, "size": body["size"] + 1}
        with self.assertRaises(RuntimeError):
            pub.history.read_inventory(self.store, "data", "v2", manifest, guard.load_registry())
        manifest["files"]["strings.json"] = dict(body)
        self.store.objects[cas.object_key(body["sha256"])]["body"] = b"[]"
        with self.assertRaisesRegex(RuntimeError, "body verification"):
            pub.history.read_inventory(self.store, "data", "v2", manifest, guard.load_registry())

    def test_frozen_snapshot_remains_blocked_across_both_layouts_and_fresh_publishes(self):
        self.publish()
        earlier = {k: self.store.get_json(k)["release"] for k in self.frozen()}
        self.publish(value=2)
        before = self.frozen()
        for rid in earlier.values():
            write_json(self.private, {**registry(), "frozenReleases": [rid]})
            for version in ("v1", "v2"):
                with self.assertRaisesRegex(RuntimeError, "冻结"):
                    pub.main(["--format", version, "--rollback", "--preview"])
            with self.assertRaisesRegex(RuntimeError, "冻结"):
                self.publish()
            self.assertEqual(self.frozen(), before)

    def test_dual_requires_a_choice_and_read_only_preview_never_writes(self):
        self.publish()
        self.publish(value=2)
        before = self.frozen()
        self.store.operations.clear()
        for options in (["--rollback"], ["--format", "dual", "--rollback"],
                        ["--format", "v1", "--rollback", "--skip-public-check"],
                        ["--publish", "--preview"], ["--rollback-menu", "--review-out", "bad.json"]):
            with self.assertRaises(ValueError):
                pub.main(options)
        self.assertEqual(pub.main(["--format", "v2", "--rollback", "--preview"]), 0)
        text = self.stdout.getvalue()
        for marker in ("v1 current=", "v2 current=", "previous=", "目标=", "旧客户端", "法典变更", "媒体 key"):
            self.assertIn(marker, text)
        for answers in ([""], ["dual"], ["1", "ROLLBACK"], ["2", "ROLLBACK v1 wrong"]):
            with patch("builtins.input", side_effect=answers):
                self.assertEqual(pub.main(["--rollback-menu"]), 3)
        self.assertEqual(self.frozen(), before)
        self.assertEqual(self.store.operations, [])

    def test_menu_and_cli_switch_one_side_only_with_the_exact_target(self):
        first = self.publish()
        second = self.publish(value=1)
        for number, version, key, other in (("1", "v1", "data/current.json", cas.CURRENT_KEY),
                                             ("2", "v2", cas.CURRENT_KEY, "data/current.json")):
            with self.subTest(version=version):
                old, new = first[version]["pointer"]["release"], second[version]["pointer"]["release"]
                unchanged = self.store.get_bytes(other)
                self.store.operations.clear()
                with patch("builtins.input", side_effect=[number, f"ROLLBACK {version} {old}"]):
                    self.assertEqual(pub.main(["--rollback-menu"]), 0)
                self.assertEqual(self.store.operations, [("put", key)])
                self.assertEqual(self.store.get_bytes(other), unchanged)
                self.assertEqual(self.store.get_json(key)["release"], old)
                self.assertEqual(self.store.get_json(key)["previousRelease"], new)
                with patch("builtins.input", return_value=f"ACTIVATE {version} {new}"):
                    self.assertEqual(pub.main(["--format", version, "--activate-release", new]), 0)
                self.assertEqual(self.store.get_json(key)["release"], new)

    def test_no_previous_wrong_layout_and_corrupt_manifest_are_rejected(self):
        first = self.publish()
        before = self.frozen()
        for layout in ("v1", "v2"):
            with self.assertRaisesRegex(ValueError, "previousRelease"):
                pub.main(["--format", layout, "--rollback"])
        with self.assertRaisesRegex(ValueError, "invalid"):
            pub.main(["--format", "v2", "--activate-release", first["v1"]["pointer"]["release"]])
        manifest = "data/" + first["v1"]["pointer"]["manifest"]
        bad = self.store.get_json(manifest)
        bad["files"]["about.json"]["sha256"] = "a" * 64
        self.store.put_bytes(manifest, pub.json_bytes(bad), cas.IMMUTABLE_CACHE)
        with self.assertRaisesRegex(RuntimeError, "identity"):
            pub.activate_release(self.store, "data", first["v1"]["pointer"]["release"])
        self.assertEqual(self.frozen(), before)

    def test_dirty_or_unverified_historical_target_blocked_in_both_layouts(self):
        for entry in ({"id": "lost"}, {"id": "other", "images": [{"path": "group.jpg"}]},
                      {"id": "other", "image": "missing.jpg"}, {"id": "other", "image": "renamed.jpg"}):
            with self.subTest(entry=entry):
                old = registry()
                old["cases"][0]["status"] = "withdrawn"
                write_json(self.private, old)
                previous = self.publish(entry)
                write_json(self.private, registry())
                self.publish()
                self.store.put_bytes("images/demo/renamed.jpg", b"removed", "immutable")
                before = self.frozen()
                for version in ("v1", "v2"):
                    target = previous[version]["pointer"]["release"]
                    with self.assertRaisesRegex(RuntimeError, "禁止激活"):
                        pub.main(["--format", version, "--rollback"])
                    with self.assertRaisesRegex(RuntimeError, "禁止激活"):
                        pub.main(["--format", version, "--activate-release", target])
                    self.assertEqual(self.frozen(), before)

    def test_dirty_data_and_absent_registry_stop_before_any_publish_or_history_write(self):
        with self.assertRaisesRegex(RuntimeError, "下架"):
            self.publish({"id": "lost"})
        self.assertEqual(self.store.operations, [])
        self.publish()
        self.publish(value=1)
        self.store.operations.clear()
        with patch.object(guard, "REGISTRY_PATH", self.root / "absent.json"):
            for operation in (lambda: self.publish(value=2), lambda: pub.main(["--format", "v1", "--rollback"]),
                              lambda: pub.main(["--format", "v2", "--rollback"])):
                with self.assertRaisesRegex(ValueError, "登记"):
                    operation()
        self.assertEqual(self.store.operations, [])

    def test_confirmation_cannot_cover_another_pointer_decision_or_changed_registry(self):
        self.publish()
        self.publish(value=1)
        before = self.frozen()
        def concurrent(_prompt):
            current = self.store.get_json(cas.CURRENT_KEY)
            current["operationId"] = "a" * 32
            self.store.put_bytes(cas.CURRENT_KEY, cas.json_bytes(current), "no-store")
            return "ROLLBACK v1 " + self.store.get_json("data/current.json")["previousRelease"]
        with patch("builtins.input", side_effect=concurrent), self.assertRaisesRegex(RuntimeError, "conflict"):
            pub.main(["--format", "v1", "--rollback"])
        self.assertEqual(self.store.get_bytes("data/current.json"), before["data/current.json"])
        self.assertNotEqual(self.store.get_bytes(cas.CURRENT_KEY), before[cas.CURRENT_KEY])
        before = self.frozen()
        def edit(_prompt):
            write_json(self.private, {**registry(), "updatedAt": "changed"})
            return "ROLLBACK v2 " + self.store.get_json(cas.CURRENT_KEY)["previousRelease"]
        with patch("builtins.input", side_effect=edit), self.assertRaisesRegex(RuntimeError, "登记已变化"):
            pub.main(["--format", "v2", "--rollback"])
        self.assertEqual(self.frozen(), before)

    def test_media_substitution_during_confirmation_never_switches_either_pointer(self):
        key = "images/demo/published.jpg"
        self.store.put_bytes(key, b"allowed", "immutable")
        previous = self.publish({"id": "ok", "image": "published.jpg"})
        self.publish(value=2)
        before = self.frozen()
        for version in ("v1", "v2"):
            for replacement in (b"removed", b"another"):
                with self.subTest(version=version, replacement=replacement):
                    self.store.put_bytes(key, b"allowed", "immutable")
                    def change(_):
                        self.store.put_bytes(key, replacement, "immutable")
                        return "ROLLBACK " + version + " " + previous[version]["pointer"]["release"]
                    with patch.object(pub.history, "ask", side_effect=change):
                        with self.assertRaisesRegex(RuntimeError, "媒体"):
                            pub.history.change_release(self.store, "data", version, confirm=True)
                    self.assertEqual(self.frozen(), before)

    def test_historical_media_dedup_signed_metadata_and_exact_manual_evidence(self):
        key = "images/demo/one.jpg"
        self.store.put_bytes(key, b"clean", "immutable")
        self.store.objects[key]["sha256"] = ""
        first = self.publish({"id": "ok", "image": "one.jpg", "images": [{"path": "one.jpg"}]})
        self.publish()
        before = self.frozen()
        self.store.operations.clear()
        review = self.root / "output/proof.json"
        with patch.object(self.store, "head_metadata", wraps=self.store.head_metadata) as head, \
                self.assertRaisesRegex(RuntimeError, "禁止激活"):
            pub.main(["--format", "v2", "--rollback", "--preview", "--review-out", str(review)])
        self.assertEqual(sum(call.args[0] == key for call in head.call_args_list), 1)
        self.assertEqual(self.store.operations, [])
        proof = json.loads(review.read_bytes())
        self.assertEqual(proof["media"][key], {"size": 5, "etag": '"seen"', "sha256": ""})
        args = ["--format", "v2", "--rollback", "--media-evidence", str(review)]
        with self.assertRaises(FileExistsError):
            pub.main(["--format", "v2", "--rollback", "--preview", "--review-out", str(review)])
        with self.assertRaisesRegex(ValueError, "output"):
            pub.main(["--format", "v2", "--rollback", "--preview", "--review-out", str(self.root / "unsafe.json")])
        write_json(review, {**proof, "review": "stale"})
        with self.assertRaisesRegex(ValueError, "未绑定"):
            pub.main(args)
        proof["media"][key]["sha256"] = cas.sha256(b"clean")
        proof["media"][key]["etag"] = '"stale"'
        write_json(review, proof)
        with self.assertRaisesRegex(RuntimeError, "禁止激活"):
            pub.main(args)
        self.assertEqual(self.frozen(), before)
        proof["media"][key]["etag"] = '"seen"'
        write_json(review, proof)
        target = first["v2"]["pointer"]["release"]
        with patch("builtins.input", return_value=f"ROLLBACK v2 {target}"):
            self.assertEqual(pub.main(args), 0)

    def test_even_a_new_etag_on_unchanged_target_requires_another_review(self):
        key = "images/demo/etag.jpg"
        self.store.put_bytes(key, b"sample", "immutable")
        target = self.publish({"id": "ok", "image": "etag.jpg"})["v2"]["pointer"]["release"]
        self.publish(value=1)
        before = self.frozen()
        confirmed = False
        original_head = self.store.head_metadata
        def metadata(name):
            info = original_head(name)
            return {**info, "etag": '"different"'} if name == key and confirmed else info
        def approve(_):
            nonlocal confirmed
            confirmed = True
            return "ROLLBACK v2 " + target
        with patch.object(self.store, "head_metadata", side_effect=metadata), patch.object(pub.history, "ask", side_effect=approve):
            with self.assertRaisesRegex(RuntimeError, "媒体"):
                pub.history.change_release(self.store, "data", "v2", confirm=True)
        self.assertTrue(confirmed)
        self.assertEqual(self.frozen(), before)

    def test_external_replacement_needs_evidence_but_identical_group_is_reviewed_once(self):
        url = "https://external.invalid/demo.jpg"
        entry = {"id": "one", "image": url}
        self.publish(entry)
        self.publish(entry, value=1)
        with patch("builtins.input", side_effect=lambda prompt: prompt.split("「")[1].split("」")[0]) as answer:
            self.assertEqual(pub.main(["--format", "v1", "--rollback"]), 0)
        self.assertEqual(answer.call_count, 1)
        self.assertIn("外部引用未变化", self.stdout.getvalue())
        self.publish({"id": "one", "image": "https://other.invalid/a.jpg"})
        before = self.frozen()
        with self.assertRaisesRegex(RuntimeError, "禁止激活"):
            pub.main(["--format", "v2", "--rollback"])
        self.assertEqual(self.frozen(), before)


if __name__ == "__main__":
    unittest.main()
