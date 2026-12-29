"""Offline takedown inventory shared by local checks, publication and historical activation.

Only the private registry contains case details. Never copy it into a data snapshot.
"""
from dataclasses import dataclass, field
import hashlib
import os
from pathlib import Path
import re
import stat
import sys
from urllib.parse import unquote, urlsplit

try:
    from . import r2_data_protocol as cas
except ImportError:
    import r2_data_protocol as cas


ROOT = Path(__file__).resolve().parents[1]
REGISTRY_PATH = ROOT / "tools/data/image_takedowns.json"


@dataclass(frozen=True)
class Registry:
    digest: str
    frozen: frozenset
    entries: frozenset
    keys: frozenset
    hashes: frozenset
    sizes: frozenset


def _safe_key(value):
    if (not isinstance(value, str) or not value or any(c in value for c in "\\:*?\"<>|\x00")
            or any(piece in ("", ".", "..") for piece in value.split("/"))):
        raise ValueError("invalid media path")
    return value


def _reject_link(info):
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise ValueError("拒绝跟随符号链接、目录联接或重解析点")


def local_path(value):
    path = Path(value).absolute()
    if ".." in path.parts:
        raise ValueError("本地核验路径不能跨越上级目录")
    for parent in (*reversed(path.parents), path):
        try:
            _reject_link(parent.lstat())
        except FileNotFoundError:
            break
    return path


def local_files(root, *, required=True):
    """Inspect each directory entry before descending, also for Windows junctions."""
    root = local_path(root)
    if not required and not root.exists():
        return

    def walk(folder):
        with os.scandir(folder) as rows:
            for row in rows:
                info = row.stat(follow_symlinks=False)
                _reject_link(info)
                if stat.S_ISDIR(info.st_mode):
                    yield from walk(row.path)
                elif stat.S_ISREG(info.st_mode):
                    yield row.path
                else:
                    raise ValueError("核验对象必须是普通文件")

    yield from walk(root)


def load_registry(path=None):
    """Strictly validate the local operator's copy. A missing list is never an empty list."""
    try:
        body = local_path(path or REGISTRY_PATH).read_bytes()
        value = cas.parse_json(body)
        if (type(value.get("schemaVersion")) is not int or value["schemaVersion"] != 1
                or value.get("fingerprintAlgorithm") != "sha256-file-bytes-v1"
                or not isinstance(value["cases"], list) or not value["cases"]):
            raise ValueError
        frozen = value["frozenReleases"]
        if (not isinstance(frozen, list) or not frozen or len(frozen) != len(set(frozen))
                or any(not re.fullmatch(r"r-[0-9a-f]{20}|r2-[0-9a-f]{64}", rid) for rid in frozen)):
            raise ValueError
        entries, keys, hashes, sizes, cases = set(), set(), set(), set(), set()
        for case in value["cases"]:
            case_id = case["caseId"]
            if (not isinstance(case_id, str) or not case_id.strip() or case_id in cases
                    or case["status"] not in ("active", "withdrawn", "revoked")
                    or not isinstance(case["members"], list) or not case["members"]):
                raise ValueError
            cases.add(case_id)
            for member in case["members"]:
                entry = member["entryId"]
                if (not isinstance(entry, str) or not entry.strip() or entry != entry.strip()
                        or member["scope"] not in ("entry", "image_member")
                        or not isinstance(member["assets"], list) or not member["assets"]):
                    raise ValueError
                active = case["status"] == "active"
                if active and member["scope"] == "entry":
                    entries.add(entry)
                for asset in member["assets"]:
                    key = _safe_key(asset["r2Key"])
                    digest = asset["sha256"]
                    size = asset.get("bytes")
                    if (asset["kind"] not in ("image", "original", "card")
                            or not key.startswith(asset["kind"] + "s/") or key.count("/") < 2
                            or not cas.HASH_RE.fullmatch(digest)
                            or (size is not None and (type(size) is not int or size <= 0))):
                        raise ValueError
                    if active:
                        keys.add(key)
                        hashes.add(digest)
                        sizes.add(size)
        return Registry(cas.sha256(body), frozenset(frozen), frozenset(entries), frozenset(keys),
                        frozenset(hashes), frozenset(sizes))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as ex:
        # Do not include private case IDs, author details or private paths in public CI logs.
        raise ValueError("私有下架登记缺失或损坏，请恢复并核对 tools/data/image_takedowns.json") from ex


