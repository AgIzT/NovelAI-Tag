# -*- coding: utf-8 -*-
"""
Sync local image caches to Cloudflare R2 and keep JSON metadata in sync.

Local caches:
  site/images/<codexId>/<entryId>.jpg
  site/cards/<codexId>/<entryId>.webp   (card images, generated here by card_images.py)
  originals/<codexId>/<entryId>.<ext>

R2 keys:
  images/<codexId>/<entryId>.jpg
  cards/<codexId>/<entryId>.webp
  originals/<codexId>/<entryId>.<ext>
"""
import argparse
import concurrent.futures
import datetime as dt
import hashlib
import hmac
import http.client
import io
import json
import mimetypes
import os
import posixpath
import re
import ssl
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

if __package__:
    from . import card_images, publish_takedowns
    from .r2_http_pool import HTTPSConnectionPool, proxy_route
else:
    import card_images
    import publish_takedowns
    from r2_http_pool import HTTPSConnectionPool, proxy_route


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "site" / "data"
THUMB_DIR = ROOT / "site" / "images"
ORIG_DIR = ROOT / "originals"
MEDIA_PATH = DATA_DIR / "media.json"
CONFIG_PATH = ROOT / "r2_config.json"
MANIFEST_PATH = ROOT / ".r2_sync_manifest.json"
DEFAULT_BUCKET = "novelai-tag-assets"
DEFAULT_IMAGE_PREFIX = "images"
DEFAULT_ORIGINAL_PREFIX = "originals"
ORIGINAL_PRIORITY = {"png": 0, "jpg": 1, "jpeg": 2, "webp": 3, "gif": 4, "avif": 5}
DEFAULT_UPLOAD_WORKERS = 16
DEFAULT_UPLOAD_RETRIES = 6
DEFAULT_RETRY_BASE_DELAY = 1.0
MAX_RETRY_DELAY = 10.0
# Seconds a connection may go without progress. Healthy R2 handshakes take a few
# seconds; a stalled one is dropped and retried instead of freezing the console.
DEFAULT_REQUEST_TIMEOUT = 30.0
DEFAULT_REQUEST_RETRIES = 8
UPLOAD_PROGRESS_EVERY = 25
# ListObjectsV2 returns at most this many keys per page.
LIST_PAGE_SIZE = 1000
RETRYABLE_UPLOAD_STATUSES = {408, 409, 425, 429, 500, 502, 503, 504}
RETRYABLE_REQUEST_STATUSES = RETRYABLE_UPLOAD_STATUSES
# A response cut off during read() raises HTTPException, not OSError.
RETRYABLE_REQUEST_EXCEPTIONS = (
    TimeoutError, urllib.error.URLError, ConnectionError, OSError, http.client.IncompleteRead,
)


def retry_delay(base_delay, attempt):
    return min(MAX_RETRY_DELAY, max(0.0, float(base_delay)) * (2 ** (attempt - 1)))


def describe_request_error(ex):
    # Windows Python can report a connection closed mid-TLS as
    # "[Errno 2] No such file or directory"; name what actually happened.
    reason = ex.reason if isinstance(ex, urllib.error.URLError) and isinstance(ex.reason, BaseException) else ex
    if isinstance(reason, TimeoutError):
        return f"network stalled past the request timeout ({reason})"
    if isinstance(reason, (ssl.SSLEOFError, ConnectionResetError, ConnectionAbortedError, BrokenPipeError)) or (
        isinstance(reason, FileNotFoundError) and not reason.filename
    ):
        return f"connection dropped by network or proxy ({reason})"
    return str(ex)


def load_json(path, default=None):
    if not path.exists():
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


_NO_CHECK = object()


def require_original(path, expected):
    current = sha256_hex(path) if publish_takedowns.local_path(path).is_file() else None
    if current != expected:
        raise RuntimeError(f"同步期间文件发生变化，停止回写：{path.name}")


