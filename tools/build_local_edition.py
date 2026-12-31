# -*- coding: utf-8 -*-
"""构建不含官方数据的「法典图鉴本地版」Windows 发行包。

输出：
  output/local-edition/法典图鉴本地版/
  output/local-edition/法典图鉴本地版-YYYYMMDD.zip

需要：Pillow（项目运行依赖）与 PyInstaller（仅构建机需要）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from html.parser import HTMLParser
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

if __package__:
    from .site_shell import source_index
else:
    from site_shell import source_index

if __package__:
    from .local_edition_version import VERSION
else:
    from local_edition_version import VERSION


ROOT = Path(__file__).resolve().parent.parent
OUTPUT_ROOT = ROOT / "output" / "local-edition"
PRODUCT_NAME = "法典图鉴本地版"


LOCAL_CSS = """
/* 独立本地版：隐藏需要线上后端或公开站点上下文的入口。 */
body.local-edition #globalReportBtn,
body.local-edition #groupMenuBtn,
body.local-edition #groupPanel,
body.local-edition #announcementsBtn,
body.local-edition #announcementsFeedbackLink,
body.local-edition #announcementsPanel,
body.local-edition #feedbackPanel,
body.local-edition #onboardingBtn,
body.local-edition #onboarding,
body.local-edition #reportLightbox,
body.local-edition #shareLightbox,
body.local-edition .report-card-btn,
body.local-edition [data-favorites-migration-banner],
body.local-edition .favorites-migration-section,
body.local-edition .favorites-move-section,
body.local-edition .favorites-pickup-section { display: none !important; }
body.local-edition .favorites-backup-stats { grid-template-columns: minmax(0, 1fr); }
""".lstrip()


LOCAL_ABOUT = {
    "intro": f"法典图鉴本地版 v{VERSION}。法典、词条、原图和缩略图都只保存在当前文件夹中。",
    "links": [],
    "credits": ["本地版只提供软件与演示数据，请使用你自己的词条和图片。"],
    "tips": [
        "当前内置一本可自由修改或删除的示例法典。",
        "编辑模式首次默认开启，可用顶栏铅笔按钮切换展示模式；编辑时点击卡片即可修改词条或上传图片。",
        "点击顶部法典名称，在菜单底部进入法典管理，可创建自己的法典。",
        "每次保存前都会自动备份到 output/edit-backups。",
        "关闭“法典图鉴本地版”窗口即可停止本地服务。",
    ],
}


LOCAL_ANNOUNCEMENTS = []


LOCAL_HTML_REPLACEMENTS = {
    "备份包含收藏、收藏夹、归类和备注。生成取件码、导出 JSON 文件或复制迁移文本，可在另一台设备恢复。":
        "备份包含本地法典收藏、收藏夹、归类和备注。导出 JSON 文件或复制迁移文本，可在另一台设备恢复。",
}


LOCAL_HTML_BLOCKS_TO_REMOVE = (
    ('<aside class="favorites-migration-banner"', "</aside>"),
    ('<section class="favorites-backup-section favorites-migration-section"', "</section>"),
    ('<section class="favorites-backup-section favorites-move-section"', "</section>"),
    ('<link rel="manifest"', ">"),
    ('<link rel="stylesheet" href="assets/community-actions.css"', ">"),
)


LOCAL_ASSET_IGNORE = shutil.ignore_patterns(
    "admin*",  # 旧审核页 admin/、admin.js、admin.css 与新后台 admin2/
    "community*",
    "account-ui*.js",
    "account-client.js",
    "bound-*",  # 2026 合订本跟着账号走
    "favorites-sync.js",
    "dist", "dist.json",  # 线上用的合并脚本，本地版读原始模块
)


# 组合根保持同一套 import；发行包只提供离线接口，不携带投稿、喜欢或在线内容源。
LOCAL_COMMUNITY_MODULES = {
    "community-codex.js": """export const COMMUNITY_CODEX_ID = 'community';
