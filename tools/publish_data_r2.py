# -*- coding: utf-8 -*-
"""Publish site/data JSON as an immutable, atomic R2 release."""

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import http.client
import json
import re
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path

try:
    from . import r2_data_protocol as cas
    from . import publish_history as history, publish_takedowns as guard
    from .r2_data_snapshot import frozen_data_directory
    from .build_artist_styles import validate_style_data
    from .build_share_index import book_gate_issue, rating_issue
    from .codex_note_pack import resolve_entry_note
except ImportError:
    import r2_data_protocol as cas
    import publish_history as history
    import publish_takedowns as guard
    from r2_data_snapshot import frozen_data_directory
    from build_artist_styles import validate_style_data
    from build_share_index import book_gate_issue, rating_issue
    from codex_note_pack import resolve_entry_note

try:
    from .sync_r2 import (
        DEFAULT_RETRY_BASE_DELAY,
        DEFAULT_UPLOAD_RETRIES,
        R2Client,
        RETRYABLE_UPLOAD_STATUSES,
        describe_request_error,
        guess_type,
        load_config,
        request_config,
        retry_delay,
    )
except ImportError:
    from sync_r2 import (
        DEFAULT_RETRY_BASE_DELAY,
        DEFAULT_UPLOAD_RETRIES,
        R2Client,
        RETRYABLE_UPLOAD_STATUSES,
        describe_request_error,
        guess_type,
        load_config,
        request_config,
        retry_delay,
    )


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "site" / "data"
SCHEMA_VERSION = 1
DEFAULT_SITE_ORIGIN = "https://novelai.quicktagcloud.com"
# 选择器认识的类型；多出来的只提示、不拦发布。
KNOWN_CODEX_TYPES = {"codex", "string", "composition", "pack"}
DEFAULT_DATA_PREFIX = "data"
RELEASE_CACHE_CONTROL = "public, max-age=31536000, immutable"
POINTER_CACHE_CONTROL = "no-store"
# Release files are small and independent; the pointer still waits for all of them.
DEFAULT_RELEASE_WORKERS = 8
RELEASE_PROGRESS_EVERY = 8
RELEASE_RE = re.compile(r"^r-[0-9a-f]{20}$")
REQUIRED_FILES = {
    "about.json",
    "announcements.json",
    "codexes.json",
    "media.json",
    "share-index.json",
    "strings.json",
    "strings_index.json",
    "updates.json",
}


@dataclass(frozen=True)
class ReleaseFile:
    relative_path: str
    path: Path
    size: int
    sha256: str


@dataclass(frozen=True)
class ReleasePlan:
    release: str
    content_hash: str
    files: tuple
    manifest: dict
    manifest_bytes: bytes


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def sha256_bytes(value):
    return hashlib.sha256(value).hexdigest()


def sha256_path(path):
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_prefix(value):
    value = str(value or DEFAULT_DATA_PREFIX).strip().strip("/")
    if not value or ".." in value.split("/"):
        raise ValueError("data_prefix must be a safe, non-empty R2 prefix")
    return value


def normalize_release(value):
    value = str(value or "").strip()
    if not RELEASE_RE.fullmatch(value):
        raise ValueError(f"invalid release id: {value!r}")
    return value


def safe_release(value):
    """把不可信来源（远端指针）的 release 洗成合法值或空串，不抛异常。"""
    value = str(value or "").strip()
    return value if RELEASE_RE.fullmatch(value) else ""


def previous_release_for(current_pointer, release):
    """算回滚目标：换版时记住刚才那版；重发同一版时保留原有回滚目标，别把回滚网抹掉。"""
    pointer = current_pointer if isinstance(current_pointer, dict) else {}
    current = safe_release(pointer.get("release"))
    if current and current != release:
        return current
    carried = safe_release(pointer.get("previousRelease"))
    return carried if carried != release else ""


def same_json_value(a, b):
    # Python 的 True == 1 和 False == 0 不能用于逐图原图标识、备注模板下标等 JSON 字段。
    if type(a) is not type(b):
        # JSON.stringify 会把 1.0 写作 1，两者同属 JSON 数字。
        return type(a) in (int, float) and type(b) in (int, float) and a == b
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same_json_value(value, b[key]) for key, value in a.items())
    if isinstance(a, list):
        return len(a) == len(b) and all(same_json_value(x, y) for x, y in zip(a, b))
    return a == b


