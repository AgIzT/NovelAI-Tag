"""Output isolation regression; no browser, production clients or real data."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools import verify_r2_cas_integration as verifier


class VerificationOutputTests(unittest.TestCase):
    def setUp(self):
        parent = verifier.ROOT / "output" / "verification-safety-tests"
        parent.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source"
        self.source.mkdir()

    def test_existing_output_is_rejected_before_verification_or_overwriting_logs(self):
        out = self.root / "existing"
        out.mkdir()
        sentinel = out / "publisher-output.txt"
        sentinel.write_bytes(b"previous evidence")
        rejected = False
        with patch.object(verifier, "verify", side_effect=RuntimeError("fixture stop")) as work, contextlib.redirect_stdout(io.StringIO()):
            try:
                verifier.main(["--source", str(self.source), "--out-dir", str(out)])
            except RuntimeError:
                rejected = True
        self.assertEqual(sentinel.read_bytes(), b"previous evidence")
        self.assertTrue(rejected)
        work.assert_not_called()

    def test_output_root_and_outside_directory_are_rejected(self):
        for out in (verifier.OUTPUT, self.root.parent.parent.parent):
            with self.subTest(out=out), self.assertRaises(RuntimeError), contextlib.redirect_stdout(io.StringIO()):
                verifier.main(["--source", str(self.source), "--out-dir", str(out)])

    def test_parent_reparse_rejection_happens_before_output_creation(self):
        out = self.root / "fresh"
        original = verifier.no_links
        def reject(path):
            if Path(path) == out:
                raise ValueError("synthetic reparse point")
            return original(path)
        with patch.object(verifier, "no_links", reject), self.assertRaisesRegex(ValueError, "reparse"):
            verifier.main(["--source", str(self.source), "--out-dir", str(out)])
        self.assertFalse(out.exists())

    def test_live_data_and_traversal_never_reach_the_fixture_registry(self):
        for path in (verifier.ROOT / "site/data", verifier.OUTPUT / "../site/data"):
            out = self.root / "not-created"
            with self.subTest(path=path), patch.object(verifier, "verify") as work, \
                    self.assertRaisesRegex(RuntimeError, "isolated output snapshot"):
                verifier.main(["--source", str(path), "--out-dir", str(out)])
            work.assert_not_called()
            self.assertFalse(out.exists())

    def synthetic_source(self, entry_id):
        values = {name: {} for name in verifier.pub.REQUIRED_FILES}
        values.update({"codexes.json": [{"id": "demo"}], "share-index.json": {"codexes": {}},
                       "demo.json": {"id": "demo", "entries": [{"id": entry_id, "image": "one.jpg",
                                     "images": [{"path": "https://external.invalid/photo.jpg"}]}]},
                       "about.json": {}})
        for name, content in values.items():
            verifier.write_json(self.source / name, content)
        # Multiple inputs share "{}<LF>" and the first attempted increment also exists.
        (self.source / "strings.json").write_bytes(b"{}\n\n")
        marker = verifier.cas.make_manifest(verifier.inventory(self.source))
        (self.source / "_SNAPSHOT").write_bytes(verifier.cas.json_bytes(marker))
        return ["--source", str(self.source), "--out-dir", str(self.root / "isolated"),
                "--expected-files", str(len(values))]

    def test_replaced_json_is_rejected_before_any_verification_copy(self):
        args = self.synthetic_source("ok")
        (self.source / "about.json").write_bytes(b'{"changed":true}')
        with patch.object(verifier, "copy_snapshot", side_effect=AssertionError("unexpected copy")), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verifier.main(args), 1)
        result = json.loads((self.root / "isolated/report.json").read_bytes())
        self.assertEqual(result["status"], "FAIL")
        self.assertIn("_SNAPSHOT", result["error"]["message"])
        self.assertEqual(result["steps"], {})

    def test_invented_completion_marker_never_enters_publication(self):
        args = self.synthetic_source("ok")
        (self.source / "_SNAPSHOT").write_bytes(b"synthetic-only")
        with patch.object(verifier, "copy_snapshot") as copy, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verifier.main(args), 1)
        copy.assert_not_called()

    def test_offline_snapshot_uses_isolated_real_cli_with_synthetic_media_and_registry(self):
        args = self.synthetic_source("ok")
        absent = self.root / "no-private-registry.json"
        with patch.object(verifier.pub.guard, "REGISTRY_PATH", absent), \
                patch("builtins.input", side_effect=AssertionError("no interactive input")), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verifier.main(args), 0)
            self.assertEqual(verifier.pub.guard.REGISTRY_PATH, absent)
        report = json.loads((self.root / "isolated/report.json").read_bytes())
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["history_fixture"]["synthetic_media_heads"], 1)
        self.assertEqual(report["history_fixture"]["unchanged_external_references"], 1)
        self.assertFalse(report["history_fixture"]["real_media_or_private_registry_verified"])
        self.assertEqual(report["steps"]["03_one_changed_v2"]["result"]["uploaded"], 1)
        self.assertEqual(report["steps"]["03_one_changed_v2"]["result"]["reused"],
                         report["steps"]["01_first_dual"]["result"]["v2"]["uploaded"])
        for label in ("06_cli_v2_rollback", "07_cli_v2_activate"):
            self.assertEqual(report["steps"][label]["write_operations"], {"pointer": 1})
        self.assertTrue(report["source_unchanged"])

    def test_isolated_registry_still_blocks_its_own_frozen_identity(self):
        args = self.synthetic_source("synthetic-blocked-entry")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(verifier.main(args), 1)
        report = json.loads((self.root / "isolated/report.json").read_bytes())
        self.assertIn("prohibited synthetic reference", report["error"]["message"])
        self.assertEqual(report["steps"], {})


if __name__ == "__main__":
    unittest.main()