def write_json(path, data, indent=None, *, expected=_NO_CHECK):
    path = Path(path)
    # 大书本身就是紧凑 JSON。补尺寸时保留原分隔符和结尾，避免无关体积增长。
    separators, ending, newline = None, "", None
    if indent is None and path.is_file():
        with path.open("rb") as source:
            start = source.read(96)
            if re.match(rb'^\{"[^"]+":\S', start):
                separators = (",", ":")
            elif start.startswith((b"{\n  ", b"{\r\n  ")):
                indent = 2
            if len(start) >= 2:
                source.seek(-2, os.SEEK_END)
                tail = source.read()
                ending = "\n" if tail.endswith(b"\n") else ""
                newline = "\r\n" if b"\r\n" in (start + tail) else "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=path.name + ".", suffix=".tmp", dir=path.parent
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline=newline) as fh:
            json.dump(data, fh, ensure_ascii=False, indent=indent, separators=separators)
            fh.write(ending)
        # 排队和序列化都可能跨过一次编辑。以原始扫描的字节为准，在原子替换之前再核对。
        updated = None
        if expected is not _NO_CHECK:
            updated = sha256_hex(Path(tmp_name))
            require_original(path, expected)
        os.replace(tmp_name, path)
        return updated
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def sha256_hex(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def stat_or_none(path):
    """Stat a file once; None wherever Path.exists() would report False."""
    try:
        return path.stat()
    except OSError as ex:
        if isinstance(ex, (FileNotFoundError, NotADirectoryError)) or getattr(ex, "winerror", None) in (21, 123, 1921):
            return None
        raise


def local_entry(stat, sha, dims=None):
    entry = {
        "size": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "sha256": sha,
    }
    if dims:
        entry["width"], entry["height"] = dims
    return entry


def manifest_entry(path, sha):
    return local_entry(path.stat(), sha)


def remember_local(local_meta, key, stat, sha, dims=None):
    # A thumbnail can also be a cover or secondary image; keep the size read for it.
    local_meta[key] = {**local_meta.get(key, {}), **local_entry(stat, sha, dims)}


def cached_dimensions(cached, stat):
    # A thumbnail unchanged since the last successful sync keeps the size read then.
    if (
        cached
        and cached.get("size") == stat.st_size
        and cached.get("mtime_ns") == stat.st_mtime_ns
        and type(cached.get("width")) is int and cached["width"] > 0
        and type(cached.get("height")) is int and cached["height"] > 0
    ):
        return cached["width"], cached["height"]
    return None


def sha256_cached(path, key, manifest_objects, hash_stats=None, stat=None):
    stat = stat or path.stat()
    cached = (manifest_objects or {}).get(key) or {}
    if (
        cached.get("sha256")
        and cached.get("size") == stat.st_size
        and cached.get("mtime_ns") == stat.st_mtime_ns
    ):
        if hash_stats is not None:
            hash_stats["hit"] += 1
        return cached["sha256"]

    if hash_stats is not None:
        hash_stats["miss"] += 1
    return sha256_hex(path)


def file_rev(paths):
    h = hashlib.sha256()
    for path in paths:
        if path and path.exists():
            h.update(sha256_hex(path).encode("ascii"))
    return h.hexdigest()[:16] if h.digest_size else ""


def rev_from_hashes(hashes):
    h = hashlib.sha256()
    used = False
    for value in hashes:
        if value:
            h.update(value.encode("ascii"))
            used = True
    return h.hexdigest()[:16] if used else ""


def image_dimensions(path):
    if not path:
        return None
    try:
        with Image.open(path) as im:
            return im.size
    except Exception:
        return None


def set_member_dimensions(item, dims):
    """Record only measured display pixels. A missing file keeps the last known size."""
    if not dims or (type(item.get("width")) is int and type(item.get("height")) is int
                    and (item["width"], item["height"]) == dims):
        return False
    item["width"], item["height"] = dims
    return True


def guess_type(path):
    if Path(path).suffix.lower() == ".webp":
        return "image/webp"
    typ = mimetypes.guess_type(str(path))[0]
    return typ or "application/octet-stream"


def normalize_prefix(value, default):
    value = (value or default).strip().strip("/")
    return value or default


def load_config(required=False):
    cfg = load_json(CONFIG_PATH, {}) or {}
    env_map = {
        "account_id": "R2_ACCOUNT_ID",
        "access_key_id": "R2_ACCESS_KEY_ID",
        "secret_access_key": "R2_SECRET_ACCESS_KEY",
        "bucket": "R2_BUCKET",
        "public_base_url": "R2_PUBLIC_BASE_URL",
        "region": "R2_REGION",
    }
    for key, env in env_map.items():
        if os.environ.get(env):
            cfg[key] = os.environ[env]

    cfg.setdefault("bucket", DEFAULT_BUCKET)
    cfg.setdefault("region", "auto")
    cfg["image_prefix"] = normalize_prefix(cfg.get("image_prefix"), DEFAULT_IMAGE_PREFIX)
    cfg["original_prefix"] = normalize_prefix(cfg.get("original_prefix"), DEFAULT_ORIGINAL_PREFIX)
    cfg.setdefault("cache_control", "public, max-age=31536000, immutable")

    missing = [k for k in ("account_id", "access_key_id", "secret_access_key", "bucket") if not cfg.get(k)]
    if required and missing:
        raise SystemExit(
            "Missing R2 config: "
            + ", ".join(missing)
            + "\nCopy r2_config.example.json to r2_config.json and fill it in."
        )
    return cfg


def request_config(cfg, args):
    out = dict(cfg)
    if getattr(args, "request_timeout", None) is not None:
        out["request_timeout"] = args.request_timeout
    if getattr(args, "request_retries", None) is not None:
        out["request_retries"] = args.request_retries
    if getattr(args, "retry_base_delay", None) is not None:
        out["retry_base_delay"] = args.retry_base_delay
    return out


def media_from_config(cfg, card_prefix=None):
    """`cardPrefix` switches the card-image tier on in the front end. Only main() sets it,
    after every card image of a sync is on R2; otherwise the existing value is kept."""
    existing = load_json(MEDIA_PATH, {}) or {}
    media = {
        "baseUrl": (cfg.get("public_base_url") or existing.get("baseUrl") or "").rstrip("/"),
        "bucket": cfg.get("bucket") or existing.get("bucket") or DEFAULT_BUCKET,
        "imagePrefix": cfg.get("image_prefix") or existing.get("imagePrefix") or DEFAULT_IMAGE_PREFIX,
        "originalPrefix": cfg.get("original_prefix") or existing.get("originalPrefix") or DEFAULT_ORIGINAL_PREFIX,
        "localFallback": existing.get("localFallback", True),
    }
    card_prefix = card_prefix or existing.get("cardPrefix")
    if card_prefix:
        media["cardPrefix"] = card_prefix
    return media


def codex_documents():
    for path in sorted(DATA_DIR.glob("*.json")):
        if path.name in ("codexes.json", "media.json") or path.name.startswith("strings"):
            continue
        data = load_json(path, {})
        if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
            continue
        if not isinstance(data.get("id"), str) or not data["id"] or data["id"] != path.stem:
            continue
        yield path, data


def codex_files():
    for path, _data in codex_documents():
        yield path


def first_original(cid, eid, preferred=None):
    cdir = ORIG_DIR / cid
    if preferred:
        candidate = cdir / preferred
        if candidate.exists():
            return preferred, candidate, False
    matches = sorted(cdir.glob(eid + ".*"), key=lambda p: (ORIGINAL_PRIORITY.get(p.suffix.lower().lstrip("."), 99), p.name))
    if not matches:
        return preferred, (cdir / preferred if preferred else None), False
    return matches[0].name, matches[0], len(matches) > 1


def key_for(prefix, cid, filename):
    return posixpath.join(prefix.strip("/"), cid, filename).replace("\\", "/")


def upload_key(cfg, kind, cid, filename):
    if kind == "strings-image":
        return "images/strings/" + filename
    if kind == "card":
        return key_for(card_images.PREFIX, cid, filename)
    if kind not in ("image", "original"):
        raise ValueError("unknown asset kind")
    return key_for(cfg[kind + "_prefix"], cid, filename)


def check_sync_assets(registry, cfg, assets, local_meta):
    for kind, cid, filename, path, sha in assets:
        key = upload_key(cfg, kind, cid, filename)
        publish_takedowns.check_sync_reference(registry, key, sha)
        # Re-read only equal-length candidates. A cached timestamp is insufficient
        # when matching a retired file that could have been moved or renamed.
        size = local_meta.get(key, {}).get("size")
        if size is None:
            size = path.stat().st_size
        if size in registry.sizes or None in registry.sizes:
            publish_takedowns.check_sync_reference(registry, key, sha256_hex(path))


def check_pending_uploads(pending, expected_registry):
    # Remote listing can take a while. Re-read before either worker pool starts,
    # including direct uses of the batch helpers outside the main CLI.
    current = publish_takedowns.load_registry()
    if expected_registry is not None and current.digest != expected_registry.digest:
        raise RuntimeError("下架登记在同步期间发生变化，请重新核验")
    for key, _path, sha, *_ in pending:
        publish_takedowns.check_sync_reference(current, key, sha)


def collect_strings_assets():
    assets = []
    strings_dir = THUMB_DIR / "strings"
    if not strings_dir.is_dir():
        return assets
    for path in sorted(strings_dir.iterdir()):
        if path.is_file():
            sha = sha256_hex(path)
            assets.append(("strings-image", "strings", path.name, path, sha))
    return assets


def collect_card_assets(ready, manifest_objects=None, local_meta=None, hash_stats=None):
    """Turn card_images.ensure_cards() results into ("card", ...) upload assets."""
    assets = []
    manifest_objects = manifest_objects or {}
    local_meta = {} if local_meta is None else local_meta
    for cid, name, path in ready:
        key = card_images.card_key(cid, name)
        stat = stat_or_none(path)
        if stat is None:
            continue
        sha = sha256_cached(path, key, manifest_objects, hash_stats, stat)
        assets.append(("card", cid, name, path, sha))
        remember_local(local_meta, key, stat, sha)
    return assets


def collect_cover_assets(codexes, assets, issues, image_prefix, manifest_objects, hash_stats, missing_keys=None,
                         card_jobs=None):
    # Selector covers may exist only in codexes.json or outside entries entirely.
    # They are images, not synthetic entries: no original or entry revision is added.
    seen = {
        key_for(image_prefix, cid, filename): sha
        for kind, cid, filename, _path, sha in assets
        if kind == "image"
    }
    # Roots precede index records. Match normalizeCodex: selector metadata
    # overrides the root, and dataUrl implies relative paths unless explicit.
    routing = {}
    for codex in codexes:
        route = routing.setdefault(codex.get("id"), {})
        for field in ("assetPathMode", "dataUrl"):
            if codex.get(field):
                route[field] = codex[field]
    for codex in codexes:
        cover = codex.get("cover")
        if not isinstance(cover, str) or not cover:
            continue
        # Relative-mode books resolve against their own assetBaseUrl, outside
        # the local codex cache. Absolute URLs and embedded data need no upload.
        route = routing.get(codex.get("id"), {})
        path_mode = route.get("assetPathMode") or ("relative" if route.get("dataUrl") else "codex")
        if path_mode == "relative":
            continue
        parsed = urllib.parse.urlsplit(cover)
        if parsed.scheme or parsed.netloc:
            continue
        asset_cid = codex.get("coverCodexId") or codex.get("id")
        if not isinstance(asset_cid, str) or not asset_cid:
            issues.append(f"invalid cover owner: {cover}")
            continue
        cover_path = THUMB_DIR / asset_cid / cover
        cache_root = (THUMB_DIR / asset_cid).resolve()
        try:
            cache_root.relative_to(THUMB_DIR.resolve())
            cover_path.resolve().relative_to(cache_root)
        except ValueError:
            issues.append(f"invalid cover path: {asset_cid}/{cover}")
            continue
        key = key_for(image_prefix, asset_cid, cover)
        if key not in seen:
            if not cover_path.is_file():
                seen[key] = None
                issues.append(f"missing cover: {asset_cid}/{cover}")
                if missing_keys is not None:
                    missing_keys.add(key)
                continue
            seen[key] = sha256_cached(cover_path, key, manifest_objects, hash_stats)
            assets.append(("image", asset_cid, cover, cover_path, seen[key]))
        # The root may have collected the JPEG before the catalog opts it into the card tier.
        if card_jobs is not None and seen[key] and publish_takedowns.uses_cover_card(codex):
            card_jobs.append((asset_cid, cover, cover_path, seen[key], None))


def collect_assets(apply_metadata=False, cfg=None, manifest_objects=None, local_meta=None, missing_keys=None,
                   card_jobs=None, registry=None, deferred_writes=None):
    """Scan local media. `local_meta`, if given, receives key -> the manifest entry
    (size, mtime, sha256, thumbnail size) seen during this scan, so the sync step
    need not stat or open the files again. `card_jobs`, if given, receives one
    card_images job per local thumbnail (every image of an entry) and opted-in cover on our R2."""
    assets = []
    issues = []
    changed_files = []
    hash_stats = {"hit": 0, "miss": 0}
    cfg = cfg or {}
    manifest_objects = manifest_objects or {}
    local_meta = {} if local_meta is None else local_meta
    image_prefix = cfg.get("image_prefix") or DEFAULT_IMAGE_PREFIX
    original_prefix = cfg.get("original_prefix") or DEFAULT_ORIGINAL_PREFIX
    cover_sources = []
    index = load_json(DATA_DIR / "codexes.json", []) or []
    routes = {item.get("id"): item for item in index if isinstance(item, dict)}
    books = {}

    for codex_path, codex in codex_documents():
        cid = codex.get("id") or codex_path.stem
        books[cid] = codex
        route = routes.get(cid, {})
        path_mode = route.get("assetPathMode") or codex.get("assetPathMode") or (
            "relative" if route.get("dataUrl") else "codex"
        )
        cover_sources.append({**codex, "assetPathMode": path_mode})
        def missing_reference(prefix, owner, filename):
            # External/relative books are not stored under our R2 media prefix.
            if missing_keys is None or path_mode == "relative" or not filename:
                return
            parsed = urllib.parse.urlsplit(filename)
            if not parsed.scheme and not parsed.netloc:
                missing_keys.add(key_for(prefix, owner, filename))
        changed = False
        imaged = 0

        for entry in codex.get("entries", []):
            if registry is not None and entry.get("id") in registry.entries:
                raise RuntimeError("停止同步：词条 ID 命中整条下架登记")
            image = publish_takedowns.primary_image(entry)
            if not image:
                for key in ("original", "assetRev", "imageWidth", "imageHeight", "assetCodexId"):
                    if key in entry:
                        entry.pop(key, None)
                        changed = True
                continue

            imaged += 1
            eid = entry.get("id")
            asset_cid = entry.get("assetCodexId") or cid
            if registry is not None:
                publish_takedowns.check_source_path(asset_cid, eid, entry)
            thumb_path = THUMB_DIR / asset_cid / image
            thumb_key = key_for(image_prefix, asset_cid, image)
            thumb_stat = stat_or_none(thumb_path)
            dims = None
            if thumb_stat is None:
                issues.append(f"missing thumbnail: {asset_cid}/{image}")
                missing_reference(image_prefix, asset_cid, image)
            else:
                dims = cached_dimensions(manifest_objects.get(thumb_key), thumb_stat) or image_dimensions(thumb_path)
                if dims and (entry.get("imageWidth") != dims[0] or entry.get("imageHeight") != dims[1]):
                    entry["imageWidth"], entry["imageHeight"] = dims
                    changed = True

            members = entry.get("images") or []
            declared = entry.get("original") or next((original for item in members
                if publish_takedowns.member_file(item) == image
                and (original := publish_takedowns.member_original(item))), None)
            # 只有未声明原图的词条才按 ID 推断。旧缓存中同名的文件不能替换词条或首图的明确选择。
            if declared:
                external = urllib.parse.urlsplit(declared)
                original_name, duplicate = declared, False
                original_path = None if external.netloc or external.scheme else ORIG_DIR / asset_cid / declared
            else:
                original_name, original_path, duplicate = first_original(asset_cid, eid)
            if duplicate:
                issues.append(f"multiple originals for {eid}; using {original_name}")
            original_stat = stat_or_none(original_path) if original_name and original_path else None
            if original_stat is not None:
                if not declared:
                    entry["original"] = original_name
                    changed = True
            elif declared and original_path:
                issues.append(f"missing original: {asset_cid}/{declared}")
                missing_reference(original_prefix, asset_cid, declared)
            elif not declared:
                issues.append(f"missing original for imaged entry: {eid}")

            original_key = key_for(original_prefix, asset_cid, original_name) if original_name else ""
            thumb_sha = (
                sha256_cached(thumb_path, thumb_key, manifest_objects, hash_stats, thumb_stat)
                if thumb_stat is not None
                else ""
            )
            original_sha = (
                sha256_cached(original_path, original_key, manifest_objects, hash_stats, original_stat)
                if original_stat is not None
                else ""
            )
            if thumb_stat is not None:
                assets.append(("image", asset_cid, image, thumb_path, thumb_sha))
                remember_local(local_meta, thumb_key, thumb_stat, thumb_sha, dims)
                if card_jobs is not None and path_mode != "relative":
                    card_jobs.append((asset_cid, image, thumb_path, thumb_sha, dims))
            if original_stat is not None:
                assets.append(("original", asset_cid, original_name, original_path, original_sha))
                remember_local(local_meta, original_key, original_stat, original_sha)

            rev_hashes = [thumb_sha, original_sha]

            # 逐图沿用词条归属。与主图共用展示文件时，仍需核对独立指定的原图。
            measure_members = (len(members) > 1 and path_mode != "relative"
                               and not (route.get("dataUrl") or codex.get("dataUrl")))
            for item in members:
                sec = publish_takedowns.member_file(item)
                if not sec:
                    continue
                explicit = publish_takedowns.member_original(item, entry.get("image") if entry.get("original") else "")
                if sec == image:
                    if measure_members and isinstance(item, dict) and set_member_dimensions(item, dims):
                        changed = True
                thumb_url = urllib.parse.urlsplit(sec)
                local_thumb = sec != image and not thumb_url.scheme and not thumb_url.netloc
                if local_thumb:
                    sec_thumb_path = THUMB_DIR / asset_cid / sec
                    sec_thumb_key = key_for(image_prefix, asset_cid, sec)
                sec_thumb_stat = stat_or_none(sec_thumb_path) if local_thumb else None
                if sec_thumb_stat is not None:
                    sec_thumb_sha = sha256_cached(
                        sec_thumb_path, sec_thumb_key, manifest_objects, hash_stats, sec_thumb_stat
                    )
                    assets.append(("image", asset_cid, sec, sec_thumb_path, sec_thumb_sha))
                    sec_dims = None
                    if measure_members and isinstance(item, dict):
                        sec_dims = (cached_dimensions(manifest_objects.get(sec_thumb_key), sec_thumb_stat)
                                    or image_dimensions(sec_thumb_path))
                        if set_member_dimensions(item, sec_dims):
                            changed = True
                    remember_local(local_meta, sec_thumb_key, sec_thumb_stat, sec_thumb_sha, sec_dims)
                    if card_jobs is not None and path_mode != "relative":
                        card_jobs.append((asset_cid, sec, sec_thumb_path, sec_thumb_sha, sec_dims))
                    rev_hashes.append(sec_thumb_sha)
                elif local_thumb:
                    issues.append(f"missing secondary thumbnail: {asset_cid}/{sec}")
                    missing_reference(image_prefix, asset_cid, sec)
                sec_orig = explicit or sec
                original_url = urllib.parse.urlsplit(sec_orig)
                if (sec == image and (not explicit or explicit == original_name)) or original_url.netloc or original_url.scheme:
                    continue
                sec_orig_path = ORIG_DIR / asset_cid / sec_orig
                sec_orig_key = key_for(original_prefix, asset_cid, sec_orig)
                sec_orig_stat = stat_or_none(sec_orig_path)
                if sec_orig_stat is not None:
                    sec_orig_sha = sha256_cached(
                        sec_orig_path, sec_orig_key, manifest_objects, hash_stats, sec_orig_stat
                    )
                    assets.append(("original", asset_cid, sec_orig, sec_orig_path, sec_orig_sha))
                    remember_local(local_meta, sec_orig_key, sec_orig_stat, sec_orig_sha)
                    rev_hashes.append(sec_orig_sha)
                else:
                    issues.append(f"missing secondary original: {asset_cid}/{sec_orig}")
                    if explicit:
                        missing_reference(original_prefix, asset_cid, sec_orig)

            if thumb_sha:
                rev = rev_from_hashes(rev_hashes)
                if entry.get("assetRev") != rev:
                    entry["assetRev"] = rev
                    changed = True

        if codex.get("imagedCount") != imaged:
            codex["imagedCount"] = imaged
            changed = True

        if changed and apply_metadata:
            if deferred_writes is None:
                write_json(codex_path, codex)
            else:
                deferred_writes.append((codex_path, codex, None))
            changed_files.append(codex_path)

    cover_sources.extend(index)
    collect_cover_assets(
        cover_sources, assets, issues, image_prefix, manifest_objects, hash_stats, missing_keys, card_jobs
    )
    update_index(apply_metadata=apply_metadata, changed_files=changed_files, books=books,
                 deferred_writes=deferred_writes)
    return assets, issues, changed_files, hash_stats


def update_index(apply_metadata=False, changed_files=None, books=None, deferred_writes=None):
    index_path = DATA_DIR / "codexes.json"
    index = load_json(index_path, [])
    changed = False
    by_id = books
    if by_id is None:
        by_id = {}
        for codex_path, codex in codex_documents():
            by_id[codex.get("id") or codex_path.stem] = codex
    for item in index:
        cid = item.get("id")
        if cid in by_id:
            codex = by_id[cid]
            for key in ("entryCount", "imagedCount"):
                if item.get(key) != codex.get(key):
                    item[key] = codex.get(key)
                    changed = True
    if changed and apply_metadata:
        if deferred_writes is None:
            write_json(index_path, index, indent=2)
        else:
            deferred_writes.append((index_path, index, 2))
        if changed_files is not None:
            changed_files.append(index_path)


class R2Client:
    def __init__(self, cfg, *, connection_factory=None):
        self.account_id = cfg["account_id"]
        self.access_key = cfg["access_key_id"]
        self.secret_key = cfg["secret_access_key"]
        self.bucket = cfg["bucket"]
        self.region = cfg.get("region") or "auto"
        self.endpoint = f"https://{self.account_id}.r2.cloudflarestorage.com"
        self.host = f"{self.account_id}.r2.cloudflarestorage.com"
        self.request_timeout = float(cfg.get("request_timeout", DEFAULT_REQUEST_TIMEOUT))
        self.request_retries = max(0, int(cfg.get("request_retries", DEFAULT_REQUEST_RETRIES)))
        self.retry_base_delay = float(cfg.get("retry_base_delay", DEFAULT_RETRY_BASE_DELAY))
        self._http_pool = None
        self.transport_info = {"mode": "urllib", "proxy": False, "reason": "pool disabled by config"}
        if cfg.get("http_pool_enabled", True):
            proxy, fallback_reason = proxy_route(self.host)
            if fallback_reason:
                self.transport_info = {"mode": "urllib", "proxy": True, "reason": fallback_reason}
                warnings.warn(fallback_reason, RuntimeWarning, stacklevel=2)
            else:
                self._http_pool = HTTPSConnectionPool(
                    self.host,
                    max_connections=cfg.get("http_pool_max_connections", 16),
                    idle_timeout=cfg.get("http_pool_idle_timeout", 60.0),
                    proxy=proxy,
                    connection_factory=connection_factory,
                )
                self.transport_info = {"mode": "pool", "proxy": bool(proxy), "reason": ""}

    def transport_metrics(self):
        return self._http_pool.metrics() if self._http_pool is not None else {"mode": "urllib"}

    def close(self):
        if self._http_pool is not None:
            self._http_pool.close()

    def _signing_key(self, datestamp):
        def sign(key, msg):
            return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()
        k_date = sign(("AWS4" + self.secret_key).encode("utf-8"), datestamp)
        k_region = sign(k_date, self.region)
        k_service = sign(k_region, "s3")
        return sign(k_service, "aws4_request")

    def _canonical_query(self, query):
        if not query:
            return ""
        pairs = []
        for name, value in query.items():
            if value is None:
                continue
            if isinstance(value, (list, tuple)):
                values = value
            else:
                values = [value]
            for item in values:
                pairs.append((
                    urllib.parse.quote(str(name), safe="-_.~"),
                    urllib.parse.quote(str(item), safe="-_.~"),
                ))
        pairs.sort()
        return "&".join(f"{name}={value}" for name, value in pairs)

    def _retry_wait(self, attempt):
        return retry_delay(self.retry_base_delay, attempt)

    def _request_label(self, method, key, query):
        label = f"{method} {key or '<bucket>'}"
        if query and query.get("prefix"):
            label += f" prefix={query.get('prefix')}"
        return label

    def _request_once(self, method, key, body=b"", headers=None, query=None, timeout=None):
        headers = dict(headers or {})
        now = dt.datetime.now(dt.timezone.utc)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        datestamp = now.strftime("%Y%m%d")
        payload_hash = hashlib.sha256(body).hexdigest()
        path = "/" + self.bucket + ("/" + key if key else "")
        canonical_uri = urllib.parse.quote(path, safe="/~")
        canonical_query = self._canonical_query(query)

        headers.update({
            "host": self.host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        })
        canonical_headers = "".join(f"{k.lower()}:{str(headers[k]).strip()}\n" for k in sorted(headers, key=str.lower))
        signed_headers = ";".join(k.lower() for k in sorted(headers, key=str.lower))
        canonical_request = "\n".join([
            method,
            canonical_uri,
            canonical_query,
            canonical_headers,
            signed_headers,
            payload_hash,
        ])
        credential_scope = f"{datestamp}/{self.region}/s3/aws4_request"
        string_to_sign = "\n".join([
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ])
        signature = hmac.new(self._signing_key(datestamp), string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
        headers["Authorization"] = (
            "AWS4-HMAC-SHA256 "
            f"Credential={self.access_key}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, "
            f"Signature={signature}"
        )

        url = self.endpoint + canonical_uri
        if canonical_query:
            url += "?" + canonical_query
        if self._http_pool is not None:
            return self._http_pool.request(
                method, url, body=body, headers=headers, timeout=timeout or self.request_timeout,
            )
        # sendall() of one bytes body must finish within the socket timeout; a file
        # object goes out in small blocks, so the timeout only fires on a stall.
        data = None if method == "HEAD" else (io.BytesIO(body) if body else body)
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.request_timeout) as res:
                return res.status, {k.lower(): v for k, v in res.headers.items()}, res.read()
        except urllib.error.HTTPError as ex:
            return ex.code, {k.lower(): v for k, v in ex.headers.items()}, ex.read()

    def _request(self, method, key, body=b"", headers=None, query=None, retries=None, timeout=None, retry_statuses=None):
        attempts = max(1, int(self.request_retries if retries is None else retries) + 1)
        retry_statuses = set(retry_statuses or ())
        label = self._request_label(method, key, query)
        for attempt in range(1, attempts + 1):
            try:
                status, response_headers, response_body = self._request_once(
                    method,
                    key,
                    body=body,
                    headers=headers,
                    query=query,
                    timeout=timeout,
                )
            except RETRYABLE_REQUEST_EXCEPTIONS as ex:
                if attempt >= attempts:
                    raise
                wait = self._retry_wait(attempt)
                print(
                    f"request retry {attempt}/{attempts - 1} {label}: {describe_request_error(ex)}; wait {wait:.1f}s",
                    flush=True,
                )
                if wait:
                    time.sleep(wait)
                continue

            if status in retry_statuses and attempt < attempts:
                wait = self._retry_wait(attempt)
                print(f"request retry {attempt}/{attempts - 1} {label}: status {status}; wait {wait:.1f}s", flush=True)
                if wait:
                    time.sleep(wait)
                continue
            return status, response_headers, response_body

        raise AssertionError("unreachable")

    def head(self, key):
        return self._request("HEAD", key, retry_statuses=RETRYABLE_REQUEST_STATUSES)

    def get(self, key, byte_range=None):
        headers = {"Range": byte_range} if byte_range else None
        return self._request("GET", key, headers=headers, retry_statuses=RETRYABLE_REQUEST_STATUSES)

    def put_file(self, key, path, sha, cache_control):
        with open(path, "rb") as fh:
            body = fh.read()
        actual_sha = hashlib.sha256(body).hexdigest()
        if actual_sha != sha:
            raise RuntimeError(
                f"file changed during upload: {path} "
                f"(planned sha256 {sha}, current sha256 {actual_sha}); "
                "close the editor/image tool and rerun"
            )
        return self.put_bytes(key, body, sha, guess_type(path), cache_control)

    def put_bytes(self, key, body, sha, content_type, cache_control, *, if_match=None, if_none_match=None):
        headers = {
            "Content-Type": content_type or "application/octet-stream",
            "Content-Length": str(len(body)),
            "Cache-Control": cache_control,
            "x-amz-meta-sha256": sha,
        }
        if if_match is not None:
            headers["If-Match"] = if_match
        if if_none_match is not None:
            headers["If-None-Match"] = if_none_match
        return self._request("PUT", key, body=body, headers=headers, retries=0)

    def copy_object(self, source_key, key, sha, content_type, cache_control):
        # Server-side copy: no body is sent. REPLACE sets exactly the headers put_bytes would.
        headers = {
            "x-amz-copy-source": urllib.parse.quote(f"/{self.bucket}/{source_key}", safe="/~"),
            "x-amz-metadata-directive": "REPLACE",
            "Content-Type": content_type or "application/octet-stream",
            "Cache-Control": cache_control,
            "x-amz-meta-sha256": sha,
        }
        return self._request("PUT", key, headers=headers, retries=0)

    def list_objects_v2(self, prefix, start_after=None, stop_after=None, quiet=False):
        """List keys under `prefix`; with start_after / stop_after only the range (start_after, stop_after]."""
        objects = {}
        token = None
        pages = 0
        prefix = prefix.strip("/")
        if prefix:
            prefix += "/"
        while True:
            query = {
                "list-type": "2",
                "max-keys": str(LIST_PAGE_SIZE),
                "prefix": prefix,
            }
            if token:
                query["continuation-token"] = token
            elif start_after:
                query["start-after"] = start_after
            status, _headers, body = self._request("GET", "", query=query, retry_statuses=RETRYABLE_REQUEST_STATUSES)
            if status >= 400:
                raise RuntimeError(f"list failed for {prefix or '<bucket>'}: {status} {body[:200]!r}")
            pages += 1
            root = ET.fromstring(body)
            last_key = ""
            for item in root.findall("./{*}Contents"):
                key = item.findtext("./{*}Key")
                size = item.findtext("./{*}Size")
                if not key:
                    continue
                last_key = key
                if stop_after is not None and key > stop_after:
                    continue
                try:
                    size = int(size or "0")
                except ValueError:
                    size = 0
                objects[key] = {
                    "size": size,
                    "etag": (item.findtext("./{*}ETag") or "").strip('"'),
                    "last_modified": item.findtext("./{*}LastModified") or "",
                }
            truncated = (root.findtext("./{*}IsTruncated") or "").lower() == "true"
            token = root.findtext("./{*}NextContinuationToken")
            if not quiet:
                print(
                    f"listed {len(objects)} remote objects under {prefix or '<bucket>'} "
                    f"({pages} page(s))",
                    flush=True,
                )
            # Keys arrive in ascending order, so a page reaching stop_after ends the range.
            if not truncated or not token or (stop_after is not None and last_key >= stop_after):
                break
        return objects


def load_manifest():
    manifest = load_json(MANIFEST_PATH, {}) or {}
    objects = manifest.get("objects")
    if not isinstance(objects, dict):
        objects = {}
    return objects


def write_manifest(cfg, objects):
    data = {
        "version": 2,
        "bucket": cfg.get("bucket") or DEFAULT_BUCKET,
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "objects": objects,
    }
    write_json(MANIFEST_PATH, data, indent=2)


def list_key_ranges(prefix, known_keys, per_range=None):
    """Cut a prefix into ranges of about one LIST page each, at known key boundaries.

    Ranges are (start_after, stop_after]: the first opens at the start of the prefix and
    the last is open-ended, so together they cover every remote key, known locally or not.
    """
    per_range = per_range or LIST_PAGE_SIZE
    prefix = prefix.strip("/")
    scope = prefix + "/" if prefix else ""
    known = sorted({key for key in known_keys if key.startswith(scope)})
    bounds = known[per_range - 1::per_range]
    return [(prefix, start, stop) for start, stop in zip([None] + bounds, bounds + [None])]


def list_remote_objects(client, prefixes, known_keys=(), workers=1):
    # One page takes seconds on a slow route and continuation tokens only go one page at
    # a time, so list page-sized key ranges side by side instead.
    ranges = [job for prefix in prefixes for job in list_key_ranges(prefix, known_keys)]
    remote = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(int(workers), len(ranges)))) as pool:
        futures = [
            pool.submit(client.list_objects_v2, prefix, start_after=start, stop_after=stop, quiet=True)
            for prefix, start, stop in ranges
        ]
        try:
            for done, future in enumerate(concurrent.futures.as_completed(futures), 1):
                remote.update(future.result())
                print(f"listed {len(remote)} remote objects ({done}/{len(ranges)} ranges)", flush=True)
        except BaseException:
            # An incomplete listing must never drive uploads: stop queued ranges and fail.
            for future in futures:
                future.cancel()
            raise
    return remote


