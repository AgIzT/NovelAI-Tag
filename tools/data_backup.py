"""Local-only snapshots for the editing data. Restore always creates a new drill directory."""
import argparse
import datetime as dt
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import uuid

try:
    from . import r2_data_protocol as protocol
    from .publish_takedowns import load_registry
except ImportError:
    import r2_data_protocol as protocol
    from publish_takedowns import load_registry


ROOT = Path(__file__).resolve().parents[1]
PRIVATE = "tools/data/image_takedowns.json"
DATA = "site/data"
MEDIA = ("site/images", "originals")
MANIFEST = "BACKUP.json"
COMPLETE = "BACKUP.OK"
DRILL = "RESTORE.OK"
RESERVED = re.compile(r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)
CHUNK = 1024 * 1024


def check_name(name):
    if (not name or name[-1] in " ." or RESERVED.match(name)
            or any(ord(c) < 32 or c in '\\/:*?"<>|' for c in name)):
        raise ValueError(f"不安全的文件名：{name!r}")


def check_info(info):
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise ValueError("拒绝符号链接、目录联接和重解析点")
    if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
        raise ValueError("仅支持本地普通文件和目录")


def no_links(path):
    # Check from the drive root downwards before opening anything through the path.
    for part in (*reversed(path.parents), path):
        try:
            check_info(part.lstat())
        except FileNotFoundError:
            break


def local_path(value):
    raw = os.fspath(value)
    if not raw or raw.startswith(("\\\\", "//")) or "://" in raw:
        raise ValueError("只允许已连接的本地目录，不支持网络路径")
    path = Path(raw)
    if ".." in path.parts or (path.drive and not path.is_absolute()):
        raise ValueError("拒绝相对盘符和上级路径")
    path = path.absolute()
    if os.name == "nt":
        import ctypes
        if not re.fullmatch(r"[a-zA-Z]:", path.drive) or ctypes.windll.kernel32.GetDriveTypeW(path.anchor) not in (2, 3, 6):
            raise ValueError("请指定已连接的本地磁盘或移动硬盘")
    for part in path.parts[1:]:
        check_name(part)
    no_links(path)
    # Resolve Windows short-name aliases before comparing with the live project.
    canonical = path.resolve()
    no_links(canonical)
    return canonical


def new_destination(value, backup=None):
    out = local_path(value)
    root = local_path(ROOT)
    if out.exists() or out == out.parent:
        raise ValueError("目标已存在，请选择一个从未使用过的新目录")
    if out.is_relative_to(root) and (not out.is_relative_to(root / "output") or out == root / "output"):
        raise ValueError("仓库内仅允许写入 output 下的独立新目录")
    if backup is not None and out.is_relative_to(backup):
        raise ValueError("不能在原备份内进行恢复演练")
    for parent in out.parents:
        if any((parent / name).exists() for name in (MANIFEST, COMPLETE, DRILL)):
            raise ValueError("不能在既有快照或恢复结果内创建目录")
    return out


def signature(info):
    check_info(info)
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("需要普通文件")
    return info.st_size, info.st_mtime_ns


def scan(root, relative="", only_json=False):
    """Reject links even when the linked file would otherwise be excluded."""
    directory = root / relative
    no_links(directory)
    found = {}

    def walk(folder, prefix):
        with os.scandir(folder) as items:
            for item in items:
                check_name(item.name)
                info = item.stat(follow_symlinks=False)
                check_info(info)
                key = prefix + item.name
                if stat.S_ISDIR(info.st_mode):
                    walk(item.path, key + "/")
                elif not only_json or key.lower().endswith(".json"):
                    found[key] = signature(info)

    walk(directory, relative + "/" if relative else "")
    return found


def data_files(root):
    files = scan(root, DATA, only_json=True)
    if DATA + "/codexes.json" not in files:
        raise ValueError("本地书目不存在")
    no_links(root / PRIVATE)
    files[PRIVATE] = signature((root / PRIVATE).lstat())
    return files