def matches_book_part(name, part, book):
    # 分片是同版整本的原文子集。即使来源指纹正确，旧分级、错位、手改正文也不能混进发布。
    number = part.get("part")
    if (not same_json_value(part.get("partSchema"), 1) or type(number) is not int or not 0 <= number < 32
            or name != f"heads/{book['id']}.p1-{number}.json" or not isinstance(part.get("rows"), list)
            or not same_json_value(part.get("book"), {k: v for k, v in book.items() if k != "entries"})):
        return False
    entries = book.get("entries")
    if not isinstance(entries, list):
        return False
    previous = -1
    for row in part["rows"]:
        if (not isinstance(row, list) or len(row) != 2 or type(row[0]) is not int
                or not previous < row[0] < len(entries) or not same_json_value(row[1], entries[row[0]])):
            return False
        previous = row[0]
    return True


def matches_first_screen(name, head, book, positions):
    """对照整书校验实际会被前端合入的原文。目录、排序和排期另由 Node 生成器复算。"""
    if (not same_json_value(head.get("headSchema"), 1)
            or name not in {f"heads/{book['id']}.json", f"heads/{book['id']}.post.json"}
            or not same_json_value(head.get("book"), {k: v for k, v in book.items() if k not in ("entries", "noteTemplates")})
            or not isinstance(head.get("entries"), list) or not isinstance(head.get("tiers"), dict)
            or not head["tiers"] or not isinstance(positions, dict)):
        return False
    entries = book["entries"]
    selected = set()
    for rows in (head["entries"], head.get("featuredEntries", [])):
        if not isinstance(rows, list):
            return False
        previous = -1
        for row in rows:
            key = row.get("id") if isinstance(row, dict) else None
            if not isinstance(key, str) or key in selected or positions.get(key, -1) <= previous:
                return False
            selected.add(key)
            previous = positions[key]
            expected = entries[previous].copy()
            note = resolve_entry_note(expected.pop("note", None), book.get("noteTemplates"))
            if note:
                expected["note"] = note
            if not same_json_value(expected, row):
                return False
    if "featured" in head or head.get("featuredEntries"):
        schedule = head.get("featured")
        if (not isinstance(schedule, dict) or type(schedule.get("from")) is not int
                or not isinstance(schedule.get("days"), list) or not schedule["days"]):
            return False
        scheduled = set()
        for day in schedule["days"]:
            if not isinstance(day, list) or not day or any(not isinstance(k, str) or k not in selected for k in day):
                return False
            scheduled.update(day)
        if any(row["id"] not in scheduled for row in head.get("featuredEntries", [])):
            return False
    covered = set()
    for tier in head["tiers"].values():
        members = tier.get("members") if isinstance(tier, dict) else None
        if (not isinstance(members, list) or any(type(i) is not int or not 0 <= i < len(head["entries"]) for i in members)
                or members != sorted(set(members)) or (tier.get("visible") and not members)):
            return False
        covered.update(members)
    return len(covered) == len(head["entries"])


def validate_book(meta, body):
    cid = meta["id"]
    filename = f"{cid}.json"
    if not isinstance(body, dict) or body.get("id") != cid:
        raise ValueError(f"codex file id mismatch: {filename}")
    if issue := book_gate_issue(meta, body):
        raise ValueError(f"{filename} {issue}")
    if not isinstance(body.get("entries", []), list):
        raise ValueError(f"{filename} entries 结构异常")
    for position, row in enumerate(body.get("entries", []), 1):
        if isinstance(row, dict) and (issue := rating_issue(row)):
            raise ValueError(f"{filename} 第 {position} 条 {issue}")