def remote_needs_upload(remote_objects, manifest_objects, key, path, sha, local_size=None):
    if local_size is None:
        local_size = path.stat().st_size
    remote = remote_objects.get(key)
    manifest = manifest_objects.get(key) or {}
    if not remote:
        return True, f"missing remote object, local size {local_size}"
    remote_size = remote.get("size")
    if remote_size != local_size:
        return True, f"size changed, remote {remote_size}, local {local_size}"
    if manifest.get("sha256") and manifest.get("sha256") != sha:
        return True, "local sha256 changed since last successful sync"
    if manifest.get("sha256") == sha:
        return False, "same size and local sha256 unchanged"
    return False, "same size"


def verify_reused_media(client, skipped, workers, registry):
    """同长度不能证明是同一份图。仅复核可能与下架内容等长的跳过项，三种媒体入口共用。"""
    if not skipped:
        return
    registry = registry or publish_takedowns.load_registry()
    targets = []
    for key, info in skipped.items():
        publish_takedowns.check_sync_reference(registry, key, info["sha256"])
        if info["size"] in registry.sizes or None in registry.sizes:
            targets.append(key)
    if not targets:
        return

    def check(key):
        info = skipped[key]
        status, headers, _ = client.head(key)
        digest = headers.get("x-amz-meta-sha256")
        if status != 200 or headers.get("content-length") != str(info["size"]) or not digest:
            raise RuntimeError(f"无法核对远端复用媒体的长度和完整 SHA-256，停止同步：{key}")
        publish_takedowns.check_sync_reference(registry, key, digest)
        if digest != info["sha256"]:
            raise RuntimeError(f"远端复用媒体与本地内容不同，停止同步：{key}")

    limit = max(1, min(workers, len(targets)))
    print(f"核验 {len(targets)} 个与下架记录等长的远端复用对象", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=limit) as pool:
        for start in range(0, len(targets), limit * 2):
            list(pool.map(check, targets[start:start + limit * 2]))
    publish_takedowns.require_unchanged(registry)