def media_files(root):
    result = {}
    for directory in MEDIA:
        result.update(scan(root, directory))
    return result


def read(path, expected=None):
    no_links(path)
    before = signature(path.lstat())
    if expected is not None and expected != before:
        raise ValueError(f"源文件在扫描后变化：{path.name}")
    with path.open("rb") as stream:
        body = stream.read()
        if signature(os.fstat(stream.fileno())) != before or len(body) != before[0]:
            raise ValueError(f"读取时文件发生变化：{path.name}")
    return body


def prepare_parent(path):
    no_links(path.parent)
    path.parent.mkdir(parents=True, exist_ok=True)
    no_links(path.parent)


def write_new(path, body, *, sync=False):
    prepare_parent(path)
    with path.open("xb") as stream:
        stream.write(body)
        if sync:
            stream.flush()
            os.fsync(stream.fileno())


def stream_file(path, expected, destination=None):
    """Copy and hash the very same stream, or hash alone. Never follow a source link."""
    no_links(path)
    if signature(path.lstat()) != expected:
        raise ValueError(f"文件在扫描后变化：{path.name}")
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as source:
        if destination is not None:
            prepare_parent(destination)
        target = destination.open("xb") if destination is not None else None
        try:
            while chunk := source.read(CHUNK):
                digest.update(chunk)
                size += len(chunk)
                if target is not None:
                    target.write(chunk)
            if signature(os.fstat(source.fileno())) != expected or size != expected[0]:
                raise ValueError(f"复制期间源文件发生变化：{path.name}")
        finally:
            if target is not None:
                target.close()
    return digest.hexdigest()


def media_cache(root):
    # A cache miss is safe. A link in place of the private cache is not.
    path = root / ".r2_sync_manifest.json"
    no_links(path)
    try:
        value = protocol.parse_json(read(path))
    except FileNotFoundError:
        return {}
    except (ValueError, UnicodeError):
        print("同步清单解析失败，将重新读取媒体字节。")
        return {}
    if isinstance(value, dict) and value.get("version") == 2 and isinstance(value.get("objects"), dict):
        return value["objects"]
    return {}


def cached_hash(cache, key, expected):
    row = cache.get(key.removeprefix("site/"))
    if (isinstance(row, dict) and type(row.get("size")) is int and type(row.get("mtime_ns")) is int
            and (row["size"], row["mtime_ns"]) == expected and isinstance(row.get("sha256"), str)
            and protocol.HASH_RE.fullmatch(row["sha256"])):
        return row["sha256"]
    return None


def validate_manifest(doc):
    if (not isinstance(doc, dict) or set(doc) != {"schemaVersion", "createdAt", "withMedia", "files", "media"}
            or type(doc["schemaVersion"]) is not int or doc["schemaVersion"] != 1
            or type(doc["withMedia"]) is not bool or not isinstance(doc["createdAt"], str)
            or not isinstance(doc["files"], dict) or not isinstance(doc["media"], dict)
            or not {PRIVATE, DATA + "/codexes.json"}.issubset(doc["files"])):
        raise ValueError("备份清单不完整或版本不兼容")
    seen = set()
    for section in ("files", "media"):
        for key, row in doc[section].items():
            for part in key.split("/"):
                check_name(part)
            if key.casefold() in seen:
                raise ValueError("同一备份存在大小写冲突")
            seen.add(key.casefold())
            if section == "files":
                if key != PRIVATE and not (key.startswith(DATA + "/") and key.lower().endswith(".json")):
                    raise ValueError("清单包含范围外文件")
            elif not key.startswith(tuple(folder + "/" for folder in MEDIA)):
                raise ValueError("清单包含范围外媒体")
            fields = {"size", "sha256"} if section == "files" else {"size", "sha256", "cached"}
            if (not isinstance(row, dict) or set(row) != fields or type(row["size"]) is not int or row["size"] < 0
                    or not isinstance(row["sha256"], str) or not protocol.HASH_RE.fullmatch(row["sha256"])
                    or (section == "media" and (type(row["cached"]) is not bool or doc["withMedia"] and row["cached"]))):
                raise ValueError("清单包含无效长度、摘要或来源")


