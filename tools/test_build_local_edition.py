# -*- coding: utf-8 -*-
"""检查真实生成的本地站点边界，不运行 PyInstaller。"""
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import unittest
import zipfile
from unittest.mock import patch
from pathlib import Path
from urllib.parse import urlsplit

from tools import build_local_edition as builder

# 独立于构建登记表的发行范围断言，防止误把联网面板标为可离线。
OFFLINE_MOUNTS = {
    "favorites.js": "mountFavorites", "backup.js": "mountBackup",
    "relay.js": "mountRelay", "blocking.js": "mountBlocking",
}


class LocalEditionBuildTests(unittest.TestCase):
    def test_windows_reparse_point_never_resolved_replaced_or_cleaned(self):
        # Python 3.10 没有 Path.is_junction。只模拟 Windows 文件属性，绝不创建联接。
        with tempfile.TemporaryDirectory(prefix="atlas-path-test-") as temp:
            root = Path(temp)
            product = root / builder.PRODUCT_NAME
            product.mkdir()
            original = Path.lstat
            blocked = product
            def junction(path):
                info = original(path)
                if path == blocked:
                    from types import SimpleNamespace
                    return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=0x400)
                return info
            with (patch.object(builder, "OUTPUT_ROOT", root), patch.object(Path, "lstat", junction),
                  patch.object(builder.shutil, "rmtree") as remove, patch.object(builder, "create_local_site") as build,
                  patch.object(builder, "build_executable", side_effect=AssertionError("must stop before build"))):
                with self.assertRaisesRegex(RuntimeError, "链接"):
                    builder._safe_remove_tree(product)
                remove.assert_not_called()
                for blocked in (product, root, builder.ROOT / "submissions-ui/src",
                                builder.ROOT / "admin-ui/panels.json", builder.ROOT / "site/assets/community/generated"):
                    with self.subTest(path=blocked.name), self.assertRaisesRegex(RuntimeError, "链接"):
                        builder.main(["--date", "test"])
                build.assert_not_called()
                remove.assert_not_called()

    def test_offline_panels_match_release_scope(self):
        data = json.loads((builder.ROOT / "admin-ui/panels.json").read_text(encoding="utf-8"))
        self.assertEqual({p["file"]: p["mount"] for p in data["panels"] if p["offline"]}, OFFLINE_MOUNTS)
        self.assertEqual({path.name for path in builder.local_panel_files()}, {"vue-runtime.js", *OFFLINE_MOUNTS})

    def test_panel_copy_rejects_invalid_registry_and_changed_sources(self):
        with tempfile.TemporaryDirectory(prefix="atlas-panel-test-") as temp:
            root = Path(temp)
            (root / "admin-ui").mkdir()
            registry = root / "admin-ui/panels.json"
            built = root / "admin-ui/panels.generated.json"
            generated = Path("site/assets/community/generated")
            shutil.copytree(builder.ROOT / generated, root / generated)
            original = (builder.ROOT / "admin-ui/panels.json").read_text(encoding="utf-8")
            metadata = json.loads((builder.ROOT / "admin-ui/panels.generated.json").read_text(encoding="utf-8"))
            for field, invalid in [("file", "../account.js"), ("file", "vue-runtime.js"),
                                   ("file", "backup.js"), ("offline", "false"), ("offline", 1)]:
                with self.subTest(field=field, value=invalid):
                    data = json.loads(original)
                    data["panels"][0][field] = invalid
                    raw = json.dumps(data)
                    registry.write_text(raw, encoding="utf-8")
                    built.write_text(json.dumps({**metadata, "registry": hashlib.sha256(raw.encode()).hexdigest()}), encoding="utf-8")
                    with self.assertRaises(RuntimeError):
                        builder.local_panel_files(root)
            registry.write_text(original, encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "登记表"):
                builder.local_panel_files(root)
            built.write_text(json.dumps(metadata), encoding="utf-8")
            (root / generated / "backup.js").write_text("invalid", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "backup.js"):
                builder.local_panel_files(root)

    def test_offline_build_rejects_stale_source_even_when_generated_scripts_are_untouched(self):
        with tempfile.TemporaryDirectory(prefix="atlas-panel-source-") as temp:
            root = Path(temp)
            ui = root / "admin-ui"
            ui.mkdir()
            for name in ("build.mjs", "package.json", "package-lock.json", "panels.mjs", "panels.json", "panels.generated.json"):
                shutil.copy2(builder.ROOT / "admin-ui" / name, ui / name)
            for directory in ("submissions-ui/src", "site/assets/community/generated"):
                shutil.copytree(builder.ROOT / directory, root / directory)
            def node_check():
                return subprocess.run(["node", "admin-ui/build.mjs", "--submissions", "--check"], cwd=root,
                                      capture_output=True, timeout=30).returncode
            self.assertEqual(node_check(), 0)
            self.assertEqual(len(builder.local_panel_files(root)), len(OFFLINE_MOUNTS) + 1)
            source = root / "submissions-ui/src/backup/ImportSection.vue"
            data = source.read_text(encoding="utf-8")
            source.write_bytes(data.replace("\n", "\r\n").encode("utf-8"))
            self.assertEqual(len(builder.local_panel_files(root)), len(OFFLINE_MOUNTS) + 1)
            source.write_bytes((data + "\n<!-- changed -->\n").encode("utf-8"))
            self.assertNotEqual(node_check(), 0)
            with self.assertRaisesRegex(RuntimeError, "源码"):
                builder.local_panel_files(root)

    def test_generated_package_is_local_and_self_contained(self):
        with tempfile.TemporaryDirectory(prefix="atlas-package-test-") as tmp:
            root = Path(tmp)
            product = root / builder.PRODUCT_NAME
            product.mkdir()
            builder.create_local_site(product)
            builder.write_readme(product)
            site = product / "site"
            html = (site / "index.html").read_text(encoding="utf-8")
            self.assertIn(f"本地版 v{builder.VERSION}</title>", html)
            self.assertIn('<body class="local-edition"', html)
            self.assertIn("备份包含本地法典收藏、收藏夹、归类和备注。", html)
            self.assertNotIn('data-favorites-community-stat', html)
            self.assertNotIn('communityCodexActions', html)
            self.assertNotIn('https://github.com/AgIzT/NovelAI-Tag', html)
            self.assertNotIn('community-actions.css', html)
            self.assertEqual((site / 'assets/fonts/atlas-intro-v1.woff2').read_bytes()[:4], b'wOF2')
            self.assertIn('Atlas Intro', (site / 'assets/fonts/OFL.txt').read_text(encoding='utf-8'))
            self.assertNotIn('data-open-submit', html)
            self.assertNotIn('data-my-submissions-open', html)
            self.assertFalse((site / 'assets/community/generated/my-submissions.js').exists())
            self.assertFalse((site / 'assets/community/generated/composer.js').exists())
            self.assertEqual({p.name for p in (site / 'assets/community/generated').iterdir()}, {'vue-runtime.js', *OFFLINE_MOUNTS})
            self.assertFalse((site / 'assets/community/generated/account.js').exists())
            self.assertFalse((site / 'assets/app/account-ui-dialog.js').exists())
            self.assertFalse((site / 'assets/app/account-client.js').exists())
            self.assertFalse((site / 'assets/app/favorites-sync.js').exists())
            self.assertFalse((site / 'assets/dist').exists())
            self.assertEqual((site / 'assets/app/account-ui.js').read_text(encoding='utf-8').strip(),
                             'export function setupAccountUi() {}')
            self.assertFalse((site / 'assets/community/submit.js').exists())
            self.assertFalse((site / 'assets/community/my-submissions.js').exists())
            self.assertFalse((site / 'assets/community/submissions-host.js').exists())
            self.assertIn('id="chipRail"', html)
            self.assertIn('id="resultInfo"', html)
            self.assertIn('id="favoritesViewBackupBtn"', html)
            self.assertNotIn('两处收藏', html)
            local_css = (site / "assets/local-edition.css").read_text(encoding="utf-8")
            self.assertNotIn('.favorites-backup-stats > :nth-child(2)', local_css)
            self.assertIn(f'data-local-title="{builder.PRODUCT_NAME} v{builder.VERSION}"', html)
            self.assertNotIn('rel="manifest"', html)
            self.assertNotIn('<aside class="favorites-migration-banner"', html)
            self.assertNotIn('favorites-move-section', html)
            self.assertNotIn('favorites-pickup-section', html)
            self.assertNotIn('favoritesPickupCreateBtn', html)
            self.assertIn('.favorites-pickup-section', local_css)
            for url in re.findall(r'<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"', html):
                parts = urlsplit(url)
                self.assertFalse(parts.scheme or parts.netloc, url)
                # 以 / 开头的是站点根路径；直接拼会被 pathlib 当成盘符根目录
                self.assertTrue((site / parts.path.lstrip("/")).is_file(), url)
            self.assertEqual(
                {p.name for p in (site / "data").iterdir()},
                {"about.json", "announcements.json", "codexes.json", "demo.json",
                 "media.json", "strings_index.json"},
            )
            index = json.loads((site / "data/codexes.json").read_text(encoding="utf-8"))
            self.assertEqual([book["id"] for book in index], ["demo"])
            media = json.loads((site / "data/media.json").read_text(encoding="utf-8"))
            self.assertEqual(media["baseUrl"], "")
            self.assertTrue(media["localFallback"])
            for directory in (site / "images", product / "originals"):
                self.assertEqual({p.name for p in directory.iterdir()}, {"demo"})
            for path in (site / "assets").rglob("*"):
                if path == site / "assets/community":
                    self.assertEqual({p.name for p in path.iterdir()}, {"compose-entry.js", "generated"})
                    self.assertEqual((path / "compose-entry.js").read_text(encoding="utf-8"),
                                     "export function initCommunityComposer() {}\n")
                    continue
                if path.parent == site / "assets/app" and path.name in builder.LOCAL_COMMUNITY_MODULES:
                    self.assertEqual(path.read_text(encoding="utf-8"), builder.LOCAL_COMMUNITY_MODULES[path.name])
                    continue
                self.assertFalse(path.name.startswith(("admin", "community")), str(path))
            # 静态 import / re-export 必须全部指向包内真实文件；CSS 隐藏不能修复模块图断链。
            imports = re.compile(
                r'''^\s*(?:import|export)\s+(?:[\w$*{},\s]+?\s+from\s*)?["']([^"']+)["']''',
                re.MULTILINE,
            )
            for path in (site / "assets").rglob("*.js"):
                for target in imports.findall(path.read_text(encoding="utf-8")):
                    parts = urlsplit(target)
                    self.assertFalse(parts.scheme or parts.netloc, f"{path}: {target}")
                    self.assertTrue(target.startswith("."), f"{path}: {target}")
                    resolved = (path.parent / parts.path).resolve()
                    self.assertTrue(resolved.is_relative_to(site.resolve()), f"{path}: {target}")
                    self.assertTrue(resolved.is_file(), f"{path}: {target}")
            # 实际链接入口与离线适配器，既查文件存在也查具名导出；不执行应用代码。
            check_offline = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule } from 'node:vm';
