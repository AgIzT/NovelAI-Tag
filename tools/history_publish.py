"""Publish explicitly selected static snapshots to an independent Direct Upload Pages project."""

from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
import hashlib
import json
import mimetypes
import re
import shutil
import subprocess

from history_snapshot import (
    MAX_PAGES_BYTES, MAX_PAGES_FILES, ROOT, SLUG, STORAGE, get_bytes, read_json, write_json,
)


DEFAULT_PROJECT = "novelai-tag-archive"
PROJECT = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?")
SUBDOMAIN = re.compile(r"[a-z0-9-]+\.pages\.dev")
MEDIA_HANDLER = Path(__file__).with_name("history_pages_media.js")
WRANGLER_VERSION = "4.169.1"
PACK_SIZE = 8 * 1024 * 1024
PACKED_EXTENSIONS = {".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".json", ".png", ".webp"}
SNAPSHOT_HEADERS = (
    "connect-src 'self'; form-action 'none'; object-src 'none'; "
    "base-uri 'self'; frame-ancestors 'self'"
)


def snapshot_info(slug, storage=STORAGE):
    if not isinstance(slug, str) or not SLUG.fullmatch(slug):
        raise ValueError("无效的快照编号。")
    snapshot = read_json(storage / "snapshots" / slug / "snapshot.json")
    if not snapshot or snapshot.get("id") != slug:
        raise ValueError(f"本机缺少快照 {slug}，无法保留已分享链接。")
    return snapshot


def snapshots_for(ids, storage):
    if not isinstance(ids, list) or len(ids) != len(set(ids)):
        raise ValueError("归档站的版本目录格式有误。")
    return [snapshot_info(slug, storage) for slug in ids]


def omit_originals(site):
    """Leave the complete local snapshot intact and serve thumbnails in large shared editions."""
    data = site / "data"
    index = read_json(data / "codexes.json")
    for row in index:
        row["hasOriginal"] = False
        row.pop("originalSections", None)
        path = data / (row["id"] + ".json")
        book = read_json(path)
        if not book:
            continue
        book["hasOriginal"] = False
        book.pop("originalSections", None)
        for entry in book.get("entries", []):
            entry.pop("original", None)
            for image in entry.get("images") or []:
                image.pop("original", None)
                image["_hasOriginal"] = False
        write_json(path, book)
    write_json(data / "codexes.json", index)


def pack_media(source_files, destination):
    destination.mkdir(parents=True)
    indexes = {}
    number, offset = 0, 0
    pack = None
    try:
        for path, key in source_files:
            mime = {".avif": "image/avif", ".webp": "image/webp"}.get(path.suffix.lower())
            mime = mime or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            record = {"type": mime, "size": path.stat().st_size, "parts": []}
            prefix = hashlib.sha256(key.encode()).hexdigest()[:2]
            indexes.setdefault(prefix, {})[key] = record
            with path.open("rb") as source:
                remaining = record["size"]
                while remaining:
                    if pack is None or offset == PACK_SIZE:
                        if pack:
                            pack.close()
                        number += 1
                        offset = 0
                        pack = (destination / f"{number}.bin").open("wb")
                    chunk = source.read(min(remaining, PACK_SIZE - offset))
                    if not chunk:
                        raise ValueError(f"打包时文件发生变化：{path.name}")
                    pack.write(chunk)
                    record["parts"].append([number, offset, len(chunk)])
                    offset += len(chunk)
                    remaining -= len(chunk)
    finally:
        if pack:
            pack.close()
    for prefix, index in indexes.items():
        write_json(destination / f"index-{prefix}.json", index)


def build_package(ids, output, storage=STORAGE, check_limits=True):
    snapshots = snapshots_for(ids, storage)
    public = output / "public"
    public.mkdir(parents=True, exist_ok=False)
    links = []
    sources = []
    total_files = 0
    pack_needed = False
    thumbnails_only = []
    for snapshot in snapshots:
        slug = snapshot["id"]
        source = storage / "snapshots" / slug / "site"
        paths = sorted(path for path in source.rglob("*") if path.is_file())
        original_prefix = read_json(source / "data" / "media.json", {}).get("originalPrefix") or "originals"
        omit = len(paths) > MAX_PAGES_FILES
        if omit:
            thumbnails_only.append(slug)
            paths = [p for p in paths if p.relative_to(source).parts[0] != original_prefix]
        total_files += len(paths)
        pack_needed |= any(path.stat().st_size > MAX_PAGES_BYTES for path in paths)
        sources.append((slug, source, paths, omit))
        title = escape(snapshot["title"])
        date = escape(snapshot["date"][:10])
        links.append(f'<li><a href="/versions/{slug}/">{date} · {title}</a></li>')
    pack_needed |= total_files + 4 > MAX_PAGES_FILES
    needed_bytes = sum(path.stat().st_size for _, _, paths, _ in sources for path in paths)
    if needed_bytes > shutil.disk_usage(output).free:
        raise ValueError(f"生成归档包需要约 {needed_bytes / 2**30:.1f} GiB 可用磁盘空间。")
    for slug, source, paths, omit in sources:
        version_root = public / "versions" / slug
        packed = []
        for path in paths:
            key = path.relative_to(source).as_posix()
            if pack_needed and (path.suffix.lower() in PACKED_EXTENSIONS
                                and (path.suffix.lower() != ".json" or path.stat().st_size > MAX_PAGES_BYTES)):
                packed.append((path, key))
            else:
                target = version_root / key
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, target)
        if omit:
            omit_originals(version_root)
        if packed:
            pack_media(packed, public / "_archive-packs" / slug)
    if pack_needed:
        # A worker directory keeps the static binary shards out of the Worker module bundle.
        worker = public / "_worker.js"
        worker.mkdir()
        shutil.copy2(MEDIA_HANDLER, worker / "index.js")
    (public / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        '<title>法典图鉴历史版本</title><style>'
        'body{font:16px/1.7 system-ui,sans-serif;max-width:47rem;margin:4rem auto;padding:0 1.5rem;'
        'color:#222721;background:#f8f8f2} li{padding:.55rem 0} a{color:#284e3b}</style>'
        '<main><h1>法典图鉴历史版本</h1><ul>' + "".join(links) + '</ul></main></html>',
        encoding="utf-8",
    )
    (public / "_headers").write_text(
        f"/*\n  X-Robots-Tag: noindex\n  Content-Security-Policy: {SNAPSHOT_HEADERS}\n"
        "/versions.json\n  Cache-Control: no-cache\n",
        encoding="utf-8",
    )
    (public / "_redirects").write_text(
        "/versions/:version/share/* /versions/:version/ 200\n", encoding="utf-8",
    )
    (public / "404.html").write_text(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>版本未找到</title>'
        '<p>版本未找到。<a href="/">返回历史版本</a></p></html>', encoding="utf-8",
    )
    write_json(public / "versions.json", {"schema": 1, "versions": ids})
    count = 0
    total = 0
    for path in public.rglob("*"):
        if path.is_file():
            size = path.stat().st_size
            count += 1
            total += size
            if check_limits and size > MAX_PAGES_BYTES:
                raise ValueError(f"单个文件超过 Pages 25 MiB 上限：{path.relative_to(public)}")
    if check_limits and count > MAX_PAGES_FILES:
        raise ValueError(f"归档包有 {count:,} 个文件，超过当前工具支持的 Pages 20,000 个文件。")
    configure_wrangler(output, DEFAULT_PROJECT)
    return {"files": count, "bytes": total, "versions": ids, "packed": pack_needed,
            "thumbnailsOnly": thumbnails_only}


