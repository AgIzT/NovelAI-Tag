"""Offline takedown inventory shared by local checks, publication and historical activation.

Only the private registry contains case details. Never copy it into a data snapshot.
"""
from dataclasses import dataclass, field
import hashlib
import os
from pathlib import Path
import re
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


def load_registry(path=None):
    """Strictly validate the local operator's copy. A missing list is never an empty list."""
    try:
        body = Path(path or REGISTRY_PATH).read_bytes()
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
    external: set = field(default_factory=set)
    errors: set = field(default_factory=set)
    entries: int = 0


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

    def remember(key):
        _safe_key(key)
        if key in registry.keys:
            blocked("命中下架媒体 key")
        result.media.add(key)

    def reference(value, owner, kind="image", primary=False):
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
        route = routes.get(owner, {})
        mode = route.get("assetPathMode") or ("relative" if route.get("dataUrl") else "codex")
        if mode == "relative":
            relative = str(route.get("assetBaseUrl") or "").rstrip("/") + "/" + value
            if unquote(urlsplit(relative).path).lstrip("/") in registry.keys:
                blocked("命中下架媒体 URL")
            result.external.add(relative)
            return
        _safe_key(value)
        _safe_key(owner)
        remember(f"{config[kind]}/{owner}/{value}")
        if primary and config["card"]:
            stem = re.sub(r"\.[^./]+$", "", value)
            remember(f"{config['card']}/{owner}/{stem}.webp")

    def visit(value, owner="", parent=""):
        if isinstance(value, str):
            if value in registry.entries:
                blocked("命中整条下架 ID")
            if value in registry.keys or value in registry.hashes:
                blocked("命中下架 key 或 SHA-256")
            return
        if isinstance(value, list):
            for item in value:
                visit(item, owner, parent)
            return
        if not isinstance(value, dict):
            return
        # For a book or a sample, assetCodexId is the physical media owner.
        cid = value.get("codexId") or owner
        if not cid and isinstance(value.get("id"), str) and value["id"] in routes:
            cid = value["id"]
        physical = value.get("assetCodexId") or cid
        # Translation dictionaries can have a literal "cover" tag. Tutorial slide
        # filenames are local presentation assets, not keys under a book's R2 prefix.
        if book_media:
            if parent == "images":
                reference(value.get("path"), physical)
            reference(value.get("image"), physical, primary=parent == "entries")
            reference(value.get("original"), physical, "original")
            reference(value.get("cover"), value.get("coverCodexId") or cid)
        for key, item in value.items():
            if key in registry.entries:
                blocked("命中整条下架 ID")
            child_owner = key if parent in ("previews", "codexes") and key in routes else physical
            visit(item, child_owner, key)

    for name in sorted(names):
        doc = index if name == "codexes.json" else media if name == "media.json" else read(name)
        cid = name[:-5] if name[:-5] in routes else ""
        if cid:
            if not isinstance(doc, dict) or doc.get("id") != cid or not isinstance(doc.get("entries", []), list):
                raise ValueError(f"invalid book: {name}")
            route = routes[cid] = {field: routes[cid].get(field) or doc.get(field)
                                   for field in ("assetPathMode", "assetBaseUrl", "dataUrl")}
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
        visit(doc, cid)
    return result


def check_local_media(inventory, registry, media_root):
    """Only equal-length files can be byte-identical. No network and no full-library rehash."""
    missing = checked = 0
    root = Path(media_root)
    folders = {}
    for key in inventory.media:
        folder, name = key.rsplit("/", 1)
        folders.setdefault(folder, set()).add(name)
    # Directory enumeration already supplies lengths on Windows. Avoid one synchronous
    # stat round-trip per original, thumbnail and card.
    for folder, names in folders.items():
        directory = (root if folder.startswith("originals/") else root / "site") / folder
        try:
            with os.scandir(directory) as entries:
                for file in entries:
                    if file.name not in names or not file.is_file():
                        continue
                    names.remove(file.name)
                    size = file.stat().st_size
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


def audit_local_data(data_dir, *, registry_path=None, media_root=None):
    """Public, read-only health check. No config, network, writes, or private case details."""
    counts, warnings, errors = {}, [], []
    try:
        directory = Path(data_dir)
        registry = load_registry(registry_path)
        names = {path.relative_to(directory).as_posix() for path in directory.rglob("*.json")}
        inventory = inspect_documents(names, lambda name: cas.parse_json((directory / name).read_bytes()), registry)
        counts.update(files=len(names), books=len(inventory.books), entries=inventory.entries,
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
        body = item.path.read_bytes()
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
    directory = root / "site/data"
    registry = load_registry()

    def read(name):
        return cas.parse_json((directory / name).read_bytes())

    names = {"codexes.json", "media.json"}
    for path in directory.glob("*.json"):
        if path.name not in names and not path.name.startswith("strings"):
            doc = read(path.name)
            if isinstance(doc, dict) and doc.get("id") == path.stem and isinstance(doc.get("entries"), list):
                names.add(path.name)
    inventory = inspect_documents(names, read, registry)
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