def match_files(root, expected, *, metadata, destination=None):
    actual = scan(root)
    if set(actual) != set(expected) | set(metadata):
        raise ValueError("备份文件集合与清单不一致")
    for n, (name, item) in enumerate(expected.items(), 1):
        path = root / name
        target = destination / name if destination else None
        if actual[name][0] != item["size"] or stream_file(path, actual[name], target) != item["sha256"]:
            raise ValueError(f"备份字节校验失败：{name}")
        if n % 10000 == 0:
            print(f"已核对 {n}/{len(expected)} 个副本文件", flush=True)


def payload(doc):
    return {**doc["files"], **doc["media"]} if doc["withMedia"] else doc["files"]


def summary(doc):
    count = len(doc["media"])
    cached = sum(1 for item in doc["media"].values() if item["cached"])
    print(f"法典 JSON {len(doc['files']) - 1} 份，私有登记册 1 份。")
    if doc["withMedia"]:
        print(f"已包含并核对 {count} 份媒体文件。")
    else:
        print(f"仅含 {count} 条媒体清单，未复制图片。建表时复用同步摘要 {cached} 条，读取文件 {count - cached} 个。")


def make_directory(out, required):
    existing = next(parent for parent in out.parents if parent.is_dir())
    if shutil.disk_usage(existing).free < required:
        raise ValueError("目标磁盘可用空间不足")
    no_links(out)
    out.mkdir(parents=True, exist_ok=False)
    no_links(out)


def create(out, *, with_media=False):
    root = local_path(ROOT)
    out = new_destination(out)
    data = data_files(root)
    media = media_files(root)
    load_registry(root / PRIVATE)
    size = sum(s[0] for s in data.values()) + (sum(s[0] for s in media.values()) if with_media else 0)
    print(f"新备份 {out}，待复制约 {size / 1024**3:.2f} GiB。源目录保持只读。", flush=True)
    make_directory(out, size)
    doc = {"schemaVersion": 1, "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(),
           "withMedia": with_media, "files": {}, "media": {}}
    for name, expected in sorted(data.items()):
        body = read(root / name, expected)
        protocol.parse_json(body)
        write_new(out / name, body)
        doc["files"][name] = {"size": len(body), "sha256": protocol.sha256(body)}

    cache = {} if with_media else media_cache(root)
    for n, (name, expected) in enumerate(sorted(media.items()), 1):
        hit = cached_hash(cache, name, expected)
        digest = hit or stream_file(root / name, expected, out / name if with_media else None)
        doc["media"][name] = {"size": expected[0], "sha256": digest, "cached": bool(hit)}
        if n % 10000 == 0:
            print(f"已登记媒体 {n}/{len(media)}", flush=True)
    del cache
    validate_manifest(doc)
    raw = protocol.json_bytes(doc)
    write_new(out / MANIFEST, raw, sync=True)
    match_files(out, payload(doc), metadata={MANIFEST})
    if data_files(root) != data or media_files(root) != media:
        raise RuntimeError("源文件集合、长度或时间已变化，未标记完成")
    for name, item in doc["files"].items():
        if protocol.sha256(read(root / name, data[name])) != item["sha256"]:
            raise RuntimeError("本地 JSON 或登记册在备份期间发生了变化")
    if read(out / MANIFEST) != raw:
        raise RuntimeError("备份清单发生变化")
    write_new(out / COMPLETE, (protocol.sha256(raw) + "\n").encode("ascii"), sync=True)
    summary(doc)
    return doc


def snapshot_bytes(backup):
    marker = read(backup / COMPLETE)
    raw = read(backup / MANIFEST)
    if marker != (protocol.sha256(raw) + "\n").encode("ascii"):
        raise ValueError("未完成的备份或清单已变化")
    return raw


def open_snapshot(backup):
    raw = snapshot_bytes(backup)
    doc = protocol.parse_json(raw)
    validate_manifest(doc)
    return doc, raw