def wrangler_command():
    node = shutil.which("node")
    cache = ROOT.parent / ".npm-cache"
    installed = [ROOT / "node_modules" / "wrangler"]
    installed.extend((cache / "_npx").glob("*/node_modules/wrangler"))
    for package in installed:
        metadata = read_json(package / "package.json", {})
        binary = package / "bin" / "wrangler.js"
        if node and metadata.get("version") == WRANGLER_VERSION and binary.is_file():
            return [node, str(binary)]
    npx = shutil.which("npx.cmd") or shutil.which("npx")
    if not npx:
        raise ValueError("在线发布需要 Node.js 和 npx。")
    return [npx, "--yes", "--cache", str(cache), f"wrangler@{WRANGLER_VERSION}"]


def run_wrangler(workdir, *arguments):
    command = wrangler_command() + [*arguments]
    result = subprocess.run(command, cwd=workdir, capture_output=True, encoding="utf-8", errors="replace", timeout=900)
    if result.returncode:
        message = re.sub(r"\x1b\[[0-9;]*m", "", result.stderr or result.stdout).strip()
        raise ValueError(f"Wrangler 返回失败：{message[-1500:]}")
    return result.stdout


def validate_project(project):
    if not isinstance(project, str) or project == "novelai-tag" or not PROJECT.fullmatch(project):
        raise ValueError("请输入独立归档项目名，格式例如 novelai-tag-archive。")


