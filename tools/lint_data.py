"""本机数据体检。只读工作副本，不加载云端配置，不修复文件。"""
import argparse
from collections import Counter
from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import re
import subprocess
import sys

if __package__:
    from . import build_artist_index as artists, build_share_index as share, build_updates_index as updates
    from . import build_tag_zh, publish_data_r2 as publisher, publish_takedowns, r2_data_protocol as protocol
    from .r2_data_snapshot import no_links, source_files
else:
    import build_artist_index as artists, build_share_index as share, build_updates_index as updates
    import build_tag_zh, publish_data_r2 as publisher, publish_takedowns, r2_data_protocol as protocol
    from r2_data_snapshot import no_links, source_files


ROOT = Path(__file__).resolve().parents[1]
HEADS = Path(__file__).with_name("build_codex_heads.mjs")
MIB = 1024 * 1024
RATINGS = {"", "safe", "general", "sfw", *share.BLOCKED_RATINGS}
ROUTE = re.compile(r"[A-Za-z0-9_-]+")
DATA_ERRORS = (OSError, ValueError, TypeError, AttributeError, RuntimeError, KeyError, IndexError, OverflowError)


def capacity_notice(size):
    if size > protocol.MAX_SIZE:
        raise ValueError("超出 v2 单个文件限制")
    if size >= 28 * MIB:
        return "准备兼容读取与发布演练"
    if size >= 24 * MIB:
        return "建议重跑分片试验"
    return None


def load(path):
    try:
        return protocol.parse_json(path.read_bytes())
    except (ValueError, UnicodeError, RecursionError) as error:
        raise ValueError(f"{path.name} 不是有效的 UTF-8 JSON，检查重复字段或格式") from error


def snapshot(data):
    no_links(data)
    if not data.is_dir():
        raise ValueError("缺少 site/data/ 目录")
    files = {}
    for name, path in source_files(data).items():
        protocol.valid_path(name)
        size = path.stat().st_size
        if not 0 < size <= protocol.MAX_SIZE:
            raise ValueError(f"{name} 为空或超过 {protocol.MAX_SIZE // MIB} MiB")
        files[name] = {"size": size, "sha256": protocol.sha256(path.read_bytes())}
    return files


def valid_route(value):
    return isinstance(value, str) and ROUTE.fullmatch(value) and value != "community"


def book_routes(index):
    if not isinstance(index, list) or not index:
        raise ValueError("codexes.json 需要非空书目")
    owners = {}
    for meta in index:
        if not isinstance(meta, dict) or not valid_route(meta.get("id")):
            raise ValueError("书目 ID 非法或占用实时绘集路径")
        cid = meta["id"]
        aliases = meta.get("aliases", [])
        if not isinstance(aliases, list):
            raise ValueError(f"{cid} 书目别名格式错误")
        for name in [cid, *aliases]:
            if not valid_route(name) or name in owners:
                raise ValueError(f"{cid} 书目 ID 或别名重复、非法")
            owners[name] = cid
    if sum(bool(row.get("isDefault")) for row in index) > 1:
        raise ValueError("多本法典同时声明为默认书")
    return owners


def check_tree(tree, paths, error):
    seen = set()

    def visit(nodes, parent):
        if not isinstance(nodes, list):
            error("目录子节点应为列表")
            return
        for node in nodes:
            name = node.get("name") if isinstance(node, dict) else None
            if not isinstance(name, str) or not name.strip():
                error("目录名称缺失")
                continue
            key = (*parent, name)
            if key in seen:
                error("同一级目录名称重复")
            seen.add(key)
            if type(node.get("count")) is not int or node["count"] != paths[key]:
                error("目录计数与词条不符")
            visit(node.get("children", []), key)

    visit(tree, ())
    if paths.keys() - seen:
        error("词条引用了不存在的目录")


