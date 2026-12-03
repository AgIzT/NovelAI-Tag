"""Offline import tests with signed-off synthetic submissions and a disposable local atlas."""
from copy import deepcopy
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
import unittest

from PIL import Image, PngImagePlugin

sys.path.insert(0, str(Path(__file__).parent))
from import_community_nominations import BOOK, import_nominations


class Source:
    def __init__(self):
        self.items = []
        self.media = {}

    def manifest(self):
        return deepcopy(self.items)

    def original(self, key):
        return self.media[key]

    def add(self, ident, count=2, directory="img"):
        images = []
        for i in range(count):
            label = f"sample {ident} image {i}"
            info = PngImagePlugin.PngInfo()
            info.add_text("Software", "NovelAI")
            roles = [{"label": "char1", "prompt": "rain coat", "negative": "blur"}] if i == 1 else []
            info.add_text("Comment", json.dumps({
                "v4_prompt": {"caption": {"base_caption": label, "char_captions": [{"char_caption": r["prompt"]} for r in roles]}},
                "v4_negative_prompt": {"caption": {"base_caption": f"negative {i}", "char_captions": [{"char_caption": r["negative"]} for r in roles]}},
            }))
            data = BytesIO()
            Image.new("RGB", (40 + i, 60), "teal").save(data, format="PNG", pnginfo=info)
            key = f"community/{directory}/{ident}/{i+1}.orig.png"
            self.media[key] = data.getvalue()
            images.append({"origKey": key, "sha256": hashlib.sha256(data.getvalue()).hexdigest(),
                           "rawTag": label, "negative": f"negative {i}", "characterPrompts": roles})
        self.items.append({"id": ident, "submitter": "投稿人", "title": "作品", "authorUrl": "https://author.invalid/",
                           "nominate": True, "status": "approved", "createdAt": 10,
                           "coverIndex": count - 1, "category": ["动作"], "images": images})


class TestNominations(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "site/data").mkdir(parents=True)
        self.index = self.root / "site/data/codexes.json"
        self.index.write_text('[{"id":"other","cover":"untouched"}]', encoding="utf-8")
        self.path = self.index.with_name(BOOK + ".json")
        self.source = Source()
        self.source.add("abcdefff")

    def test_preview_apply_increment_and_replay(self):
        result = import_nominations(self.root, self.source)
        self.assertFalse(self.path.exists())
        self.assertEqual(len(result["media"]), 2)
        result = import_nominations(self.root, self.source, apply=True)
        self.assertTrue(result["applied"])
        data = json.loads(self.path.read_bytes())
        first = data["entries"][0]
        self.assertEqual(first["credit"], "投稿人")
        self.assertEqual(first["tags"], "sample abcdefff image 1")
        self.assertEqual(first["images"][1]["negative"], "negative 0")
        self.assertTrue(first["perImagePrompts"])
        self.assertEqual(first["characterPrompts"][0]["negative"], "blur")
        self.assertEqual(first["images"][1]["characterPrompts"], [])
        contents = self.path.read_bytes()
        self.assertFalse(import_nominations(self.root, self.source, apply=True)["applied"])
        self.assertEqual(self.path.read_bytes(), contents)
        self.source.add("12345678", 1, directory="protected-img")
        self.assertTrue(import_nominations(self.root, self.source, apply=True)["applied"])
        data = json.loads(self.path.read_bytes())
        self.assertEqual(data["entries"][0], first)
        self.assertEqual(data["entryCount"], 2)
        self.assertEqual(json.loads(self.index.read_bytes())[0], {"id": "other", "cover": "untouched"})

    def test_missing_permission_original_hash_or_changed_moderated_text(self):
        for key, value in [("status", "pending"), ("nominate", False)]:
            with self.subTest(key=key):
                self.source.items[0][key], old = value, self.source.items[0][key]
                self.assertTrue(import_nominations(self.root, self.source, apply=True)["blocked"])
                self.source.items[0][key] = old
        image = self.source.items[0]["images"][0]
        for key, value in [("origKey", ""), ("sha256", "0" * 64), ("rawTag", "moderated")]:
            with self.subTest(key=key):
                image[key], old = value, image[key]
                self.assertTrue(import_nominations(self.root, self.source, apply=True)["blocked"])
                image[key] = old
        self.assertFalse(self.path.exists())

    def test_withdraw_before_apply(self):
        def revoke():
            self.source.items.clear()
            return True
        with self.assertRaisesRegex(ValueError, "已变化"):
            import_nominations(self.root, self.source, confirm=revoke)
        self.assertFalse(self.path.exists())


if __name__ == "__main__":
    unittest.main()