def matches_head(name, head, book, hashes, positions):
    """发布可跳过失配的预生成文件，历史激活不能修改清单。两者使用同一份匹配规则。"""
    if not isinstance(book, dict) or not isinstance(head, dict):
        return False
    cid = head.get("id")
    source = head.get("source")
    if (not isinstance(cid, str) or book.get("id") != cid or not isinstance(source, dict)
            or f"{cid}.json" not in source
            or not all(path in hashes and hashes[path] == digest for path, digest in source.items())):
        return False
    if ".p1-" in name or "partSchema" in head:
        return matches_book_part(name, head, book)
    if cid not in positions:
        entries = book.get("entries", [])
        index_by_id = {row["id"]: i for i, row in enumerate(entries)
                       if isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"]}
        positions[cid] = index_by_id if len(index_by_id) == len(entries) else None
    return matches_first_screen(name, head, book, positions[cid])


def collect_release_files(data_dir=DATA_DIR):
    data_dir = Path(data_dir).resolve()
    paths = sorted(data_dir.rglob("*.json"))

    relative = {path.relative_to(data_dir).as_posix(): path for path in paths}
    missing = sorted(REQUIRED_FILES - set(relative))
    if missing:
        raise ValueError("missing required data files: " + ", ".join(missing))

    parsed = {}
    files = []
    for name, path in sorted(relative.items()):
        try:
            parsed[name] = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError) as ex:
            raise ValueError(f"invalid JSON {name}: {ex}") from ex
        files.append(ReleaseFile(name, path, path.stat().st_size, sha256_path(path)))

    index = parsed.get("codexes.json")
    if not isinstance(index, list):
        raise ValueError("codexes.json must contain an array")
    unknown_types = sorted({str(item.get("type") or "codex") for item in index if isinstance(item, dict)} - KNOWN_CODEX_TYPES)
    if unknown_types:
        # 只提示不拦：选择器不认识的类型会让那本书哪一栏都不显示，但发不发由维护者决定。
        print("WARNING: 选择器未注册的类型 " + ", ".join(unknown_types) + "；这些书在前端不会出现在任何分类下", file=sys.stderr)
    seen = set()
    for item in index:
        cid = str(item.get("id") or "") if isinstance(item, dict) else ""
        if not cid or cid in seen:
            raise ValueError(f"codexes.json contains invalid or duplicate id: {cid!r}")
        seen.add(cid)
        filename = f"{cid}.json"
        if filename not in relative:
            raise ValueError(f"codex data file is missing: {filename}")
        validate_book(item, parsed[filename])

    styles = parsed.get("artist_styles.json")
    # 历史版本没有此目录。出现时须全部属于同一批词典，防止旧词条仍被误判为纯返图。
    if any(name.startswith("style_returns/") for name in relative):
        try:
            from .style_return_index import BOOKS, style_shards
        except ImportError:
            from style_return_index import BOOKS, style_shards
        expected = style_shards({cid + ".json": parsed[cid + ".json"] for cid in BOOKS if cid in seen})
        actual = {k: v for k, v in parsed.items() if k.startswith("style_returns/")}
        if not same_json_value(expected, actual):
            raise ValueError("style_returns 与本次画师词典不一致，请重新生成索引")
    if "artist_styles.json" in parsed:
        book_id = "artist_nai5_personal"
        book = parsed.get(book_id + ".json")
        if book_id not in seen or not isinstance(book, dict):
            raise ValueError("artist styles require the source book in the same release")
        validate_style_data(styles, book)
        count = (len(styles["artists"]) + styles["nearShard"] - 1) // styles["nearShard"]
        shard_names = [f"artist_styles_near/{styles['nearRevision']}/{i}.json" for i in range(count)]
        if any(name not in relative for name in shard_names):
            raise ValueError("artist style neighbor shard is missing")
        validate_style_data(styles, book, [relative[name].read_bytes() for name in shard_names])

    # heads/ 是从整本切出来的首屏开头。整本或画风资料改过而没重新生成时不能发：会先显示旧内容（含已下架的词条）。
    # 少了它页面照旧读整本，所以只提示、不拦发布。
    current = {item.relative_path: item.sha256 for item in files}
    positions = {}
    for name in [name for name in relative if name.startswith("heads/")]:
        head = parsed[name]
        cid = head.get("id") if isinstance(head, dict) else None
        if (isinstance(cid, str) and cid in seen
                and matches_head(name, head, parsed[cid + ".json"], current, positions)):
            continue
        print(f"WARNING: {name} 与本次数据对不上，这次不发布；运行 node tools/build_codex_heads.mjs 可重新生成", file=sys.stderr)
        files = [item for item in files if item.relative_path != name]

    share_index = parsed.get("share-index.json")
    share_codexes = share_index.get("codexes") if isinstance(share_index, dict) else None
    if not isinstance(share_codexes, dict):
        raise ValueError("share-index.json must contain a codexes object")
    for cid, entry in sorted(share_codexes.items()):
        if not isinstance(entry, dict) or (not entry.get("shareable") and not entry.get("titleOnly")):
            continue
        shard = f"share/{cid}.json"
        if shard not in relative:
            raise ValueError(f"share shard is missing for a shareable codex: {shard}")
        shard_doc = parsed.get(shard)
        if isinstance(shard_doc, dict) and shard_doc.get("buckets") is not None:
            bucket_count = shard_doc.get("buckets")
            bucket_ids = shard_doc.get("bucketIds")
            if (not isinstance(bucket_count, int) or isinstance(bucket_count, bool)
                    or not 1 <= bucket_count <= 256
                    or shard_doc.get("bucketHash") != "sha256-mod"
                    or not isinstance(bucket_ids, list)):
                raise ValueError(f"invalid bucketed share shard metadata: {shard}")
            for bucket_id in bucket_ids:
                if not isinstance(bucket_id, str) or not re.fullmatch(r"[0-9a-f]{2}", bucket_id):
                    raise ValueError(f"invalid share bucket id in {shard}: {bucket_id!r}")
                bucket_path = f"share/{cid}/{bucket_id}.json"
                if bucket_path not in relative:
                    raise ValueError(f"share bucket file is missing: {bucket_path}")
    return tuple(files)