def check_book(meta, doc, owners, counts, errors):
    cid = meta["id"]
    entries = doc.get("entries")
    if doc.get("id") != cid or not isinstance(entries, list):
        raise ValueError(f"{cid} 分书 ID 或 entries 结构异常")

    def error(reason, position=""):
        errors.append(f"{cid}.json{position} {reason}")

    def positive(n):
        return type(n) is int and n > 0

    ids, paths = set(), Counter()
    images = 0
    counts["entries"] += len(entries)
    for number, entry in enumerate(entries, 1):
        where = f" 第 {number} 条"
        if not isinstance(entry, dict):
            error("词条格式错误", where)
            continue
        key = entry.get("id")
        if (not isinstance(key, str) or not key or len(key) > 128 or key.strip() != key
                or any(ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in key)):
            error("词条 ID 为空或非法", where)
        elif key in ids:
            error("同书词条 ID 重复", where)
        else:
            ids.add(key)
        path = entry.get("path")
        if not isinstance(path, list) or any(not isinstance(x, str) or not x.strip() for x in path):
            error("词条目录路径异常", where)
        else:
            paths.update(tuple(path[:i]) for i in range(1, len(path) + 1))
        rating = entry.get("rating") or entry.get("level") or ""
        if not isinstance(rating, str) or rating.lower() not in RATINGS:
            error("未识别的分级值，请核对显示规则", where)
        owner = entry.get("assetCodexId") or cid
        if not valid_route(owner):
            error("媒体所属书 ID 非法", where)
        elif owner != cid:
            counts["borrowed"] += 1
            if owner not in owners:
                counts["detachedOwners"] += 1
        parts = entry.get("images") or []
        if not isinstance(parts, list) or any(not isinstance(row, dict) or not row.get("path") for row in parts):
            error("套图成员缺少路径", where)
            continue
        if entry.get("image") or parts:
            images += 1
            if not positive(entry.get("imageWidth")) or not positive(entry.get("imageHeight")):
                error("主图尺寸缺失或无效", where)
        if parts and parts[0]["path"] != entry.get("image"):
            error("首图和套图第一项不同", where)
        if len(parts) > 1:
            counts["albums"] += 1
            counts["members"] += len(parts)
            if any(not positive(x.get("width")) or not positive(x.get("height")) for x in parts):
                error("套图成员尺寸缺失或无效", where)
            if (parts[0].get("width"), parts[0].get("height")) != (entry.get("imageWidth"), entry.get("imageHeight")):
                error("套图首项尺寸与主图不同", where)
    counts["imaged"] += images
    for field, expected in (("entryCount", len(entries)), ("imagedCount", images)):
        if any(type(row.get(field)) is not int or row[field] != expected for row in (doc, meta)):
            error(f"分书或书目 {field} 和实际数量 {expected} 不同")
    if "tree" in meta and meta["tree"] != doc.get("tree"):
        error("书目内置目录与分书不同")
    check_tree(doc.get("tree"), paths, error)
    counts["entryAliases"] += len(share.validated_entry_aliases(doc, meta, entries))


def verify_heads(data):
    result = subprocess.run(["node", str(HEADS), "--data", str(data), "--check"],
                            capture_output=True, encoding="utf-8", errors="replace", timeout=180)
    if result.returncode:
        details = "，".join(line[:160] for line in result.stdout.splitlines()[:4])
        raise ValueError("heads/ 首屏包或收藏分片需核对。" + (details or "请单跑开头包 --check 查看原因"))


def compare_derived(data, files, index, counts, errors, warnings):
    def compare(name, expected):
        if name not in files or not publisher.same_json_value(load(data / name), expected):
            errors.append(name + " 缺失或与当前数据不一致")

    def family(prefix, expected):
        for name in sorted(k for k in files if k.startswith(prefix) and k[len(prefix):] not in expected):
            errors.append(name + " 不在本次生成清单内")
        for name, payload in expected.items():
            compare(prefix + name, payload)

    cards, shards, notes = share.build(data)
    if notes:
        warnings.append(f"分享构建器给出 {len(notes)} 条提醒")
    compare("share-index.json", cards)
    buckets = share.split_share_shards(shards)
    family("share/", buckets)
    counts["shareFiles"] = len(buckets)
    counts["shareable"] = sum(item.get("shareCount", 0) for item in cards["codexes"].values())
    current, notes = updates.build(data)
    compare("updates.json", current)
    if notes:
        warnings.append(f"更新索引构建器给出 {len(notes)} 条提醒")
    if {"artist_index.json", "artist_strings.json"} & files.keys() or set(artists.BOOKS.values()) <= {b["id"] for b in index}:
        sample, strings = artists.build_indices(index, data)
        compare("artist_index.json", sample)
        compare("artist_strings.json", strings)
    if any(name.startswith("tag_zh/") for name in files):
        base = data / "tag_zh"
        core = load(base / "core.json")
        shards = core["shards"]
        if not isinstance(shards, list) or len(set(shards)) != len(shards) or not set(shards) <= {b["id"] for b in index}:
            raise ValueError("tag_zh/core.json 的书目清单非法")
        tables = {"core.json": core, **{cid + ".json": load(base / (cid + ".json")) for cid in shards}}
        search = build_tag_zh.build_search_shards(tables.values())
        family("tag_zh/", {**tables, **search})
        counts["translationSearchFiles"] = len(search)
    verify_heads(data)
    counts["heads"] = sum(name.startswith("heads/") for name in files)