def project_subdomain(workdir, project, wrangler=run_wrangler):
    projects = json.loads(wrangler(workdir, "pages", "project", "list", "--json"))
    for item in projects:
        if item.get("Project Name") == project:
            if item.get("Git Provider") == "Yes":
                raise ValueError("归档站需要使用独立的 Direct Upload 项目。")
            for domain in item.get("Project Domains", "").split(", "):
                if SUBDOMAIN.fullmatch(domain):
                    return domain
            raise ValueError("已找到 Pages 项目，但无法确认其 pages.dev 域名。")
    return None


def public_catalog(domain, fetch=get_bytes):
    path = f"https://{domain}/versions.json"
    result = json.loads(fetch(path, 2**20))
    if not isinstance(result, dict) or result.get("schema") != 1:
        raise ValueError("这个 Pages 项目的公开目录格式无效。")
    ids = result.get("versions")
    if not isinstance(ids, list) or any(not isinstance(slug, str) or not SLUG.fullmatch(slug) for slug in ids):
        raise ValueError("这个 Pages 项目的公开版本列表格式无效。")
    return ids


def configure_wrangler(workdir, project):
    write_json(workdir / "wrangler.jsonc", {
        "name": project, "pages_build_output_dir": "./public", "compatibility_date": "2026-12-08",
    })


def verified_link(domain, slug, fetch):
    link = f"https://{domain}/versions/{slug}/"
    expected_base = f'<base href="/versions/{slug}/">'.encode()
    if expected_base not in fetch(link, 2**20):
        raise ValueError("已找到公开版本目录，首页响应仍未通过核验。")
    return link


def publish_snapshot(slug, project, storage=STORAGE, progress=lambda _: None, wrangler=run_wrangler, fetch=get_bytes):
    validate_project(project)
    snapshot_info(slug, storage)
    binding_file = storage / "archive-project.json"
    binding = read_json(binding_file)
    if binding and binding.get("project") != project:
        raise ValueError(f"本机已关联到 {binding['project']}，请先为另一归档站使用单独的数据目录。")
    with TemporaryDirectory(prefix="pages-", dir=storage) as scratch:
        workdir = Path(scratch)
        configure_wrangler(workdir, project)
        progress("正在核查独立归档 Pages 项目")
        domain = project_subdomain(workdir, project, wrangler)
        if binding and binding.get("domain") != domain:
            raise ValueError("已关联的归档 Pages 项目与当前 Wrangler 登录不符。")
        current = []
        if domain:
            try:
                # An existing project not yet associated locally must already be an archive.
                current = public_catalog(domain, fetch)
            except HTTPError as error:
                if error.code != 404 or not binding or binding["published"]:
                    raise
        if slug in current:
            return verified_link(domain, slug, fetch)
        pending = [*current, slug]
        progress("正在把此前分享的版本和新版本一起打包")
        package = workdir / "package"
        build_package(pending, package, storage)
        configure_wrangler(package, project)
        if not domain:
            wrangler(workdir, "pages", "project", "create", project, "--production-branch", "main")
            domain = project_subdomain(workdir, project, wrangler)
            if not domain:
                raise ValueError("归档项目已创建，但暂时无法确定其 pages.dev 域名。")
        prior_binding = binding or {"project": project, "domain": domain, "published": False}
        write_json(binding_file, prior_binding)
        progress("正在上传到归档站的正式部署")
        wrangler(package, "pages", "deploy", "public", "--project-name", project, "--branch", "main", "--no-bundle")
        write_json(binding_file, {**prior_binding, "published": True})
        progress("正在验证公开版本目录和分享链接")
        if public_catalog(domain, fetch) != pending:
            raise ValueError("Pages 已接收上传，公开目录还没有读到本次版本。可以稍后重试核对。")
        return verified_link(domain, slug, fetch)