def build_release_plan(data_dir=DATA_DIR):
    files = collect_release_files(data_dir)
    metadata = {item.relative_path: {"sha256": item.sha256, "size": item.size} for item in files}
    content_hash = guard.v1_content_hash(metadata)
    release = f"r-{content_hash[:20]}"
    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "release": release,
        "contentHash": content_hash,
        "files": metadata,
    }
    return ReleasePlan(release, content_hash, files, manifest, json_bytes(manifest))


def build_pointer(plan_or_manifest, previous_release="", published_at=None):
    release = normalize_release(plan_or_manifest["release"] if isinstance(plan_or_manifest, dict) else plan_or_manifest.release)
    content_hash = plan_or_manifest["contentHash"] if isinstance(plan_or_manifest, dict) else plan_or_manifest.content_hash
    published_at = published_at or dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    pointer = {
        "schemaVersion": SCHEMA_VERSION,
        "release": release,
        "contentHash": content_hash,
        "manifest": f"releases/{release}/manifest.json",
        "publishedAt": published_at,
        # Distinguish repeated same-release decisions within the same second (ABA).
        "operationId": uuid.uuid4().hex,
    }
    if previous_release and previous_release != release:
        pointer["previousRelease"] = normalize_release(previous_release)
    return pointer


class R2DataClient:
    def __init__(self, cfg):
        self.public_base = str(cfg.get("data_public_base_url") or cfg.get("public_base_url") or "").rstrip("/")
        self.site_origin = str(cfg.get("site_origin") or DEFAULT_SITE_ORIGIN).rstrip("/")
        self.media_root = ROOT
        self.raw = R2Client(request_config(cfg, argparse.Namespace(
            request_timeout=None,
            request_retries=None,
            retry_base_delay=None,
        )))
        self.retries = max(0, int(cfg.get("upload_retries", DEFAULT_UPLOAD_RETRIES)))
        self.retry_base_delay = float(cfg.get("retry_base_delay", DEFAULT_RETRY_BASE_DELAY))

    def _put_with_retries(self, callback, label):
        attempts = self.retries + 1
        for attempt in range(1, attempts + 1):
            try:
                status, headers, body = callback()
            except Exception as ex:
                if attempt >= attempts:
                    raise
                wait = retry_delay(self.retry_base_delay, attempt)
                print(f"upload retry {attempt}/{self.retries} {label}: {describe_request_error(ex)}; wait {wait:.1f}s",
                      flush=True)
                if wait:
                    time.sleep(wait)
                continue
            if status in (200, 201):
                return status, headers, body
            if status not in RETRYABLE_UPLOAD_STATUSES or attempt >= attempts:
                raise RuntimeError(f"upload failed {label}: {status} {body[:200]!r}")
            wait = retry_delay(self.retry_base_delay, attempt)
            print(f"upload retry {attempt}/{self.retries} {label}: status {status}; wait {wait:.1f}s", flush=True)
            if wait:
                time.sleep(wait)
        raise RuntimeError(f"upload failed {label}")

    def head_metadata(self, key):
        status, headers, body = self.raw.head(key)
        if status == 404:
            return None
        if status != 200:
            raise RuntimeError(f"HEAD failed {key}: {status} {body[:200]!r}")
        return {
            "size": int(headers.get("content-length") or 0),
            "sha256": headers.get("x-amz-meta-sha256") or "",
            "etag": headers.get("etag") or "",
            "cache_control": headers.get("cache-control") or "",
            "content_type": headers.get("content-type") or "",
        }

    def put_file(self, key, item, cache_control):
        return self._put_with_retries(
            lambda: self.raw.put_file(key, item.path, item.sha256, cache_control),
            key,
        )

    def copy_file(self, source_key, key, item, cache_control):
        return self._put_with_retries(
            lambda: self.raw.copy_object(source_key, key, item.sha256, guess_type(item.path), cache_control),
            key,
        )

    def put_bytes(self, key, body, cache_control):
        sha = sha256_bytes(body)
        return self._put_with_retries(
            lambda: self.raw.put_bytes(key, body, sha, "application/json; charset=utf-8", cache_control),
            key,
        )

    def create_bytes(self, key, body, cache_control):
        status, _headers, _response = self.raw.put_bytes(
            key, body, sha256_bytes(body), cas.JSON_TYPE, cache_control, if_none_match="*",
        )
        return status

    def get_bytes(self, key):
        status, _headers, body = self.raw.get(key)
        if status == 404:
            return None
        if status != 200:
            raise RuntimeError(f"GET failed {key}: {status}")
        return body

    def close(self):
        if hasattr(self.raw, "close"):
            self.raw.close()

    def get_json(self, key):
        value, _etag = self.get_json_snapshot(key)
        return value

    def check_history_public(self, prefix, frozen, manifest):
        """Historical activation must agree with the public and same-origin views."""
        plan = ReleasePlan(manifest["release"], manifest["contentHash"], (), manifest, b"")
        check_public_release(self.public_base, self.site_origin, prefix, plan)
        public = self.public_base if self.public_base.endswith("/" + prefix) else self.public_base + "/" + prefix
        for layout, (pointer, _etag) in frozen.items():
            if not pointer:
                continue
            path = "/current.json" if layout == "v1" else "/v2/current.json"
            for base in (public, self.site_origin + "/data"):
                request = urllib.request.Request(base + path, headers={
                    "Origin": self.site_origin, "Cache-Control": "no-cache",
                    "User-Agent": "NovelAI-Tag-Data-Publisher/1.0",
                })
                with urllib.request.urlopen(request, timeout=30) as response:
                    if cas.parse_json(response.read()) != pointer:
                        raise RuntimeError(f"{layout} 公网、同源代理与存储指针不一致，请重新核对")

    def get_json_snapshot(self, key):
        # The value and its validator must come from one GET, never GET + HEAD.
        status, headers, body = self.raw.get(key)
        if status == 404:
            return None, None
        if status != 200:
            raise RuntimeError(f"GET failed {key}: {status} {body[:200]!r}")
        try:
            return cas.parse_json(body), headers.get("etag")
        except (UnicodeError, ValueError) as ex:
            raise RuntimeError(f"invalid remote JSON {key}: {ex}") from ex

    def put_pointer(self, key, body, expected_etag):
        # A pointer is a decision, not an idempotent content upload. Do not retry
        # a conflict or an ambiguous transport result against a newer view.
        try:
            status, _headers, response_body = self.raw.put_bytes(
                key, body, sha256_bytes(body), "application/json; charset=utf-8", POINTER_CACHE_CONTROL,
                if_match=expected_etag, if_none_match="*" if expected_etag is None else None,
            )
        except Exception as ex:
            raise RuntimeError("current pointer write outcome unknown; check current release before retrying") from ex
        if status in (409, 412):
            raise RuntimeError("current pointer conflict; reload and review the active release before retrying")
        if status not in (200, 201):
            raise RuntimeError(f"current pointer write failed ({status}); check current release before retrying: {response_body[:200]!r}")