export const isLocalModel = () => false;
export const COMMUNITY_META = Object.freeze({ id: COMMUNITY_CODEX_ID });
export const COMMUNITY_REFRESH_MS = 30_000;
export const COMMUNITY_META_POLL_MS = 60_000;
export const COMMUNITY_VISIBLE_COOLDOWN_MS = 30_000;
export const communityAuthorKey = () => '';
export const communityRelations = () => ({ sources: [], returns: [], peers: [] });
export function communityImagePrompts(defaults = {}, image) {
  return {
    tags: image?.rawTag ?? defaults.tags,
    negative: image?.negative ?? defaults.negative,
    characterPrompts: image?.characterPrompts ?? defaults.characterPrompts,
  };
}
export function withCommunityCodex(codexes) {
  return (Array.isArray(codexes) ? codexes : []).filter(book => book.id !== COMMUNITY_CODEX_ID);
}
export const communitySource = Object.freeze({
  peek: () => null,
  async load() { throw new Error('本地版不提供在线共创内容'); },
});
""",
    "community-actions.js": """export function initCommunityActions() {}
export function createCommunityLikeButton() { return null; }
export async function ensureDialogs() { throw new Error('本地版不提供投稿'); }
""",
    "community-tag-zh.js": """export const isCommunityZhFresh = () => true;
export const loadCommunityZh = async () => null;
""",
    "community-refresh.js": """export function replaceCommunityEntries(view) { return view; }
""",
    "community-hub.js": """export function initCommunityHub() {}
export function prepareCommunityHub() {}
export async function prepareCommunityArtists() {}
export function captureCommunityRouteState() { return {}; }
export function applyCommunityRouteState() {}
export function communitySelection() { return null; }
export function renderCommunityHub() {}
export function filterCommunityEntries(entries) { return entries; }
""",
    "community-integration.js": """export function setupCommunityIntegration() {}
export function syncCommunityActions() {}
""",
    "community-links.js": """export function communityLinksHeight() { return 0; }