def put_file_with_retries(client, key, path, sha, cache_control, retries, base_delay, log_retry=None):
    attempts = max(1, int(retries) + 1)
    for attempt in range(1, attempts + 1):
        try:
            status, headers, body = client.put_file(key, path, sha, cache_control)
        except Exception as ex:
            if attempt >= attempts:
                raise
            wait = retry_delay(base_delay, attempt)
            if log_retry:
                log_retry(f"retry {attempt}/{attempts - 1} {key}: {describe_request_error(ex)}; wait {wait:.1f}s")
            if wait:
                time.sleep(wait)
            continue

        if status in (200, 201):
            return status, headers, body, attempt
        if status not in RETRYABLE_UPLOAD_STATUSES or attempt >= attempts:
            return status, headers, body, attempt

        wait = retry_delay(base_delay, attempt)
        if log_retry:
            log_retry(f"retry {attempt}/{attempts - 1} {key}: status {status}; wait {wait:.1f}s")
        if wait:
            time.sleep(wait)

    raise AssertionError("unreachable")


def sync_strings_assets(args, cfg, assets, expected_registry=None):
    if not assets:
        return {"checked": 0, "upload": 0, "skip": 0, "fail": 0}, []

    client = R2Client(request_config(cfg, args))
    cache_control = cfg.get("cache_control") or "public, max-age=31536000, immutable"
    workers = max(1, int(getattr(args, "workers", None) or cfg.get("upload_workers") or DEFAULT_UPLOAD_WORKERS))
    retries = max(0, int(getattr(args, "retries", None) if getattr(args, "retries", None) is not None else cfg.get("upload_retries", DEFAULT_UPLOAD_RETRIES)))
    retry_base_delay = float(
        getattr(args, "retry_base_delay", None)
        if getattr(args, "retry_base_delay", None) is not None
        else cfg.get("retry_base_delay", DEFAULT_RETRY_BASE_DELAY)
    )
    counts = {"checked": 0, "upload": 0, "skip": 0, "fail": 0}
    failures = []
    lock = threading.Lock()

    print("listing remote strings images", flush=True)
    remote_objects = client.list_objects_v2("images/strings")
    print(f"remote strings objects: {len(remote_objects)}", flush=True)

    manifest_objects = load_manifest()
    next_manifest = {}

    pending = []
    for kind, cid, filename, path, sha in assets:
        key = upload_key(cfg, kind, cid, filename)
        counts["checked"] += 1
        try:
            needs_upload, reason = remote_needs_upload(remote_objects, manifest_objects, key, path, sha)
        except Exception as ex:
            counts["fail"] += 1
            failures.append(f"{key}: {ex}")
            continue
        if not needs_upload:
            counts["skip"] += 1
            next_manifest[key] = manifest_entry(path, sha)
            continue
        counts["upload"] += 1
        if args.dry_run or args.check_only:
            print(f"would upload {key}: {reason}")
            continue
        pending.append((key, path, sha))

    if not (args.dry_run or args.check_only):
        verify_reused_media(client, next_manifest, workers, expected_registry)
    if pending:
        check_pending_uploads(pending, expected_registry)
        print(f"uploading {len(pending)} strings image(s) with {workers} worker(s), {retries} retries", flush=True)
        done = [0]

        def _upload(item):
            key, path, sha = item
            def _log_retry(message):
                with lock:
                    print(message, flush=True)
            try:
                status, _headers, body, attempts = put_file_with_retries(
                    client, key, path, sha, cache_control, retries, retry_base_delay, log_retry=_log_retry,
                )
                if status not in (200, 201):
                    with lock:
                        counts["fail"] += 1
                        failures.append(f"{key}: {status} {body[:200]!r}")
                else:
                    with lock:
                        next_manifest[key] = manifest_entry(path, sha)
            except Exception as ex:
                with lock:
                    counts["fail"] += 1
                    failures.append(f"{key}: {describe_request_error(ex)}")
            finally:
                with lock:
                    done[0] += 1
                    n, nfail = done[0], counts["fail"]
                if n % UPLOAD_PROGRESS_EVERY == 0 or n == len(pending):
                    print(f"strings upload: {n}/{len(pending)}, fail {nfail}", flush=True)

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(_upload, pending))

    if not args.dry_run and not args.check_only and not failures:
        full_manifest = load_manifest()
        full_manifest.update(next_manifest)
        write_manifest(cfg, full_manifest)

    return counts, failures