def audit(root):
    data = Path(root) / "site/data"
    private = Path(root) / "tools/data/image_takedowns.json"
    counts, errors, warnings = Counter(), [], []
    result = {"ok": False, "counts": counts, "warnings": warnings, "errors": errors}
    try:
        files = snapshot(data)
        manifest = protocol.make_manifest(files)
        result["release"] = manifest["release"]
        counts.update(files=len(files), bytes=sum(item["size"] for item in files.values()))
        for name, info in files.items():
            load(data / name)
            notice = capacity_notice(info["size"])
            if notice:
                warnings.append(f"{name} {info['size'] / MIB:.2f} MiB，{notice}")
        index = load(data / "codexes.json")
        owners = book_routes(index)
        counts.update(books=len(index), aliases=len(owners) - len(index))
        result["largest"] = sorted(
            ({"book": row["id"], "bytes": files[row["id"] + ".json"]["size"]} for row in index),
            key=lambda row: -row["bytes"])[:3]
        for meta in index:
            try:
                check_book(meta, load(data / (meta["id"] + ".json")), owners, counts, errors)
            except DATA_ERRORS as ex:
                errors.append(f"{meta['id']}.json 结构异常，{ex}")
        if counts["detachedOwners"]:
            warnings.append(f"{counts['detachedOwners']} 条借图使用未在书目登记的旧目录，请核对归属")
        no_links(private)
        registry = protocol.sha256(private.read_bytes()) if private.is_file() else None
        media = publish_takedowns.audit_local_data(data, registry_path=private, media_root=root)
        counts.update({k: v for k, v in media["counts"].items() if k not in ("files", "entries", "books")})
        warnings.extend(media["warnings"])
        errors.extend(media["errors"])
        diagnostics = io.StringIO()
        try:
            with redirect_stderr(diagnostics):
                plan = publisher.build_v2_release_plan(data)
            if plan.manifest != manifest:
                errors.append("发布器排除了过期文件，请核对 heads/ 或体检期间的数据变化")
        except DATA_ERRORS as ex:
            errors.append(f"发布计划校验失败，{ex}")
        warnings.extend(diagnostics.getvalue().splitlines()[:6])
        compare_derived(data, files, index, counts, errors, warnings)
        if files != snapshot(data) or (registry and protocol.sha256(private.read_bytes()) != registry):
            errors.append("体检期间数据或下架登记发生变化，请停止其它写入再查")
    except (FileNotFoundError, subprocess.TimeoutExpired) as ex:
        errors.append("缺少本地文件、Node.js 或检查超时，请检查运行环境。" + str(ex))
    except DATA_ERRORS as ex:
        errors.append(f"体检中止，{ex}")
    result["ok"] = not errors
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="输出机器可读报告")
    args = parser.parse_args(argv)
    if not args.json:
        print("正在只读检查法典、衍生索引、下架登记和媒体引用。全程离线，请暂勿编辑。", flush=True)
    result = audit(ROOT)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        c = result["counts"]
        if "books" in c:
            print(f"{c['books']} 本法典，{c['entries']} 条词条，{c['imaged']} 条有图，套图 {c['members']} 个成员。")
            print(f"{c['files']}/{protocol.MAX_FILES} 份 JSON，站内媒体引用 {c['media']} 个。")
            for row in result.get("largest", []):
                print(f"  {row['book']}   {row['bytes'] / MIB:.2f} / {protocol.MAX_SIZE // MIB} MiB")
        for label, key in (("提醒", "warnings"), ("错误", "errors")):
            items = result[key]
            for message in items[:20]:
                print(f"[{label}] {message}")
            if len(items) > 20:
                print(f"另有 {len(items) - 20} 条{label}，用 --json 查看全部。")
        print("本地检查通过。未联网验证站外内容或线上版本。" if result["ok"] else "本地体检未通过。请先核对上面的提示，未改动数据。")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