const modules = new Map();
const mounts = JSON.parse(process.argv.pop());
function load(url) {
  const identifier = url.href;
  if (!modules.has(identifier)) modules.set(identifier, new SourceTextModule(readFileSync(url, 'utf8'), { identifier }));
  return modules.get(identifier);
}
const main = load(new URL('../app.js', process.argv[1]));
await main.link((specifier, parent) => load(new URL(specifier, parent.identifier)));
assert.equal(main.status, 'linked');
const relayFeatures = load(new URL('tag-relay-panels.js', process.argv[1]));
await relayFeatures.link((specifier, parent) => load(new URL(specifier, parent.identifier)));
for (const fn of ['historyModel', 'clearHistory', 'sourceMeaning', 'setupRelayBackup']) assert.ok(fn in relayFeatures.namespace);
for (const [file, mount] of Object.entries(mounts)) {
  const panel = load(new URL('../community/generated/' + file, process.argv[1]));
  await panel.link((specifier, parent) => load(new URL(specifier, parent.identifier)));
  assert.equal(panel.status, 'linked');
  assert.ok(mount in panel.namespace);
}
globalThis.fetch = () => { assert.fail('offline adapters must not request online content'); };
const local = new Map(await Promise.all(process.argv.slice(1).map(async url => [url.split('/').at(-1), await import(url)])));
const codex = local.get('community-codex.js');
const actions = local.get('community-actions.js');
const refresh = local.get('community-refresh.js');
const hub = local.get('community-hub.js');
const integration = local.get('community-integration.js');
integration.setupCommunityIntegration();
integration.syncCommunityActions();
assert.equal(hub.communitySelection(), null);
hub.renderCommunityHub([]);
assert.equal(codex.COMMUNITY_CODEX_ID, 'community');
assert.equal(codex.COMMUNITY_META.id, 'community');
assert.ok(codex.COMMUNITY_REFRESH_MS > 0);
const demo = { id: 'demo' };
assert.deepEqual(codex.withCommunityCodex([demo, { id: 'community' }]), [demo]);
assert.deepEqual(codex.withCommunityCodex(null), []);
assert.equal(codex.communitySource.peek(), null);
assert.equal(local.get('community-zh.js').communityField(), null);
assert.equal(local.get('community-zh.js').communityPromptText(), '');
await assert.rejects(codex.communitySource.load());
actions.initCommunityActions();
assert.equal(actions.createCommunityLikeButton({ communityId: 'example' }), null);
assert.equal(refresh.replaceCommunityEntries(demo, { entries: [] }), demo);
"""
            checked = subprocess.run(
                ["node", "--experimental-vm-modules", "--input-type=module", "-e", check_offline,
                 *((site / "assets/app" / name).as_uri() for name in builder.LOCAL_COMMUNITY_MODULES),
                 json.dumps(OFFLINE_MOUNTS)],
                capture_output=True, text=True, encoding="utf-8",
            )
            self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)
            for path in site.rglob("*"):
                if path.suffix in {".html", ".js", ".css", ".json"}:
                    self.assertNotRegex(
                        path.read_text(encoding="utf-8"),
                        r"assets\.quicktagcloud\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|r2\.cloudflarestorage\.com|\.r2\.dev",
                        str(path),
                    )
            bat = (product / "启动法典图鉴.bat").read_bytes().decode("gbk")
            self.assertIn('cd /d "%~dp0"', bat)
            self.assertIn('法典图鉴本地版.exe', bat)
            self.assertTrue((product / "LICENSE.txt").is_file())
            self.assertIn("18769", (product / "使用说明.txt").read_text(encoding="utf-8-sig"))
            archive_path = root / "release.zip"
            builder.create_zip(product, archive_path)
            with zipfile.ZipFile(archive_path) as archive:
                self.assertIsNone(archive.testzip())
                for info in archive.infolist():
                    path = Path(info.filename)
                    self.assertFalse(path.is_absolute())
                    self.assertNotIn("..", path.parts)
                    self.assertEqual(path.parts[0], builder.PRODUCT_NAME)
                    self.assertEqual(archive.read(info), (root / path).read_bytes())

    def test_failed_executable_or_archive_build_preserves_previous_edition(self):
        for failing in ("build_executable", "create_zip"):
            with self.subTest(failing=failing), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                product = root / builder.PRODUCT_NAME
                product.mkdir()
                previous = product / "previous.txt"
                previous.write_bytes(b"kept")
                archive = root / (builder.PRODUCT_NAME + "-20261227.zip")
                archive.write_bytes(b"previous archive")
                with patch.object(builder, "OUTPUT_ROOT", root), patch.object(builder, "build_executable") as exe, \
                        patch.object(builder, "create_zip") as zip_build:
                    (exe if failing == "build_executable" else zip_build).side_effect = RuntimeError("injected")
                    with self.assertRaisesRegex(RuntimeError, "injected"):
                        builder.main(["--date", "20261227"])
                self.assertEqual(previous.read_bytes(), b"kept")
                self.assertEqual(archive.read_bytes(), b"previous archive")
                self.assertEqual(set(root.iterdir()), {product, archive})

    def test_archive_replace_error_rolls_back_directory_then_build_can_retry(self):
        with tempfile.TemporaryDirectory(prefix="local-release-test-") as temp:
            root = Path(temp)
            product = root / builder.PRODUCT_NAME
            product.mkdir()
            old = product / "prior.txt"
            old.write_bytes(b"prior")
            archive = root / (builder.PRODUCT_NAME + "-20261227.zip")
            archive.write_bytes(b"old zip")
            def fake_exe(staged, build_root):
                (staged / "fixture.exe").write_bytes(b"new")
            with patch.object(builder, "OUTPUT_ROOT", root), patch.object(builder, "build_executable", fake_exe):
                with patch.object(builder.os, "replace", side_effect=PermissionError("archive locked")) as replace:
                    with self.assertRaisesRegex(PermissionError, "archive locked"):
                        builder.main(["--date", "20261227"])
                    self.assertEqual(replace.call_args.args[1], archive)
                self.assertEqual(archive.read_bytes(), b"old zip")
                self.assertEqual(old.read_bytes(), b"prior")
                builder.main(["--date", "20261227"])
            self.assertEqual(set(root.iterdir()), {product, archive})
            with zipfile.ZipFile(archive) as zipped:
                self.assertEqual(zipped.read(builder.PRODUCT_NAME + "/fixture.exe"), b"new")
            self.assertEqual((product / "fixture.exe").read_bytes(), b"new")


if __name__ == "__main__":
    unittest.main()