def pointer_snapshot(client, key):
    value, etag = client.get_json_snapshot(key)
    if value is None and etag is None:
        return {}, None
    if not isinstance(value, dict) or not value or not etag:
        raise RuntimeError("current pointer is invalid or has no ETag; refusing unconditional activation")
    return value, etag


def metadata_matches(remote, size, sha):
    return bool(remote and remote.get("size") == size and remote.get("sha256") == sha)


def object_matches(client, key, size, sha):
    return metadata_matches(client.head_metadata(key), size, sha)


def verify_object(client, key, size, sha):
    if not object_matches(client, key, size, sha):
        raise RuntimeError(f"remote verification failed: {key}")


def check_public_release(base_url, site_origin, data_prefix, plan, timeout=30, retries=3,
                         retry_base_delay=DEFAULT_RETRY_BASE_DELAY):
    if not base_url:
        raise RuntimeError("public_base_url or data_public_base_url is required for the public CORS check")
    public_data_base = base_url.rstrip("/")
    if not public_data_base.endswith("/" + data_prefix):
        public_data_base += "/" + data_prefix
    layout = "v2/releases" if plan.manifest.get("schemaVersion") == 2 else "releases"
    url = f"{public_data_base}/{layout}/{plan.release}/manifest.json"
    request = urllib.request.Request(
        url,
        headers={
            "Origin": site_origin,
            "Accept": "application/json",
            # Cloudflare may challenge Python urllib's default user agent even when
            # the public object and CORS policy are both valid.
            "User-Agent": "NovelAI-Tag-Data-Publisher/1.0",
        },
    )
    for attempt in range(1, retries + 2):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read()
                allow_origin = response.headers.get("Access-Control-Allow-Origin") or ""
            break
        except (OSError, http.client.IncompleteRead) as ex:
            # A non-retryable status means the release or custom domain is wrong: fail at once.
            transient = not isinstance(ex, urllib.error.HTTPError) or ex.code in RETRYABLE_UPLOAD_STATUSES
            if not transient or attempt > retries:
                raise RuntimeError(f"public release check failed: {url}: {describe_request_error(ex)}") from ex
            wait = retry_delay(retry_base_delay, attempt)
            print(f"public check retry {attempt}/{retries}: {describe_request_error(ex)}; wait {wait:.1f}s", flush=True)
            if wait:
                time.sleep(wait)
    if allow_origin not in ("*", site_origin):
        raise RuntimeError(f"R2 CORS does not allow {site_origin}: {allow_origin or '<missing>'}")
    remote = cas.parse_manifest_bytes(body) if plan.manifest.get("schemaVersion") == 2 else cas.parse_json(body)
    if remote != plan.manifest:
        raise RuntimeError("public manifest does not match the release just uploaded")


