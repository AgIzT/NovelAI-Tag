import hashlib
import json
import io
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch


from tools.publish_data_r2 import (
    POINTER_CACHE_CONTROL,
    collect_release_files,
    RELEASE_CACHE_CONTROL,
    R2DataClient,
    activate_release,
    build_release_plan,
    check_public_release,
    check_current_release,
    publish_release,
    sha256_bytes,
)


ROLLBACK_TARGET = "r-11111111111111111111"


class FakeClient:
    def __init__(self):
        self.objects = {}
        self.operations = []
        self.fail_key = ""
        self.copy_ignores_headers = False

    def head_metadata(self, key):
        item = self.objects.get(key)
        if not item:
            return None
        return {"size": len(item["body"]), "sha256": item["sha256"], "cache_control": item["cache"]}

    def put_file(self, key, item, cache_control):
        if key == self.fail_key:
            raise RuntimeError("injected upload failure")
        body = item.path.read_bytes()
        self.objects[key] = {"body": body, "sha256": item.sha256, "cache": cache_control}
        self.operations.append(("put", key))

    def put_bytes(self, key, body, cache_control):
        if key == self.fail_key:
            raise RuntimeError("injected upload failure")
        self.objects[key] = {"body": body, "sha256": sha256_bytes(body), "cache": cache_control}
        self.operations.append(("put", key))

    def copy_file(self, source_key, key, item, cache_control):
        source = self.objects.get(source_key)
        if not source:
            raise RuntimeError(f"upload failed {key}: 404 b'NoSuchKey'")
        self.objects[key] = source if self.copy_ignores_headers else {**source, "cache": cache_control}
        self.operations.append(("copy", key))

    def get_bytes(self, key):
        item = self.objects.get(key)
        return item["body"] if item else None

    def get_json(self, key):
        item = self.objects.get(key)
        return json.loads(item["body"].decode("utf-8")) if item else None

    def get_json_snapshot(self, key):
        item = self.objects.get(key)
        return self.get_json(key), ('"' + sha256_bytes(item["body"]) + '"') if item else None

    def put_pointer(self, key, body, expected_etag):
        if self.get_json_snapshot(key)[1] != expected_etag:
            raise RuntimeError("current pointer conflict")
        self.put_bytes(key, body, POINTER_CACHE_CONTROL)


class FakePublicResponse:
    headers = {"Access-Control-Allow-Origin": "https://novelai.quicktagcloud.com"}

    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return self.body


def seed_pointer(client, release):
    client.objects["data/current.json"] = {
        "body": json.dumps({"release": release}).encode(),
        "sha256": "",
        "cache": POINTER_CACHE_CONTROL,
    }


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def make_data(root):
    write_json(root / "codexes.json", [{"id": "demo"}])
    write_json(root / "demo.json", {"id": "demo", "entries": []})
    write_json(root / "about.json", {})
    write_json(root / "announcements.json", [])
    write_json(root / "media.json", {})
    write_json(root / "strings_index.json", {})
    write_json(root / "strings.json", {})
    write_json(root / "updates.json", {"schema": 1, "batches": []})
    write_json(root / "share-index.json", {"codexes": {"demo": {"id": "demo", "shareable": True}}})
    write_json(root / "share" / "demo.json", {"id": "demo"})


def make_artist_styles(root):
    from tools.build_artist_styles import BOOK_ID, chunks_and_revision, fingerprint_book
    book = {"id": BOOK_ID, "entries": [{"id": BOOK_ID + "_one", "path": ["单画师词典", "MayRain"], "image": "one.webp"}]}
    data = {"schema": 3, "codexId": BOOK_ID, "idPrefix": BOOK_ID + "_", "nearShard": 512,
            "sourceFingerprint": fingerprint_book(book),
            "parents": [{"name": "平涂", "groups": [0], "size": 1}],
            "groups": [{"name": "细线平涂", "parent": 0, "size": 1}],
            "artists": [{"e": "one", "g": 0, "r": None, "p": 1}]}
    chunks, data["nearRevision"] = chunks_and_revision(data, [[]])
    write_json(root / "codexes.json", [{"id": "demo"}, {"id": BOOK_ID}])
    write_json(root / (BOOK_ID + ".json"), book)
    write_json(root / "artist_styles.json", data)
    shard = root / "artist_styles_near" / data["nearRevision"] / "0.json"
    shard.parent.mkdir(parents=True)
    shard.write_bytes(chunks[0])
    return data, shard


