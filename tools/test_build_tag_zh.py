# -*- coding: utf-8 -*-

"""tag 中文对照构建器：查表键与前端共用夹具、词库别名不串义、译名优先级与分片形态。"""

import csv
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_tag_zh as btz  # noqa: E402


FIXTURE = Path(__file__).resolve().parent / "fixtures" / "tag_zh_keys.json"


class TagKeyTest(unittest.TestCase):
    def test_fixture_matches_frontend_contract(self):
        cases = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(btz.tag_key(raw), expected)

    def test_split_pieces_and_artist_names(self):
        self.assertEqual(btz.split_pieces("1girl,\n{{solo}}，smile,"), ["1girl", "{{solo}}", "smile"])
        self.assertEqual(btz.artist_name("0.6::artist:Chigusa_Minori::"), "chigusa minori")
        self.assertEqual(btz.artist_name("[[artist:null (nyanpyoun)]]"), "null (nyanpyoun")
        self.assertEqual(btz.artist_name("smile"), "")

    def test_first_translation_keeps_brackets_and_slash_tags(self):
        self.assertEqual(btz.first_translation("双手朝上|双手抬起", "hands up"), "双手朝上")
        self.assertEqual(btz.first_translation("玉藻前（命运/额外）,狐狸", "tamamo"), "玉藻前（命运/额外）")
        self.assertEqual(btz.first_translation("Fate/Zero", "fate/zero"), "Fate/Zero")

    def test_ai_eligible_skips_markup_and_glued_fragments(self):
        self.assertTrue(btz.ai_eligible("oil paint scent"))
        self.assertFalse(btz.ai_eligible("</style>"))
        self.assertFalse(btz.ai_eligible("watermark:: -5::detailed skin"))
        self.assertFalse(btz.ai_eligible("signaturelogoartistnameworstqualitylowresugly"))

    def test_prompt_fields_include_what_the_lightbox_shows_per_image(self):
        entry = {
            "tags": "artist, room",
            "negative": "lowres",
            "characterPrompts": [{"prompt": "girl", "negative": ""}],
            "images": [
                {"rawTag": "artist, room"},
                {"rawTag": "artist,\nroom", "characterPrompts": [{"prompt": "boy", "negative": "hat"}]},
                {"rawTag": "artist, beach", "negative": "blurry"},
            ],
        }
        self.assertEqual(
            btz.prompt_fields(entry),
            ["artist, room", "lowres", "girl", "boy", "hat", "artist, beach", "blurry"],
        )
        # 单图词条的 rawTag 不在灯箱正向里出现（画风词典的原始 prompt），不收
        single = {"tags": "artist:x", "images": [{"rawTag": "artist:x, 1girl, long prompt"}]}
        self.assertEqual(btz.prompt_fields(single), ["artist:x"])


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.data = root / "site" / "data"
        self.src = root / "tools" / "data" / "tag_zh"
        self.data.mkdir(parents=True)
        self.src.mkdir(parents=True)
        index = [{"id": "book"}, {"id": "other"}]
        (self.data / "codexes.json").write_text(json.dumps(index), encoding="utf-8")
        entries = [
            {"id": "book-1", "tags": "1girl, text, {{oil paint scent}}, artist:ciloranko, ciloranko", "negative": "text"},
            {"id": "book-2", "tags": "1girl, long_hair, only here", "characterPrompts": [{"prompt": "hood", "negative": "text"}]},
            {"id": "book-3", "tags": "1girl, rare tag"},
        ]
        (self.data / "book.json").write_text(json.dumps({"id": "book", "entries": entries}), encoding="utf-8")
        (self.data / "other.json").write_text(json.dumps({"id": "other", "entries": [{"id": "o-1", "tags": "hood, text"}]}), encoding="utf-8")
        with (self.src / "dict.csv").open("w", encoding="utf-8", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(["1girl", "0", "100", "1girls", "单人女性"])
            writer.writerow(["text_focus", "0", "10", "text", "文字焦点"])
            writer.writerow(["long_hair", "0", "90", "longhair", "长发|长头发"])
            writer.writerow(["hood", "0", "80", "", "兜帽"])
            writer.writerow(["ciloranko", "1", "70", "", "希洛兰科"])
        (self.src / "人工译名.csv").write_text("tag,中文,备注\nText,文字,负面语境\n", encoding="utf-8-sig")
        (self.src / "AI译名.csv").write_text("tag,中文,来源,日期\noil paint scent,油画颜料味,测试,2026-09-15\nrare tag,稀有词,测试,2026-09-15\n", encoding="utf-8-sig")
        self.patches = [
            mock.patch.object(btz, "DATA_DIR", self.data),
            mock.patch.object(btz, "INDEX_PATH", self.data / "codexes.json"),
            mock.patch.object(btz, "OUT_DIR", self.data / "tag_zh"),
            mock.patch.object(btz, "DICT_PATH", self.src / "dict.csv"),
            mock.patch.object(btz, "MANUAL_PATH", self.src / "人工译名.csv"),
            mock.patch.object(btz, "AI_PATH", self.src / "AI译名.csv"),
            mock.patch.object(btz, "REPORT_DIR", root / "output" / "tag-zh"),
            mock.patch.object(btz, "ensure_dictionary", lambda allow_download: None),
        ]
        for patch in self.patches:
            patch.start()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def test_alias_that_is_one_word_of_a_longer_tag_is_ignored(self):
        dictionary, artists = btz.load_dictionary()
        self.assertEqual(dictionary["longhair"], "长发")
        self.assertEqual(dictionary["1girls"], "单人女性")
        self.assertNotIn("text", dictionary)
        self.assertIn("ciloranko", artists)
        self.assertNotIn("ciloranko", dictionary)

    def test_build_writes_prioritized_deterministic_shards(self):
        self.assertEqual(btz.main(["--no-download"]), 0)
        core = json.loads((self.data / "tag_zh" / "core.json").read_text(encoding="utf-8"))
        self.assertEqual(core["m"], {"text": "文字"})
        self.assertEqual(core["d"], {"1girl": "单人女性", "hood": "兜帽"})
        self.assertEqual(core["shards"], ["book"])
        self.assertEqual(core["source"]["license"], "GPL-3.0")
        book = json.loads((self.data / "tag_zh" / "book.json").read_text(encoding="utf-8"))
        self.assertEqual(book["d"], {"long hair": "长发"})
        self.assertEqual(book["a"], {"oil paint scent": "油画颜料味", "rare tag": "稀有词"})
        self.assertNotIn("ciloranko", json.dumps(book, ensure_ascii=False))
        search_paths = sorted((self.data / "tag_zh" / btz.SEARCH_DIR).glob("[0-9a-f][0-9a-f].json"))
        self.assertEqual(len(search_paths), 64)
        search_bytes = {p: p.read_bytes() for p in search_paths}
        reverse = {key: tags for body in search_bytes.values() for key, tags in json.loads(body)["terms"].items()}
        self.assertEqual(reverse["长发"], ["long hair"])
        self.assertEqual(reverse["文字"], ["text"])
        self.assertEqual(reverse["油画颜料味"], ["oil paint scent"])
        self.assertNotIn("长头发", reverse)
        self.assertNotIn("希洛兰科", reverse)
        first = (self.data / "tag_zh" / "book.json").read_bytes()
        (self.data / "tag_zh" / "gone.json").write_text("{}", encoding="utf-8")
        self.assertEqual(btz.main(["--no-download"]), 0)
        self.assertTrue(all(p.read_bytes() == body for p, body in search_bytes.items()))
        self.assertEqual((self.data / "tag_zh" / "book.json").read_bytes(), first, "内容不变时字节必须不变")
        self.assertFalse((self.data / "tag_zh" / "gone.json").exists(), "书不在了的旧分片要清掉")
        missing = (btz.REPORT_DIR / "待翻译.csv").read_text(encoding="utf-8-sig")
        self.assertIn("only here", missing)
        self.assertNotIn("ciloranko", missing)

    def test_report_excludes_empty_filtered_and_blocked(self):
        (self.src / "无译名.csv").write_text("tag,模型\nonly here,fixture\n", encoding="utf8")
        (self.src / "拦截记录.csv").write_text("tag,模型\nknown block,fixture\n", encoding="utf8")
        (self.src / "过滤词.json").write_text('{"a":["alpha"],"b":["beta"]}', encoding="utf8")
        (self.data / "book.json").write_text(json.dumps({"entries":[{"tags":"only here, known block, alpha beta, still missing"}]}),encoding="utf8")
        btz.main(["--no-download"])
        pending = [row[0] for row in btz.read_csv_rows(btz.REPORT_DIR / "待翻译.csv")[1:]]
        self.assertIn("still missing",pending)
        for key in ("only here","known block","alpha beta"):
            self.assertNotIn(key,pending)

    def test_resolution_alias_keeps_real_name_and_manual(self):
        with btz.DICT_PATH.open("a",encoding="utf8") as f:
            f.write("named_character,4,2,2k,原有角色名\n")
        tables,_=btz.load_lexicon()
        self.assertEqual(tables["d"]["named character"],"原有角色名")
        self.assertEqual(tables["d"]["2k"],"2K 分辨率")
        self.assertEqual(btz.resolve("2k",{"2k":"人工校对"},tables["d"],{}),("m","人工校对"))

    def test_manual_name_survives_a_stray_artist_prefix(self):
        """一条 artist:cel shading 不能让全站的 cel shading 失去译名；没有人工译名的画师名照旧不标。"""
        entries = [
            {"id": "book-1", "tags": "artist:cel shading, artist:hood, 1girl"},
            {"id": "book-2", "tags": "cel_shading, hood, ciloranko"},
        ]
        (self.data / "book.json").write_text(json.dumps({"entries": entries}), encoding="utf-8")
        (self.data / "other.json").write_text(json.dumps({"entries": [{"id": "o-1", "tags": "cel shading"}]}), encoding="utf-8")
        with btz.MANUAL_PATH.open("a", encoding="utf-8") as fh:
            fh.write("cel shading,赛璐珞上色,测试\n")
        self.assertEqual(btz.main(["--no-download"]), 0)
        core = json.loads((btz.OUT_DIR / "core.json").read_text(encoding="utf-8"))
        self.assertEqual(core["m"], {"cel shading": "赛璐珞上色"})
        shards = "".join(path.read_text(encoding="utf-8") for path in btz.OUT_DIR.rglob("*.json"))
        self.assertIn('"赛璐珞上色":["cel shading"]', shards)
        self.assertNotIn("兜帽", shards)
        self.assertNotIn("ciloranko", shards)

    def test_dry_run_does_not_touch_site_data(self):
        self.assertEqual(btz.main(["--dry-run", "--no-download"]), 0)
        self.assertFalse((self.data / "tag_zh").exists())


if __name__ == "__main__":
    unittest.main()