export function paintCommunityLinks() {}
""",
}

def _remove_online_elements(html: str) -> str:
    """只移除显式标注的线上节点，保留其它页面源码和缩进。"""
    class OnlineElements(HTMLParser):
        def __init__(self):
            super().__init__()
            self.ranges = []
            self.start = None
            self.tag = ""
            self.depth = 0
            self.lines = [0]
            for line in html.splitlines(keepends=True):
                self.lines.append(self.lines[-1] + len(line))

        def source_offset(self):
            line, column = self.getpos()
            return self.lines[line - 1] + column

        def handle_starttag(self, tag, attrs):
            if self.start is not None:
                if tag == self.tag:
                    self.depth += 1
                return
            if "data-community-online" not in dict(attrs):
                return
            start = self.source_offset()
            if tag in {"link", "img", "input", "meta", "br", "hr", "source"}:
                self.ranges.append((start, start + len(self.get_starttag_text())))
                return
            self.start, self.tag, self.depth = start, tag, 1

        def handle_endtag(self, tag):
            if self.start is None or tag != self.tag:
                return
            self.depth -= 1
            if self.depth == 0:
                self.ranges.append((self.start, html.index(">", self.source_offset()) + 1))
                self.start = None

    reader = OnlineElements()
    reader.feed(html)
    reader.close()
    if reader.start is not None:
        raise ValueError("线上共创节点缺少结束标签")
    for start, end in reversed(reader.ranges):
        html = html[:start] + html[end:]
    return html


def _reject_link(path: Path):
    # Python 3.10 尚无 is_junction。先看目录项本身，不能先 resolve 到另一份真实目录。
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise RuntimeError(f"发行包不能使用链接：{path.name}")


def _check_path(path: Path):
    for parent in reversed(path.parents):
        _reject_link(parent)
    _reject_link(path)


def _tree_files(root: Path):
    def fail(error):
        raise error
    _check_path(root)
    for parent, dirs, files in os.walk(root, followlinks=False, onerror=fail):
        dirs.sort()
        for name in dirs:
            _reject_link(Path(parent) / name)
        for name in sorted(files):
            path = Path(parent) / name
            _reject_link(path)
            yield path


def _safe_remove_tree(path: Path):
    _reject_link(path)
    _check_path(OUTPUT_ROOT)
    allowed = OUTPUT_ROOT.resolve()
    if path.parent != OUTPUT_ROOT or path.resolve().parent != allowed or not path.name.startswith(("build-", "previous-build-")):
        raise RuntimeError(f"拒绝删除构建目录之外的路径：{path}")
    if path.exists():
        shutil.rmtree(path)


def _write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _remove_html_block(text: str, start_marker: str, end_marker: str):
    """Remove a known block or bounded region; fail loudly on template drift."""
    start = text.find(start_marker)
    if start < 0:
        raise RuntimeError(f"本地版待移除 HTML 块不存在：{start_marker}")
    end = text.find(end_marker, start)
    if end < 0:
        raise RuntimeError(f"本地版 HTML 块缺少结束标记：{start_marker}")
    return text[:start] + text[end + len(end_marker):]


def _font(size, bold=False):
    fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    candidates = [fonts / ("arialbd.ttf" if bold else "arial.ttf"), fonts / "segoeui.ttf"]
    for candidate in candidates:
        try:
            return ImageFont.truetype(str(candidate), size=size)
        except OSError:
            continue
    return ImageFont.load_default()


def _make_demo_image(path: Path, palette, number, title):
    width, height = 900, 1200
    image = Image.new("RGB", (width, height), palette[0])
    draw = ImageDraw.Draw(image)
    for y in range(height):
        ratio = y / max(1, height - 1)
        color = tuple(
            round(start * (1 - ratio) + end * ratio)
            for start, end in zip(palette[0], palette[1])
        )
        draw.line((0, y, width, y), fill=color)
    draw.rounded_rectangle(
        (90, 100, 810, 1100), radius=48, outline=(255, 255, 255), width=5
    )
    draw.ellipse(
        (190, 260, 710, 780), fill=palette[2], outline=(255, 255, 255), width=4
    )
    draw.rounded_rectangle((250, 420, 650, 950), radius=180, fill=palette[3])
    draw.text(
        (130, 145),
        f"DEMO {number:02d}",
        font=_font(56, bold=True),
        fill=(255, 255, 255),
    )
    draw.text(
        (130, 1010),
        title,
        font=_font(40, bold=True),
        fill=(255, 255, 255),
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, "JPEG", quality=91, optimize=True)
    return image


def _asset_rev(*payloads):
    digest = hashlib.sha256()
    for payload in payloads:
        digest.update(hashlib.sha256(payload).hexdigest().encode("ascii"))
    return digest.hexdigest()[:16]


def create_demo_data(product: Path):
    data_dir = product / "site" / "data"
    thumb_dir = product / "site" / "images" / "demo"
    original_dir = product / "originals" / "demo"
    entries = []
    specs = [
        (
            "demo-0001",
            "暖色人物示例",
            "1girl, solo, warm lighting, soft shadow",
            ["示例分类", "带图词条"],
            ((228, 118, 91), (84, 34, 70), (250, 190, 112), (95, 52, 92)),
            "WARM LIGHT",
        ),
        (
            "demo-0002",
            "冷色场景示例",
            "scenery, night, blue hour, cinematic lighting",
            ["示例分类", "带图词条"],
            ((53, 118, 176), (23, 37, 84), (103, 209, 218), (44, 67, 130)),
            "BLUE HOUR",
        ),
    ]
    for seq, (eid, title, tags, path, palette, art_title) in enumerate(specs, 1):
        original_path = original_dir / f"{eid}.jpg"
        source = _make_demo_image(original_path, palette, seq, art_title)
        thumb = source.copy()
        thumb.thumbnail((1100, 1100), Image.Resampling.LANCZOS)
        thumb_path = thumb_dir / f"{eid}.jpg"
        thumb_path.parent.mkdir(parents=True, exist_ok=True)
        thumb.save(thumb_path, "JPEG", quality=86, optimize=True)
        original_bytes = original_path.read_bytes()
        thumb_bytes = thumb_path.read_bytes()
        entry = {
            "id": eid,
            "seq": seq,
            "path": path,
            "title": title,
            "tags": tags,
            "note": "点击这张卡片即可修改标题、Tag、分类或图片。",
            "rating": "safe",
            "isNew": seq == 1,
            "image": f"{eid}.jpg",
            "original": f"{eid}.jpg",
            "imageWidth": thumb.width,
            "imageHeight": thumb.height,
            "assetRev": _asset_rev(thumb_bytes, original_bytes),
        }
        if seq == 2:
            entry["negative"] = "low quality, blurry"
        entries.append(entry)
    entries.append({
        "id": "demo-0003",
        "seq": 3,
        "path": ["示例分类", "无图词条"],
        "title": "等待补图的示例",
        "tags": "your prompt tags here",
        "note": "这是无图词条示例。编辑模式下仍可点开，并为它补上一张图片。",
        "rating": "safe",
    })

    tree = [{
        "name": "示例分类",
        "count": 3,
        "children": [
            {"name": "带图词条", "count": 2, "children": []},
            {"name": "无图词条", "count": 1, "children": []},
        ],
    }]
    meta = {
        "id": "demo",
        "type": "codex",
        "title": "欢迎使用 · 示例法典",
        "selectorTitle": "示例法典",
        "version": "1.0",
        "author": "本地版演示",
        "entryCount": 3,
        "imagedCount": 2,
        "source": "可自由修改或删除的本地演示数据",
    }
    book = dict(meta)
    book.update({"editorMaxSeq": 3, "tree": tree, "entries": entries})
    _write_json(data_dir / "codexes.json", [meta])
    _write_json(data_dir / "demo.json", book)
    _write_json(data_dir / "media.json", {
        "baseUrl": "",
        "imagePrefix": "images",
        "originalPrefix": "originals",
        "localFallback": True,
    })
    _write_json(data_dir / "about.json", LOCAL_ABOUT)
    _write_json(data_dir / "announcements.json", LOCAL_ANNOUNCEMENTS)
    _write_json(data_dir / "strings_index.json", {"collections": [], "imagedCount": 0})


def panel_source_hash(root: Path) -> str:
    """与 admin-ui/build.mjs 的 sourceHash 使用相同路径、UTF-16 排序及 CRLF 归一规则。"""
    ui = root / "admin-ui"
    source = root / "submissions-ui/src"
    inputs = ["build.mjs", "package.json", "package-lock.json", "panels.json", "panels.mjs"]
    try:
        _check_path(ui)
        for name in inputs:
            _reject_link(ui / name)
        files = []
        for path in _tree_files(source):
            files.append("../submissions-ui/src/" + path.relative_to(source).as_posix())
        inputs.extend(sorted(files, key=lambda name: name.encode("utf-16-be")))
        hashes = [[name, hashlib.sha256((ui / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest()]
                  for name in inputs]
    except OSError as error:
        raise RuntimeError("无法核对主站面板源码和构建脚本") from error
    return hashlib.sha256(json.dumps(hashes, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def local_panel_files(root: Path = ROOT) -> list[Path]:
    """本地版只拷登记为离线可用的面板和运行时。核对登记表与已编译文件，不要求安装 Node。"""
    ui = root / "admin-ui"
    generated = root / "site/assets/community/generated"
    _check_path(generated)
    _check_path(ui)
    for name in ("panels.json", "panels.generated.json"):
        _reject_link(ui / name)
    registry = (ui / "panels.json").read_text(encoding="utf-8")
    data = json.loads(registry)
    built = json.loads((ui / "panels.generated.json").read_text(encoding="utf-8"))
    if (not isinstance(data, dict) or data.get("runtime") != "vue-runtime.js"
            or not isinstance(data.get("panels"), list) or not data["panels"]
            or not isinstance(built, dict) or not isinstance(built.get("files"), dict)
            or built.get("registry") != hashlib.sha256(registry.encode("utf-8")).hexdigest()):
        raise RuntimeError("主站面板登记表无效或已改变，请先运行 node admin-ui/build.mjs --submissions")
    names = {data["runtime"]}
    selected = [data["runtime"]]
    for panel in data["panels"]:
        name = panel.get("file") if isinstance(panel, dict) else None
        if (not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9-]*\.js", name)
                or name in names or not isinstance(panel.get("offline"), bool)):
            raise RuntimeError("主站面板文件名或离线标志无效：" + str(name))
        names.add(name)
        if panel["offline"]:
            selected.append(name)
    if names != set(built["files"]):
        raise RuntimeError("面板登记表与编译清单不一致")
    paths = []
    for name in selected:
        path = generated / name
        _reject_link(path)
        if (not path.is_file() or path.resolve().parent != generated.resolve()
                or hashlib.sha256(path.read_text(encoding="utf-8").encode("utf-8")).hexdigest() != built["files"][name]):
            raise RuntimeError("离线面板缺失或被改动，请先核对编译结果：" + name)
        paths.append(path)
    if built.get("source") != panel_source_hash(root):
        raise RuntimeError("主站面板源码与编译结果不一致，请先运行 node admin-ui/build.mjs --submissions")
    return paths


def create_local_site(product: Path, panel_files=None):
    if panel_files is None:
        panel_files = local_panel_files()
    site = product / "site"
    def checked_assets(directory, names):
        ignored = LOCAL_ASSET_IGNORE(directory, names)
        for name in names:
            if name not in ignored:
                _reject_link(Path(directory) / name)
        return ignored
    _check_path(ROOT / "site/assets")
    for name in ("index.html", "favicon.ico"):
        _reject_link(ROOT / "site" / name)
    shutil.copytree(
        ROOT / "site" / "assets",
        site / "assets",
        ignore=checked_assets,
    )
    for name, content in LOCAL_COMMUNITY_MODULES.items():
        (site / "assets/app" / name).write_text(content, encoding="utf-8")
    # 收藏视图沿用 account-slots.js 提供的离线提示，账号入口与投稿器只留初始化签名。
    (site / "assets/app/account-ui.js").write_text("export function setupAccountUi() {}\n", encoding="utf-8")
    composer = site / "assets/community/compose-entry.js"
    composer.parent.mkdir(exist_ok=True)
    composer.write_text("export function initCommunityComposer() {}\n", encoding="utf-8")
    # 本地收藏、备份、屏蔽管理和中转站与在线版共用面板，账号、投稿和同步入口仍然排除。
    generated = Path("assets/community/generated")
    (site / generated).mkdir()
    for path in panel_files:
        shutil.copy2(path, site / generated / path.name)
    # index.html 用 /favicon.ico 给不认 SVG 图标的浏览器兜底。
    shutil.copy2(ROOT / "site" / "favicon.ico", site / "favicon.ico")
    html = source_index((ROOT / "site" / "index.html").read_text(encoding="utf-8"))
    html = html.replace(
        "<title>法典图鉴 · NovelAI 提示词</title>",
        f"<title>法典图鉴本地版 v{VERSION}</title>",
    )
    html = html.replace(
        "<body>",
        f'<body class="local-edition" data-local-title="{PRODUCT_NAME} v{VERSION}">',
        1,
    )
    html = html.replace(
        '<link rel="stylesheet" href="assets/styles.css">',
        '<link rel="stylesheet" href="assets/styles.css">\n'
        '<link rel="stylesheet" href="assets/local-edition.css">',
        1,
    )
    for source, target in LOCAL_HTML_REPLACEMENTS.items():
        if source not in html:
            raise RuntimeError(f"本地版文案替换目标不存在：{source}")
        html = html.replace(source, target)
    for start_marker, end_marker in LOCAL_HTML_BLOCKS_TO_REMOVE:
        html = _remove_html_block(html, start_marker, end_marker)
    filtered = []
    html = _remove_online_elements(html)
    for line in html.splitlines():
        if '<link ' in line and ('assets/community/' in line or 'assets/community-hub.css' in line):
            continue
        if any(host in line for host in (
            "assets.quicktagcloud.com",
            "fonts.googleapis.com",
            "fonts.gstatic.com",
        )):
            continue
        filtered.append(line)
    site.mkdir(parents=True, exist_ok=True)
    (site / "index.html").write_text("\n".join(filtered) + "\n", encoding="utf-8")
    (site / "assets" / "local-edition.css").write_text(LOCAL_CSS, encoding="utf-8")
    create_demo_data(product)


def create_icon(path: Path):
    image = Image.new("RGBA", (256, 256), (20, 137, 128, 255))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle(
        (18, 18, 238, 238),
        radius=52,
        fill=(20, 137, 128, 255),
        outline=(235, 250, 247, 255),
        width=10,
    )
    draw.rounded_rectangle((60, 52, 196, 204), radius=18, fill=(245, 249, 247, 255))
    draw.line((128, 54, 128, 202), fill=(20, 137, 128, 255), width=7)
    draw.line((82, 92, 112, 92), fill=(20, 137, 128, 255), width=7)
    draw.line((144, 92, 174, 92), fill=(20, 137, 128, 255), width=7)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(
        path,
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (32, 32), (16, 16)],
    )


def build_executable(product: Path, build_root: Path):
    icon = build_root / "local-edition.ico"
    create_icon(icon)
    version_file = build_root / "version.txt"
    version_tuple = tuple(int(part) for part in VERSION.split(".")) + (0,)
    version_file.write_text(
        "VSVersionInfo(ffi=FixedFileInfo("
        f"filevers={version_tuple!r}, prodvers={version_tuple!r}, "
        "mask=0x3f, flags=0, OS=0x40004, fileType=0x1, subtype=0, date=(0, 0)), "
        "kids=[StringFileInfo([StringTable('080404B0', ["
        f"StringStruct('FileDescription', '{PRODUCT_NAME}'), "
        f"StringStruct('FileVersion', '{VERSION}'), "
        f"StringStruct('ProductName', '{PRODUCT_NAME}'), "
        f"StringStruct('ProductVersion', '{VERSION}'), "
        f"StringStruct('OriginalFilename', '{PRODUCT_NAME}.exe')"
        "])]), VarFileInfo([VarStruct('Translation', [2052, 1200])])])",
        encoding="utf-8",
    )
    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--console",
        "--name",
        PRODUCT_NAME,
        "--icon",
        str(icon),
        "--version-file",
        str(version_file),
        "--distpath",
        str(product),
        "--workpath",
        str(build_root / "work"),
        "--specpath",
        str(build_root / "spec"),
        str(ROOT / "tools" / "local_launcher.py"),
    ]
    subprocess.run(command, cwd=ROOT, check=True)


def write_readme(product: Path):
    text = f"""法典图鉴本地版 v{VERSION}