def require_unchanged(registry):
    if load_registry().digest != registry.digest:
        raise RuntimeError("下架登记已变化，请重新核验本次计划")


def check_sync_reference(registry, key, digest=None):
    """The synchronizer supplies the actual physical key, not the original JSON field."""
    _safe_key(key)
    if key in registry.keys:
        raise RuntimeError("停止同步：实际媒体 key 命中下架登记")
    if digest is not None:
        if not isinstance(digest, str) or not cas.HASH_RE.fullmatch(digest):
            raise RuntimeError("停止同步：媒体 SHA-256 格式无效")
        if digest in registry.hashes:
            raise RuntimeError("停止同步：实际媒体 SHA-256 命中下架登记")


def member_file(item):
    """旧式字符串和路径别名与 data.js 的 normalizeImageList 保持同一优先级。"""
    if isinstance(item, str):
        return item
    if isinstance(item, dict):
        return item.get("path") or item.get("image") or item.get("url") or item.get("src")
    return None


def member_original(item, overridden=""):
    """旧套图仅标记有原图时，读端沿用展示文件名。主图以词条显式原图优先。"""
    if not isinstance(item, dict):
        return None
    if item.get("original"):
        return item["original"]
    path = member_file(item)
    return path if item.get("_hasOriginal") and path != overridden else None


def primary_image(entry):
    if entry.get("image"):
        return entry["image"]
    for item in entry.get("images") or ():
        if path := member_file(item):
            return path
    return entry.get("original")


def check_source_path(owner, entry_id, entry):
    """Validate before the synchronizer performs a local stat, glob or image read."""
    for component in (owner, entry_id):
        if "/" in _safe_key(component):
            raise ValueError("媒体归属和词条 ID 不能含目录")
    def check_file(name):
        if name and not (isinstance(name, str) and name.lower().startswith(("https://", "http://", "data:"))):
            _safe_key(name)
    check_file(entry.get("image"))
    check_file(entry.get("original"))
    for item in entry.get("images") or ():
        check_file(member_file(item))
        if isinstance(item, dict):
            check_file(item.get("original"))