def registry():
    return {
        "schemaVersion": 1, "fingerprintAlgorithm": "sha256-file-bytes-v1",
        "frozenReleases": ["r-" + "1" * 20],
        "cases": [{
            "caseId": "synthetic", "status": "active", "members": [
                {"entryId": eid, "scope": scope, "assets": [
                    {"kind": kind, "r2Key": f"{kind}s/demo/{eid}.{ext}",
                     "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
                    for kind, ext, content in (("image", "jpg", b"removed"), ("original", "png", b"retired"))
                ]} for eid, scope in (("lost", "entry"), ("group", "image_member"))
            ],
        }],
    }


def use_registry(test):
    from tools import publish_takedowns
    tmp = tempfile.TemporaryDirectory()
    test.addCleanup(tmp.cleanup)
    path = Path(tmp.name) / "registry.json"
    write_json(path, registry())
    private = patch.object(publish_takedowns, "REGISTRY_PATH", path)
    private.start()
    test.addCleanup(private.stop)
    return path


class PublishDataR2Tests(unittest.TestCase):
    def setUp(self):
        use_registry(self)

    def test_book_parts_must_match_the_exact_source_rows(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            make_data(root)
            book = {"id": "demo", "tree": []}
            entry = {"id": "a", "rating": "r18"}
            write_json(root / "demo.json", {**book, "entries": [entry]})
            digest = hashlib.sha256((root / "demo.json").read_bytes()).hexdigest()
            part = {"partSchema": 1, "part": 1, "id": "demo", "source": {"demo.json": digest},
                    "book": book, "rows": [[0, entry]]}
            name = "heads/demo.p1-1.json"
            def included(**updates):
                write_json(root / name, {**part, **updates})
                return name in [item.relative_path for item in collect_release_files(root)]
            self.assertTrue(included())
            self.assertFalse(included(rows=[[0, {"id": "a", "rating": "safe"}]]))
            self.assertFalse(included(rows=[[1, entry]]))
            self.assertFalse(included(rows=[[0, entry], [0, entry]]))
            self.assertFalse(included(book={**book, "title": "old"}))
            self.assertFalse(included(part=3))
            # Python treats 0 and False as equal, but only the number indexes noteTemplates.
            entry["note"] = 0
            book["hasOriginal"] = False
            write_json(root / "demo.json", {**book, "entries": [entry]})
            part["source"]["demo.json"] = hashlib.sha256((root / "demo.json").read_bytes()).hexdigest()
            self.assertTrue(included())
            self.assertFalse(included(rows=[[0, {**entry, "note": False}]]))
            self.assertFalse(included(book={**book, "hasOriginal": 0}))
            self.assertFalse(included(partSchema=True))
            entry["images"] = [{"_hasOriginal": False, "scale": 1.0}]
            write_json(root / "demo.json", {**book, "entries": [entry]})
            part["source"]["demo.json"] = hashlib.sha256((root / "demo.json").read_bytes()).hexdigest()
            self.assertFalse(included(rows=[[0, {**entry, "images": [{"_hasOriginal": 0, "scale": 1}]}]]))
            self.assertTrue(included(rows=[[0, {**entry, "images": [{"_hasOriginal": False, "scale": 1}]}]]))
            write_json(root / "demo.json", {**book, "entries": []})
            self.assertFalse(included())

    def test_first_screen_projects_only_matching_rows_and_expanded_notes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            make_data(root)
            first = {"id": "1", "rating": "safe", "image": "sample.png", "flag": True}
            second = {"id": "2", "rating": "r18g", "note": [0, "world"]}
            book = {"id": "demo", "entries": [first, second], "noteTemplates": [["Hello ", "!"]]}
            write_json(root / "demo.json", book)
            digest = hashlib.sha256((root / "demo.json").read_bytes()).hexdigest()
            card = {**second, "note": "Hello world!"}
            head = {"headSchema": 1, "id": "demo", "source": {"demo.json": digest}, "book": {"id": "demo"},
                    "tiers": {"safe": {"members": [0], "visible": 1}}, "entries": [first], "featuredEntries": [card],
                    "featured": {"from": 1, "days": [["2"]]}}

            def included(**override):
                write_json(root / "heads" / "demo.json", {**head, **override})
                return "heads/demo.json" in [item.relative_path for item in collect_release_files(root)]

            self.assertTrue(included())
            self.assertFalse(included(entries=[{**first, "flag": 1}]))
            self.assertFalse(included(entries=[first, first]))
            self.assertFalse(included(featuredEntries=[{**card, "rating": "safe"}]))
            self.assertFalse(included(featuredEntries=[{**card, "note": "Hello!"}]))
            self.assertFalse(included(featuredEntries=[first]))
            self.assertFalse(included(featuredEntries=[]))
            self.assertFalse(included(featured={"from": 1, "days": [["missing"]]}))
            self.assertFalse(included(featured={"from": True, "days": [["1"]]}))
            self.assertFalse(included(tiers={"safe": {"members": [False]}}))
            self.assertFalse(included(tiers={"safe": {"members": []}}))
            self.assertFalse(included(book={"id": "wrong"}))

    def test_outdated_heads_are_left_out_of_the_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            make_data(root)
            digest = hashlib.sha256((root / "demo.json").read_bytes()).hexdigest()
            head = {"headSchema": 1, "id": "demo", "source": {"demo.json": digest}}
            write_json(root / "heads" / "demo.json", head)
            self.assertNotIn("heads/demo.json", [item.relative_path for item in collect_release_files(root)])
            write_json(root / "heads" / "demo.json", {**head, "book": {"id": "demo"},
                       "entries": [], "tiers": {"safe": {"members": []}}})
            self.assertIn("heads/demo.json", [item.relative_path for item in collect_release_files(root)])
            write_json(root / "demo.json", {"id": "demo", "entries": [], "title": "changed"})
            self.assertNotIn("heads/demo.json", [item.relative_path for item in collect_release_files(root)])

    def test_plan_rejects_contradictory_gates_even_without_lint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            for body in ({"nsfw": True}, {"entries": [{"rating": "safe", "level": "r18g"}]}):
                write_json(root / "demo.json", {"id": "demo", **body})
                with self.assertRaisesRegex(ValueError, "整书|分级"):
                    collect_release_files(root)

    def test_artist_styles_and_neighbors_share_the_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            _, shard = make_artist_styles(root)
            plan = build_release_plan(root)
            paths = {item.relative_path for item in plan.files}
            self.assertIn("artist_styles.json", paths)
            self.assertIn(shard.relative_to(root).as_posix(), paths)

    def test_style_returns_index_matches_its_own_dictionary(self):
        from tools.style_return_index import BOOKS, style_shards
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            cid = BOOKS[1]
            book = {"id": cid, "entries": [{"id": "example", "path": ["画风组词典"], "tags": "artist:alice, artist:bob"}]}
            write_json(root / "codexes.json", [{"id": "demo"}, {"id": cid}])
            write_json(root / (cid + ".json"), book)
            for path, data in style_shards({cid + ".json": book}).items():
                write_json(root / path, data)
            plan = build_release_plan(root)
            self.assertEqual(sum(f.relative_path.startswith("style_returns/") for f in plan.files), 16)
            book["entries"][0]["tags"] = "artist:carol"
            write_json(root / (cid + ".json"), book)
            with self.assertRaisesRegex(ValueError, "style_returns"):
                build_release_plan(root)

    def test_artist_style_source_mismatch_stops_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            data, _ = make_artist_styles(root)
            data["sourceFingerprint"] = "0" * 64
            write_json(root / "artist_styles.json", data)
            with self.assertRaisesRegex(ValueError, "different source book"):
                build_release_plan(root)

    def test_artist_style_missing_neighbor_stops_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            _, shard = make_artist_styles(root)
            shard.unlink()
            with self.assertRaisesRegex(ValueError, "neighbor shard"):
                build_release_plan(root)

    def test_artist_style_bad_tags_stop_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            data, _ = make_artist_styles(root)
            data['groups'][0]['tags'] = '平涂'
            write_json(root / 'artist_styles.json', data)
            with self.assertRaisesRegex(ValueError, 'tags'):
                build_release_plan(root)

    def test_public_release_check_uses_explicit_user_agent_and_origin(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)

            class FakeResponse:
                headers = {"Access-Control-Allow-Origin": "https://novelai.quicktagcloud.com"}

                def __enter__(self):
                    return self

                def __exit__(self, *_args):
                    return False

                def read(self):
                    return plan.manifest_bytes

            with patch("tools.publish_data_r2.urllib.request.urlopen", return_value=FakeResponse()) as urlopen:
                check_public_release(
                    "https://assets.quicktagcloud.com",
                    "https://novelai.quicktagcloud.com",
                    "data",
                    plan,
                )

            request = urlopen.call_args.args[0]
            self.assertEqual(request.get_header("Origin"), "https://novelai.quicktagcloud.com")
            self.assertEqual(request.get_header("User-agent"), "NovelAI-Tag-Data-Publisher/1.0")

    def test_release_is_deterministic_and_covers_share_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            write_json(root / "nested" / "extra.json", {"included": True})
            first = build_release_plan(root)
            second = build_release_plan(root)
            self.assertEqual(first.release, second.release)
            self.assertIn("share/demo.json", first.manifest["files"])
            self.assertIn("nested/extra.json", first.manifest["files"])
            self.assertEqual(first.release, first.manifest["release"])

    def test_invalid_codex_reference_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            (root / "demo.json").unlink()
            with self.assertRaisesRegex(ValueError, "codex data file is missing"):
                build_release_plan(root)

    def test_missing_share_shard_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            (root / "share" / "demo.json").unlink()
            with self.assertRaisesRegex(ValueError, "share shard is missing"):
                build_release_plan(root)

    def test_pointer_is_written_last_and_tracks_previous_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)
            client = FakeClient()
            seed_pointer(client, ROLLBACK_TARGET)
            result = publish_release(client, plan)
            self.assertEqual(client.operations[-1], ("put", "data/current.json"))
            self.assertEqual(result["pointer"]["release"], plan.release)
            self.assertEqual(result["pointer"]["previousRelease"], ROLLBACK_TARGET)
            self.assertEqual(client.objects["data/current.json"]["cache"], POINTER_CACHE_CONTROL)

    def test_republishing_same_data_keeps_the_rollback_target(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)
            client = FakeClient()
            write_json(root / "about.json", {"before": True})
            earlier = build_release_plan(root)
            publish_release(client, earlier)
            make_data(root)
            publish_release(client, plan)
            # 发布数据.bat 之后再跑发布.bat 会重发同一批数据，回滚目标不能被抹掉。
            again = publish_release(client, plan)
            self.assertEqual(again["pointer"]["previousRelease"], earlier.release)
            self.assertEqual(activate_release(client, "data", plan.release)["previousRelease"], earlier.release)

    def test_rollback_and_forward_ping_pong(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            first = build_release_plan(root)
            client = FakeClient()
            publish_release(client, first)
            write_json(root / "about.json", {"changed": True})
            second = build_release_plan(root)
            publish_release(client, second)

            back = activate_release(client, "data", client.get_json("data/current.json")["previousRelease"])
            self.assertEqual(back["release"], first.release)
            self.assertEqual(back["previousRelease"], second.release)
            forward = activate_release(client, "data", back["previousRelease"])
            self.assertEqual(forward["release"], second.release)
            self.assertEqual(forward["previousRelease"], first.release)

    def test_unchanged_files_are_copied_from_the_active_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            first = build_release_plan(root)
            client = FakeClient()
            publish_release(client, first)
            write_json(root / "about.json", {"changed": True})
            second = build_release_plan(root)
            client.operations.clear()
            with redirect_stdout(io.StringIO()) as output:
                result = publish_release(client, second)
            prefix = f"data/releases/{second.release}/"
            copied = {key for op, key in client.operations if op == "copy"}
            uploaded = {key for op, key in client.operations if op == "put"}
            self.assertEqual(copied, {prefix + item.relative_path for item in second.files
                                      if item.relative_path != "about.json"})
            self.assertEqual(uploaded, {prefix + "about.json", prefix + "manifest.json", "data/current.json"})
            self.assertEqual((result["copied"], result["uploaded"], result["skipped"]), (len(second.files) - 1, 2, 0))
            self.assertEqual(client.operations[-1], ("put", "data/current.json"))
            self.assertIn(f"release files: {len(second.files)}/{len(second.files)}", output.getvalue())
            pointer, _manifest = check_current_release(client)
            self.assertEqual(pointer["previousRelease"], first.release)

    def test_copy_that_fails_or_does_not_verify_falls_back_to_upload(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            first = build_release_plan(root)
            client = FakeClient()
            publish_release(client, first)
            old = f"data/releases/{first.release}/"
            del client.objects[old + "demo.json"]
            client.objects[old + "codexes.json"]["sha256"] = "corrupt"
            # An R2 copy that kept the source headers instead of the ones sent.
            client.objects[old + "media.json"]["cache"] = "no-store"
            client.copy_ignores_headers = True
            write_json(root / "about.json", {"changed": True})
            second = build_release_plan(root)
            client.operations.clear()
            with redirect_stdout(io.StringIO()) as output:
                publish_release(client, second)
            prefix = f"data/releases/{second.release}/"
            for name in ("demo.json", "codexes.json", "media.json"):
                self.assertIn(("put", prefix + name), client.operations)
            self.assertIn(("copy", prefix + "strings.json"), client.operations)
            self.assertEqual(client.objects[prefix + "media.json"]["cache"], RELEASE_CACHE_CONTROL)
            self.assertIn("copy failed, uploading instead", output.getvalue())
            self.assertIn("copy did not verify, uploading instead", output.getvalue())
            check_current_release(client)

    def test_failed_release_does_not_update_pointer(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)
            client = FakeClient()
            client.fail_key = f"data/releases/{plan.release}/demo.json"
            with self.assertRaisesRegex(RuntimeError, "injected"):
                publish_release(client, plan)
            self.assertNotIn("data/current.json", client.objects)

    def test_check_and_activate_existing_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)
            client = FakeClient()
            publish_release(client, plan)
            pointer, manifest = check_current_release(client)
            self.assertEqual(pointer["release"], plan.release)
            self.assertEqual(manifest["contentHash"], plan.content_hash)
            activated = activate_release(client, "data", plan.release)
            self.assertEqual(activated["release"], plan.release)

    def test_activate_rejects_incomplete_release_before_pointer_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            plan = build_release_plan(root)
            client = FakeClient()
            publish_release(client, plan)
            del client.objects[f"data/releases/{plan.release}/demo.json"]
            client.operations.clear()
            with self.assertRaisesRegex(RuntimeError, "remote verification failed"):
                activate_release(client, "data", plan.release)
            self.assertNotIn(("put", "data/current.json"), client.operations)

    def test_manual_activation_still_verifies_the_target_release_files(self):
        """闸门删了，但激活前按 manifest 逐对象核对 size+SHA 的保护必须还在。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            old = build_release_plan(root)
            client = FakeClient()
            publish_release(client, old)
            write_json(root / "codexes.json", [{"id": "demo", "type": "composition"}])
            new = build_release_plan(root)
            publish_release(client, new)
            activate_release(client, "data", old.release)
            self.assertEqual(client.get_json("data/current.json")["release"], old.release)
            activate_release(client, "data", new.release)
            self.assertEqual(client.get_json("data/current.json")["release"], new.release)

    def test_unregistered_codex_type_warns_but_never_blocks(self):
        """维护者 2026-09-01 定案：选择器不认识的类型只提示，不拦发布。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            write_json(root / "codexes.json", [{"id": "demo", "type": "brand-new"}])
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                plan = build_release_plan(root)
            self.assertIn("brand-new", stderr.getvalue())
            client = FakeClient()
            publish_release(client, plan)
            self.assertEqual(client.get_json("data/current.json")["release"], plan.release)


class PublishNetworkRetryTests(unittest.TestCase):
    def check(self, plan, responses):
        with patch("tools.publish_data_r2.urllib.request.urlopen", side_effect=responses) as urlopen,                 patch("tools.publish_data_r2.time.sleep"), redirect_stdout(io.StringIO()) as output:
            try:
                check_public_release("https://assets.quicktagcloud.com", "https://novelai.quicktagcloud.com",
                                     "data", plan)
            finally:
                self.calls, self.output = urlopen.call_count, output.getvalue()

    def test_public_release_check_retries_a_dropped_connection(self):
        with tempfile.TemporaryDirectory() as tmp:
            make_data(Path(tmp))
            plan = build_release_plan(Path(tmp))
        dropped = urllib.error.URLError(ConnectionResetError(10054, "connection reset"))
        self.check(plan, [dropped, FakePublicResponse(plan.manifest_bytes)])
        self.assertEqual(self.calls, 2)
        self.assertIn("public check retry 1/3: connection dropped by network or proxy", self.output)

    def test_public_release_check_fails_at_once_when_the_object_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            make_data(Path(tmp))
            plan = build_release_plan(Path(tmp))
        refused = urllib.error.HTTPError("https://assets.quicktagcloud.com", 403, "Forbidden", {}, io.BytesIO())
        with self.assertRaisesRegex(RuntimeError, "public release check failed"):
            self.check(plan, [refused, FakePublicResponse(plan.manifest_bytes)])
        self.assertEqual(self.calls, 1)

    def test_release_upload_retries_back_off_with_a_cap(self):
        client = R2DataClient({"account_id": "test", "access_key_id": "test",
                               "secret_access_key": "test", "bucket": "test"})
        upload = Mock(side_effect=urllib.error.URLError(FileNotFoundError(2, "No such file or directory")))
        with patch("tools.publish_data_r2.time.sleep") as sleep, redirect_stdout(io.StringIO()) as output,                 self.assertRaises(urllib.error.URLError):
            client._put_with_retries(upload, "data/releases/r-00000000000000000000/demo.json")
        self.assertEqual(upload.call_count, 7)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2, 4, 8, 10, 10])
        self.assertIn("connection dropped by network or proxy", output.getvalue())

    def test_bucketed_share_release_validates_all_declared_buckets(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_data(root)
            write_json(root / "share" / "demo.json", {
                "schema": 2, "id": "demo", "shareable": True,
                "buckets": 16, "bucketHash": "sha256-mod", "bucketIds": ["00", "0a"],
            })
            write_json(root / "share" / "demo" / "00.json", {
                "schema": 2, "id": "demo", "bucket": "00", "shareable": True, "entries": {},
            })
            with self.assertRaisesRegex(ValueError, "share bucket file is missing: share/demo/0a.json"):
                build_release_plan(root)
            write_json(root / "share" / "demo" / "0a.json", {
                "schema": 2, "id": "demo", "bucket": "0a", "shareable": True, "entries": {},
            })
            plan = build_release_plan(root)
            names = {item.relative_path for item in plan.files}
            self.assertIn("share/demo/00.json", names)
            self.assertIn("share/demo/0a.json", names)

            write_json(root / "share" / "demo.json", {
                "schema": 2, "id": "demo", "shareable": True,
                "buckets": 16, "bucketHash": "unknown", "bucketIds": ["00"],
            })
            with self.assertRaisesRegex(ValueError, "invalid bucketed share shard metadata"):
                build_release_plan(root)


if __name__ == "__main__":
    unittest.main()