================

使用方法
--------
1. 双击“法典图鉴本地版.exe”（也可双击备用的“启动法典图鉴.bat”）。
2. 浏览器会自动打开，编辑模式首次默认开启；可用顶栏铅笔按钮切换编辑与展示模式。
3. 内置“示例法典”可以自由修改或删除；点击顶部法典名称，在菜单底部进入“法典管理”即可新建自己的法典。
4. 关闭启动器窗口即可停止本地服务。

文件保存位置
------------
- 法典数据：site\\data\\
- 缩略图：site\\images\\
- 原图：originals\\
- 自动备份：output\\edit-backups\\

本地版不需要安装 Python，不需要 Git、R2 或 Cloudflare，也不会自动上传任何内容。
请完整保留整个文件夹，不要只移动 EXE。

从旧版升级
----------
先在旧版导出收藏 JSON，关闭旧版窗口并备份整个旧版目录，将新版解压到新的目录。
把旧版 site\\data、site\\images、originals 和 output\\edit-backups 复制到新版对应位置。
保留新版 EXE 和 site\\assets，不要用旧版程序文件覆盖它们。
v1.0.0 的本机端口为 8769，新版为 18769；收藏和设置不会随目录复制自动迁移。
启动新版后导入收藏 JSON，并重新选择设置。
"""
    (product / "使用说明.txt").write_text(text, encoding="utf-8-sig")
    bat = """@echo off
