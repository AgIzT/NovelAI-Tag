"""Build a static copy of an Atlas revision from Git and an optional pinned R2 release."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import date, datetime, timezone
from functools import partial
from io import BytesIO
from pathlib import Path, PurePosixPath, PureWindowsPath
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import Request, urlopen
import hashlib
import json
import re
import shutil
import stat
import subprocess
import zipfile

import r2_data_protocol as protocol
from site_shell import source_index
from sync_r2 import DEFAULT_BUCKET, R2Client, load_config, rev_from_hashes


ROOT = Path(__file__).resolve().parents[1]
STORAGE = ROOT / "output" / "history-launcher"
ASSETS = "https://assets.quicktagcloud.com"
OLD_ASSETS = "https://pub-a66b6b5ffa0d44a89eb7dd6fa1070b58.r2.dev"
FIRST_RELEASE = "r-21a8d7d90f2e6059b164"
SHA = re.compile(r"[0-9a-f]{7,40}")
V1 = re.compile(r"r-[0-9a-f]{20}")
SLUG = re.compile(r"[0-9a-f]{12}-(?:git|r2?-[0-9a-f]{16})")
STATIC_ONLY = {"_headers", "_redirects", "_routes.json", "_worker.js", "functions"}
MAX_MEDIA_BYTES = 40 * 1024 * 1024
MAX_PAGES_BYTES = 25 * 1024 * 1024
MAX_PAGES_FILES = 20_000


def read_json(path, default=None):
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, check=True)


def valid_date(value):
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def safe_path(value):
    if not isinstance(value, str) or not value or re.search(r'[\\:"<>|?*\x00-\x1f]', value):
        raise ValueError(f"无效的文件路径：{value!r}")
    parts = value.split("/")
    if any(part in {"", ".", ".."} or part.rstrip(" .") != part for part in parts):
        raise ValueError(f"无效的文件路径：{value}")
    if any(PureWindowsPath(part).is_reserved() for part in parts):
        raise ValueError(f"Windows 保留文件名：{value}")
    return PurePosixPath(*parts)


def deployment_selector(value, storage=STORAGE):
    deployments = read_json(storage / "deployments.json", {}).get("deployments", [])
    token = value.lower().rstrip("/")
    rows = [
        row for row in deployments
        if token in {row["url"].lower().rstrip("/"), urlsplit(row["url"]).hostname,
                     row["id"].lower(), row["id"][:8].lower()}
    ]
    if len(rows) > 1:
        raise ValueError("有多个同名部署，请输入完整旧链接。")
    return rows[0] if rows else None


def resolve_revision(value, storage=STORAGE, root=ROOT):
    value = value.strip()
    deployment = deployment_selector(value, storage)
    if deployment:
        if deployment["status"] != "success" or deployment.get("dirty"):
            raise ValueError("该部署构建未成功，或上传时含未提交改动，无法按 Git 精确恢复。")
        value = deployment.get("commit") or ""
    if valid_date(value):
        raise ValueError("一天可能发布多次，请在目录中选具体提交。")
    if not SHA.fullmatch(value.lower()):
        raise ValueError("请输入 Git 提交哈希，或部署目录内的旧链接。")
    for repo in (root, storage / "source-cache.git"):
        if not repo.is_dir():
            continue
        try:
            commit = git(repo, "rev-parse", "--verify", value.lower() + "^{commit}").stdout.decode().strip()
        except subprocess.CalledProcessError:
            continue
        stamp, title = git(repo, "show", "-s", "--format=%aI%x00%s", commit).stdout.decode("utf-8").strip().split("\0", 1)
        tracked = subprocess.run(
            ["git", "-C", str(repo), "cat-file", "-e", commit + ":site/data/codexes.json"],
            capture_output=True,
        ).returncode == 0
        return repo, {"commit": commit, "date": stamp, "title": title, "gitData": tracked, "deployment": deployment}
    raise ValueError(f"本地 Git 与恢复缓存中都找不到提交 {value}。")


def unpack_site(repo, commit, site):
    try:
        archive = git(repo, "archive", "--format=zip", commit + ":site").stdout
    except subprocess.CalledProcessError as error:
        raise ValueError("这次提交里没有可预览的 site/。") from error
    seen = set()
    with zipfile.ZipFile(BytesIO(archive)) as bundle:
        for member in bundle.infolist():
            path = safe_path(member.filename.rstrip("/"))
            if member.is_dir() or path.parts[0] in STATIC_ONLY:
                continue
            if stat.S_ISLNK(member.external_attr >> 16) or path.as_posix().casefold() in seen:
                raise ValueError(f"站点压缩包中有链接或重名文件：{path}")
            seen.add(path.as_posix().casefold())
            destination = site / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(member) as source, destination.open("wb") as target:
                shutil.copyfileobj(source, target)
    if not (site / "index.html").is_file():
        raise ValueError("提交中缺少首页 site/index.html。")


def get_bytes(url, max_bytes):
    request = Request(url, headers={"User-Agent": "NovelAI-Tag-History/1"})
    with urlopen(request, timeout=15) as response:
        if urlsplit(response.url).netloc != urlsplit(url).netloc:
            raise ValueError("下载地址重定向到了其他站点。")
        body = response.read(max_bytes + 1)
    if not body or len(body) > max_bytes:
        raise ValueError("对象为空或超出文件大小上限。")
    return body


@contextmanager
def media_reader(fetch, download):
    if not download or fetch is not get_bytes:
        yield fetch
        return
    cfg = load_config()
    if cfg["bucket"] != DEFAULT_BUCKET or not all(cfg.get(key) for key in ("account_id", "access_key_id", "secret_access_key")):
        yield fetch
        return
    client = R2Client(cfg)

    def read(url, size):
        try:
            return fetch(url, size)
        except HTTPError as failure:
            if failure.code not in (403, 404, 410) or not url.startswith(ASSETS + "/"):
                raise
            key = safe_path(unquote(urlsplit(url).path.lstrip("/"))).as_posix()
            status, headers, _ = client.head(key)
            length = headers.get("Content-Length") or headers.get("content-length") or "0"
            if status != 200 or not 0 < int(length) <= size:
                raise failure
            status, _, body = client.get(key)
            if status != 200 or not 0 < len(body) <= size:
                raise failure
            return body

    try:
        yield read
    finally:
        client.close()


def release_manifest(release, fetch):
    if protocol.RELEASE_RE.fullmatch(release):
        manifest = protocol.parse_manifest_bytes(fetch(f"{ASSETS}/{protocol.manifest_key(release)}", 2**20))
        if manifest["release"] != release:
            raise ValueError("R2 清单的版本号与所选版本不符。")
        return manifest, lambda name, meta: protocol.object_key(meta["sha256"])
    if not V1.fullmatch(release):
        raise ValueError("请输入完整的 R2 release ID（r-… 或 r2-…）。")
    prefix = f"data/releases/{release}"
    manifest = protocol.parse_json(fetch(f"{ASSETS}/{prefix}/manifest.json", 2**20))
    if type(manifest) is not dict or manifest.get("schemaVersion") != 1 or manifest.get("release") != release:
        raise ValueError("R2 v1 清单与所选版本不符。")
    files = manifest.get("files")
    if type(files) is not dict or not 1 <= len(files) <= protocol.MAX_FILES:
        raise ValueError("R2 v1 清单文件表无效。")
    identity = hashlib.sha256()
    for name, meta in sorted(files.items()):
        protocol.valid_path(name)
        if (type(meta) is not dict or not isinstance(meta.get("sha256"), str)
                or not protocol.HASH_RE.fullmatch(meta["sha256"]) or type(meta.get("size")) is not int
                or not 1 <= meta["size"] <= protocol.MAX_SIZE):
            raise ValueError(f"R2 v1 清单文件信息无效：{name}")
        identity.update(f"{name}\0{meta['sha256']}\n".encode())
    digest = identity.hexdigest()
    if manifest.get("contentHash") != digest or release != f"r-{digest[:20]}":
        raise ValueError("R2 v1 清单内容校验失败。")
    return manifest, lambda name, meta: f"{prefix}/{name}"


def install_release(site, release, fetch):
    manifest, key_for = release_manifest(release, fetch)
    data_dir = site / "data"
    # A release contains the entire logical data tree. Prevent mixed Git and R2 data.
    for path in data_dir.rglob("*.json"):
        path.unlink()

    def restore(item):
        name, meta = item
        body = fetch(f"{ASSETS}/{key_for(name, meta)}", meta["size"])
        if len(body) != meta["size"] or protocol.sha256(body) != meta["sha256"]:
            raise ValueError(f"法典文件校验失败：{name}")
        destination = data_dir / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(body)

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(restore, manifest["files"].items()))
    return manifest


def external(value):
    return isinstance(value, str) and value.startswith(("https://", "http://", "//"))


def asset_path(prefix, owner, name):
    if not name or name.startswith("data:"):
        return None
    return name if external(name) else str(safe_path(f"{prefix}/{owner}/{name}"))


def media_inventory(site, media):
    data_dir = site / "data"
    books = read_json(data_dir / "codexes.json")
    if not isinstance(books, list) or not books:
        raise ValueError("法典索引为空或格式未知。")
    image_prefix = media.get("imagePrefix") or "images"
    original_prefix = media.get("originalPrefix") or "originals"
    wanted, external_books, revs = set(), set(), []
    for book in books:
        cid = book["id"]
        source = data_dir / safe_path(f"{cid}.json")
        document = read_json(source)
        if book.get("dataUrl") or book.get("assetBaseUrl") or book.get("assetPathMode") == "relative":
            external_books.add(cid)
            if document and book.get("dataUrl"):
                book["assetPathMode"] = book.get("assetPathMode") or "relative"
                del book["dataUrl"]
            if not document or book.get("assetPathMode") == "relative":
                continue
        if not isinstance(document, dict):
            raise ValueError(f"缺少法典文件：{cid}.json")
        if document.get("assetBaseUrl") or document.get("assetPathMode") == "relative":
            external_books.add(cid)
            continue
        for owner in (book, document):
            cover = asset_path(image_prefix, owner.get("coverCodexId") or cid, owner.get("cover"))
            if cover:
                wanted.add(cover)
        for entry in document.get("entries", []):
            owner = entry.get("assetCodexId") or cid
            thumb = entry.get("image")
            pairs = [(thumb, entry.get("original"))]
            for item in entry.get("images") or []:
                image = item.get("path")
                if image and image != thumb:
                    original = item.get("original") if item.get("_hasOriginal") is not False else None
                    pairs.append((image, original))
            paths = [
                path for image, original in pairs
                for path in (asset_path(image_prefix, owner, image), asset_path(original_prefix, owner, original))
                if path
            ]
            wanted.update(paths)
            if entry.get("assetRev") and paths and not any(external(path) for path in paths):
                revs.append((f"{cid}/{entry.get('id') or thumb}", entry["assetRev"], paths))
    return books, wanted, external_books, revs


def freeze_one(site, root, download, hosts, key, fetch):
    target = site / key
    if target.is_file():
        return key, protocol.sha256(target.read_bytes()), "git"
    folder = key.split("/", 1)[0]
    source = root / "site" / key
    if folder == "originals":
        source = root / key
    if source.is_file():
        body = source.read_bytes()
        result = "local"
    elif download:
        for host in hosts:
            try:
                body = fetch(f"{host}/{quote(key, safe='/')}", MAX_MEDIA_BYTES)
            except HTTPError as error:
                if error.code not in (403, 404, 410):
                    raise
            else:
                result = "r2"
                break
        else:
            return key, None, "missing"
    else:
        return key, None, "missing"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(body)
    return key, protocol.sha256(body), result


def freeze_media(site, root, download, fetch):
    media_path = site / "data" / "media.json"
    media = read_json(media_path, {})
    books, wanted, external_books, revs = media_inventory(site, media)
    external_images = sorted(path for path in wanted if external(path))
    keys = sorted(wanted.difference(external_images))
    hosts = [ASSETS, OLD_ASSETS] if media.get("baseUrl") == OLD_ASSETS else [ASSETS]
    task = partial(freeze_one, site, root, download, hosts, fetch=fetch)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = {key: (digest, kind) for key, digest, kind in pool.map(task, keys)}
    missing = [key for key, (digest, _) in results.items() if not digest]
    mismatches = []
    verified = 0
    for entry, expected, paths in revs:
        digests = [results[path][0] for path in paths]
        if not all(digests):
            continue
        if rev_from_hashes(digests) == expected:
            verified += 1
        else:
            mismatches.append(entry)
    if external_books:
        write_json(site / "data" / "codexes.json", books)
    if media_path.is_file():
        media["baseUrl"] = ""
        media["localFallback"] = True
        # Use the frozen full thumbnails for cards, including versions with derivative WebP assets.
        media.pop("cardPrefix", None)
        write_json(media_path, media)
    return {"files": len(keys) - len(missing), "gitFiles": sum(kind == "git" for _, kind in results.values()),
            "missing": missing, "revisionMismatches": mismatches, "verifiedEntries": verified,
            "externalBooks": sorted(external_books), "externalImages": external_images}


def complete_missing(directory, snapshot, root, fetch):
    site = directory / "site"
    media = snapshot["media"]
    task = partial(freeze_one, site, root, True, [ASSETS, OLD_ASSETS], fetch=fetch)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(task, media["missing"]))
    added = {key for key, digest, _ in results if digest}
    if not added:
        return snapshot
    media["files"] += len(added)
    media["missing"] = [key for key in media["missing"] if key not in added]
    _, _, _, revs = media_inventory(site, read_json(site / "data" / "media.json", {}))
    for entry, expected, paths in revs:
        if not added.intersection(paths) or any(not (site / path).is_file() for path in paths):
            continue
        if rev_from_hashes(protocol.sha256((site / path).read_bytes()) for path in paths) == expected:
            media["verifiedEntries"] += 1
        else:
            media["revisionMismatches"].append(entry)
    with TemporaryDirectory(prefix="media-report-", dir=directory.parent) as tmp:
        report = Path(tmp) / "snapshot.json"
        write_json(report, snapshot)
        report.replace(directory / "snapshot.json")
    return snapshot


def configure_site(site, slug):
    index = site / "index.html"
    # 合并脚本里没法改下面的数据读取入口，归档一律读原始模块。
    html = source_index(index.read_text(encoding="utf-8-sig"))
    base = f'/versions/{slug}/'
    html = re.sub(r"<base\b[^>]*>", "", html, flags=re.IGNORECASE)
    html, count = re.subn(r"<head\b[^>]*>", lambda match: match.group() + f'\n<base href="{base}">', html, count=1, flags=re.IGNORECASE)
    if not count:
        raise ValueError("旧站首页缺少 head，无法设置归档路径。")
    index.write_text(html, encoding="utf-8")
    data_js = site / "assets" / "data-source.js"
    if data_js.is_file():
        source = data_js.read_text(encoding="utf-8")
        source, count = re.subn(r"(?ms)^function isLocalRuntime\(\) \{.*?^\}", "function isLocalRuntime() { return true; }", source, count=1)
        if not count:
            raise ValueError("无法识别这个提交的数据读取入口，已保留原始 Git。")
        data_js.write_text(source, encoding="utf-8")


def make_snapshot(revision, release="", download=False, storage=STORAGE, root=ROOT, fetch=get_bytes, progress=lambda _: None):
    repo, source = resolve_revision(revision, storage, root)
    release = release.strip().lower()
    if not release and not source["gitData"]:
        raise ValueError("此提交需要指定历史 R2 release。请在右侧选择清单。")
    if release and not (V1.fullmatch(release) or protocol.RELEASE_RE.fullmatch(release)):
        raise ValueError("R2 release ID 格式无效。")
    slug = source["commit"][:12] + "-" + (release[:release.index("-") + 17] if release else "git")
    destination = storage / "snapshots" / slug
    existing = read_json(destination / "snapshot.json")
    if existing:
        if (existing["commit"], existing["release"]) != (source["commit"], release):
            raise ValueError("归档编号冲突，已保留现有快照。")
        if download and existing["media"]["missing"]:
            progress("正在补取现有快照缺少的图片")
            with media_reader(fetch, download) as read_media:
                return complete_missing(destination, existing, root, read_media)
        return existing
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="freeze-", dir=storage) as temp:
        staged = Path(temp) / "snapshot"
        site = staged / "site"
        progress("正在提取 Git 站点")
        unpack_site(repo, source["commit"], site)
        if release:
            progress(f"正在下载并校验 {release} 的法典 JSON")
            write_json(staged / "data-manifest.json", install_release(site, release, fetch))
        progress("正在冻结例图和原图")
        with media_reader(fetch, download) as read_media:
            media = freeze_media(site, root, download, read_media)
        configure_site(site, slug)
        snapshot = {**source, "id": slug, "release": release, "media": media,
                    "saved": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        write_json(staged / "snapshot.json", snapshot)
        staged.rename(destination)
    return snapshot