def verify(backup, *, check_live_media=False):
    backup = local_path(backup)
    doc, raw = open_snapshot(backup)
    match_files(backup, payload(doc), metadata={MANIFEST, COMPLETE})
    if check_live_media:
        root = local_path(ROOT)
        current = media_files(root)
        if set(current) != set(doc["media"]):
            raise ValueError("当前媒体文件集合与备份清单不同")
        for n, (name, expected) in enumerate(current.items(), 1):
            row = doc["media"][name]
            if expected[0] != row["size"] or stream_file(root / name, expected) != row["sha256"]:
                raise ValueError(f"当前媒体字节与清单不同：{name}")
            if n % 10000 == 0:
                print(f"已重新读取 {n}/{len(current)} 个媒体文件", flush=True)
        if media_files(root) != current:
            raise RuntimeError("核验时源媒体发生变化")
        print("当前本地媒体全部按实际字节核对通过。")
    if snapshot_bytes(backup) != raw:
        raise RuntimeError("核验期间备份清单发生变化")
    summary(doc)
    return doc


def restore(backup, out):
    backup = local_path(backup)
    out = new_destination(out, backup)
    doc, raw = open_snapshot(backup)
    files = payload(doc)
    make_directory(out, len(raw) + sum(item["size"] for item in files.values()))
    match_files(backup, files, metadata={MANIFEST, COMPLETE}, destination=out)
    write_new(out / MANIFEST, raw, sync=True)
    match_files(out, files, metadata={MANIFEST})
    if snapshot_bytes(backup) != raw or read(out / MANIFEST) != raw:
        raise RuntimeError("恢复演练期间清单发生变化")
    write_new(out / DRILL, (protocol.sha256(raw) + "\n").encode("ascii"), sync=True)
    print(f"恢复演练通过，仅写入 {out}。正式数据与最新下架登记均未覆盖。")
    summary(doc)
    return doc


def menu():
    print("1 备份 JSON、私有登记和媒体清单（不复制图片）")
    print("2 完整备份，另复制 site/images 和 originals")
    print("3 只读校验备份副本")
    print("4 在新目录恢复演练，正式目录保持原样")
    print("5 校验备份并逐个重读当前本地媒体，耗时较长")
    choice = input("请选择 1–5，回车取消：").strip()
    if choice not in {"1", "2", "3", "4", "5"}:
        return 3
    if choice in ("3", "4", "5"):
        backup = input("拖入已完成的备份目录，回车取消：").strip().strip('"')
        if not backup:
            return 3
        if choice != "4":
            verify(backup, check_live_media=choice == "5")
            return 0
    parent = input("拖入已连接的本地存储目录，将新建独立子目录。回车取消：").strip().strip('"')
    if not parent:
        return 3
    folder = local_path(parent)
    if not folder.is_dir():
        raise ValueError("请选择已存在的本地目录")
    label = "恢复演练" if choice == "4" else "法典备份"
    out = folder / f"{label}-{dt.datetime.now():%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}"
    if choice == "4":
        restore(backup, out)
    else:
        create(out, with_media=choice == "2")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("menu")
    make = actions.add_parser("create")
    make.add_argument("--out", required=True)
    make.add_argument("--with-media", action="store_true")
    check = actions.add_parser("verify")
    check.add_argument("--backup", required=True)
    check.add_argument("--check-live-media", action="store_true")
    drill = actions.add_parser("restore")
    drill.add_argument("--backup", required=True)
    drill.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "menu":
            return menu()
        if args.action == "create":
            create(args.out, with_media=args.with_media)
        elif args.action == "restore":
            restore(args.backup, args.out)
        else:
            verify(args.backup, check_live_media=args.check_live_media)
        return 0
    except EOFError:
        return 3
    except (OSError, RuntimeError, ValueError, TypeError, KeyboardInterrupt) as error:
        print(f"操作未完成：{error or '已中断'}。保留现场，重做时另选新目录。", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
