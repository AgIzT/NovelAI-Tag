"""One review and one conditional pointer decision for rollback or historical activation."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from itertools import islice
import json
from pathlib import Path
import time

try:
    from . import publish_takedowns as guard, r2_data_protocol as cas
    from .r2_data_snapshot import no_links
except ImportError:
    import publish_takedowns as guard
    import r2_data_protocol as cas
    from r2_data_snapshot import no_links


WORKERS = 8
SHARED_BYTES = 4 * 1024 * 1024
CANCELLED = 3


def publisher():
    try:
        from . import publish_data_r2
    except ImportError:
        import publish_data_r2
    return publish_data_r2


def snapshots(client, prefix):
    pub = publisher()
    values = {
        "v1": pub.pointer_snapshot(client, f"{prefix}/current.json"),
        "v2": pub.v2_module().snapshot(client, prefix),
    }
    pointer, _etag = values["v1"]
    if pointer:
        release = pub.normalize_release(pointer.get("release"))
        if (type(pointer.get("schemaVersion")) is not int or pointer["schemaVersion"] != 1
                or not cas.HASH_RE.fullmatch(str(pointer.get("contentHash")))
                or release != "r-" + pointer["contentHash"][:20]
                or pointer.get("manifest") != f"releases/{release}/manifest.json"):
            raise ValueError("invalid v1 pointer identity")
        if "previousRelease" in pointer and pub.normalize_release(pointer["previousRelease"]) == release:
            raise ValueError("invalid v1 previous release")
    return values


def show_pointers(frozen):
    for version, (pointer, etag) in frozen.items():
        print(f"{version} current={pointer.get('release', '无')}  previous={pointer.get('previousRelease', '无')}")
        print(f"   ETag={etag or '无'}  operationId={pointer.get('operationId', '无')}")
    print("v2 影响正式站和生产分享卡。v1 影响旧客户端和默认预览分享卡。")
    print("本次只切换选中的一侧，另一侧保持原样。新旧客户端可能看到不同数据。")


def ask(text):
    try:
        return input(text).strip()
    except EOFError:
        return ""


def load_manifest(client, prefix, version, release):
    pub = publisher()
    if version == "v2":
        return pub.v2_module().load_manifest(client, prefix, release)
    manifest = pub.load_remote_manifest(client, prefix, release)
    # v1 historically trusted the manifest's release field. Recompute the original identity.
    files = cas.make_manifest(manifest["files"])["files"]
    digest = guard.v1_content_hash(files)
    if (type(manifest.get("schemaVersion")) is not int or manifest["schemaVersion"] != 1
            or digest != manifest["contentHash"] or "r-" + digest[:20] != release):
        raise RuntimeError("v1 release manifest identity mismatch")
    return manifest


def bounded_map(function, values):
    """At most one batch is queued so Ctrl+C does not wait for the rest of the bucket."""
    values = iter(values)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        while batch := list(islice(values, WORKERS * 2)):
            yield from pool.map(function, batch)


def read_inventory(client, prefix, version, manifest, registry):
    pub = publisher()
    release = manifest["release"]
    files = manifest["files"]
    if not pub.REQUIRED_FILES.issubset(files):
        raise RuntimeError("historical release is missing required JSON")

    shared = {}

    def read(name):
        size, digest = files[name]["size"], files[name]["sha256"]
        if digest in shared:
            body = shared[digest]
            if len(body) != size:
                raise RuntimeError("shared object size mismatch: " + name)
            return name, body
        if version == "v2":
            key = cas.object_key(digest, prefix)
            pub.v2_module().verify_meta(client, key, size, digest)
        else:
            key = f"{prefix}/releases/{release}/{name}"
            pub.verify_object(client, key, size, digest)
        body = client.get_bytes(key)
        if body is None or len(body) != size or cas.sha256(body) != digest:
            raise RuntimeError("release body verification failed: " + name)
        return name, body

    if version == "v2":
        # 多个路径可指向同一个不可变对象。先核对重复的小对象，限本次库存，逐路径仍解析和检查。
        # v1 同摘要也可能是不同地址，不能复用。
        counts = Counter(item["sha256"] for item in files.values())
        remaining = SHARED_BYTES
        chosen = {}
        for name, item in sorted(files.items(), key=lambda pair: pair[1]["size"]):
            digest, size = item["sha256"], item["size"]
            if size > remaining:
                break
            if counts[digest] > 1 and digest not in chosen:
                chosen[digest] = name
                remaining -= size
        shared = {files[name]["sha256"]: body for name, body in bounded_map(read, chosen.values())}

    # The inspector reads routing metadata first, then one file at a time. Bound memory
    # even on archives with large books and many share shards.
    first = ("codexes.json", "media.json")
    routing = {name: cas.parse_json(body) for name, body in bounded_map(read, first)}
    order = guard.inspection_order(set(files) - set(first), routing["codexes.json"])
    bodies = bounded_map(read, order)
    books = {meta["id"] + ".json": meta for meta in routing["codexes.json"]}
    hashes = {name: item["sha256"] for name, item in files.items()}
    issues, positions = set(), {}
    book = None

    def consume(expected):
        nonlocal book
        if expected in routing:
            return routing[expected]
        name, body = next(bodies)
        if name != expected:
            raise RuntimeError("unexpected release audit order")
        document = cas.parse_json(body)
        if name in books:
            # 紧随本书核验其首屏与分片，只保留当前书，不二次读取对象。
            positions.clear()
            book = document
            try:
                pub.validate_book(books[name], book)
            except ValueError as error:
                issues.add(str(error))
        elif name.startswith("heads/") and not pub.matches_head(name, document, book, hashes, positions):
            issues.add(f"{name} 首屏或分片与历史整书不一致")
        return document

    try:
        inventory = guard.inspect_documents(files, consume, registry)
        # 当前或另一侧已有问题仍允许切向正确版本。只对激活目标使用这些阻断项。
        inventory.errors.update(issues)
        return inventory
    finally:
        bodies.close()


def show_delta(before, after, source, target):
    added = sorted(after.books.keys() - before.books.keys())
    removed = sorted(before.books.keys() - after.books.keys())
    changed = sorted(cid for cid in before.books.keys() & after.books.keys()
                     if source["files"][cid + ".json"] != target["files"][cid + ".json"])
    print("法典新增 " + (", ".join(added) or "无"))
    print("法典移除 " + (", ".join(removed) or "无"))
    print("法典变更 " + (", ".join(f"{cid} ({before.books[cid]} → {after.books[cid]} 条)" for cid in changed) or "无"))
    print(f"词条总数 {before.entries} → {after.entries}")
    for label, old, new in (("媒体 key", before.media, after.media), ("外部引用", before.external, after.external)):
        print(f"{label} {len(old)} → {len(new)}，新增 {len(new - old)}，移除 {len(old - new)}")
        for sign, items in (("+", new - old), ("-", old - new)):
            for item in sorted(items)[:5]:
                print(f"  {sign} {item!r}")
    print("媒体仅比较引用，指针切换不会还原或删除图片字节。")


def read_evidence(path, review):
    """An operator may supply fresh full-file hashes for exact, otherwise unverifiable references."""
    if not path:
        return {}
    doc = cas.parse_json(Path(path).read_bytes())
    if (not isinstance(doc, dict) or type(doc.get("schemaVersion")) is not int or doc["schemaVersion"] != 1
            or doc.get("review") != review or not isinstance(doc.get("media"), dict)):
        raise ValueError("人工媒体证据未绑定本次双指针、目标清单与下架登记")
    return doc["media"]


def write_review(path, review, frozen, version, target, before, after, pending):
    path = Path(path).absolute()
    no_links(path)
    if (path.suffix.lower() != ".json" or ".." in path.parts
            or not path.resolve().is_relative_to((guard.ROOT / "output").resolve())):
        raise ValueError("核验报告须为项目 output/ 内的新 JSON 文件")
    doc = {
        "schemaVersion": 1, "review": review, "pointers": frozen, "format": version, "target": target,
        "addedKeys": sorted(after.media - before.media), "removedKeys": sorted(before.media - after.media),
        "externalUnchanged": sorted(before.external & after.external),
        "externalRemoved": sorted(before.external - after.external),
        "media": {key: row for key, row in pending.items() if key in after.media or key in after.external},
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    no_links(path)
    with path.open("x", encoding="utf-8") as stream:
        json.dump(doc, stream, ensure_ascii=False, indent=2, sort_keys=True)
    print(f"仅写入本地核验模板 {path}。media 中的空白项必须按完整文件核对，不能填 ETag 或 assetRev 充当 SHA-256。")


def media_identity(info):
    return (info.get("size"), info.get("etag"), info.get("sha256")) if info else None


def verify_media(client, inventories, registry, evidence, unchanged_external, *, observed=None):
    """Signed HEAD only. Never bulk-download originals or fetch release-controlled URLs."""
    keys = set().union(*(inv.media for inv in inventories.values()))
    external = set().union(*(inv.external for inv in inventories.values()))
    if set(evidence) - keys - external:
        raise ValueError("人工证据包含本次范围外的引用")
    if keys & external:
        raise ValueError("同一引用的存储归属不明确")
    pending = {}

    def status(key):
        proof = evidence.get(key)
        if key in external:
            if key in unchanged_external and proof is None:
                return ""
            if not isinstance(proof, dict):
                pending[key] = {"size": None, "sha256": ""}
                return "外部引用未核验"
            info = proof
        else:
            info = client.head_metadata(key)
            if not info or type(info.get("size")) is not int or info["size"] <= 0:
                return "媒体缺失或为空"
            if observed is not None:
                observed[key] = media_identity(info)
            if not info.get("sha256") and info.get("etag") and not proof:
                pending[key] = {"etag": info["etag"], "size": info["size"], "sha256": ""}
            if not info.get("sha256") and isinstance(proof, dict):
                if not info.get("etag") or info["etag"] != proof.get("etag") or info["size"] != proof.get("size"):
                    return "媒体证据与当前 ETag 或长度不符"
                info = proof
        digest = info.get("sha256")
        if (type(info.get("size")) is not int or info["size"] <= 0
                or not isinstance(digest, str) or not cas.HASH_RE.fullmatch(digest)):
            return "媒体无完整 SHA-256"
        if digest in registry.hashes:
            return "媒体命中下架 SHA-256"
        return ""

    total = len(keys) + len(external)
    print(f"只读核验 {len(keys)} 个媒体 HEAD 和 {len(external)} 个外部引用，最多 {WORKERS} 路并发，"
          "可按 Ctrl+C 取消。", flush=True)
    started = time.monotonic()
    ordered = sorted(keys) + sorted(external)
    issues = {}
    for n, (key, reason) in enumerate(zip(ordered, bounded_map(status, ordered)), 1):
        if reason:
            issues[key] = reason
        if n == min(WORKERS, total) or n % 500 == 0 or n == total:
            remaining = (time.monotonic() - started) * (total - n) / n
            print(f"媒体核验 {n}/{total}，预计剩余 {remaining:.0f} 秒", flush=True)
    for release, inv in inventories.items():
        failed = sorted((inv.media | inv.external) & issues.keys())
        if failed:
            inv.errors.add(f"{len(failed)} 个媒体未通过核验")
            for key in failed[:5]:
                print(f"{release}: {issues[key]} {key!r}")
        print(f"{release}  " + ("禁止激活：" + "，".join(sorted(inv.errors)) if inv.errors else "核验通过"))
    return pending


def change_release(client, prefix, version, release=None, *, menu=False, preview=False, confirm=False,
                   expected_snapshot=None, evidence_path=None, review_out=None):
    """A single review shared by both CLI actions and both public activation functions."""
    pub = publisher()
    prefix = cas.data_prefix(prefix)
    frozen = snapshots(client, prefix)
    show_pointers(frozen)
    if menu:
        version = {"1": "v1", "2": "v2", "v1": "v1", "v2": "v2"}.get(
            ask("输入 1 回滚 v1 或 2 回滚 v2，回车取消："))
        if not version:
            return None
    if version not in frozen:
        raise ValueError("activate/rollback require an explicit single format")
    current, _etag = frozen[version]
    if expected_snapshot is not None and expected_snapshot != frozen[version]:
        raise RuntimeError("current pointer conflict before review")
    if not current:
        raise ValueError("所选格式没有当前版本")
    action = "ACTIVATE" if release is not None else "ROLLBACK"
    target = current.get("previousRelease") if release is None else release
    if not target:
        raise ValueError("current pointer has no previousRelease")
    (cas.valid_release if version == "v2" else pub.normalize_release)(target)
    previous = current.get("previousRelease") if current["release"] == target else current["release"]
    print(f"{action} {version} 目标={target}，切换后 previous={previous or '无'}")
    registry = guard.load_registry()
    required = {target: version}
    for layout, (pointer, _etag) in frozen.items():
        for field in ("release", "previousRelease"):
            if pointer.get(field):
                required[pointer[field]] = layout

    def ensure_snapshot():
        if snapshots(client, prefix) != frozen:
            raise RuntimeError("current pointer conflict; review both pointers again")
        guard.require_unchanged(registry)

    manifests, inventories = {}, {}
    for rid, layout in required.items():
        print(f"只读核对 {layout} 清单与正文 {rid}", flush=True)
        manifest = manifests[rid] = load_manifest(client, prefix, layout, rid)
        inventories[rid] = read_inventory(client, prefix, layout, manifest, registry)
        if guard.frozen_snapshot(registry, manifest):
            inventories[rid].errors.add("数据快照命中冻结版本")
    for pointer, _etag in frozen.values():
        if pointer and pointer["contentHash"] != manifests[pointer["release"]]["contentHash"]:
            raise RuntimeError("current pointer and manifest disagree")
    source = current["release"]
    show_delta(inventories[source], inventories[target], manifests[source], manifests[target])
    review = cas.sha256(cas.json_bytes([prefix, frozen, version, manifests[target], registry.digest]))
    print(f"本次核验标识 review={review}")
    ensure_snapshot()
    if inventories[target].errors:
        raise RuntimeError("禁止激活目标：" + "，".join(sorted(inventories[target].errors)))
    before, after = inventories[source], inventories[target]
    common = before.external & after.external
    group = cas.sha256(cas.json_bytes(sorted(common)))[:12]
    if common:
        print(f"{len(common)} 个既有外部引用未变化，整组摘要 {group}。外部服务不随本站回滚，"
              "仅核对归属和引用，未读取外部实时内容。请核对整组风险后确认。")
    if menu and not evidence_path and not preview and (after.media or after.external):
        count = len(set().union(*(inv.media for inv in inventories.values())))
        print(f"将只读检查 {count} 个本站媒体对象。耗时取决于网络，可在核验时按 Ctrl+C 停止。")
        if after.external - before.external:
            print("新增或替换了外部引用，需要本次私有核验证据。")
        choice = ask("输入 Y 开始检查，或输入证据 JSON 文件路径，回车取消：").strip('"')
        if not choice:
            return None
        if choice.lower() != "y":
            evidence_path = choice
    evidence = read_evidence(evidence_path, review)
    observed = {}
    pending = verify_media(client, inventories, registry, evidence, common, observed=observed)
    if review_out:
        write_review(review_out, review, frozen, version, target, before, after, pending)
    if inventories[target].errors:
        raise RuntimeError("禁止激活目标：下架命中或媒体核验不完整。可用 --preview --review-out output/<新文件>.json 核对缺项")
    if hasattr(client, "check_history_public"):
        client.check_history_public(prefix, frozen, manifests[target])
    ensure_snapshot()
    if preview:
        print("只读预览结束，未切换指针。")
        return {"preview": True}
    if confirm or menu or common or hasattr(client, "check_history_public"):
        phrase = f"{action} {version} {target}" + (f" {group}" if common else "")
        if ask(f"核对本次目标后输入「{phrase}」确认，回车取消：") != phrase:
            return None
    for rid, layout in required.items():
        if load_manifest(client, prefix, layout, rid) != manifests[rid]:
            raise RuntimeError("release manifest changed after review")
    # 指针的条件写只保护指针，不能保证图片也未变化。确认后按目标去重再读，
    # 比对第一次由存储返回的原始证据（包括需人工补证时的 ETag 和长度）。
    if after.media:
        ensure_snapshot()
        targets = sorted(after.media)
        print(f"切换前复核目标的 {len(targets)} 个媒体对象。", flush=True)
        for key, info in zip(targets, bounded_map(client.head_metadata, targets)):
            if not info or type(info.get("size")) is not int or media_identity(info) != observed.get(key):
                raise RuntimeError(f"确认后目标媒体已变化，停止切换并重新核验：{key!r}")
    ensure_snapshot()
    if version == "v2":
        return pub.v2_module().activate_prepared_v2(client, manifests[target], prefix, frozen[version])
    pointer = pub.build_pointer(manifests[target], previous_release=pub.previous_release_for(current, target))
    key = f"{prefix}/current.json"
    client.put_pointer(key, pub.json_bytes(pointer), frozen[version][1])
    if client.get_json(key) != pointer:
        raise RuntimeError("current pointer verification failed; check both pointers before retrying")
    return {"pointer": pointer}