def v1_content_hash(metadata):
    digest = hashlib.sha256()
    for name, item in sorted(metadata.items()):
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(item["sha256"].encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


def frozen_snapshot(registry, manifest):
    """A frozen snapshot may concern metadata alone, with no retired media."""
    files = manifest["files"]
    if "r-" + v1_content_hash(files)[:20] in registry.frozen:
        return True
    return (any(rid.startswith("r2-") for rid in registry.frozen)
            and cas.make_manifest(files)["release"] in registry.frozen)


@dataclass
class Inventory:
    books: dict = field(default_factory=dict)
    media: set = field(default_factory=set)
    side_cards: set = field(default_factory=set)    # 副图的小图：照样核对下架登记，缺了页面退回缩略图，不拦历史版本回滚
    external: set = field(default_factory=set)
    errors: set = field(default_factory=set)
    entries: int = 0


def inspection_order(names, index):
    """历史并发读与本地扫描共用顺序。书目和媒体配置先读，随后按书、派生文件分组。"""
    books = {row["id"] + ".json" for row in index if isinstance(row, dict) and isinstance(row.get("id"), str)}
    def group(name):
        if name in books:
            return 0, name, ""
        if name.startswith("heads/"):
            book = re.sub(r"(?:\.post|\.p1-[0-9]+)?\.json$", ".json", name[6:])
            if book in books:
                return 0, book, name
        return 1, name, ""
    return sorted(names, key=group)


def uses_cover_card(meta):
    """独立封面按当前版本显式启用小图，和前端 bannerCardUrl 一致。"""
    rev = meta.get("coverRev")
    name = meta.get("cover")
    return bool(isinstance(rev, str) and rev and meta.get("coverCardRev") == rev
                and isinstance(name, str) and re.fullmatch(r"[a-z0-9_-]+\.(?:png|jpe?g|webp)", name, re.I | re.ASCII)
                and not meta.get("dataUrl") and not meta.get("assetBaseUrl") and meta.get("assetPathMode") != "relative")


def inspect_documents(names, read, registry):
    """Read one JSON document at a time, including derived heads, covers and share buckets."""
    index = read("codexes.json")
    media = read("media.json")
    if not isinstance(index, list) or not isinstance(media, dict):
        raise ValueError("invalid codexes.json or media.json")
    routes = {item["id"]: item for item in index if isinstance(item, dict) and item.get("id")}
    if len(routes) != len(index) or any(cid + ".json" not in names for cid in routes):
        raise ValueError("invalid, duplicate or missing codex")
    config = {"image": media.get("imagePrefix") or "images",
              "original": media.get("originalPrefix") or "originals", "card": media.get("cardPrefix")}
    base = str(media.get("baseUrl") or "").rstrip("/")
    result = Inventory()
    prefixes = tuple(prefix + "/" for prefix in config.values() if prefix)

    def blocked(reason):
        result.errors.add(f"{name}: {reason}")

    def remember(key, keys=result.media):
        _safe_key(key)
        if key in registry.keys:
            blocked("命中下架媒体 key")
        keys.add(key)

    def reference(value, owner, kind="image", primary=False, *, book=None, member=False):
        if not value:
            return
        if isinstance(value, dict):
            value = value.get("url")
        if not isinstance(value, str):
            blocked("无法核验媒体引用")
            return
        parsed = urlsplit(value)
        if parsed.netloc or parsed.scheme or value.startswith("/"):
            path = unquote(parsed.path).lstrip("/")
            if path in registry.keys or any(path.endswith("/" + key) for key in registry.keys):
                blocked("命中下架媒体 URL")
            if not parsed.netloc and not parsed.scheme and path.startswith(prefixes):
                remember(path)
            elif base and value.startswith(base + "/"):
                remember(unquote(urlsplit(value[len(base) + 1:]).path))
            else:
                result.external.add(value)
            return
        if not owner:
            blocked("无法确认媒体归属")
            return
        route = routes.get(book or owner, {})
        mode = route.get("assetPathMode")
        if mode == "relative":
            relative = str(route.get("assetBaseUrl") or "").rstrip("/") + "/" + value
            path = unquote(urlsplit(relative).path).lstrip("/")
            if path in registry.keys or any(path.endswith("/" + key) for key in registry.keys):
                blocked("命中下架媒体 URL")
            if base and relative.startswith(base + "/"):
                remember(unquote(urlsplit(relative[len(base) + 1:]).path))
            else:
                result.external.add(relative)
            return
        _safe_key(value)
        _safe_key(owner)
        remember(f"{config[kind]}/{owner}/{value}")
        if (primary or member) and config["card"]:
            stem = re.sub(r"\.[^./]+$", "", value)
            remember(f"{config['card']}/{owner}/{stem}.webp", result.media if primary else result.side_cards)

    def artist_samples(document):
        # 紧凑索引不是字典词条。图片名缺省时两种读端都按「词条 ID.jpg」取图。
        for info in document.get("versions", {}).values():
            if name == "artist_index.json":
                for row in info.get("samples", {}).values():
                    if not isinstance(row, list) or not row or not isinstance(row[0], str) or not row[0]:
                        blocked("画师样张记录无效")
                        continue
                    book = info.get("book")
                    image = row[1] if len(row) > 1 else ""
                    physical = row[4] if len(row) > 4 else ""
                    reference(image or row[0] + ".jpg", physical or book, book=book)
            else:
                books = info.get("books", [])
                for row in info.get("strings", []):
                    if isinstance(row, list) and len(row) == 1:  # 无常规样图的串只有成员
                        continue
                    if (not isinstance(row, list) or len(row) < 3 or type(row[1]) is not int
                            or not 0 <= row[1] < len(books) or not isinstance(row[2], str) or not row[2]):
                        blocked("画风串样图记录无效")
                        continue
                    book = books[row[1]]
                    image = row[3] if len(row) > 3 else ""
                    physical = row[5] if len(row) > 5 else ""
                    reference(image or row[2] + ".jpg", physical or book, book=book)

    def visit(value, owner="", parent="", image_owner="", overridden=""):
        if isinstance(value, str):
            if parent == "images" and book_media:
                reference(value, image_owner, book=owner, member=True)
            if value in registry.entries:
                blocked("命中整条下架 ID")
            if value in registry.keys or value in registry.hashes:
                blocked("命中下架 key 或 SHA-256")
            return
        if isinstance(value, list):
            for item in value:
                visit(item, owner, parent, image_owner, overridden)
            return
        if not isinstance(value, dict):
            return
        # 路径模式属于逻辑书，实际目录属于词条。逐图字段不能改写整条的归属。
        if name == "updates.json":
            # 更新索引在 books 行选择逻辑书，样图只允许 assetCodexId 改变物理目录。
            cid = str(value.get("codexId") or "").strip() if parent == "books" else owner
        else:
            cid = owner if fixed_book or parent == "images" else value.get("codexId") or owner
        if not cid and isinstance(value.get("id"), str) and value["id"] in routes:
            cid = value["id"]
        physical = image_owner if parent == "images" else value.get("assetCodexId") or cid
        # Translation dictionaries can have a literal "cover" tag. Tutorial slide
        # filenames are local presentation assets, not keys under a book's R2 prefix.
        if book_media:
            primary = parent in ("entries", "featuredEntries", "rows")
            image = member_file(value) if parent == "images" else primary_image(value) if primary else value.get("image")
            if name == "updates.json" and isinstance(image, str):
                image = image.strip()
            reference(image, physical, primary=primary, book=cid, member=parent == "images")
            original = member_original(value, overridden) if parent == "images" else value.get("original")
            reference(original, physical, "original", book=cid)
            reference(value.get("cover"), value.get("coverCodexId") or cid, book=cid,
                      primary=uses_cover_card(value))
        for key, item in value.items():
            if key in registry.entries:
                blocked("命中整条下架 ID")
            child_owner = key if parent in ("previews", "codexes") and key in routes else cid
            if key == "images":
                visit(item, child_owner, key, physical, value.get("image") if value.get("original") else "")
            else:
                visit(item, child_owner, key)

    # 只读一遍各书，先收齐路径模式，避免索引按文件名字母顺序先于对应的书。
    for name in inspection_order(names, index):
        doc = index if name == "codexes.json" else media if name == "media.json" else read(name)
        cid = name[:-5] if name[:-5] in routes else ""
        if cid:
            if not isinstance(doc, dict) or doc.get("id") != cid or not isinstance(doc.get("entries", []), list):
                raise ValueError(f"invalid book: {name}")
            meta = routes[cid]
            route = routes[cid] = {
                "assetPathMode": meta.get("assetPathMode") or doc.get("assetPathMode")
                                 or ("relative" if meta.get("dataUrl") else "codex"),
                "assetBaseUrl": meta.get("assetBaseUrl") or meta.get("baseUrl") or doc.get("assetBaseUrl"),
                "dataUrl": meta.get("dataUrl") or doc.get("dataUrl"),
            }
            result.books[cid] = len(doc.get("entries", []))
            result.entries += result.books[cid]
            if route.get("dataUrl"):
                result.external.add(route["dataUrl"])
        elif name.startswith("share/"):
            cid = name.split("/")[1].split(".")[0]
        elif name.startswith("heads/") and isinstance(doc, dict):
            cid = doc.get("id") or ""
        elif isinstance(doc, dict) and doc.get("id") == name[:-5] and isinstance(doc.get("entries"), list):
            cid = doc["id"]
        book_media = bool(cid) or name in ("codexes.json", "updates.json", "share-index.json")
        fixed_book = bool(cid) and not name.startswith("share/")
        if name in ("artist_index.json", "artist_strings.json"):
            artist_samples(doc)
        visit(doc, cid)
    return result


def check_local_media(inventory, registry, media_root):
    """Only equal-length files can be byte-identical. No network and no full-library rehash."""
    missing = checked = 0
    root = Path(media_root)
    folders = {}
    for key in inventory.media | inventory.side_cards:
        folder, name = key.rsplit("/", 1)
        folders.setdefault(folder, set()).add(os.path.normcase(name))
    # Directory enumeration already supplies lengths on Windows. Avoid one synchronous
    # stat round-trip per original, thumbnail and card.
    for folder, names in folders.items():
        directory = local_path((root if folder.startswith("originals/") else root / "site") / folder)
        try:
            with os.scandir(directory) as entries:
                for file in entries:
                    name = os.path.normcase(file.name)
                    if name not in names:
                        continue
                    info = file.stat(follow_symlinks=False)
                    _reject_link(info)
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    names.remove(name)
                    size = info.st_size
                    if size <= 0:
                        inventory.errors.add("本地媒体为空")
                    if size not in registry.sizes and None not in registry.sizes:
                        continue
                    digest = hashlib.sha256()
                    with open(file.path, "rb") as stream:
                        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                            digest.update(chunk)
                    checked += 1
                    if digest.hexdigest() in registry.hashes:
                        inventory.errors.add("本地媒体字节命中下架 SHA-256")
        except (FileNotFoundError, NotADirectoryError):
            pass
        missing += len(names)
    return missing, checked


def inspect_local(directory, registry, *, books_only=False):
    directory = local_path(directory)
    paths = {Path(path).relative_to(directory).as_posix(): Path(path)
             for path in local_files(directory) if path.lower().endswith(".json")}
    metadata = {}

    def body(name):
        raw = paths[name].read_bytes()
        metadata[name] = {"size": len(raw), "sha256": cas.sha256(raw)}
        return raw

    def read(name):
        return cas.parse_json(body(name))

    names = paths.keys()
    if books_only:
        # Generated indices may be out of date until the BAT rebuilds them.
        names = {"codexes.json", "media.json"}
        for name in paths:
            if "/" not in name and name not in names and not name.startswith("strings"):
                doc = read(name)
                if isinstance(doc, dict) and doc.get("id") == name[:-5] and isinstance(doc.get("entries"), list):
                    names.add(name)
    result = inspect_documents(names, read, registry)
    # Compare every original byte before sync changes dimensions, counts or indices.
    for name in paths.keys() - metadata.keys():
        body(name)
    if frozen_snapshot(registry, {"files": metadata}):
        result.errors.add("原始数据快照命中冻结版本")
    return result, len(paths)


def audit_local_data(data_dir, *, registry_path=None, media_root=None):
    """Public, read-only health check. No config, network, writes, or private case details."""
    counts, warnings, errors = {}, [], []
    try:
        registry = load_registry(registry_path)
        inventory, count = inspect_local(data_dir, registry)
        counts.update(files=count, books=len(inventory.books), entries=inventory.entries,
                      media=len(inventory.media), external=len(inventory.external))
        if media_root is not None:
            missing, checked = check_local_media(inventory, registry, media_root)
            counts.update(missing=missing, hashed=checked)
            if missing:
                warnings.append(f"{missing} 个本地媒体缺少缓存，需在同步时核对远端")
        if inventory.external:
            warnings.append(f"{len(inventory.external)} 个外部引用需要单独核验")
        errors.extend(sorted(inventory.errors))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as ex:
        errors.append(str(ex))
    return {"ok": not errors, "errors": errors, "warnings": warnings, "counts": counts}


def check_publish_plan(plan, media_root=None):
    """Check exactly the frozen files to be uploaded. Never use a registry inside the snapshot."""
    registry = load_registry()
    if frozen_snapshot(registry, plan.manifest):
        raise RuntimeError("停止发布：数据快照命中冻结版本")
    files = {item.relative_path: item for item in plan.files}

    def read(name):
        item = files[name]
        body = local_path(item.path).read_bytes()
        if len(body) != item.size or cas.sha256(body) != item.sha256:
            raise RuntimeError("file changed after planning: " + name)
        return cas.parse_json(body)

    inventory = inspect_documents(files, read, registry)
    if media_root is not None:
        check_local_media(inventory, registry, media_root)
    if inventory.errors:
        raise RuntimeError("停止发布：" + "，".join(sorted(inventory.errors)))
    return registry


def before_sync(root):
    """Check source books before the first upload. Derived indices are rebuilt by the BAT."""
    registry = load_registry()
    inventory, _ = inspect_local(root / "site/data", registry, books_only=True)
    check_local_media(inventory, registry, root)
    if inventory.errors:
        raise RuntimeError("停止同步：" + "，".join(sorted(inventory.errors)))
    require_unchanged(registry)
    print(f"下架检查通过，已核对 {len(inventory.books)} 本法典，{len(inventory.media)} 个本地媒体引用。")


if __name__ == "__main__":
    try:
        before_sync(ROOT)
    except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)