REM Encoding: GBK/936
chcp 936 >nul
cd /d "%~dp0"
start "" "%~dp0法典图鉴本地版.exe"
"""
    (product / "启动法典图鉴.bat").write_bytes(bat.encode("gbk"))
    license_path = ROOT / "LICENSE"
    if license_path.is_file():
        shutil.copy2(license_path, product / "LICENSE.txt")


def create_zip(product: Path, target: Path):
    _check_path(product)
    _check_path(target)
    with zipfile.ZipFile(
        target,
        "x",
        compression=zipfile.ZIP_DEFLATED,
        compresslevel=9,
    ) as archive:
        for path in _tree_files(product):
            archive.write(path, Path(PRODUCT_NAME) / path.relative_to(product))


def main(argv=None):
    parser = argparse.ArgumentParser(description="构建法典图鉴独立本地版")
    parser.add_argument("--date", default=time.strftime("%Y%m%d"), help="发行包日期标识")
    args = parser.parse_args(argv)
    if not args.date or re.search(r'[\x00-\x1f/\\:*?"<>|]', args.date):
        parser.error("发行包日期标识不能包含路径或文件名保留字符")

    panel_files = local_panel_files()  # 替换上次发行包前先核对来源。
    _check_path(OUTPUT_ROOT)
    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    product = OUTPUT_ROOT / PRODUCT_NAME
    zip_path = OUTPUT_ROOT / f"{PRODUCT_NAME}-{args.date}.zip"
    for target in (product, zip_path):
        _check_path(target)
    build_root = Path(tempfile.mkdtemp(prefix="build-", dir=OUTPUT_ROOT))
    staged = build_root / PRODUCT_NAME
    archive = build_root / zip_path.name
    # 旧包暂存在独立位置。即使异常恢复也失败，清理本轮构建目录不会删掉旧包。
    previous = OUTPUT_ROOT / ("previous-" + build_root.name)
    try:
        staged.mkdir()
        create_local_site(staged, panel_files)
        write_readme(staged)
        build_executable(staged, build_root)
        create_zip(staged, archive)
        with zipfile.ZipFile(archive) as package:
            if package.testzip() is not None:
                raise RuntimeError("发行包压缩校验失败")
        fresh = local_panel_files()
        copied = staged / "site/assets/community/generated"
        if fresh != panel_files or any((copied / path.name).read_bytes() != path.read_bytes() for path in fresh):
            raise RuntimeError("打包期间面板发生变化，请重新打包")
        for target in (product, zip_path, staged, previous, archive):
            _check_path(target)
        if product.exists():
            if not product.is_dir() or previous.exists():
                raise RuntimeError("无法暂存旧版目录，未替换发行包")
            product.rename(previous)
        try:
            staged.rename(product)
            try:
                os.replace(archive, zip_path)
            except BaseException:
                product.rename(staged)
                raise
        except BaseException:
            if previous.exists():
                previous.rename(product)
            raise
        if previous.exists():
            _safe_remove_tree(previous)
    finally:
        _safe_remove_tree(build_root)

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    print(f"Product: {product}")
    print(f"Archive: {zip_path}")
    print(f"SHA256: {digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
