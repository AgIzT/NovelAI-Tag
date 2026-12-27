# -*- coding: utf-8 -*-
"""edit_server EditStore 核心单测：全部在临时沙箱目录运行，不碰真实 site/data。
用法：python -m unittest tools.test_edit_server  （或 python tools/test_edit_server.py）
"""
import base64
import glob
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from edit_server import EditError, EditStore, build_tree, tree_paths  # noqa: E402
from local_launcher import LocalEditStore  # noqa: E402


def _write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def make_png_dataurl(width=20, height=10, color=(200, 30, 30)):
    from PIL import Image

    im = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def make_nai_png_dataurl():
    from PIL import Image, PngImagePlugin

    payload = {
        "v4_prompt": {"caption": {
            "base_caption": "masterpiece, 1girl",
            "char_captions": [
                {"char_caption": "red hair"},
                {"char_caption": ""},
                {"char_caption": ""},
            ],
        }},
        "v4_negative_prompt": {"caption": {
            "base_caption": "lowres",
            "char_captions": [
                {"char_caption": "bad hands"},
                {"char_caption": ""},
                {"char_caption": "bad tail"},
            ],
        }},
    }
    info = PngImagePlugin.PngInfo()
    info.add_text("Software", "NovelAI")
    info.add_text("Comment", json.dumps(payload, ensure_ascii=False))
    im = Image.new("RGB", (32, 24), (90, 120, 180))
    buf = io.BytesIO()
    im.save(buf, "PNG", pnginfo=info)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def build_sandbox(root):
    """在 root 下搭一套迷你 site/data（普通书 + 紧凑书 + 外来前缀书 + 外部源锁定书）。"""
    data = os.path.join(root, "site", "data")

    testbook_entries = [
            {
                "id": "testbook-0001",
                "title": "甲一",
                "path": ["甲"],
                "tags": "one, two",
                "isNew": False,
                "image": "testbook-0001.jpg",
                "original": "testbook-0001.png",
                "imageWidth": 100,
                "imageHeight": 50,
                "assetRev": "aaaaaaaaaaaaaaaa",
                "characterPrompts": [{"label": "char1", "prompt": "girl"}],
                "credit": "某作者",
            },
            {"id": "testbook-0002", "title": "乙一", "path": ["甲", "乙"], "tags": "three", "negative": "bad", "note": "n"},
            # 单图-数组格式（pack 书那样：顶层 image 与 images[0] 镜像），P0 可编辑
            {"id": "testbook-0003", "title": "丙一", "path": ["丙"], "tags": "four", "isNew": True,
             "image": "testbook-0003.jpg", "original": "testbook-0003.png",
             "images": [{"path": "testbook-0003.jpg", "original": "testbook-0003.png"}]},
        ]
    testbook = {
        "id": "testbook",
        "title": "测试书",
        "entryCount": 3,
        "imagedCount": 2,
        "tree": build_tree(testbook_entries),
        "entries": testbook_entries,
    }
    # 默认风格：单行、分隔符带空格（json.dump 默认），与站内多数手维护书一致
    _write(os.path.join(data, "testbook.json"), json.dumps(testbook, ensure_ascii=False))

    compact_entries = [{"id": "compactbook-0001", "title": "A1", "path": ["A"], "tags": "x"}]
    compactbook = {
        "id": "compactbook",
        "title": "紧凑书",
        "entryCount": 1,
        "imagedCount": 0,
        "tree": build_tree(compact_entries),
        "entries": compact_entries,
    }
    _write(
        os.path.join(data, "compactbook.json"),
        json.dumps(compactbook, ensure_ascii=False, separators=(",", ":")),
    )

    # 合并版：词条 id 用与 cid 无关的历史前缀（如 suozhang_r18 的 codex_xxxx-NNNN）
    foreign_entries = [{"id": "codex_dead-0007", "title": "旧前缀", "path": ["X"], "tags": "y"}]
    foreignbook = {
        "id": "foreignbook",
        "title": "外来前缀书",
        "entryCount": 1,
        "imagedCount": 0,
        "tree": build_tree(foreign_entries),
        "entries": foreign_entries,
    }
    _write(os.path.join(data, "foreignbook.json"), json.dumps(foreignbook, ensure_ascii=False))

    # 下划线 id 规约的书（如 composition_style_0001）
    under_entries = [
        {"id": "underbook_0001", "title": "U1", "path": ["U"], "tags": "a"},
        {"id": "underbook_0002", "title": "U2", "path": ["U"], "tags": "b"},
    ]
    underbook = {
        "id": "underbook",
        "title": "下划线书",
        "entryCount": 2,
        "imagedCount": 0,
        "tree": build_tree(under_entries),
        "entries": under_entries,
    }
    _write(os.path.join(data, "underbook.json"), json.dumps(underbook, ensure_ascii=False))

    # 真·多图词条（images[].length > 1），图片编辑应被拒（留 P1）
    multi_entries = [{
        "id": "multibook-0001", "title": "多图", "path": ["M"], "tags": "m",
        "image": "multibook-0001.jpg", "original": "multibook-0001.png",
        "images": [{"path": "multibook-0001.jpg", "original": "multibook-0001.png"},
                   {"path": "multibook-0001_02.jpg", "original": "multibook-0001_02.png"}],
    }]
    multibook = {
        "id": "multibook", "title": "多图书", "entryCount": 1, "imagedCount": 1,
        "tree": build_tree(multi_entries), "entries": multi_entries,
    }
    _write(os.path.join(data, "multibook.json"), json.dumps(multibook, ensure_ascii=False))

    index = [
        {"id": "testbook", "title": "测试书", "entryCount": 3, "imagedCount": 2},
        {"id": "compactbook", "title": "紧凑书", "entryCount": 1, "imagedCount": 0},
        {"id": "foreignbook", "title": "外来前缀书", "entryCount": 1, "imagedCount": 0},
        {"id": "underbook", "title": "下划线书", "entryCount": 2, "imagedCount": 0},
        {"id": "multibook", "title": "多图书", "entryCount": 1, "imagedCount": 1},
        {"id": "lockbook", "title": "外部源书", "entryCount": 5, "imagedCount": 5,
         "dataUrl": "https://example.test/data.json"},
    ]
    _write(os.path.join(data, "codexes.json"), json.dumps(index, ensure_ascii=False, indent=2))


class LocalStartupTest(unittest.TestCase):
    def test_startup_connection_burst_can_wait_for_accept(self):
        # 先只监听，模拟主线程正处理上一批连接。客户端不发 HTTP 请求，不启动业务处理。
        import socket
        from contextlib import ExitStack
        from preview_server import Server as PreviewServer
        from edit_server import Server as EditorServer
        for server_type in (PreviewServer, EditorServer):
            with self.subTest(server=server_type.__module__), ExitStack() as stack:
                server = stack.enter_context(server_type(("127.0.0.1", 0), lambda *_: None))
                for _ in range(16):
                    stack.enter_context(socket.create_connection(server.server_address, timeout=1))


class EditStoreTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="edit-server-test-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.data = os.path.join(self.root, "site", "data")
        build_sandbox(self.root)
        self.store = EditStore(self.root)

    # ---------- 基础工具 ----------

    def read_book(self, cid):
        return json.loads(_read(os.path.join(self.data, cid + ".json")))

    def assert_edit_error(self, status, code, fn, *args, **kwargs):
        with self.assertRaises(EditError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (status, code))

    def test_text_and_json_atomic_writes_flush_to_disk(self):
        json_path = os.path.join(self.data, "testbook.json")
        text_path = os.path.join(self.data, "notes.txt")
        with mock.patch("edit_server.os.fsync") as fsync:
            self.store.atomic_write_json_styled(json_path, {"id": "testbook", "entries": []})
            self.store._atomic_write_text(text_path, "saved")
        self.assertEqual(fsync.call_count, 2)

    def test_atomic_replace_retries_transient_permission_error(self):
        path = os.path.join(self.data, "retry.txt")
        _write(path, "before")
        real_replace = os.replace
        calls = []

        def flaky_replace(source, target):
            calls.append((source, target))
            if len(calls) == 1:
                raise PermissionError("temporarily locked")
            return real_replace(source, target)

        with mock.patch("edit_server.os.replace", side_effect=flaky_replace), \
                mock.patch("edit_server.time.sleep") as sleep:
            self.store._atomic_write_text(path, "after")

        self.assertEqual(_read(path), "after")
        self.assertEqual(len(calls), 2)
        sleep.assert_called_once_with(0.05)

    def test_atomic_replace_stops_after_five_retries(self):
        path = os.path.join(self.data, "retry-limit.txt")
        _write(path, "before")
        with mock.patch(
            "edit_server.os.replace",
            side_effect=PermissionError("still locked"),
        ) as replace, mock.patch("edit_server.time.sleep") as sleep:
            with self.assertRaisesRegex(PermissionError, "still locked"):
                self.store._atomic_write_text(path, "after")

        self.assertEqual(_read(path), "before")
        self.assertEqual(replace.call_count, 6)
        self.assertEqual(sleep.call_args_list, [mock.call(0.05)] * 5)
        self.assertEqual(glob.glob(path + ".*.tmp"), [])

    # ---------- update ----------

    def test_update_whitelist_fields_and_preserve_others(self):
        before = self.read_book("testbook")["entries"][0]
        res = self.store.update_entry("testbook", "testbook-0001", {"title": "改名", "rating": "safe"})
        self.assertTrue(res["ok"])
        after = self.read_book("testbook")["entries"][0]
        self.assertEqual(after["title"], "改名")
        self.assertEqual(after["rating"], "safe")
        for key in ("image", "original", "assetRev", "imageWidth", "imageHeight", "characterPrompts", "credit", "isNew"):
            self.assertEqual(after[key], before[key], key)

    def test_update_returns_unpacked_note_and_keeps_packed_file(self):
        path = os.path.join(self.data, "testbook.json")
        book = self.read_book("testbook")
        book["noteTemplates"] = ["固定备注", ["种子 ", " · ", ""]]
        book["entries"][0]["note"] = 0
        book["entries"][1]["note"] = [1, "123", "artist:a"]
        _write(path, json.dumps(book, ensure_ascii=False))

        res = self.store.update_entry("testbook", "testbook-0001", {"title": "改名"})
        self.assertEqual(res["entry"]["note"], "固定备注")
        res = self.store.update_entry("testbook", book["entries"][1]["id"], {"tags": "t2"})
        self.assertEqual(res["entry"]["note"], "种子 123 · artist:a")

        after = self.read_book("testbook")
        self.assertEqual(after["noteTemplates"], book["noteTemplates"])
        self.assertEqual(after["entries"][0]["note"], 0)
        self.assertEqual(after["entries"][0]["title"], "改名")
        self.assertEqual(after["entries"][1]["note"], [1, "123", "artist:a"])

    def test_update_accepts_compatible_nsfw_rating(self):
        self.store.update_entry("testbook", "testbook-0001", {"rating": "nsfw"})
        after = self.read_book("testbook")["entries"][0]
        self.assertEqual(after["rating"], "nsfw")

    def test_update_empty_string_removes_optional_keys(self):
        self.store.update_entry("testbook", "testbook-0002", {"negative": "", "note": ""})
        after = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0002")
        self.assertNotIn("negative", after)
        self.assertNotIn("note", after)

    def test_update_rejections(self):
        up = self.store.update_entry
        self.assert_edit_error(400, "bad-request", up, "testbook", "testbook-0001", {"tags": "  "})
        self.assert_edit_error(400, "bad-request", up, "testbook", "testbook-0001", {"rating": "spicy"})
        self.assert_edit_error(400, "bad-request", up, "testbook", "testbook-0001", {"isNew": "yes"})
        self.assert_edit_error(400, "bad-request", up, "testbook", "testbook-0001", {"credit": "x"})
        self.assert_edit_error(400, "path-not-found", up, "testbook", "testbook-0001", {"path": ["不存在"]})
        self.assert_edit_error(404, "not-found", up, "testbook", "testbook-9999", {"title": "x"})
        self.assert_edit_error(404, "not-found", up, "nobook", "e", {"title": "x"})
        self.assert_edit_error(403, "codex-locked", up, "lockbook", "e", {"title": "x"})

    def test_update_path_moves_and_repositions(self):
        res = self.store.update_entry("testbook", "testbook-0003", {"path": ["甲"]})
        book = self.read_book("testbook")
        ids = [e["id"] for e in book["entries"]]
        self.assertEqual(ids, ["testbook-0001", "testbook-0003", "testbook-0002"])
        jia = next(n for n in book["tree"] if n["name"] == "甲")
        self.assertEqual(jia["count"], 3)
        self.assertEqual(res["tree"], book["tree"])
        self.assertFalse(any(n["name"] == "丙" for n in book["tree"]))

    # ---------- create / delete 与发号铁律 ----------

    def test_create_appends_into_category_with_next_seq(self):
        res = self.store.create_entry("testbook", {"title": "新词", "tags": "t", "path": ["甲"], "note": "备注"})
        self.assertEqual(res["entry"]["id"], "testbook-0004")
        book = self.read_book("testbook")
        ids = [e["id"] for e in book["entries"]]
        self.assertEqual(ids, ["testbook-0001", "testbook-0004", "testbook-0002", "testbook-0003"])
        self.assertEqual(book["editorMaxSeq"], 4)
        self.assertEqual(book["entryCount"], 4)

    def test_deleted_max_seq_is_never_reused(self):
        first = self.store.create_entry("testbook", {"title": "新1", "tags": "t", "path": ["丙"]})
        self.assertEqual(first["entry"]["id"], "testbook-0004")
        self.store.delete_entry("testbook", "testbook-0004")
        second = self.store.create_entry("testbook", {"title": "新2", "tags": "t", "path": ["丙"]})
        self.assertEqual(second["entry"]["id"], "testbook-0005")

    def test_create_in_foreign_prefix_book(self):
        # cid 与历史前缀无关 → 用 cid 起新前缀、连字符分隔，且与旧前缀 id 无冲突
        res = self.store.create_entry("foreignbook", {"title": "n", "tags": "t", "path": ["X"]})
        self.assertEqual(res["entry"]["id"], "foreignbook-0001")
        ids = [e["id"] for e in self.read_book("foreignbook")["entries"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_create_preserves_underscore_id_scheme(self):
        # 下划线规约的书新增词条应沿用下划线、且序号接历史最大值
        res = self.store.create_entry("underbook", {"title": "U3", "tags": "c", "path": ["U"]})
        self.assertEqual(res["entry"]["id"], "underbook_0003")
        self.store.delete_entry("underbook", "underbook_0003")
        again = self.store.create_entry("underbook", {"title": "U4", "tags": "d", "path": ["U"]})
        self.assertEqual(again["entry"]["id"], "underbook_0004")  # 删除号不复用，分隔符保持

    def test_create_preserves_valid_character_prompts(self):
        res = self.store.create_entry("testbook", {
            "title": "角色词", "tags": "base", "path": ["甲"],
            "characterPrompts": [
                {"label": "char1", "prompt": "girl", "negative": "bad hands"},
                {"label": "char3", "prompt": "", "negative": "bad tail"},
                {"label": "char4", "prompt": "", "negative": ""},
            ],
        })
        self.assertEqual(res["entry"]["characterPrompts"], [
            {"label": "char1", "prompt": "girl", "negative": "bad hands"},
            {"label": "char3", "prompt": "", "negative": "bad tail"},
        ])

    def test_create_rejects_malformed_character_prompts(self):
        self.assert_edit_error(400, "bad-request", self.store.create_entry, "testbook", {
            "title": "坏角色框", "tags": "base", "path": ["甲"],
            "characterPrompts": [{"label": "角色1", "prompt": "x"}],
        })
        self.assert_edit_error(400, "bad-request", self.store.create_entry, "testbook", {
            "title": "重复角色框", "tags": "base", "path": ["甲"],
            "characterPrompts": [
                {"label": "char1", "prompt": "x"},
                {"label": "char1", "prompt": "y"},
            ],
        })

    def test_delete_keeps_image_files(self):
        tdir = os.path.join(self.root, "site", "images", "testbook")
        os.makedirs(tdir)
        thumb = os.path.join(tdir, "testbook-0001.jpg")
        _write(thumb, "fake")
        res = self.store.delete_entry("testbook", "testbook-0001")
        self.assertIsNone(res["entry"])
        self.assertTrue(os.path.exists(thumb))
        book = self.read_book("testbook")
        self.assertEqual(book["entryCount"], 2)
        self.assertEqual(book["imagedCount"], 1)

    # ---------- 计数 / 树 / 索引同步 ----------

    def test_index_surgery_untouched_when_counts_unchanged(self):
        before = _read(os.path.join(self.data, "codexes.json"))
        self.store.update_entry("testbook", "testbook-0001", {"title": "只改标题"})
        self.assertEqual(_read(os.path.join(self.data, "codexes.json")), before)

    def test_index_surgery_updates_only_counts(self):
        before = _read(os.path.join(self.data, "codexes.json"))
        self.store.delete_entry("testbook", "testbook-0002")
        after = _read(os.path.join(self.data, "codexes.json"))
        expected = before.replace('"entryCount": 3', '"entryCount": 2')
        self.assertEqual(after, expected)
        self.assertIn('"dataUrl": "https://example.test/data.json"', after)

    # ---------- 原子性 / 自检 / 备份 ----------

    def test_failed_mutation_leaves_files_untouched(self):
        book_path = os.path.join(self.data, "testbook.json")
        before = _read(book_path)
        self.assert_edit_error(
            400, "bad-request", self.store.update_entry, "testbook", "testbook-0001", {"rating": "nope"}
        )
        self.assertEqual(_read(book_path), before)
        self.assertEqual(glob.glob(os.path.join(self.data, "*.tmp")), [])

    def test_index_failure_rolls_back_committed_book(self):
        book_path = os.path.join(self.data, "testbook.json")
        index_path = os.path.join(self.data, "codexes.json")
        before_book = _read(book_path)
        before_index = _read(index_path)
        original = self.store._update_index_counts
        self.store._update_index_counts = lambda *_: (_ for _ in ()).throw(OSError("simulated index failure"))
        try:
            with self.assertRaises(OSError):
                self.store.create_entry("testbook", {"title": "不应提交", "tags": "x", "path": ["甲"]})
        finally:
            self.store._update_index_counts = original
        self.assertEqual(_read(book_path), before_book)
        self.assertEqual(_read(index_path), before_index)
        self.assertEqual(glob.glob(os.path.join(self.data, "*.tmp")), [])

    def test_self_check_blocks_corrupting_mutation(self):
        book_path = os.path.join(self.data, "testbook.json")
        before = _read(book_path)

        def corrupt(data):
            data["entries"].append(dict(data["entries"][0]))  # 复制出重复 id
            return None

        self.assert_edit_error(409, "self-check-failed", self.store.mutate, "testbook", corrupt)
        self.assertEqual(_read(book_path), before)

    def test_backup_snapshot_matches_pre_edit_file(self):
        book_path = os.path.join(self.data, "testbook.json")
        before = _read(book_path)
        res = self.store.update_entry("testbook", "testbook-0001", {"title": "有备份"})
        backup = os.path.join(self.root, res["backupDir"].replace("/", os.sep), "testbook.json")
        self.assertTrue(os.path.isfile(backup))
        self.assertEqual(_read(backup), before)

    # ---------- 风格保持 ----------

    def test_compact_style_preserved(self):
        self.store.update_entry("compactbook", "compactbook-0001", {"title": "A2"})
        text = _read(os.path.join(self.data, "compactbook.json"))
        self.assertTrue(text.startswith('{"id":"compactbook"'))
        self.assertNotIn('": "', text.split('"title"')[0])

    def test_spaced_style_preserved(self):
        self.store.update_entry("testbook", "testbook-0002", {"title": "乙二"})
        text = _read(os.path.join(self.data, "testbook.json"))
        self.assertTrue(text.startswith('{"id": "testbook"'))

    # ---------- 图片 ----------

    def test_image_set_writes_files_and_fields(self):
        res = self.store.set_image("testbook", "testbook-0002", make_png_dataurl(1400, 700))
        entry = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0002")
        self.assertEqual(entry["image"], "testbook-0002.jpg")
        self.assertEqual(entry["original"], "testbook-0002.png")
        self.assertLessEqual(max(entry["imageWidth"], entry["imageHeight"]), 1100)
        self.assertRegex(entry["assetRev"], r"^[0-9a-f]{16}$")
        self.assertTrue(os.path.isfile(os.path.join(self.root, "site", "images", "testbook", "testbook-0002.jpg")))
        orig = os.path.join(self.root, "originals", "testbook", "testbook-0002.png")
        self.assertTrue(os.path.isfile(orig))
        with open(orig, "rb") as f:
            self.assertEqual(f.read(8), b"\x89PNG\r\n\x1a\n")  # 原图原样字节，未被重编码
        self.assertEqual(res["imagedCount"], 3)
        self.assertTrue(res["pendingR2Sync"])

    def test_metadata_preview_reads_nai_base_negative_and_character_boxes(self):
        res = self.store.inspect_image(make_nai_png_dataurl())
        meta = res["metadata"]
        self.assertEqual(meta["prompt"], "masterpiece, 1girl")
        self.assertEqual(meta["negative"], "lowres")
        self.assertEqual(meta["source"], "NovelAI")
        self.assertRegex(meta["sha256"], r"^[0-9a-f]{64}$")
        self.assertEqual(meta["characterPrompts"], [
            {"label": "char1", "prompt": "red hair", "negative": "bad hands"},
            {"label": "char3", "prompt": "", "negative": "bad tail"},
        ])

    def test_create_entry_with_image_is_one_transaction(self):
        durl = make_nai_png_dataurl()
        meta = self.store.inspect_image(durl)["metadata"]
        res = self.store.create_entry_with_image("testbook", {
            "title": "NAI 导入", "tags": meta["prompt"], "negative": meta["negative"],
            "characterPrompts": meta["characterPrompts"], "path": ["甲"],
        }, durl)
        entry = res["entry"]
        self.assertEqual(entry["id"], "testbook-0004")
        self.assertEqual(entry["characterPrompts"][1]["label"], "char3")
        self.assertEqual(entry["original"], "testbook-0004.png")
        self.assertTrue(os.path.isfile(os.path.join(self.root, "originals", "testbook", entry["original"])))
        self.assertTrue(os.path.isfile(os.path.join(self.root, "site", "images", "testbook", entry["image"])))
        self.assertEqual(res["entryCount"], 4)
        self.assertEqual(res["imagedCount"], 3)
        self.assertTrue(res["pendingR2Sync"])

    def test_local_edition_atomic_import_does_not_claim_r2_sync_is_pending(self):
        store = LocalEditStore(self.root)
        res = store.create_entry_with_image("testbook", {
            "title": "本地新增", "tags": "local", "path": ["甲"],
        }, make_png_dataurl())
        self.assertFalse(res["pendingR2Sync"])

    def test_create_entry_with_image_rolls_back_entry_and_new_files(self):
        book_path = os.path.join(self.data, "testbook.json")
        before = _read(book_path)
        with mock.patch.object(self.store, "_update_index_counts", side_effect=OSError("index failed")):
            with self.assertRaises(OSError):
                self.store.create_entry_with_image("testbook", {
                    "title": "不应落地", "tags": "tag", "path": ["甲"],
                }, make_png_dataurl())
        self.assertEqual(_read(book_path), before)
        self.assertFalse(os.path.exists(os.path.join(self.root, "originals", "testbook", "testbook-0004.png")))
        self.assertFalse(os.path.exists(os.path.join(self.root, "site", "images", "testbook", "testbook-0004.jpg")))

    def test_pack_import_keeps_images_zero_mirror(self):
        path = os.path.join(self.data, "testbook.json")
        book = self.read_book("testbook")
        book["type"] = "pack"
        _write(path, json.dumps(book, ensure_ascii=False))
        res = self.store.create_entry_with_image("testbook", {
            "title": "图包新增", "tags": "tag", "path": ["甲"],
        }, make_png_dataurl())
        entry = res["entry"]
        self.assertEqual(entry["images"], [{"path": entry["image"], "original": entry["original"]}])

    def test_invalid_image_never_overwrites_existing_original(self):
        original = os.path.join(self.root, "originals", "testbook", "testbook-0001.png")
        os.makedirs(os.path.dirname(original), exist_ok=True)
        with open(original, "wb") as fh:
            fh.write(b"ORIGINAL-SENTINEL")
        bad = "data:image/png;base64," + base64.b64encode(b"NOT-AN-IMAGE").decode("ascii")
        self.assert_edit_error(400, "bad-request", self.store.set_image, "testbook", "testbook-0001", bad)
        with open(original, "rb") as fh:
            self.assertEqual(fh.read(), b"ORIGINAL-SENTINEL")

    def test_image_extension_comes_from_content_not_mime(self):
        disguised = make_png_dataurl().replace("data:image/png", "data:image/anything", 1)
        self.store.set_image("testbook", "testbook-0002", disguised)
        entry = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0002")
        self.assertEqual(entry["original"], "testbook-0002.png")
        self.assertNotIn("anything", entry["original"])

    def test_malicious_mime_path_is_rejected_without_escape(self):
        payload = make_png_dataurl().split(",", 1)[1]
        malicious = "data:image/x\\..\\..\\escaped;base64," + payload
        self.assert_edit_error(400, "bad-request", self.store.set_image, "testbook", "testbook-0002", malicious)
        self.assertFalse(os.path.exists(os.path.join(self.root, "escaped")))

    def test_image_and_json_roll_back_together_when_index_fails(self):
        original = os.path.join(self.root, "originals", "testbook", "testbook-0001.png")
        thumb = os.path.join(self.root, "site", "images", "testbook", "testbook-0001.jpg")
        os.makedirs(os.path.dirname(original), exist_ok=True)
        os.makedirs(os.path.dirname(thumb), exist_ok=True)
        with open(original, "wb") as fh:
            fh.write(b"OLD-ORIGINAL")
        with open(thumb, "wb") as fh:
            fh.write(b"OLD-THUMB")
        before_book = _read(os.path.join(self.data, "testbook.json"))
        original_update = self.store._update_index_counts
        self.store._update_index_counts = lambda *_: (_ for _ in ()).throw(OSError("simulated index failure"))
        try:
            with self.assertRaises(OSError):
                self.store.set_image("testbook", "testbook-0001", make_png_dataurl())
        finally:
            self.store._update_index_counts = original_update
        with open(original, "rb") as fh:
            self.assertEqual(fh.read(), b"OLD-ORIGINAL")
        with open(thumb, "rb") as fh:
            self.assertEqual(fh.read(), b"OLD-THUMB")
        self.assertEqual(_read(os.path.join(self.data, "testbook.json")), before_book)

    def test_replaced_images_are_in_backup_with_relative_paths(self):
        original = os.path.join(self.root, "originals", "testbook", "testbook-0001.png")
        thumb = os.path.join(self.root, "site", "images", "testbook", "testbook-0001.jpg")
        os.makedirs(os.path.dirname(original), exist_ok=True)
        os.makedirs(os.path.dirname(thumb), exist_ok=True)
        with open(original, "wb") as fh:
            fh.write(b"OLD-ORIGINAL")
        with open(thumb, "wb") as fh:
            fh.write(b"OLD-THUMB")
        res = self.store.set_image("testbook", "testbook-0001", make_png_dataurl())
        backup = os.path.join(self.root, res["backupDir"].replace("/", os.sep), "files")
        with open(os.path.join(backup, "originals", "testbook", "testbook-0001.png"), "rb") as fh:
            self.assertEqual(fh.read(), b"OLD-ORIGINAL")
        with open(os.path.join(backup, "site", "images", "testbook", "testbook-0001.jpg"), "rb") as fh:
            self.assertEqual(fh.read(), b"OLD-THUMB")

    def test_image_delete_removes_fields_keeps_files(self):
        self.store.set_image("testbook", "testbook-0002", make_png_dataurl())
        res = self.store.delete_image("testbook", "testbook-0002")
        entry = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0002")
        for key in ("image", "original", "assetRev", "imageWidth", "imageHeight"):
            self.assertNotIn(key, entry)
        self.assertTrue(os.path.isfile(os.path.join(self.root, "site", "images", "testbook", "testbook-0002.jpg")))
        self.assertEqual(res["imagedCount"], 2)

    def test_image_ops_reject_only_genuine_multi_image(self):
        # images[].length > 1 才拒绝
        self.assert_edit_error(
            400, "multi-image-unsupported", self.store.set_image, "multibook", "multibook-0001", make_png_dataurl()
        )
        self.assert_edit_error(
            400, "multi-image-unsupported", self.store.delete_image, "multibook", "multibook-0001"
        )

    def test_image_set_syncs_single_element_images_array(self):
        # 单图-数组词条（pack 书那样）：set 要同步顶层字段与 images[0]
        self.store.set_image("testbook", "testbook-0003", make_png_dataurl(1200, 600))
        entry = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0003")
        self.assertEqual(entry["image"], "testbook-0003.jpg")
        self.assertEqual(len(entry["images"]), 1)
        self.assertEqual(entry["images"][0]["path"], "testbook-0003.jpg")
        self.assertEqual(entry["images"][0]["original"], "testbook-0003.png")
        self.assertEqual(entry["image"], entry["images"][0]["path"])  # 顶层与 images[0] 镜像

    def test_image_delete_on_single_array_makes_no_image_entry(self):
        res = self.store.delete_image("testbook", "testbook-0003")
        entry = next(e for e in self.read_book("testbook")["entries"] if e["id"] == "testbook-0003")
        for key in ("image", "original", "assetRev", "imageWidth", "imageHeight", "images"):
            self.assertNotIn(key, entry)
        self.assertEqual(res["imagedCount"], 1)  # 原本 0001 + 0003 = 2，删后剩 0001

    # ---------- 能力声明 ----------

    def test_capabilities_reports_editable_and_locked(self):
        caps = self.store.capabilities()
        self.assertTrue(caps["ok"])
        self.assertEqual(sorted(caps["editable"]),
                         ["compactbook", "foreignbook", "multibook", "testbook", "underbook"])
        self.assertEqual(caps["locked"], {"lockbook": "external-data"})
        self.assertEqual(caps["docxWarnings"], [])

    def test_docx_warning_parses_real_tuple_id_map(self):
        _write(os.path.join(self.root, "tools", "convert.py"), 'ID_MAP = [("所长常规", "testbook")]\n')
        _write(os.path.join(self.root, "法典源", "所长常规 2026.docx"), "fixture")
        self.assertEqual(self.store.capabilities()["docxWarnings"], ["testbook"])


class StableEntryIdTest(unittest.TestCase):
    """导入编号、删除、重开和写失败均不能让旧身份分配给新内容。"""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="edit-stable-id-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.data = os.path.join(self.root, "site", "data")
        self.store = EditStore(self.root)

    def fixture(self, sep="-", stored=None, only_removed=False, foreign=False):
        entries = [
            {"id": f"demo{sep}0001", "title": "保留", "path": ["删" if only_removed else "留"], "tags": "old one"},
            {"id": f"demo{sep}0009", "title": "导入最高号", "path": ["删", "子"], "tags": "old nine"},
        ]
        if foreign:
            entries.append({"id": "legacy_9999", "title": "历史前缀", "path": ["留"], "tags": "legacy"})
        book = {"id": "demo", "title": "合成书", "entries": entries, "entryCount": len(entries),
                "imagedCount": 0, "tree": build_tree(entries)}
        if stored is not None:
            book["editorMaxSeq"] = stored
        _write(os.path.join(self.data, "demo.json"), json.dumps(book, ensure_ascii=False))
        _write(os.path.join(self.data, "codexes.json"), json.dumps([
            {"id": "demo", "title": "合成书", "entryCount": len(entries), "imagedCount": 0},
        ], ensure_ascii=False, indent=2))
        return book

    def book(self):
        return json.loads(_read(os.path.join(self.data, "demo.json")))

    def remove(self, kind, eid):
        if kind == "entry":
            return self.store.delete_entry("demo", eid)
        return self.store.delete_category("demo", ["删"], with_entries=True)

    def create(self, path=None):
        # 重开后的发号必须只靠已落盘的 JSON，不能依赖进程内记忆。
        self.store = EditStore(self.root)
        return self.store.create_entry("demo", {"title": "全新内容", "tags": "new", "path": path or ["留"]})["entry"]

    def test_imported_highest_id_is_reserved_before_entry_or_category_delete(self):
        for kind in ("entry", "category"):
            for stored in (None, 1, 12):
                with self.subTest(kind=kind, stored=stored):
                    before = self.fixture(stored=stored)
                    self.remove(kind, "demo-0009")
                    maximum = max(stored or 0, 9)
                    self.assertEqual(self.book().get("editorMaxSeq"), maximum)
                    self.assertEqual(self.book()["entries"], before["entries"][:1])
                    self.assertEqual(self.create()["id"], f"demo-{maximum + 1:04d}")

    def test_removing_all_entries_keeps_sequence_and_separator(self):
        for sep in ("-", "_"):
            for kind in ("entry", "category"):
                with self.subTest(sep=sep, kind=kind):
                    self.fixture(sep=sep, only_removed=True)
                    if kind == "entry":
                        self.store.delete_entry("demo", f"demo{sep}0001")
                    self.remove(kind, f"demo{sep}0009")
                    self.assertEqual(self.book()["entries"], [])
                    self.store = EditStore(self.root)
                    self.store.create_category("demo", [], "留")
                    self.assertEqual(self.create()["id"], f"demo{sep}0010")

    def test_foreign_ids_keep_their_identity_and_do_not_raise_own_sequence(self):
        for sep in ("-", "_"):
            for kind in ("entry", "category"):
                with self.subTest(sep=sep, kind=kind):
                    before = self.fixture(sep=sep, only_removed=True, foreign=True)
                    if kind == "entry":
                        self.store.delete_entry("demo", f"demo{sep}0001")
                    self.remove(kind, f"demo{sep}0009")
                    self.assertEqual(self.book()["entries"], before["entries"][-1:])
                    self.assertEqual(self.create()["id"], f"demo{sep}0010")

    def test_foreign_only_book_starts_own_prefix_after_delete(self):
        for kind in ("entry", "category"):
            with self.subTest(kind=kind):
                book = self.fixture()
                book["entries"] = [{"id": "legacy_9999", "title": "旧前缀", "path": ["删"], "tags": "old"}]
                book["entryCount"] = 1
                book["tree"] = build_tree(book["entries"])
                _write(os.path.join(self.data, "demo.json"), json.dumps(book, ensure_ascii=False))
                self.remove(kind, "legacy_9999")
                self.store.create_category("demo", [], "留")
                self.assertEqual(self.create()["id"], "demo-0001")

    def test_editor_created_highest_id_remains_reserved_control(self):
        for kind in ("entry", "category"):
            with self.subTest(kind=kind):
                self.fixture()
                first = self.create(["删", "子"])
                self.assertEqual(first["id"], "demo-0010")
                self.remove(kind, first["id"])
                self.assertEqual(self.create()["id"], "demo-0011")

    def test_failed_delete_restores_bytes_and_retry_reserves_imported_id(self):
        for kind in ("entry", "category"):
            for stored in (None, 1):
                for writer in ("atomic_write_json_styled", "_update_index_counts"):
                    with self.subTest(kind=kind, stored=stored, writer=writer):
                        self.fixture(sep="_", stored=stored)
                        paths = [os.path.join(self.data, name) for name in ("demo.json", "codexes.json")]
                        before = {path: _read(path) for path in paths}
                        real = getattr(self.store, writer)

                        def fail_after_write(*args):
                            real(*args)
                            raise OSError("injected failure after write")

                        with mock.patch.object(self.store, writer, side_effect=fail_after_write):
                            with self.assertRaisesRegex(OSError, "injected failure after write"):
                                self.remove(kind, "demo_0009")
                        self.assertEqual({path: _read(path) for path in paths}, before)
                        self.assertEqual(glob.glob(os.path.join(self.data, "*.tmp")), [])
                        backup = sorted(glob.glob(os.path.join(self.store.backup_root, "*")))[-1]
                        for path in paths:
                            self.assertEqual(_read(os.path.join(backup, os.path.basename(path))), before[path])
                        self.store = EditStore(self.root)
                        self.remove(kind, "demo_0009")
                        self.assertEqual(self.create()["id"], "demo_0010")


class CategoryOpsTest(unittest.TestCase):
    """分类（目录）增删改移。"""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="edit-cat-test-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.data = os.path.join(self.root, "site", "data")
        build_sandbox(self.root)
        self.store = EditStore(self.root)

    def book(self):
        return json.loads(_read(os.path.join(self.data, "testbook.json")))

    def tree_names(self, tree=None):
        """展平树 → {'甲/乙': count}"""
        out = {}

        def walk(nodes, prefix):
            for n in nodes:
                key = prefix + n["name"]
                out[key] = n["count"]
                walk(n["children"], key + "/")

        walk(self.book()["tree"] if tree is None else tree, "")
        return out

    def assert_edit_error(self, status, code, fn, *args, **kwargs):
        with self.assertRaises(EditError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (status, code))

    def category_children(self, path=None):
        nodes = self.book()["tree"]
        for name in path or []:
            nodes = next(node for node in nodes if node["name"] == name)["children"]
        return [node["name"] for node in nodes]

    # ---- 同级排序 ----

    def test_legacy_category_order_remains_implicit(self):
        self.store.update_entry("testbook", "testbook-0002", {"note": "普通编辑"})
        self.store.create_category("testbook", [], "空")
        self.assertNotIn("categoryOrder", self.book())
        self.assertEqual(self.category_children(), ["甲", "丙", "空"])

    def test_build_tree_order_hint_does_not_create_ghost_categories(self):
        entries = self.book()["entries"]
        tree = build_tree(entries, [["空"]], [["丙"], ["不存在"], ["空"], ["甲"], ["甲", "幽灵"]])
        self.assertEqual(tree_paths(tree), [["丙"], ["空"], ["甲"], ["甲", "乙"]])
        self.assertEqual([node["count"] for node in tree], [1, 0, 2])

    def test_reorder_top_level_preserves_entries_media_and_watermark(self):
        before = self.book()
        book_path = os.path.join(self.data, "testbook.json")
        before_text = _read(book_path)
        index_path = os.path.join(self.data, "codexes.json")
        index_text = _read(index_path)
        image_path = os.path.join(self.root, "site", "images", "testbook", "testbook-0001.jpg")
        original_path = os.path.join(self.root, "originals", "testbook", "testbook-0001.png")
        _write(image_path, "image stays")
        _write(original_path, "original stays")

        result = self.store.reorder_category("testbook", ["丙"], "up")
        book = self.book()
        self.assertEqual(self.category_children(), ["丙", "甲"])
        self.assertEqual(book["categoryOrder"], [["丙"], ["甲"], ["甲", "乙"]])
        self.assertEqual(book["entries"], before["entries"])
        self.assertEqual((book["entryCount"], book["imagedCount"]), (3, 2))
        self.assertEqual(book.get("editorMaxSeq"), before.get("editorMaxSeq"))
        self.assertEqual(_read(index_path), index_text)
        self.assertEqual(_read(image_path), "image stays")
        self.assertEqual(_read(original_path), "original stays")
        self.assertEqual(result["tree"], book["tree"])
        backup = os.path.join(self.root, result["backupDir"].replace("/", os.sep))
        self.assertEqual(_read(os.path.join(backup, "testbook.json")), before_text)
        self.assertEqual(_read(os.path.join(backup, "codexes.json")), index_text)
        self.store.reorder_category("testbook", ["丙"], "down")
        self.assertEqual(self.category_children(), ["甲", "丙"])

    def test_reorder_empty_root_and_nested_category(self):
        self.store.create_category("testbook", [], "空")
        self.store.create_category("testbook", ["甲"], "空子")
        registered = self.book()["emptyCategories"]
        self.store.reorder_category("testbook", ["空"], "up")
        self.store.reorder_category("testbook", ["空"], "up")
        self.store.reorder_category("testbook", ["甲", "空子"], "up")
        book = self.book()
        self.assertEqual(self.category_children(), ["空", "甲", "丙"])
        self.assertEqual(self.category_children(["甲"]), ["空子", "乙"])
        self.assertEqual(book["emptyCategories"], registered)
        self.assertEqual(book["categoryOrder"], [["空"], ["甲"], ["甲", "空子"], ["甲", "乙"], ["丙"]])
        self.assertEqual(self.tree_names()["甲/空子"], 0)

    def test_reorder_survives_later_entry_edits_and_new_categories(self):
        self.store.reorder_category("testbook", ["丙"], "up")
        self.store.update_entry("testbook", "testbook-0003", {"title": "普通保存"})
        self.store.create_entry("testbook", {"title": "新词条", "tags": "x", "path": ["甲", "乙"]})
        self.store.create_category("testbook", [], "新末尾")
        self.store.create_category("testbook", ["甲"], "新子类")
        self.assertEqual(self.category_children(), ["丙", "甲", "新末尾"])
        self.assertEqual(self.category_children(["甲"]), ["乙", "新子类"])
        self.assertEqual(self.book()["categoryOrder"], tree_paths(self.book()["tree"]))

    def test_order_normalization_prunes_stale_and_invalid_paths(self):
        path = os.path.join(self.data, "testbook.json")
        book = self.book()
        book["categoryOrder"] = [["丙"], ["不存在"], ["丙"], [], [7], "bad"]
        _write(path, json.dumps(book, ensure_ascii=False))
        self.store.update_entry("testbook", "testbook-0002", {"note": "清理顺序登记"})
        self.assertEqual(self.book()["categoryOrder"], [["丙"], ["甲"], ["甲", "乙"]])
        self.assertNotIn("不存在", self.tree_names())

    def test_reorder_rename_preserves_parent_and_child_positions(self):
        self.store.create_category("testbook", ["甲"], "空子")
        self.store.reorder_category("testbook", ["丙"], "up")
        self.store.reorder_category("testbook", ["甲", "空子"], "up")
        self.store.rename_category("testbook", ["甲"], "甲改")
        self.store.rename_category("testbook", ["甲改", "空子"], "空改")
        book = self.book()
        self.assertEqual(book["categoryOrder"], [["丙"], ["甲改"], ["甲改", "空改"], ["甲改", "乙"]])
        self.assertEqual(book["emptyCategories"], [["甲改", "空改"]])

    def test_reorder_move_appends_branch_and_preserves_its_child_order(self):
        self.store.create_category("testbook", ["甲"], "空子")
        self.store.create_category("testbook", ["丙"], "已有子")
        self.store.reorder_category("testbook", ["甲", "空子"], "up")
        self.store.move_category("testbook", ["甲"], ["丙"])
        self.assertEqual(self.category_children(["丙"]), ["已有子", "甲"])
        self.assertEqual(self.category_children(["丙", "甲"]), ["空子", "乙"])
        self.assertEqual(self.book()["categoryOrder"], [
            ["丙"], ["丙", "已有子"], ["丙", "甲"], ["丙", "甲", "空子"], ["丙", "甲", "乙"],
        ])
        self.store.move_category("testbook", ["丙", "甲"], [])
        self.assertEqual(self.category_children(), ["丙", "甲"])
        self.assertEqual(self.category_children(["甲"]), ["空子", "乙"])

    def test_reorder_delete_and_occupy_empty_category_keep_registry_semantics(self):
        self.store.create_category("testbook", [], "空")
        self.store.reorder_category("testbook", ["空"], "up")
        result = self.store.create_entry("testbook", {"title": "占用空类", "tags": "x", "path": ["空"]})
        self.store.delete_entry("testbook", result["entry"]["id"])
        self.assertEqual(self.category_children(), ["甲", "空", "丙"])
        self.assertEqual(self.tree_names()["空"], 0)
        self.store.delete_category("testbook", ["甲"], with_entries=True)
        self.assertEqual(self.book()["categoryOrder"], [["空"], ["丙"]])
        self.store.delete_category("testbook", ["空"])
        self.assertEqual(self.book()["categoryOrder"], [["丙"]])
        self.store.delete_category("testbook", ["丙"], with_entries=True)
        self.assertEqual(self.book()["categoryOrder"], [])

    def test_reorder_bad_requests_and_boundaries_never_write(self):
        book_path = os.path.join(self.data, "testbook.json")
        index_path = os.path.join(self.data, "codexes.json")
        before = (_read(book_path), _read(index_path))
        cases = [
            (400, "bad-request", [], "up"),
            (400, "bad-request", "甲", "up"),
            (400, "bad-request", [None], "up"),
            (400, "bad-request", [""], "up"),
            (400, "bad-request", ["甲"], "left"),
            (400, "bad-request", ["甲"], ["up"]),
            (404, "not-found", ["无此分类"], "up"),
            (404, "not-found", ["无此分类", "子类"], "up"),
            (404, "not-found", ["甲", "无此分类"], "up"),
            (409, "category-at-boundary", ["甲"], "up"),
            (409, "category-at-boundary", ["丙"], "down"),
            (409, "category-at-boundary", ["甲", "乙"], "down"),
        ]
        for status, code, path, direction in cases:
            with self.subTest(path=path, direction=direction):
                self.assert_edit_error(status, code, self.store.reorder_category, "testbook", path, direction)
                self.assertEqual((_read(book_path), _read(index_path)), before)
        self.assert_edit_error(403, "codex-locked", self.store.reorder_category, "lockbook", ["甲"], "down")
        self.assertFalse(os.path.exists(self.store.backup_root))

    def test_reorder_visible_neighbor_skips_hidden_category(self):
        self.store.create_category("testbook", [], "R18G")
        self.store.create_entry("testbook", {"title": "隐藏词条", "tags": "x", "path": ["R18G"]})
        self.store.reorder_category("testbook", ["R18G"], "up")
        before = self.book()
        self.assertEqual(self.category_children(), ["甲", "R18G", "丙"])
        self.store.reorder_category("testbook", ["丙"], "up", neighbor_path=["甲"])
        self.assertEqual(self.category_children(), ["丙", "R18G", "甲"])
        self.assertEqual(self.book()["entries"], before["entries"])
        self.assertEqual(self.book()["emptyCategories"], before["emptyCategories"])
        self.store.reorder_category("testbook", ["丙"], "down", neighbor_path=["甲"])
        self.assertEqual(self.category_children(), ["甲", "R18G", "丙"])

    def test_reorder_visible_neighbor_scopes_identical_names_to_parent(self):
        self.store.create_category("testbook", ["甲"], "R18G")
        self.store.create_category("testbook", ["甲"], "末")
        self.store.create_category("testbook", ["丙"], "乙")
        self.store.create_category("testbook", ["丙"], "末")
        self.store.reorder_category("testbook", ["甲", "末"], "up", neighbor_path=["甲", "乙"])
        self.assertEqual(self.category_children(["甲"]), ["末", "R18G", "乙"])
        self.assertEqual(self.category_children(["丙"]), ["乙", "末"])

    def test_reorder_invalid_stale_or_reverse_neighbors_never_write(self):
        book_path = os.path.join(self.data, "testbook.json")
        index_path = os.path.join(self.data, "codexes.json")
        before = (_read(book_path), _read(index_path))
        cases = [
            (400, "bad-request", ["丙"], "up", None),
            (400, "bad-request", ["丙"], "up", []),
            (400, "bad-request", ["丙"], "up", "甲"),
            (400, "bad-request", ["丙"], "up", [None]),
            (400, "bad-request", ["丙"], "up", [""]),
            (400, "bad-request", ["丙"], "up", ["甲", "乙"]),
            (400, "bad-request", ["甲", "乙"], "up", ["丙", "乙"]),
            (400, "bad-request", ["丙"], "up", ["丙"]),
            (409, "category-order-stale", ["丙"], "up", ["已删除"]),
            (409, "category-order-stale", ["丙"], "down", ["甲"]),
            (409, "category-order-stale", ["甲"], "up", ["丙"]),
        ]
        for status, code, path, direction, neighbor in cases:
            with self.subTest(path=path, direction=direction, neighbor=neighbor):
                self.assert_edit_error(status, code, self.store.reorder_category,
                                       "testbook", path, direction, neighbor_path=neighbor)
                self.assertEqual((_read(book_path), _read(index_path)), before)
        self.assertFalse(os.path.exists(self.store.backup_root))

    def test_reorder_neighbor_deleted_after_ui_snapshot_is_rejected(self):
        self.store.create_category("testbook", [], "已删除")
        self.store.delete_category("testbook", ["已删除"])
        book_path = os.path.join(self.data, "testbook.json")
        before = _read(book_path)
        backup_count = len(glob.glob(os.path.join(self.store.backup_root, "*")))
        self.assert_edit_error(409, "category-order-stale", self.store.reorder_category,
                               "testbook", ["丙"], "down", neighbor_path=["已删除"])
        self.assertEqual(_read(book_path), before)
        self.assertEqual(len(glob.glob(os.path.join(self.store.backup_root, "*"))), backup_count)

    def test_reorder_rolls_back_json_and_index_after_commit_failure(self):
        book_path = os.path.join(self.data, "testbook.json")
        index_path = os.path.join(self.data, "codexes.json")
        before = (_read(book_path), _read(index_path))

        def fail_after_index_write(*_):
            self.store._atomic_write_text(index_path, "interrupted index write")
            raise OSError("index failure")

        with mock.patch.object(self.store, "_update_index_counts", side_effect=fail_after_index_write):
            with self.assertRaises(OSError):
                self.store.reorder_category("testbook", ["丙"], "up")
        self.assertEqual((_read(book_path), _read(index_path)), before)
        backups = glob.glob(os.path.join(self.store.backup_root, "*", "testbook.json"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(_read(backups[0]), before[0])
        self.assertEqual(glob.glob(os.path.join(self.data, "*.tmp")), [])

    # ---- 新建 ----

    def test_create_empty_category_appears_in_tree_with_zero_count(self):
        self.store.create_category("testbook", [], "新分类")
        book = self.book()
        self.assertIn(["新分类"], book["emptyCategories"])
        self.assertEqual(self.tree_names()["新分类"], 0)
        self.assertEqual(book["entryCount"], 3)  # 空分类不影响词条数

    def test_create_nested_empty_category(self):
        self.store.create_category("testbook", ["甲"], "甲子")
        self.assertEqual(self.tree_names()["甲/甲子"], 0)

    def test_create_category_rejections(self):
        cc = self.store.create_category
        self.assert_edit_error(400, "bad-request", cc, "testbook", [], "  ")
        self.assert_edit_error(400, "bad-request", cc, "testbook", [], "甲")        # 同名已存在
        self.assert_edit_error(400, "path-not-found", cc, "testbook", ["不存在"], "x")
        self.assert_edit_error(400, "bad-request", cc, "testbook", [], "带\u0001分隔符")
        self.assert_edit_error(403, "codex-locked", cc, "lockbook", [], "x")

    def test_explicit_category_survives_occupy_then_empty_again(self):
        self.store.create_category("testbook", [], "新分类")
        res = self.store.create_entry("testbook", {"title": "首条", "tags": "t", "path": ["新分类"]})
        self.assertEqual(res["entry"]["path"], ["新分类"])
        book = self.book()
        self.assertEqual(self.tree_names()["新分类"], 1)
        self.assertIn(["新分类"], book["emptyCategories"])
        self.store.delete_entry("testbook", res["entry"]["id"])
        self.assertEqual(self.tree_names()["新分类"], 0)
        self.assertIn(["新分类"], self.book()["emptyCategories"])

    # ---- 重命名 ----

    def test_rename_category_moves_all_entries(self):
        res = self.store.rename_category("testbook", ["甲"], "甲改")
        self.assertEqual(res["entry"]["movedEntries"], 2)  # 甲 与 甲/乙 下共 2 条
        names = self.tree_names()
        self.assertEqual(names["甲改"], 2)
        self.assertEqual(names["甲改/乙"], 1)
        self.assertNotIn("甲", names)
        paths = [e["path"] for e in self.book()["entries"]]
        self.assertIn(["甲改"], paths)
        self.assertIn(["甲改", "乙"], paths)

    def test_rename_nested_category(self):
        self.store.rename_category("testbook", ["甲", "乙"], "乙改")
        self.assertIn("甲/乙改", self.tree_names())

    def test_rename_rejections(self):
        rc = self.store.rename_category
        self.assert_edit_error(404, "not-found", rc, "testbook", ["无此分类"], "x")
        self.assert_edit_error(400, "bad-request", rc, "testbook", ["甲"], "丙")   # 目标名已存在
        self.assert_edit_error(400, "bad-request", rc, "testbook", ["甲"], "")

    def test_rename_also_updates_empty_category_registry(self):
        self.store.create_category("testbook", ["甲"], "空子类")
        self.store.rename_category("testbook", ["甲"], "甲改")
        self.assertIn(["甲改", "空子类"], self.book()["emptyCategories"])
        self.assertEqual(self.tree_names()["甲改/空子类"], 0)

    # ---- 移动 ----

    def test_move_category_under_new_parent(self):
        res = self.store.move_category("testbook", ["丙"], ["甲"])
        self.assertEqual(res["entry"]["movedEntries"], 1)
        names = self.tree_names()
        self.assertIn("甲/丙", names)
        self.assertNotIn("丙", names)
        self.assertEqual(names["甲"], 3)  # 甲原 2 条 + 丙的 1 条

    def test_move_category_to_top_level(self):
        self.store.move_category("testbook", ["甲", "乙"], [])
        names = self.tree_names()
        self.assertEqual(names["乙"], 1)
        self.assertNotIn("甲/乙", names)

    def test_move_rejections(self):
        mc = self.store.move_category
        self.assert_edit_error(400, "bad-request", mc, "testbook", ["甲"], ["甲", "乙"])  # 移进自己子树
        self.assert_edit_error(404, "not-found", mc, "testbook", ["无此分类"], [])
        self.assert_edit_error(400, "path-not-found", mc, "testbook", ["丙"], ["不存在"])

    # ---- 删除 ----

    def test_delete_empty_category(self):
        self.store.create_category("testbook", [], "待删")
        self.store.delete_category("testbook", ["待删"])
        self.assertNotIn("待删", self.tree_names())
        self.assertEqual(self.book()["entryCount"], 3)

    def test_delete_non_empty_category_requires_explicit_flag(self):
        self.assert_edit_error(409, "category-not-empty", self.store.delete_category, "testbook", ["甲"])
        self.assertEqual(self.book()["entryCount"], 3)  # 未落盘

    def test_delete_category_with_entries(self):
        res = self.store.delete_category("testbook", ["甲"], with_entries=True)
        self.assertEqual(res["entry"]["deletedEntries"], 2)
        book = self.book()
        self.assertEqual(book["entryCount"], 1)
        self.assertNotIn("甲", self.tree_names())
        # 图片文件不动，词条 id 也不复用
        after = self.store.create_entry("testbook", {"title": "新", "tags": "t", "path": ["丙"]})
        self.assertEqual(after["entry"]["id"], "testbook-0004")


class CodexOpsTest(unittest.TestCase):
    """法典（整本）增删与元信息。"""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="edit-codex-test-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.data = os.path.join(self.root, "site", "data")
        build_sandbox(self.root)
        self.store = EditStore(self.root)

    def index(self):
        return json.loads(_read(os.path.join(self.data, "codexes.json")))

    def assert_edit_error(self, status, code, fn, *args, **kwargs):
        with self.assertRaises(EditError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual((ctx.exception.status, ctx.exception.code), (status, code))

    def test_create_codex_writes_file_and_registers(self):
        res = self.store.create_codex({
            "id": "mybook", "title": "我的法典", "selectorTitle": "我的短标题", "author": "我", "version": "1.0",
        })
        self.assertEqual(res["codex"]["id"], "mybook")
        book = json.loads(_read(os.path.join(self.data, "mybook.json")))
        self.assertEqual(book["entries"], [])
        self.assertEqual(book["tree"], [])
        self.assertEqual(book["entryCount"], 0)
        self.assertEqual(book["title"], "我的法典")
        self.assertEqual(book["selectorTitle"], "我的短标题")
        ids = [i["id"] for i in self.index()]
        self.assertIn("mybook", ids)
        # 新书立刻可用：建分类 → 建词条
        self.store.create_category("mybook", [], "第一章")
        entry = self.store.create_entry("mybook", {"title": "首条", "tags": "t", "path": ["第一章"]})
        self.assertEqual(entry["entry"]["id"], "mybook-0001")
        self.assertEqual(entry["entryCount"], 1)

    def test_create_codex_rejections(self):
        cc = self.store.create_codex
        self.assert_edit_error(400, "bad-request", cc, {"id": "testbook", "title": "x"})   # 已存在
        self.assert_edit_error(400, "bad-request", cc, {"id": "Bad-Id", "title": "x"})     # 非法 id
        self.assert_edit_error(400, "bad-request", cc, {"id": "ok_id", "title": "  "})     # 空书名
        self.assert_edit_error(400, "bad-request", cc, {"id": "ok_id", "title": "x", "type": "weird"})
        self.assert_edit_error(400, "bad-request", cc, {"id": "ok_id", "title": "x", "selectorTitle": 3})
        self.assert_edit_error(400, "bad-request", cc, {"id": "ok_id", "title": "x", "nsfw": "yes"})

    def test_composition_codex_create_and_edit_keep_index_in_sync(self):
        self.store.create_codex({"id": "composition_book", "title": "构图", "type": "composition"})
        self.store.create_category("composition_book", [], "镜头")
        self.store.create_entry("composition_book", {"title": "远景", "tags": "wide shot", "path": ["镜头"]})
        self.store.update_codex_meta("composition_book", {"title": "构图改名"})
        self.store.update_codex_meta("testbook", {"type": "composition"})
        for cid, count in (("composition_book", 1), ("testbook", 3)):
            with self.subTest(cid=cid):
                book = json.loads(_read(os.path.join(self.data, cid + ".json")))
                meta = next(item for item in self.index() if item["id"] == cid)
                self.assertEqual(book["type"], "composition")
                self.assertEqual(meta["type"], "composition")
                self.assertEqual(meta["entryCount"], count)
        self.assertEqual(book["entries"][0]["id"], "testbook-0001")

    def test_create_codex_rejects_existing_alias(self):
        index_path = os.path.join(self.data, "codexes.json")
        index = self.index()
        index[0]["aliases"] = ["shadow_id"]
        _write(index_path, json.dumps(index, ensure_ascii=False, indent=2))
        self.assert_edit_error(400, "bad-request", self.store.create_codex, {"id": "shadow_id", "title": "影子"})
        self.assertFalse(os.path.exists(os.path.join(self.data, "shadow_id.json")))

    def test_create_codex_rolls_back_new_file_when_index_write_fails(self):
        index_path = os.path.join(self.data, "codexes.json")
        before = _read(index_path)
        with mock.patch.object(self.store, "_write_index", side_effect=OSError("simulated index failure")):
            with self.assertRaises(OSError):
                self.store.create_codex({"id": "rollback_book", "title": "不应出现"})
        self.assertFalse(os.path.exists(os.path.join(self.data, "rollback_book.json")))
        self.assertEqual(_read(index_path), before)

    def test_delete_codex_archives_file_and_unregisters(self):
        res = self.store.delete_codex("compactbook")
        self.assertFalse(os.path.exists(os.path.join(self.data, "compactbook.json")))
        self.assertNotIn("compactbook", [i["id"] for i in self.index()])
        # 归档副本必须存在（回滚网）
        archived = os.path.join(self.root, res["backupDir"].replace("/", os.sep), "compactbook.json")
        self.assertTrue(os.path.isfile(archived))
        self.assertIn("compactbook-0001", _read(archived))

    def test_index_rewrite_preserves_trailing_newline(self):
        ip = os.path.join(self.data, "codexes.json")
        _write(ip, _read(ip) + "\n")           # 造一个以换行结尾的索引
        self.store.create_codex({"id": "nlbook", "title": "换行书"})
        self.assertTrue(_read(ip).endswith("\n"), "整表重写不应丢掉末尾换行")
        _write(ip, _read(ip).rstrip("\n"))     # 反过来：原本无换行也不该凭空加
        self.store.delete_codex("nlbook")
        self.assertFalse(_read(ip).endswith("\n"))

    def test_delete_external_codex_rejected(self):
        self.assert_edit_error(403, "codex-locked", self.store.delete_codex, "lockbook")
        self.assertIn("lockbook", [i["id"] for i in self.index()])

    def test_update_codex_meta_syncs_book_and_index(self):
        self.store.update_codex_meta("testbook", {
            "title": "新书名", "selectorTitle": "短标题", "author": "新作者", "version": "9.9",
            "type": "pack", "nsfw": True,
        })
        book = json.loads(_read(os.path.join(self.data, "testbook.json")))
        idx = next(i for i in self.index() if i["id"] == "testbook")
        self.assertEqual(book["title"], "新书名")
        self.assertEqual(idx["title"], "新书名")
        self.assertEqual(idx["author"], "新作者")
        self.assertEqual(idx["selectorTitle"], "短标题")
        self.assertEqual(idx["type"], "pack")
        self.assertTrue(idx["nsfw"])
        self.assertEqual(book["version"], "9.9")
        # 计数字段不受影响
        self.assertEqual(idx["entryCount"], 3)

    def test_update_codex_meta_rejections(self):
        um = self.store.update_codex_meta
        self.assert_edit_error(400, "bad-request", um, "testbook", {"title": " "})
        self.assert_edit_error(400, "bad-request", um, "testbook", {"entryCount": 999})
        self.assert_edit_error(400, "bad-request", um, "testbook", {"selectorTitle": 3})
        self.assert_edit_error(400, "bad-request", um, "testbook", {"type": "unknown"})
        self.assert_edit_error(403, "codex-locked", um, "lockbook", {"title": "x"})

    def test_update_codex_meta_rolls_back_book_when_index_write_fails(self):
        book_path = os.path.join(self.data, "testbook.json")
        index_path = os.path.join(self.data, "codexes.json")
        before_book = _read(book_path)
        before_index = _read(index_path)
        with mock.patch.object(self.store, "_write_index", side_effect=OSError("simulated index failure")):
            with self.assertRaises(OSError):
                self.store.update_codex_meta("testbook", {"title": "不应提交"})
        self.assertEqual(_read(book_path), before_book)
        self.assertEqual(_read(index_path), before_index)


class HttpSmokeTest(unittest.TestCase):
    """线程起真服务器（端口 0 随机），走 urllib 全链路冒烟。"""

    def setUp(self):
        import threading

        from edit_server import Server, make_handler

        self.root = tempfile.mkdtemp(prefix="edit-server-http-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        build_sandbox(self.root)
        self.store = EditStore(self.root)
        self.server = Server(("127.0.0.1", 0), make_handler(self.store))
        self.port = self.server.server_address[1]
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, path, payload=None, headers=None, raw_body=None):
        import urllib.error
        import urllib.request

        url = f"http://127.0.0.1:{self.port}{path}"
        body = raw_body if raw_body is not None else (
            json.dumps(payload).encode("utf-8") if payload is not None else None
        )
        req = urllib.request.Request(url, data=body, headers=headers or {})
        if body is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as ex:
            return ex.code, json.loads(ex.read())

    def test_ping_shape(self):
        status, data = self.request("/__edit__/ping")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertIn("testbook", data["editable"])
        self.assertIn("lockbook", data["locked"])

    def test_share_refresh_serves_shell_and_root_assets_without_redirect(self):
        import urllib.parse
        import urllib.request

        shell = (
            '<!DOCTYPE html><html><head>\n<meta charset="UTF-8">\n'
            '<script id="app-base"></script>'
            '<script type="module" src="assets/app.js"></script>'
            '</head><body>本地法典</body></html>'
        )
        _write(os.path.join(self.root, "site", "index.html"), shell)
        _write(os.path.join(self.root, "site", "assets", "app.js"), 'console.log("atlas");')
        for path in (
            "/share/testbook/testbook-0003",
            "/share/testbook/testbook-0003?q=blue&f=tags&entry=testbook-0002",
            "/share/testbook/legacy%2Fentry?p=abc",
        ):
            with self.subTest(path=path):
                url = f"http://127.0.0.1:{self.port}{path}"
                with urllib.request.urlopen(url) as res:
                    self.assertEqual(res.status, 200)
                    self.assertEqual(res.geturl(), url, "路径和查询串留给前端解析，不能重定向丢失")
                    self.assertIsNone(res.headers.get("Location"))
                    self.assertEqual(res.headers.get_content_type(), "text/html")
                    self.assertEqual(res.headers.get("Cache-Control"), "no-store")
                    body = res.read()
                    self.assertEqual(int(res.headers["Content-Length"]), len(body))
                html = body.decode("utf-8")
                self.assertIn("本地法典", html)
                self.assertEqual(html.count('<base href="/">'), 1)
                self.assertLess(html.index('<meta charset="UTF-8">'), html.index('<base href="/">'))
                self.assertLess(html.index('<base href="/">'), html.index('<script id="app-base">'))
                base = urllib.parse.urljoin(url, re.search(r'<base href="([^"]+)">', html)[1])
                asset_url = urllib.parse.urljoin(base, 'assets/app.js')
                self.assertEqual(urllib.parse.urlsplit(asset_url).path, "/assets/app.js")
                with urllib.request.urlopen(asset_url) as asset:
                    self.assertEqual(asset.status, 200)
                    self.assertEqual(asset.read(), b'console.log("atlas");')
        self.assertEqual(_read(os.path.join(self.root, "site", "index.html")), shell)

    def test_share_fallback_preserves_missing_resources_and_shell_404(self):
        import urllib.error
        import urllib.request

        # 缺失首页不能返回空成功；其它静态资源和非 share 路由继续用真实 404。
        for path in ("/share/testbook/testbook-0003", "/assets/missing.js", "/images/missing.jpg", "/unknown"):
            with self.subTest(path=path), self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}")
            self.assertEqual(caught.exception.code, 404)
        _write(os.path.join(self.root, "site", "index.html"), "<html><head></head><body>atlas</body></html>")
        for path in ("/assets/missing.js", "/images/missing.jpg", "/share-like/testbook/testbook-0003", "/unknown"):
            with self.subTest(path=path), self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}")
            self.assertEqual(caught.exception.code, 404)

    def test_entry_update_roundtrip(self):
        status, data = self.request("/__edit__/entry", {
            "codexId": "testbook", "op": "update", "entryId": "testbook-0002",
            "fields": {"title": "HTTP改", "note": "via http"},
        })
        self.assertEqual(status, 200)
        self.assertEqual(data["entry"]["title"], "HTTP改")
        self.assertEqual(data["entryCount"], 3)
        on_disk = json.loads(_read(os.path.join(self.root, "site", "data", "testbook.json")))
        self.assertEqual(next(e for e in on_disk["entries"] if e["id"] == "testbook-0002")["title"], "HTTP改")

    def test_category_reorder_roundtrip_and_boundary_error(self):
        payload = {"codexId": "testbook", "op": "reorder", "path": ["丙"], "direction": "up"}
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual(status, 200)
        self.assertEqual([node["name"] for node in data["tree"]], ["丙", "甲"])
        path = os.path.join(self.root, "site", "data", "testbook.json")
        before = _read(path)
        self.assertEqual(json.loads(before)["categoryOrder"], [["丙"], ["甲"], ["甲", "乙"]])
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual((status, data["code"]), (409, "category-at-boundary"))
        self.assertEqual(_read(path), before)
        payload["direction"] = None
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual((status, data["code"]), (400, "bad-request"))
        self.assertEqual(_read(path), before)

    def test_category_reorder_with_visible_neighbor_roundtrip(self):
        self.store.create_category("testbook", [], "R18G")
        self.store.reorder_category("testbook", ["R18G"], "up")
        payload = {"codexId": "testbook", "op": "reorder", "path": ["丙"],
                   "direction": "up", "neighborPath": ["甲"]}
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual(status, 200)
        self.assertEqual([node["name"] for node in data["tree"]], ["丙", "R18G", "甲"])
        path = os.path.join(self.root, "site", "data", "testbook.json")
        before = _read(path)
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual((status, data["code"]), (409, "category-order-stale"))
        self.assertEqual(_read(path), before)
        payload["neighborPath"] = None
        status, data = self.request("/__edit__/category", payload)
        self.assertEqual((status, data["code"]), (400, "bad-request"))
        self.assertEqual(_read(path), before)

    def test_metadata_and_atomic_import_roundtrip(self):
        durl = make_nai_png_dataurl()
        status, preview = self.request("/__edit__/metadata", {"dataURL": durl})
        self.assertEqual(status, 200)
        self.assertEqual(preview["metadata"]["prompt"], "masterpiece, 1girl")
        self.assertEqual(preview["metadata"]["characterPrompts"][1]["label"], "char3")

        status, imported = self.request("/__edit__/import-image", {
            "codexId": "testbook",
            "entry": {
                "title": "HTTP 图片导入",
                "tags": preview["metadata"]["prompt"],
                "negative": preview["metadata"]["negative"],
                "characterPrompts": preview["metadata"]["characterPrompts"],
                "path": ["甲"],
            },
            "dataURL": durl,
        })
        self.assertEqual(status, 200)
        self.assertEqual(imported["entry"]["id"], "testbook-0004")
        self.assertTrue(imported["pendingR2Sync"])
        self.assertTrue(os.path.isfile(os.path.join(
            self.root, "originals", "testbook", imported["entry"]["original"]
        )))

    def test_error_shell_and_statuses(self):
        status, data = self.request("/__edit__/entry", {"codexId": "nobook", "op": "delete", "entryId": "x"})
        self.assertEqual((status, data["ok"], data["code"]), (404, False, "not-found"))
        status, data = self.request("/__edit__/entry", {"codexId": "lockbook", "op": "delete", "entryId": "x"})
        self.assertEqual((status, data["code"]), (403, "codex-locked"))
        status, data = self.request("/__edit__/entry", raw_body=b"{not json")
        self.assertEqual((status, data["code"]), (400, "bad-request"))
        status, data = self.request("/__edit__/nothing", {"a": 1})
        self.assertEqual(status, 404)

    def test_oversized_body_rejected(self):
        big = b"x" * (512 * 1024 + 1)
        status, data = self.request("/__edit__/entry", raw_body=big)
        self.assertEqual((status, data["code"]), (413, "too-large"))

    def test_foreign_origin_rejected(self):
        status, data = self.request(
            "/__edit__/entry",
            {"codexId": "testbook", "op": "delete", "entryId": "testbook-0001"},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual((status, data["code"]), (403, "bad-origin"))
        on_disk = json.loads(_read(os.path.join(self.root, "site", "data", "testbook.json")))
        self.assertEqual(len(on_disk["entries"]), 3)

    def test_foreign_host_rejected_for_get_and_post(self):
        status, data = self.request(
            "/__edit__/ping",
            headers={"Host": "evil.example"},
        )
        self.assertEqual((status, data["code"]), (403, "bad-host"))

        status, data = self.request(
            "/share/testbook/testbook-0003",
            headers={"Host": "evil.example"},
        )
        self.assertEqual((status, data["code"]), (403, "bad-host"))

        status, data = self.request(
            "/__edit__/entry",
            {"codexId": "testbook", "op": "delete", "entryId": "testbook-0001"},
            headers={"Host": "evil.example"},
        )
        self.assertEqual((status, data["code"]), (403, "bad-host"))
        on_disk = json.loads(_read(os.path.join(self.root, "site", "data", "testbook.json")))
        self.assertEqual(len(on_disk["entries"]), 3)


if __name__ == "__main__":
    unittest.main()