def copy_sources(client, data_prefix, plan, pointer=None):
    """Active-release files byte-identical to the plan, as relative path -> source key.

    Best effort: without a readable active manifest every file is simply uploaded.
    """
    try:
        if pointer is None:
            pointer = client.get_json(f"{data_prefix}/current.json") or {}
        source = safe_release(pointer.get("release"))
        if not source or source == plan.release:
            return {}
        files = load_remote_manifest(client, data_prefix, source)["files"]
    except Exception as ex:
        print(f"active release unreadable, uploading every file: {describe_request_error(ex)}", flush=True)
        return {}
    sources = {}
    for item in plan.files:
        meta = files.get(item.relative_path)
        if isinstance(meta, dict) and meta.get("sha256") == item.sha256 and meta.get("size") == item.size:
            sources[item.relative_path] = f"{data_prefix}/releases/{source}/{item.relative_path}"
    return sources


def copy_matches(client, key, item):
    # A copy must look exactly like an upload: bytes, and the headers put_file would set.
    remote = client.head_metadata(key)
    return (
        metadata_matches(remote, item.size, item.sha256)
        and remote.get("cache_control", RELEASE_CACHE_CONTROL) == RELEASE_CACHE_CONTROL
        and remote.get("content_type", guess_type(item.path)) == guess_type(item.path)
    )


def publish_file(client, key, item, source_key=None):
    """Put one release file and verify it; returns "skipped", "copied" or "uploaded"."""
    # HEAD 已经证明远端对象与本地 size+SHA 一致，跳过时不必再验一次。
    if metadata_matches(client.head_metadata(key), item.size, item.sha256):
        return "skipped"
    if source_key:
        # 未改动的文件让 R2 在服务端从当前版本复制，不再重传字节；复制结果同样逐对象核对。
        try:
            client.copy_file(source_key, key, item, RELEASE_CACHE_CONTROL)
            if copy_matches(client, key, item):
                return "copied"
            print(f"copy did not verify, uploading instead: {key}", flush=True)
        except Exception as ex:
            print(f"copy failed, uploading instead: {key}: {describe_request_error(ex)}", flush=True)
    client.put_file(key, item, RELEASE_CACHE_CONTROL)
    verify_object(client, key, item.size, item.sha256)
    return "uploaded"


def prepare_release(client, plan, data_prefix=DEFAULT_DATA_PREFIX, public_check=None,
                    workers=DEFAULT_RELEASE_WORKERS, expected_snapshot=None):
    data_prefix = normalize_prefix(data_prefix)
    current_key = f"{data_prefix}/current.json"
    previous, expected_etag = expected_snapshot if expected_snapshot is not None else pointer_snapshot(client, current_key)
    release_prefix = f"{data_prefix}/releases/{plan.release}"
    sources = copy_sources(client, data_prefix, plan, pointer=previous)
    counts = {"uploaded": 0, "copied": 0, "skipped": 0}
    total = len(plan.files)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(workers))) as pool:
        futures = [
            pool.submit(publish_file, client, f"{release_prefix}/{item.relative_path}", item,
                        sources.get(item.relative_path))
            for item in plan.files
        ]
        try:
            for done, future in enumerate(concurrent.futures.as_completed(futures), 1):
                counts[future.result()] += 1
                if done % RELEASE_PROGRESS_EVERY == 0 or done == total:
                    print(f"release files: {done}/{total} (uploaded {counts['uploaded']}, "
                          f"copied {counts['copied']}, skipped {counts['skipped']})", flush=True)
        except BaseException:
            # 任何一个文件失败都不写 manifest 和指针。
            for future in futures:
                future.cancel()
            raise

    manifest_key = f"{release_prefix}/manifest.json"
    manifest_sha = sha256_bytes(plan.manifest_bytes)
    if metadata_matches(client.head_metadata(manifest_key), len(plan.manifest_bytes), manifest_sha):
        counts["skipped"] += 1
    else:
        client.put_bytes(manifest_key, plan.manifest_bytes, RELEASE_CACHE_CONTROL)
        counts["uploaded"] += 1
        verify_object(client, manifest_key, len(plan.manifest_bytes), manifest_sha)

    if public_check:
        public_check(plan)

    return counts, (previous, expected_etag)