def sync_assets(args, cfg, assets, manifest_objects=None, local_meta=None, card_report=None, expected_registry=None):
    """Upload changed assets. Card images are optional: they are counted in
    `card_report` (checked/upload/skip/fail/failures) instead of `counts`, and their
    failures never block the data release or the manifest write."""
    client = R2Client(request_config(cfg, args))
    image_prefix = cfg["image_prefix"]
    original_prefix = cfg["original_prefix"]
    card_prefix = card_images.PREFIX
    card_counts = {"checked": 0, "upload": 0, "skip": 0, "fail": 0}
    card_failures = []
    card_keys = set()
    cache_control = cfg.get("cache_control") or "public, max-age=31536000, immutable"
    workers = max(1, int(getattr(args, "workers", None) or cfg.get("upload_workers") or DEFAULT_UPLOAD_WORKERS))
    retries = max(0, int(getattr(args, "retries", None) if getattr(args, "retries", None) is not None else cfg.get("upload_retries", DEFAULT_UPLOAD_RETRIES)))
    retry_base_delay = float(
        getattr(args, "retry_base_delay", None)
        if getattr(args, "retry_base_delay", None) is not None
        else cfg.get("retry_base_delay", DEFAULT_RETRY_BASE_DELAY)
    )
    counts = {"checked": 0, "upload": 0, "skip": 0, "fail": 0}
    failures = []
    manifest_objects = manifest_objects or {}
    local_meta = local_meta or {}
    next_manifest = {}
    lock = threading.Lock()
    planned = []
    for kind, cid, filename, path, sha in assets:
        key = upload_key(cfg, kind, cid, filename)
        if kind == "card":
            card_keys.add(key)
        planned.append((key, path, sha))
    prefixes = sorted({image_prefix, original_prefix} | ({card_prefix} if card_keys else set()))

    print("listing remote objects", flush=True)
    remote_objects = list_remote_objects(client, prefixes, [key for key, _path, _sha in planned], workers)
    print(f"remote objects loaded: {len(remote_objects)}", flush=True)

    # Pass 1 (in-memory, fast): diff local vs remote/manifest -> decide skip vs upload.
    pending = []
    for key, path, sha in planned:
        tally = card_counts if key in card_keys else counts
        tally["checked"] += 1
        # Reuse the scan's stat only when it describes the bytes that were hashed.
        meta = local_meta.get(key)
        if not meta or meta.get("sha256") != sha:
            meta = None
        try:
            needs_upload, reason = remote_needs_upload(
                remote_objects, manifest_objects, key, path, sha, meta["size"] if meta else None
            )
        except Exception as ex:
            tally["fail"] += 1
            (card_failures if key in card_keys else failures).append(f"{key}: {ex}")
            continue
        if not needs_upload:
            tally["skip"] += 1
            next_manifest[key] = dict(meta) if meta else manifest_entry(path, sha)
            if args.verbose:
                print(f"skip {key}: {reason}")
            continue
        tally["upload"] += 1
        if args.dry_run or args.check_only:
            if args.verbose or key not in card_keys:
                print(f"would upload {key}: {reason}")
            continue
        pending.append((key, path, sha, meta))

    # Pass 2 (parallel): upload only the files that actually need it.
    if not (args.dry_run or args.check_only):
        verify_reused_media(client, next_manifest, workers, expected_registry)
    if pending:
        check_pending_uploads(pending, expected_registry)
        print(
            f"uploading {len(pending)} object(s) with {workers} parallel worker(s), "
            f"{retries} retries",
            flush=True,
        )
        done = [0]

        def _upload(item):
            key, path, sha, meta = item
            def _log_retry(message):
                with lock:
                    print(message, flush=True)

            try:
                status, _headers, body, attempts = put_file_with_retries(
                    client,
                    key,
                    path,
                    sha,
                    cache_control,
                    retries,
                    retry_base_delay,
                    log_retry=_log_retry,
                )
                if status not in (200, 201):
                    with lock:
                        (card_counts if key in card_keys else counts)["fail"] += 1
                        (card_failures if key in card_keys else failures).append(
                            f"upload failed {key} after {attempts} attempt(s): {status} {body[:200]!r}")
                else:
                    with lock:
                        # put_file re-hashed the bytes it sent, so the scan's entry still holds.
                        next_manifest[key] = dict(meta) if meta else manifest_entry(path, sha)
                        if attempts > 1:
                            print(f"uploaded {key} after {attempts} attempts", flush=True)
                    if args.verbose:
                        print(f"uploaded {key}")
            except Exception as ex:
                with lock:
                    (card_counts if key in card_keys else counts)["fail"] += 1
                    (card_failures if key in card_keys else failures).append(f"{key}: {describe_request_error(ex)}")
            finally:
                with lock:
                    done[0] += 1
                    n, nfail = done[0], counts["fail"] + card_counts["fail"]
                if n % UPLOAD_PROGRESS_EVERY == 0 or n == len(pending):
                    print(f"upload progress: {n}/{len(pending)}, fail {nfail}", flush=True)

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(_upload, pending))

    if not args.dry_run and not args.check_only and not failures:
        full_manifest = {
            key: value
            for key, value in load_manifest().items()
            if key.startswith("images/strings/")
        }
        full_manifest.update(next_manifest)
        write_manifest(cfg, full_manifest)
        print(f"local sync manifest updated: {MANIFEST_PATH.name}", flush=True)

    if card_report is not None:
        card_report.update(card_counts, planned=len(card_keys), failures=card_failures)
    return counts, failures


