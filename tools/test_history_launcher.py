"""Regression checks for pinned data, independent archive publication and packed media."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, mock
from urllib.error import HTTPError
import hashlib
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import history_publish as publishing
import history_snapshot as history
import r2_data_protocol as protocol


class HistoryArchiveTests(TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def sample_snapshot(self, slug):
        directory = self.root / "snapshots" / slug
        history.write_json(directory / "snapshot.json", {
            "id": slug, "title": slug, "date": "2026-06-07",
        })
        site = directory / "site"
        site.mkdir()
        (site / "index.html").write_text(f'<base href="/versions/{slug}/">', encoding="utf-8")
        history.write_json(site / "data" / "codexes.json", [{"id": "test", "hasOriginal": True}])
        history.write_json(site / "data" / "test.json", {
            "id": "test", "hasOriginal": True, "entries": [{"image": "card.png", "original": "card.png"}],
        })
        return site

    def test_pinned_release_rejects_wrong_bytes_in_both_protocols(self):
        body = b'[]'
        files = {"codexes.json": {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}}
        v1_hash = hashlib.sha256(f"codexes.json\0{files['codexes.json']['sha256']}\n".encode()).hexdigest()
        manifests = [
            {"schemaVersion": 1, "release": f"r-{v1_hash[:20]}", "contentHash": v1_hash, "files": files},
            protocol.make_manifest(files),
        ]
        for manifest in manifests:
            with self.subTest(release=manifest["release"]):
                site = self.root / manifest["release"]
                history.install_release(site, manifest["release"],
                                        lambda url, _: protocol.json_bytes(manifest) if url.endswith("manifest.json") else body)
                self.assertEqual((site / "data" / "codexes.json").read_bytes(), body)
                with self.assertRaisesRegex(ValueError, "校验失败"):
                    history.install_release(site, manifest["release"],
                                            lambda url, _: protocol.json_bytes(manifest) if url.endswith("manifest.json") else b"{}")

    def test_next_publish_keeps_existing_version_and_skips_duplicate_upload(self):
        first, second = "a" * 12 + "-git", "b" * 12 + "-git"
        self.sample_snapshot(first)
        self.sample_snapshot(second)
        project = "atlas-archive"
        domain = f"{project}.pages.dev"
        active = []
        uploads = []
        projects = []

        def wrangler(workdir, *args):
            if args[:3] == ("pages", "project", "list"):
                return json.dumps(projects)
            if args[:3] == ("pages", "project", "create"):
                projects.append({"Project Name": project, "Project Domains": domain + ", custom.example", "Git Provider": "No"})
                return ""
            self.assertEqual(args, ("pages", "deploy", "public", "--project-name", project, "--branch", "main", "--no-bundle"))
            public = workdir / "public"
            active[:] = history.read_json(public / "versions.json")["versions"]
            for slug in active:
                self.assertTrue((public / "versions" / slug / "index.html").exists())
            self.assertEqual(history.read_json(workdir / "wrangler.jsonc")["name"], project)
            uploads.append(active.copy())
            return ""

        def fetch(url, _):
            if not active:
                raise HTTPError(url, 404, "", {}, None)
            if url.endswith("versions.json"):
                return json.dumps({"schema": 1, "versions": active}).encode()
            slug = url.rstrip("/").split("/")[-1]
            self.assertIn(slug, active)
            return f'<base href="/versions/{slug}/">'.encode()

        for slug in (first, second, second):
            link = publishing.publish_snapshot(slug, project, self.root, wrangler=wrangler, fetch=fetch)
            self.assertEqual(link, f"https://{domain}/versions/{slug}/")
        self.assertEqual(uploads, [[first], [first, second]])
        with self.assertRaises(ValueError):
            publishing.validate_project("novelai-tag")

    def test_packed_media_round_trips_across_shards(self):
        path = self.root / "card.png"
        path.write_bytes(b"11112222333344")
        key = "images/book/card.png"
        destination = self.root / "media"
        with mock.patch.object(publishing, "PACK_SIZE", 5):
            publishing.pack_media([(path, key)], destination)
        prefix = hashlib.sha256(key.encode()).hexdigest()[:2]
        index = history.read_json(destination / f"index-{prefix}.json")[key]
        parts = [((destination / f"{number}.bin").read_bytes()[offset:offset + size]) for number, offset, size in index["parts"]]
        self.assertEqual(b"".join(parts), path.read_bytes())
        self.assertEqual(index["type"], "image/png")
        self.assertEqual(len(parts), 3)

    def test_pack_is_static_data_separate_from_worker_modules(self):
        slug = "c" * 12 + "-git"
        site = self.sample_snapshot(slug)
        image = site / "images" / "test" / "card.png"
        image.parent.mkdir(parents=True)
        image.write_bytes(b"fixture")
        output = self.root / "archive"
        with mock.patch.object(publishing, "MAX_PAGES_FILES", 6):
            result = publishing.build_package([slug], output, self.root, check_limits=False)
        public = output / "public"
        self.assertTrue(result["packed"])
        self.assertEqual([file.name for file in (public / "_worker.js").iterdir()], ["index.js"])
        self.assertTrue((public / "_archive-packs" / slug / "1.bin").is_file())
        self.assertFalse((public / "versions" / slug / "images" / "test" / "card.png").exists())