def activate_prepared_release(client, plan, data_prefix, frozen, skip_unchanged=False):
    previous, expected_etag = frozen
    current_key = f"{normalize_prefix(data_prefix)}/current.json"
    if skip_unchanged and previous.get("release") == plan.release:
        if pointer_snapshot(client, current_key) != frozen:
            raise RuntimeError("current pointer conflict during no-op verification")
        return {"pointer": previous, "unchanged": True}

    pointer = build_pointer(plan, previous_release=previous_release_for(previous, plan.release))
    pointer_bytes = json_bytes(pointer)
    client.put_pointer(current_key, pointer_bytes, expected_etag)
    remote_pointer = client.get_json(current_key) or {}
    if remote_pointer != pointer:
        raise RuntimeError("current pointer verification failed")
    return {"pointer": pointer}


def publish_release(client, plan, data_prefix=DEFAULT_DATA_PREFIX, public_check=None,
                    workers=DEFAULT_RELEASE_WORKERS):
    registry = guard.check_publish_plan(plan, getattr(client, "media_root", None))
    counts, frozen = prepare_release(client, plan, data_prefix, public_check, workers)
    guard.require_unchanged(registry)
    return {**counts, **activate_prepared_release(client, plan, data_prefix, frozen)}


def load_remote_manifest(client, data_prefix, release):
    release = normalize_release(release)
    key = f"{normalize_prefix(data_prefix)}/releases/{release}/manifest.json"
    manifest = client.get_json(key)
    if not isinstance(manifest, dict) or manifest.get("release") != release:
        raise RuntimeError(f"release manifest is missing or invalid: {release}")
    if not isinstance(manifest.get("files"), dict) or not manifest.get("contentHash"):
        raise RuntimeError(f"release manifest is incomplete: {release}")
    return manifest


def verify_manifest_files(client, data_prefix, release, manifest):
    for relative_path, meta in manifest["files"].items():
        key = f"{data_prefix}/releases/{release}/{relative_path}"
        verify_object(client, key, int(meta.get("size") or 0), str(meta.get("sha256") or ""))


def activate_release(client, data_prefix, release, expected_snapshot=None):
    result = history.change_release(client, data_prefix, "v1", release, expected_snapshot=expected_snapshot)
    if not result:
        raise RuntimeError("取消激活，未写入指针")
    return result["pointer"]


def check_current_release(client, data_prefix=DEFAULT_DATA_PREFIX):
    data_prefix = normalize_prefix(data_prefix)
    pointer = client.get_json(f"{data_prefix}/current.json")
    if not isinstance(pointer, dict):
        raise RuntimeError("current data pointer is missing")
    release = normalize_release(pointer.get("release"))
    manifest = load_remote_manifest(client, data_prefix, release)
    verify_manifest_files(client, data_prefix, release, manifest)
    return pointer, manifest


def v2_module():
    try:
        from . import publish_data_r2_v2
    except ImportError:
        import publish_data_r2_v2
    return publish_data_r2_v2


def build_v2_release_plan(data_dir=DATA_DIR):
    return v2_module().build_v2_release_plan(data_dir)


def publish_v2_release(*args, **kwargs):
    return v2_module().publish_v2_release(*args, **kwargs)


def activate_v2_release(*args, **kwargs):
    return v2_module().activate_v2_release(*args, **kwargs)