def write_scanned_json(path, data, indent, revisions):
    if revisions is None:
        write_json(path, data, indent=indent)
        return
    name = path.relative_to(DATA_DIR).as_posix()
    digest = write_json(path, data, indent=indent, expected=revisions.get(name))
    # cardPrefix 要等上传完成后才写，不能把刚读到的其他进程的修改当成本次写入。
    revisions[name] = digest


def write_media(cfg, dry_run=False, card_prefix=None, *, revisions=None):
    media = media_from_config(cfg, card_prefix)
    if dry_run:
        return False
    before = load_json(MEDIA_PATH, {}) or {}
    if before != media:
        write_scanned_json(MEDIA_PATH, media, 2, revisions)
        return True
    return False


def verify_missing_media(client, keys, workers=DEFAULT_UPLOAD_WORKERS, registry=None):
    """A missing local cache is only a warning when the referenced R2 bytes exist.

    Read one byte rather than trusting a local manifest or object listing. Explicit
    original references are required; entries with no original remain a warning.
    """
    def check(key):
        try:
            status, headers, body = client.get(key, byte_range="bytes=0-0")
            if status not in (200, 206) or not body:
                return f"required media is not readable: {key} (status {status})"
            if registry is not None:
                # 206 的 Content-Length 只是返回片段的大小，整件长度取自 Content-Range。
                match = re.fullmatch(r"bytes 0-0/(\d+)", headers.get("content-range", ""), re.I)
                size = len(body) if status == 200 else int(match[1]) if match else None
                digest = headers.get("x-amz-meta-sha256") or None
                if not digest and registry.sizes and (not size or None in registry.sizes or size in registry.sizes):
                    return f"缺少远端媒体的完整 SHA-256，无法排除已下架内容：{key}"
                publish_takedowns.check_sync_reference(registry, key, digest)
        except Exception as ex:
            return f"required media verification failed: {key}: {describe_request_error(ex)}"
        return None
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(workers))) as pool:
        return [failure for failure in pool.map(check, sorted(keys)) if failure]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="Report work without writing metadata or uploading.")
    parser.add_argument("--metadata-only", action="store_true", help="Only update JSON metadata and media.json; do not contact R2.")
    parser.add_argument("--check-only", action="store_true", help="Check that configured R2 objects exist; do not upload.")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--workers", type=int, default=None,
                        help="Parallel upload workers (default %d)." % DEFAULT_UPLOAD_WORKERS)
    parser.add_argument("--retries", type=int, default=None,
                        help="Retry failed uploads this many times (default %d)." % DEFAULT_UPLOAD_RETRIES)
    parser.add_argument("--retry-base-delay", type=float, default=None,
                        help="Initial retry backoff in seconds, doubling up to %.0f (default %.1f)."
                        % (MAX_RETRY_DELAY, DEFAULT_RETRY_BASE_DELAY))
    parser.add_argument("--request-timeout", type=float, default=None,
                        help="Seconds an R2 connection may stall before the request is retried (default %.0f)."
                        % DEFAULT_REQUEST_TIMEOUT)
    parser.add_argument("--request-retries", type=int, default=None,
                        help="Retry transient R2 request failures this many times (default %d)." % DEFAULT_REQUEST_RETRIES)
    args = parser.parse_args()

    try:
        return run_sync(args)
    except (OSError, RuntimeError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 1


def run_sync(args):
    uploading = not (args.metadata_only or args.dry_run or args.check_only)
    registry = publish_takedowns.load_registry() if uploading else None
    deferred_writes = None if args.dry_run else []
    revisions = None
    card_dir = ROOT / "site/cards"
    if registry is not None:
        # Directory entries are inspected without following Windows junctions.
        publish_takedowns.local_path(MANIFEST_PATH)
        for folder in (THUMB_DIR, ORIG_DIR, card_dir):
            for _ in publish_takedowns.local_files(folder, required=False):
                pass
        original_data = {}
        for name in publish_takedowns.local_files(DATA_DIR):
            path = Path(name)
            if path.suffix.lower() == ".json":
                body = path.read_bytes()
                original_data[path.relative_to(DATA_DIR).as_posix()] = {
                    "size": len(body), "sha256": hashlib.sha256(body).hexdigest(),
                }
        if publish_takedowns.frozen_snapshot(registry, {"files": original_data}):
            raise RuntimeError("停止同步：原始数据快照命中冻结版本")
        revisions = {name: meta["sha256"] for name, meta in original_data.items()}
    elif deferred_writes is not None:
        # 仅更新元数据和只检查模式也可能回写尺寸。只锁定会参与回写的顶层输入。
        revisions = {path.name: sha256_hex(publish_takedowns.local_path(path))
                     for path in DATA_DIR.glob("*.json")}

    need_cfg = not args.metadata_only and not args.dry_run
    cfg = load_config(required=need_cfg)
    apply_metadata = not args.dry_run
    manifest_objects = load_manifest()
    local_meta = {}
    missing_keys = set()
    card_jobs = []
    assets, issues, changed_files, hash_stats = collect_assets(
        apply_metadata=apply_metadata,
        cfg=cfg,
        manifest_objects=manifest_objects,
        local_meta=local_meta,
        missing_keys=missing_keys,
        card_jobs=None if args.metadata_only else card_jobs,
        registry=registry,
        deferred_writes=deferred_writes,
    )

    strings_assets = collect_strings_assets()
    if registry is not None:
        check_sync_assets(registry, cfg, assets, local_meta)
        check_sync_assets(registry, cfg, strings_assets, local_meta)
        for key in missing_keys:
            publish_takedowns.check_sync_reference(registry, key)

    card_stats, card_issues = None, []
    if not args.metadata_only:
        card_ready, card_issues, card_stats = card_images.ensure_cards(
            card_jobs, generate=not (args.dry_run or args.check_only), card_dir=card_dir)
        cards = collect_card_assets(card_ready, manifest_objects, local_meta, hash_stats)
        if registry is not None:
            check_sync_assets(registry, cfg, cards, local_meta)
        assets.extend(cards)

    offline = args.dry_run and not all(cfg.get(k) for k in ("account_id", "access_key_id", "secret_access_key", "bucket"))
    if missing_keys and not args.metadata_only and not offline:
        failures = verify_missing_media(R2Client(request_config(cfg, args)), missing_keys,
                                        args.workers or cfg.get("upload_workers") or DEFAULT_UPLOAD_WORKERS,
                                        registry=registry)
        for failure in failures:
            print(f"- {failure}")
        if failures:
            print("required media unavailable; data publication must stop.")
            return 1

    if registry is not None:
        publish_takedowns.require_unchanged(registry)
    if deferred_writes is not None:
        # A remote cache check can outlast an edit. Do not write old metadata over
        # a newer book, index or media configuration.
        for path in [*changed_files, MEDIA_PATH]:
            require_original(path, revisions.get(path.relative_to(DATA_DIR).as_posix()))
        for path, value, indent in deferred_writes:
            write_scanned_json(path, value, indent, revisions)
        deferred_writes.clear()

    media_changed = False
    if not args.dry_run:
        media_changed = write_media(cfg, revisions=revisions)

    print("R2 sync scan")
    print(f"codex assets found: {len(assets)}")
    print(f"strings images: {len(strings_assets)}")
    print(f"issues: {len(issues)}")
    print(f"hash cache: hit {hash_stats['hit']}, miss {hash_stats['miss']}")
    for issue in issues[:30]:
        print(f"- {issue}")
    if len(issues) > 30:
        print(f"... {len(issues) - 30} more issue(s)")
    if changed_files:
        print(f"metadata files updated: {len(changed_files)}")
    if media_changed:
        print("media config updated: site/data/media.json")
    if card_stats is not None:
        print("card images: " + ", ".join(f"{key} {value}" for key, value in card_stats.items()))
        for issue in card_issues[:10]:
            print(f"- {issue}")
        if len(card_issues) > 10:
            print(f"... {len(card_issues) - 10} more card issue(s)")

    if args.metadata_only:
        print("metadata-only mode complete.")
        return 0 if not issues else 2

    if offline:
        print("dry-run skipped remote checks because r2_config.json is incomplete.")
        return 0 if not issues else 2

    card_report = {}
    counts, failures = sync_assets(args, cfg, assets, manifest_objects=manifest_objects, local_meta=local_meta,
                                   card_report=card_report, expected_registry=registry)
    print("remote sync")
    for key in ("checked", "upload", "skip", "fail"):
        print(f"{key}: {counts[key]}")
    if card_report.get("planned"):
        print("card sync")
        for key in ("checked", "upload", "skip", "fail"):
            print(f"{key}: {card_report[key]}")
        for failure in card_report["failures"][:10]:
            print(f"- {failure}")
        if card_report["fail"]:
            print("some card images are not on R2; those cards keep the thumbnail until the next sync.")
    cards_complete = (
        not args.dry_run and not args.check_only and card_stats is not None
        and card_report.get("planned") and not card_report["fail"] and not card_stats["failed"]
    )
    if cards_complete and write_media(cfg, card_prefix=card_images.PREFIX, revisions=revisions):
        print(f"media config updated: cardPrefix {card_images.PREFIX}")

    strings_counts, strings_failures = sync_strings_assets(args, cfg, strings_assets, expected_registry=registry)
    if registry is not None:
        publish_takedowns.require_unchanged(registry)
    print("strings sync")
    for key in ("checked", "upload", "skip", "fail"):
        print(f"{key}: {strings_counts[key]}")

    all_failures = failures + strings_failures
    for failure in all_failures[:20]:
        print(f"- {failure}")
    if len(all_failures) > 20:
        print(f"... {len(all_failures) - 20} more failure(s)")
    if all_failures:
        return 1
    if args.check_only and (counts["upload"] or strings_counts["upload"]):
        print("check-only found missing or changed remote objects.")
        return 1
    return 0 if not issues else 2


if __name__ == "__main__":
    sys.exit(main())
