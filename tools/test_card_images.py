import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from tools import card_images

ROOT = Path(__file__).resolve().parents[1]


def quiet(*_args, **_kwargs):
    pass


class CardSizeTests(unittest.TestCase):
    def test_portrait_and_landscape_widths(self):
        self.assertEqual(card_images.card_size(753, 1100), (480, 701))
        self.assertEqual(card_images.card_size(832, 1216), (480, 702))
        self.assertEqual(card_images.card_size(1100, 753), (960, 657))

    def test_landscape_threshold_matches_two_column_cards(self):
        self.assertEqual(card_images.card_size(1200, 1000)[0], 960)
        self.assertEqual(card_images.card_size(1199, 1000)[0], 480)

    def test_never_upscales(self):
        self.assertEqual(card_images.card_size(300, 400), (300, 400))
        self.assertEqual(card_images.card_size(901, 616), (901, 616))

    def test_unusable_sizes(self):
        for size in ((0, 10), (10, 0), (None, 5), ("x", 3)):
            with self.subTest(size=size):
                self.assertIsNone(card_images.card_size(*size))

    def test_names_replace_only_the_last_suffix(self):
        self.assertEqual(card_images.card_name("a.b.jpg"), "a.b.webp")
        self.assertEqual(card_images.card_name("x-02.PNG"), "x-02.webp")
        self.assertEqual(card_images.card_key("demo", "a.webp"), "cards/demo/a.webp")


class EnsureCardsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cards = self.root / "cards"

    def thumb(self, name, size=(753, 1100), mode="RGB", color="navy", cid="demo"):
        path = self.root / "images" / cid / name
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new(mode, size, color).save(path)
        return path

    def job(self, path, sha="sha-1", cid="demo"):
        with Image.open(path) as im:
            return (cid, path.name, path, sha, im.size)

    def ensure(self, jobs, **kwargs):
        return card_images.ensure_cards(jobs, card_dir=self.cards, log=quiet, **kwargs)

    def test_generates_webp_at_card_size_then_skips_unchanged(self):
        portrait, landscape = self.thumb("p.jpg"), self.thumb("l.jpg", size=(1100, 753))
        jobs = [self.job(portrait), self.job(landscape)]
        ready, issues, stats = self.ensure(jobs)
        self.assertEqual((issues, stats["generated"], stats["ready"]), ([], 2, 2))
        self.assertEqual([item[1] for item in ready], ["l.webp", "p.webp"])
        with Image.open(self.cards / "demo" / "p.webp") as im:
            self.assertEqual((im.format, im.size), ("WEBP", (480, 701)))
        with Image.open(self.cards / "demo" / "l.webp") as im:
            self.assertEqual(im.size, (960, 657))

        with patch.object(card_images, "render_card", side_effect=AssertionError("regenerated")):
            ready, issues, stats = self.ensure(jobs)
        self.assertEqual((stats["generated"], stats["ready"], issues), (0, 2, []))

    def test_changed_or_deleted_card_is_regenerated(self):
        path = self.thumb("p.jpg")
        self.ensure([self.job(path)])
        _ready, _issues, stats = self.ensure([self.job(path, sha="sha-2")])
        self.assertEqual(stats["generated"], 1)
        (self.cards / "demo" / "p.webp").unlink()
        _ready, _issues, stats = self.ensure([self.job(path, sha="sha-2")])
        self.assertEqual(stats["generated"], 1)

    def test_spec_change_regenerates_everything(self):
        path = self.thumb("p.jpg")
        self.ensure([self.job(path)])
        with patch.object(card_images, "SPEC", "another-spec"):
            _ready, _issues, stats = self.ensure([self.job(path)])
        self.assertEqual(stats["generated"], 1)

    def test_dry_run_counts_without_writing(self):
        path = self.thumb("p.jpg")
        ready, issues, stats = self.ensure([self.job(path)], generate=False)
        self.assertEqual((ready, issues, stats["would_generate"], stats["generated"]), ([], [], 1, 0))
        self.assertFalse(self.cards.exists())

    def test_name_collision_keeps_the_thumbnail_for_both(self):
        jobs = [self.job(self.thumb("x.jpg")), self.job(self.thumb("x.png"))]
        ready, issues, stats = self.ensure(jobs)
        self.assertEqual((ready, stats["skipped"], stats["generated"]), ([], 2, 0))
        self.assertIn("x.jpg, x.png -> x.webp", issues[0])

    def test_duplicate_jobs_for_one_image_make_one_card(self):
        path = self.thumb("p.jpg")
        ready, issues, stats = self.ensure([self.job(path), self.job(path)])
        self.assertEqual((len(ready), issues, stats["generated"]), (1, [], 1))

    def test_transparency_is_kept(self):
        path = self.thumb("t.png", size=(40, 60), mode="RGBA", color=(0, 0, 0, 0))
        self.ensure([self.job(path)])
        with Image.open(self.cards / "demo" / "t.webp") as im:
            self.assertEqual((im.mode, im.size, im.getpixel((0, 0))[3]), ("RGBA", (40, 60), 0))

    def test_broken_thumbnail_is_reported_and_others_continue(self):
        good = self.thumb("good.jpg")
        bad = self.root / "images" / "demo" / "bad.jpg"
        bad.write_bytes(b"not an image")
        ready, issues, stats = self.ensure([self.job(good), ("demo", "bad.jpg", bad, "sha-bad", (753, 1100))])
        self.assertEqual(([item[1] for item in ready], stats["failed"]), (["good.webp"], 1))
        self.assertIn("demo/bad.webp", issues[0])
        sources = json.loads((self.cards / card_images.SOURCES_NAME).read_text(encoding="utf-8"))["cards"]
        self.assertEqual(list(sources), ["demo/good.webp"])

    def test_process_pool_gives_the_same_cards(self):
        jobs = [self.job(self.thumb(f"p{index:02d}.jpg", size=(60, 90)), sha=str(index)) for index in range(20)]
        ready, issues, stats = self.ensure(jobs, workers=2)
        self.assertEqual((len(ready), issues, stats["generated"]), (20, [], 20))


class FrontEndParityTests(unittest.TestCase):
    def test_media_js_uses_the_same_card_spec(self):
        source = (ROOT / "site" / "assets" / "app" / "media.js").read_text(encoding="utf-8")

        def constant(name):
            match = re.search(rf"export const {name}\s*=\s*([0-9.]+)", source)
            self.assertIsNotNone(match, f"{name} missing from media.js")
            return float(match.group(1))

        self.assertEqual(constant("CARD_PORTRAIT_WIDTH"), card_images.PORTRAIT_WIDTH)
        self.assertEqual(constant("CARD_LANDSCAPE_WIDTH"), card_images.LANDSCAPE_WIDTH)
        self.assertEqual(constant("CARD_SPAN_MIN_ASPECT"), card_images.LANDSCAPE_MIN_ASPECT)


if __name__ == "__main__":
    unittest.main()