def publish_dual_release(*args, **kwargs):
    return v2_module().publish_dual_release(*args, **kwargs)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--publish", action="store_true", help="Upload and activate the local JSON release.")
    actions.add_argument("--check-current", action="store_true", help="Verify the active remote release.")
    actions.add_argument("--activate-release", metavar="RELEASE", help="Activate an existing release after validation.")
    actions.add_argument("--rollback", action="store_true", help="Activate current.json previousRelease.")
    actions.add_argument("--rollback-menu", action="store_true", help="Show both pointers and choose a single rollback.")
    parser.add_argument("--preview", action="store_true", help="Review a historical decision without writing.")
    parser.add_argument("--media-evidence", type=Path, help="Private exact-media evidence for a historical review.")
    parser.add_argument("--review-out", type=Path, help="With --preview, save a new local evidence template below output/.")
    parser.add_argument("--skip-public-check", action="store_true", help="Skip public custom-domain CORS verification.")
    parser.add_argument("--format", choices=("v1", "v2", "dual"), default=None,
                        help="Explicit release layout (remote publish otherwise uses config, default v1).")
    parser.add_argument("--data-dir", type=Path, default=None, help="Local JSON input; default site/data.")
    parser.add_argument("--local-store", type=Path, help="Use SQLite below project output; never load R2 configuration.")
    args = parser.parse_args(argv)

    historical = args.activate_release is not None or args.rollback or args.rollback_menu
    if historical and not args.rollback_menu and args.format not in ("v1", "v2"):
        raise ValueError("activate/rollback require an explicit single format")
    if historical and args.skip_public_check:
        raise ValueError("historical activation cannot skip public verification")
    if not historical and (args.preview or args.media_evidence):
        raise ValueError("--preview and --media-evidence require rollback or historical activation")
    if args.review_out and not args.preview:
        raise ValueError("--review-out requires --preview")
    local_action = not args.check_current and not historical
    requested = args.format or "v1"
    source = args.data_dir or DATA_DIR
    plan = (build_v2_release_plan(source) if requested == "v2" else
            (build_release_plan() if args.data_dir is None else build_release_plan(source))) if local_action else None
    if plan:
        total_size = sum(item.size for item in plan.files)
        print(f"release: {plan.release}")
        print(f"files: {len(plan.files)}")
        print(f"bytes: {total_size}")
    if not any((args.publish, args.check_current, historical)):
        if requested == "dual":
            print("v2 release: " + build_v2_release_plan(source).release)
        print("plan only; pass --publish to upload and activate")
        return 0

    cfg = {} if args.local_store else load_config(required=True)
    layout = args.format or cfg.get("data_release_format") or "v1"
    if layout not in ("v1", "v2", "dual"):
        raise ValueError("unsupported data_release_format")
    site_origin = str(cfg.get("site_origin") or DEFAULT_SITE_ORIGIN).rstrip("/")
    data_prefix = normalize_prefix(cfg.get("data_prefix") or DEFAULT_DATA_PREFIX)
    if args.local_store:
        try:
            from .r2_local_client import LocalDataClient
        except ImportError:
            from r2_local_client import LocalDataClient
        client = LocalDataClient(args.local_store)
    else:
        client = R2DataClient(cfg)
    try:
        if args.check_current:
            versions = ("v1", "v2") if layout == "dual" else (layout,)
            manifests = []
            for version in versions:
                check = check_current_release if version == "v1" else v2_module().check_current_v2_release
                pointer, manifest = check(client, data_prefix)
                manifests.append(manifest["files"])
                print(f"active {version} release OK: {pointer['release']} ({len(manifest['files'])} files)")
            if layout == "dual" and manifests[0] != manifests[1]:
                raise RuntimeError("dual active releases contain different snapshots")
            return 0
        if historical:
            result = history.change_release(client, data_prefix, layout, args.activate_release,
                                            menu=args.rollback_menu, preview=args.preview,
                                            confirm=not args.local_store, evidence_path=args.media_evidence,
                                            review_out=args.review_out)
            if not result:
                print("已取消，未切换指针。")
                return history.CANCELLED
            if not args.preview:
                print("activated release: " + result["pointer"]["release"])
            return 0

        public_check = None
        if not args.local_store and not args.skip_public_check:
            base_url = cfg.get("data_public_base_url") or cfg.get("public_base_url") or ""
            public_check = lambda release_plan: check_public_release(base_url, site_origin, data_prefix, release_plan)
        with frozen_data_directory(source) as frozen:
            if layout == "dual":
                result = publish_dual_release(client, build_release_plan(frozen), build_v2_release_plan(frozen),
                                              data_prefix, public_check)
                for version in ("v1", "v2"):
                    print(version + " activated: " + result[version]["pointer"]["release"])
            else:
                builder = build_release_plan if layout == "v1" else build_v2_release_plan
                publish = publish_release if layout == "v1" else publish_v2_release
                result = publish(client, builder(frozen), data_prefix, public_check)
                for key in ("uploaded", "copied", "skipped", "reused", "unchanged"):
                    if key in result:
                        print(f"{key}: {result[key]}")
                print(f"activated: {result['pointer']['release']}")
        return 0
    finally:
        if hasattr(client, "close"):
            client.close()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("操作中断。如果已经确认写入，请先核对两侧实际指针，勿直接重试。", file=sys.stderr)
        sys.exit(1)
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as ex:
        print(f"ERROR: {ex}", file=sys.stderr)
        sys.exit(1)
