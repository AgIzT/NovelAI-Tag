# -*- coding: utf-8 -*-

"""分享索引的分级断言：门控词条默认不出卡；开关打开时只借出词条名，别的字段一个都不许漏。"""

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_share_index as bsi  # noqa: E402
from style_return_index import BOOKS, style_shards  # noqa: E402


MEDIA = {"baseUrl": "https://assets.example.com", "imagePrefix": "images"}


def codex_meta(codex_id, **extra):
    return {"id": codex_id, "title": "书名-" + codex_id, "type": "codex", **extra}


def entry(entry_id, title, **extra):
    return {
        "id": entry_id,
        "title": title,
        "tags": "1girl, solo",
        "path": ["分类"],
        "image": entry_id + ".jpg",
        "imageWidth": 800,
        "imageHeight": 1200,
        "assetRev": "abc",
        **extra,
    }


class StyleReturnIndex(unittest.TestCase):
    def test_exact_variants_ratings_and_minimal_fields(self):
        def row(key, tags, path="单画师词典", **kw):
            return entry(key, "不输出的词条名", path=[path], tags=tags, **kw)

        rows = [
            row("one", "<artist>Artist: A_B</artist>, masterpiece, very aesthetic, no text",
                images=[{"rawTag": "artist:a b"}, {"rawTag": "artist:variant"}]),
            row("two", "1.2::artist:c::, artist:b", "画风组词典", rating="r18"),
            row("blocked", "artist:hidden", rating="r18g"),
            row("invalid", "artist:invalid", rating="unknown"),
            row("outside", "artist:outside", "另一类"),
            row("empty", ""),
        ]
        data = style_shards({cid + ".json": {"id": cid, "entries": rows} for cid in BOOKS})
        self.assertEqual(len(data), 16)
        values = {key: refs for path, shard in data.items() for key, refs in shard.items()
                  if path == f"style_returns/{key[0]}.json"}
        digest = lambda tokens: hashlib.sha256(json.dumps(tokens, separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(values, {
            digest(["artist:a b"]): [[0, "one", 0], [1, "one", 0]],
            digest(["artist:variant"]): [[0, "one", 0], [1, "one", 0]],
            digest(["1.2::artist:c::", "artist:b"]): [[0, "two", 1], [1, "two", 1]],
        })
        self.assertEqual(sum(map(len, data.values())), len(values))


class ShareIndexGrading(unittest.TestCase):
    def build(self, codexes, books):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "codexes.json").write_text(
                json.dumps(codexes, ensure_ascii=False), encoding="utf-8"
            )
            (data_dir / "media.json").write_text(
                json.dumps(MEDIA, ensure_ascii=False), encoding="utf-8"
            )
            for book_id, book in books.items():
                (data_dir / (book_id + ".json")).write_text(
                    json.dumps(book, ensure_ascii=False), encoding="utf-8"
                )
            original = bsi.DATA_DIR
            bsi.DATA_DIR = data_dir
            try:
                return bsi.build()
            finally:
                bsi.DATA_DIR = original

    def build_with_gated_titles(self, flag, codexes, books):
        original = bsi.TITLE_ONLY_GATED_IN_SAFE_BOOKS
        bsi.TITLE_ONLY_GATED_IN_SAFE_BOOKS = flag
        try:
            return self.build(codexes, books)
        finally:
            bsi.TITLE_ONLY_GATED_IN_SAFE_BOOKS = original

    def test_gated_entry_in_safe_book_gets_no_card_by_default(self):
        """默认关闭：安全本里的门控词条不进索引，链接退回通用站点卡。

        社区图包的非全年龄词条名直白写类型和体位，出卡等于把内容摘要贴进聊天窗口。
        """
        self.assertIs(bsi.TITLE_ONLY_GATED_IN_SAFE_BOOKS, False, "默认必须是关的")
        index, per_codex, _ = self.build(
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [
                        entry("safe-0001", "普通词条"),
                        entry("safe-0002", "黑发御姐·男女骑乘位", rating="r18"),
                        entry("safe-0003", "NSFW 目录里的", path=["分类", "NSFW"]),
                    ],
                }
            },
        )
        entries = per_codex["safe"]["entries"]
        self.assertEqual(set(entries), {"safe-0001"})
        self.assertNotIn("骑乘位", json.dumps(per_codex["safe"], ensure_ascii=False))
        self.assertNotIn("骑乘位", json.dumps(index, ensure_ascii=False))
        self.assertEqual(index["codexes"]["safe"]["shareCount"], 1)
        self.assertEqual(per_codex["safe"]["entryCount"], 3)

    def test_gated_entry_in_safe_book_when_switched_on_keeps_only_title(self):
        index, per_codex, _ = self.build_with_gated_titles(
            True,
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [
                        entry("safe-0001", "普通词条"),
                        entry("safe-0002", "限制级 0001", rating="r18"),
                        entry("safe-0003", "NSFW 目录里的", path=["分类", "NSFW"]),
                    ],
                }
            },
        )
        entries = per_codex["safe"]["entries"]
        self.assertEqual(entries["safe-0001"]["shareable"], True)
        self.assertIn("image", entries["safe-0001"])

        for gated_id in ("safe-0002", "safe-0003"):
            gated = entries[gated_id]
            self.assertEqual(gated["shareable"], False)
            self.assertEqual(set(gated), {"id", "title", "shareable"})

        # shareCount 只数出完整卡的词条，门控词条不许把它顶上去
        self.assertEqual(index["codexes"]["safe"]["shareCount"], 1)
        self.assertEqual(per_codex["safe"]["shareCount"], 1)

    def test_gating_normalizes_whitespace_in_rating_and_path(self):
        index, per_codex, _ = self.build_with_gated_titles(
            True,
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [
                        entry("safe-0001", "带空白的 R18", rating="  R18  "),
                        entry("safe-0002", "带空白的 NSFW", path=["分类", " NSFW "]),
                        entry("safe-0003", "带空白的 R18G", path=["分类", " R18G "]),
                    ],
                }
            },
        )
        entries = per_codex["safe"]["entries"]
        for gated_id in ("safe-0001", "safe-0002", "safe-0003"):
            self.assertEqual(entries[gated_id]["shareable"], False)
            self.assertEqual(set(entries[gated_id]), {"id", "title", "shareable"})
        self.assertEqual(index["codexes"]["safe"]["shareCount"], 0)

    def test_rating_and_level_are_independent_gates(self):
        _, per_codex, _ = self.build_with_gated_titles(
            True,
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [
                        entry("safe-0001", "level masks rating", rating="safe", level=" R18 "),
                        entry("safe-0002", "rating masks level", rating=" R18G ", level="safe"),
                        entry("safe-0003", "both safe", rating="safe", level="sfw"),
                    ],
                }
            },
        )
        entries = per_codex["safe"]["entries"]
        self.assertEqual(entries["safe-0001"]["shareable"], False)
        self.assertEqual(entries["safe-0002"]["shareable"], False)
        self.assertEqual(entries["safe-0003"]["shareable"], True)

    def test_malformed_path_is_gated_instead_of_treated_as_empty(self):
        _, per_codex, _ = self.build_with_gated_titles(
            True,
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [entry("safe-0001", "坏形状路径", path="NSFW")],
                }
            },
        )
        self.assertEqual(
            per_codex["safe"]["entries"]["safe-0001"],
            {"id": "safe-0001", "title": "坏形状路径", "shareable": False},
        )

    def build_with_flag(self, flag, codexes, books):
        original = bsi.TITLE_ONLY_NSFW_BOOKS
        bsi.TITLE_ONLY_NSFW_BOOKS = flag
        try:
            return self.build(codexes, books)
        finally:
            bsi.TITLE_ONLY_NSFW_BOOKS = original

    def test_nsfw_book_gets_no_card_by_default(self):
        """默认关闭：整本 NSFW 的书连词条名都不出，退回通用站点卡。

        这些书的词条名本身就是露骨描述，出卡等于把内容摘要贴进聊天窗口。
        """
        self.assertIs(bsi.TITLE_ONLY_NSFW_BOOKS, False, "默认必须是关的")
        index, per_codex, _ = self.build(
            [codex_meta("hidden", nsfw=True)],
            {"hidden": {"id": "hidden", "entries": [entry("hidden-0001", "露骨词条名")]}},
        )
        self.assertNotIn("hidden", per_codex)
        self.assertEqual(set(index["codexes"]["hidden"]), {"id", "aliases", "shareable"})

    def test_nsfw_book_when_switched_on_exposes_titles_but_never_its_own_name(self):
        index, per_codex, _ = self.build_with_flag(
            True,
            [codex_meta("hidden", nsfw=True, title="不该出现的书名")],
            {"hidden": {"id": "hidden", "entries": [entry("hidden-0001", "露骨词条名")]}},
        )
        meta = index["codexes"]["hidden"]
        self.assertEqual(meta["shareable"], False)
        self.assertEqual(meta["titleOnly"], True)
        self.assertEqual(set(meta), {"id", "aliases", "shareable", "titleOnly"})

        shard = per_codex["hidden"]
        self.assertEqual(set(shard), {"schema", "id", "aliases", "shareable", "titleOnly", "entries"})
        self.assertEqual(
            shard["entries"]["hidden-0001"],
            {"id": "hidden-0001", "title": "露骨词条名", "shareable": False},
        )
        self.assertNotIn("不该出现的书名", json.dumps(shard, ensure_ascii=False))

    def test_entry_aliases_reuse_canonical_cards_without_counting_or_gating_changes(self):
        aliases = {f"old-{number}": "safe-0002" for number in range(5)}
        aliases["old-safe"] = "safe-0001"
        args = (
            [codex_meta("safe", entryAliases=aliases)],
            {"safe": {"id": "safe", "entryAliases": aliases, "entries": [
                entry("safe-0001", "普通词条"), entry("safe-0002", "DC 001", rating="r18"),
            ]}},
        )
        _, default_shards, _ = self.build(*args)
        self.assertEqual(set(default_shards["safe"]["entries"]), {"safe-0001", "old-safe"})
        index, shards, warnings = self.build_with_gated_titles(True, *args)
        self.assertEqual(warnings, [])
        self.assertEqual(index["codexes"]["safe"]["shareCount"], 1)
        self.assertEqual(shards["safe"]["shareCount"], 1)
        self.assertEqual(shards["safe"]["entryCount"], 2)
        for source, target in aliases.items():
            self.assertIs(shards["safe"]["entries"][source], shards["safe"]["entries"][target])
        self.assertEqual(shards["safe"]["entries"]["old-0"], {
            "id": "safe-0002", "title": "DC 001", "shareable": False,
        })

    def test_entry_aliases_reject_conflict_missing_target_chains_and_index_drift(self):
        invalid = [
            [], {"old": "missing"}, {"safe-0001": "safe-0002"},
            {"old": "old"}, {"old": "middle", "middle": "safe-0002"},
            {"old": "next", "next": "old"}, {"old": 7}, {"old": " safe-0002"},
        ]
        for aliases in invalid:
            with self.subTest(aliases=aliases), self.assertRaises(ValueError):
                self.build([codex_meta("safe", entryAliases=aliases)], {"safe": {
                    "id": "safe", "entryAliases": aliases,
                    "entries": [entry("safe-0001", "一"), entry("safe-0002", "二")],
                }})
        with self.assertRaises(ValueError):
            self.build([codex_meta("safe")], {"safe": {
                "id": "safe", "entryAliases": {"old": "safe-0001"},
                "entries": [entry("safe-0001", "一")],
            }})

    def test_entry_aliases_preserve_whole_book_nsfw_gate(self):
        aliases = {"old": "hidden-0001"}
        args = ([codex_meta("hidden", nsfw=True, entryAliases=aliases)], {"hidden": {
            "id": "hidden", "entryAliases": aliases,
            "entries": [entry("hidden-0001", "门控标题")],
        }})
        _, shards, _ = self.build_with_flag(False, *args)
        self.assertNotIn("hidden", shards)
        _, shards, _ = self.build_with_flag(True, *args)
        self.assertEqual(shards["hidden"]["entries"]["old"], {
            "id": "hidden-0001", "title": "门控标题", "shareable": False,
        })

    def test_entry_without_title_is_dropped_rather_than_guessed(self):
        _, per_codex, _ = self.build_with_gated_titles(
            True,
            [codex_meta("safe")],
            {
                "safe": {
                    "id": "safe",
                    "entries": [entry("safe-0002", "", rating="r18")],
                }
            },
        )
        self.assertNotIn("safe-0002", per_codex["safe"]["entries"])

    def test_bucket_hash_vectors_and_large_codex_splitting(self):
        # 跨语言固定向量（与 tools/test_share_backend.mjs 保持逐字节一致）
        self.assertEqual(bsi.share_bucket_id("artist_nai5_personal-0001", 128), "78")
        self.assertEqual(bsi.share_bucket_id("中文-entry", 64), "09")
        self.assertEqual(bsi.choose_bucket_count(400), 0)
        self.assertEqual(bsi.choose_bucket_count(401), 16)
        self.assertEqual(bsi.choose_bucket_count(15000), 128)

        small_entries = [entry(f"small-{i:04d}", f"小条 {i}") for i in range(5)]
        big_entries = [entry(f"big-{i:04d}", f"大条 {i}") for i in range(450)]
        aliases = {"old-big-0": "big-0000"}
        _, per_codex, warnings = self.build(
            [codex_meta("small"), codex_meta("big", entryAliases=aliases)],
            {
                "small": {"id": "small", "entries": small_entries},
                "big": {"id": "big", "entryAliases": aliases, "entries": big_entries},
            },
        )
        self.assertEqual(warnings, [])
        files = bsi.split_share_shards(per_codex)
        self.assertIn("small.json", files)
        self.assertIn("entries", files["small.json"])
        header = files["big.json"]
        self.assertEqual(header["schema"], 2)
        self.assertEqual(header["buckets"], 16)
        self.assertEqual(header["bucketHash"], "sha256-mod")
        self.assertNotIn("entries", header)
        reconstructed = {}
        for bid in header["bucketIds"]:
            bucket = files[f"big/{bid}.json"]
            self.assertEqual(bucket["id"], "big")
            self.assertEqual(bucket["bucket"], bid)
            self.assertTrue(bucket["shareable"])
            for key, val in bucket["entries"].items():
                self.assertEqual(bsi.share_bucket_id(key, 16), bid)
                reconstructed[key] = val
        self.assertEqual(len(reconstructed), 451)
        self.assertEqual(reconstructed["old-big-0"]["id"], "big-0000")

        with tempfile.TemporaryDirectory() as tmp:
            share_dir = Path(tmp) / "share"
            bsi.write_json(share_dir / "stale.json", {"old": True}, compact=True)
            bsi.write_json(share_dir / "oldbook" / "00.json", {"old": True}, compact=True)
            bsi.clean_share_dir(share_dir)
            self.assertEqual(list(share_dir.rglob("*.json")), [])
            self.assertFalse((share_dir / "oldbook").exists())


if __name__ == "__main__":
    unittest.main()
