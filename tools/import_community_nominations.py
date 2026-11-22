"""Read authorized, approved nominations and append verified originals to the local featured pack."""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
from collections import Counter
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from local_file_transaction import atomic_write_bytes, run_file_transaction
from pack_import_core import (attach_per_image_prompts, build_tree, clean_character_prompts,
                              clean_positive_prompt, inspect_image, make_staging_directory,
                              per_image_prompt_issues, set_prompt_note, sha256_file, validate_asset,
                              write_asset_bundle_from_paths, write_json)

ROOT = Path(__file__).resolve().parents[1]
BOOK = "community_curated_pack"
API = "https://novelai.quicktagcloud.com/api/admin/community/"
CATEGORIES = {"画风", "人物", "服装", "动作", "构图", "场景", "随手分享"}
ROLES = {"safe": "safe", "sfw": "safe", "general": "safe", "restricted": "restricted",
         "nsfw": "r18", "r18": "r18", "r18g": "r18g"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # Bearer 只发给固定同源审核 API。


class ReviewSource:
    def __init__(self, token):
        self.opener = build_opener(NoRedirect())
        self.token = token

    def read(self, path, limit):
        request = Request(API + path, headers={"Authorization": "Bearer " + self.token})
        with self.opener.open(request, timeout=45) as response:
            body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError("审核接口返回内容超限")
        return body

    def manifest(self):
        payload = json.loads(self.read("nominations", 8 * 1024 * 1024))
        if payload.get("ok") is not True or not isinstance(payload.get("items"), list):
            raise ValueError("待入典清单无效")
        return payload["items"]

    def original(self, key):
        return self.read("asset?" + urlencode({"key": key}), 10 * 1024 * 1024)


def rating_of(item):
    raw = str(item.get("rating") or "").lower()
    if raw and raw not in ROLES:
        raise ValueError("未识别的分级，需要审核确认")
    rating = ROLES.get(raw, "safe")
    nsfw = item.get("nsfw") or any(im.get("label") == "nsfw" for im in item["images"])
    return "r18" if nsfw and rating != "r18g" else rating


def verified_author_url(value):
    url = str(value or "")
    parts = urlsplit(url)
    return url if parts.scheme in {"https", "http"} and parts.hostname and not parts.username and not parts.password else ""


def plan_entry(item, source, stage, seen_hashes):
    ident = str(item.get("id") or "")
    if not re.fullmatch(r"[0-9a-fA-F-]{8,40}", ident):
        raise ValueError("投稿 ID 无效")
    if (item.get("status") != "approved" or item.get("nominate") is not True
            or item.get("consentVersion") != 1 or not item.get("consentAt")):
        raise ValueError("未获明确的署名入典许可或未通过审核")
    images = item.get("images") or []
    if not 1 <= len(images) <= 6:
        raise ValueError("原图数量无效")
    cat = item.get("category", [])
    if len(cat) != 1 or cat[0] not in CATEGORIES:
        raise ValueError("未识别的投稿分类")
    cover = item.get("coverIndex", 0)
    if not isinstance(cover, int) or not 0 <= cover < len(images):
        raise ValueError("封面序号无效")
    rating = rating_of(item)
    members = []
    source_ids = []
    for idx in [cover, *(i for i in range(len(images)) if i != cover)]:
        image = images[idx]
        key = image.get("origKey") or ""
        if not re.fullmatch(rf"community/img/{re.escape(ident)}/{idx+1}\.orig\.(png|jpg|jpeg|webp)", key):
            raise ValueError(f"第 {idx + 1} 张缺少可核对的原图")
        expected = image.get("sha256") or ""
        if not re.fullmatch(r"[a-f0-9]{64}", expected):
            raise ValueError(f"第 {idx + 1} 张没有服务端原图摘要")
        if expected in seen_hashes or expected in source_ids:
            keeper = seen_hashes.get(expected, ident)
            raise ValueError(f"第 {idx + 1} 张原图重复，已保留于 {keeper}")
        target = stage / "source" / ident / key.rsplit("/", 1)[1]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.original(key))
        meta = inspect_image(target)
        if meta["error"] or not meta["readable"] or meta["sha256"] != expected:
            raise ValueError(f"第 {idx + 1} 张原图无法读取或摘要不匹配")
        if not meta["prompt"]:
            raise ValueError(f"第 {idx + 1} 张缺少可复核的原图主提示词")
        if (clean_positive_prompt(image.get("rawTag")) != meta["prompt"]
                or str(image.get("negative") or "").strip() != meta["negative"]
                or clean_character_prompts(image.get("characterPrompts")) != meta["characterPrompts"]):
            raise ValueError(f"第 {idx + 1} 张审核词与原图不符，请复核")
        members.append(meta)
        source_ids.append(expected)
    entry_id = BOOK + "-" + ident
    assets = write_asset_bundle_from_paths({
        "entryId": entry_id, "sources": [{**m, "imageFields": {"rawTag": m["prompt"]}} for m in members],
        "thumbDir": stage / "images", "originalDir": stage / "originals",
    })
    del assets["entryId"]
    main = members[0]
    credit = item.get("submitter") or "匿名投稿"
    notes = [set_prompt_note(len(members))] if len(members) > 1 else []
    notes.append("共创投稿 · " + credit)
    entry = {"id": entry_id, "title": item.get("title") or "共创投稿", "serialTitle": "共创 " + ident,
             "path": [cat[0]], "rating": rating, "tags": main["prompt"], "negative": main["negative"],
             "credit": credit, "creditUrl": verified_author_url(item.get("authorUrl")), "note": "\n".join(notes),
             "communitySourceId": ident, "communitySourceHashes": source_ids, "isNew": True, **assets}
    if main["characterPrompts"]:
        entry["characterPrompts"] = main["characterPrompts"]
    attach_per_image_prompts(entry, members)
    issues = validate_asset(entry, stage / "images", stage / "originals") + per_image_prompt_issues(entry, members, entry_id)
    if issues:
        raise ValueError(", ".join(issues))
    seen_hashes.update({key: ident for key in source_ids})
    audit = [{"source": m["sourceType"], "sha256": m["sha256"], "entryId": entry_id, "rating": rating,
              "path": entry["path"], "original": Path(m["sourcePath"]).name, "roles": len(m["characterPrompts"]),
              "negativeRoles": sum(bool(slot.get("negative")) for slot in m["characterPrompts"])} for m in members]
    return entry, audit


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


@contextmanager
def application_lock(path):
    with path.open("a+b") as handle:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def import_nominations(root, source, apply=False, confirm=None):
    root = Path(root).resolve()
    index_path = root / "site/data/codexes.json"
    book_path = index_path.with_name(BOOK + ".json")
    index_bytes = index_path.read_bytes()
    index = json.loads(index_bytes)
    if not isinstance(index, list):
        raise ValueError("本地书目格式无效")
    index_items = [meta for meta in index if meta.get("id") == BOOK]
    if len(index_items) != int(book_path.exists()):
        raise ValueError("本地共创精选册与书目登记不一致，请先核对")
    book_bytes = book_path.read_bytes() if book_path.exists() else None
    book = json.loads(book_bytes) if book_bytes else {
        "id": BOOK, "type": "pack", "title": "共创广场 · 入典精选", "version": "",
        "author": "共创投稿者", "hasOriginal": True, "source": "共创广场 · 已获署名入典许可",
        "links": [], "contributors": [], "entries": [],
    }
    if book.get("id") != BOOK or book.get("type") != "pack":
        raise ValueError("目标不是共创精选图包")
    thumb_dir = root / "site/images" / BOOK
    orig_dir = root / "originals" / BOOK
    if not book_bytes and any(p.exists() and any(p.iterdir()) for p in (thumb_dir, orig_dir)):
        raise ValueError("首次入典的目标资源目录已被占用")
    entries = book["entries"]
    known_ids = {e["id"] for e in entries}
    if len(known_ids) != len(entries):
        raise ValueError("现有图包存在重复词条 ID")
    known = {e["communitySourceId"]: e for e in entries if "communitySourceId" in e}
    seen_hashes = {h: e["id"] for e in entries for h in e.get("communitySourceHashes", [])}
    stage = make_staging_directory(root / "output/community-nominations", "batch-")
    (stage / "images").mkdir()
    (stage / "originals").mkdir()
    nominated = sorted(source.manifest(), key=lambda item: item["id"])
    fresh = []
    report = {"stage": str(stage), "received": len(nominated), "existing": [], "blocked": [], "entries": [], "media": [], "applied": False}
    ids = set()
    transfers = {}
    for item in nominated:
        ident = str(item.get("id") or "")
        if ident in ids:
            raise ValueError("重复清单 ID")
        ids.add(ident)
        if ident in known:
            current = known[ident]
            issues = validate_asset(current, thumb_dir, orig_dir)
            for im, expected in zip(current.get("images", []), current.get("communitySourceHashes", []), strict=True):
                original = orig_dir / im["original"]
                if not original.is_file() or sha256_file(original) != expected:
                    issues.append("已入典原图与冻结摘要不符 " + original.name)
            if sorted(image.get("sha256") or "" for image in item["images"]) != sorted(current.get("communitySourceHashes", [])):
                issues.append("投稿原件与已入典版本不同，保留现有条目供人工复核")
            if issues:
                report["blocked"].append({"id": ident, "reason": "，".join(issues)})
            else:
                report["existing"].append(ident)
            continue
        try:
            if BOOK + "-" + ident in known_ids:
                raise ValueError("目标词条 ID 已被占用")
            entry, audit = plan_entry(item, source, stage, seen_hashes)
            for image in entry["images"]:
                for name, dest, src in [(image["path"], thumb_dir, stage / "images"), (image["original"], orig_dir, stage / "originals")]:
                    if (dest / name).exists():
                        raise ValueError("目标文件已存在 " + name)
                    transfers[dest / name] = src / name
            fresh.append(entry)
            report["entries"].append({"id": ident, "entryId": entry["id"], "author": entry["credit"], "at": item["consentAt"]})
            report["media"].extend(audit)
        except (ValueError, OSError) as ex:
            report["blocked"].append({"id": ident, "reason": str(ex)})
    report["categories"] = dict(Counter(e["path"][0] for e in fresh))
    report["sources"] = dict(Counter(row["source"] for row in report["media"]))
    write_json(stage / "计划.json", report)
    print(f"待入典 {len(nominated)}，新增 {len(fresh)}，已有 {len(report['existing'])}，阻塞 {len(report['blocked'])}。")
    print("核对清单：" + str(stage / "计划.json"))
    for problem in report["blocked"]:
        print(problem["id"], problem["reason"])
    if report["blocked"] or not fresh or not (apply or (confirm and confirm())):
        return report
    if sorted(source.manifest(), key=lambda item: item["id"]) != nominated:
        raise ValueError("审核、分级或作者授权已变化，请重新预演")
    all_entries = entries + fresh
    book.update(entries=all_entries, tree=build_tree(all_entries), entryCount=len(all_entries),
                imagedCount=sum(bool(e.get("image")) for e in all_entries), version=date.today().isoformat())
    contributors = list(book.get("contributors") or [])
    for e in fresh:
        item = {"name": e["credit"], "role": "共创原图与提示词"}
        if e["creditUrl"]:
            item["url"] = e["creditUrl"]
        if item not in contributors:
            contributors.append(item)
    book["contributors"] = contributors
    metadata = {k: v for k, v in book.items() if k not in {"entries", "tree"}}
    if index_items:
        index_items[0].update(metadata)
    else:
        index.append(metadata)
    target_meta = next(meta for meta in index if meta["id"] == BOOK)
    if not target_meta.get("cover"):
        cover = next((e for e in all_entries if e["rating"] == "safe"), None)
        if cover:
            target_meta.update(cover=cover["image"], coverRev=cover["assetRev"])
    def commit():
        for dest, staged in transfers.items():
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as output:
                output.write(staged.read_bytes())
            if sha256_file(dest) != sha256_file(staged):
                raise OSError("资源校验失败 " + dest.name)
        atomic_write_bytes(book_path, json_bytes(book))
        atomic_write_bytes(index_path, json_bytes(index))
        for e in fresh:
            if validate_asset(e, thumb_dir, orig_dir):
                raise OSError("写后校验失败 " + e["id"])
    with application_lock(stage.parent / "apply.lock"):
        if index_path.read_bytes() != index_bytes or (book_path.read_bytes() if book_path.exists() else None) != book_bytes:
            raise ValueError("书目或目标册已变化，请重新预演")
        if any(path.exists() for path in transfers):
            raise ValueError("目标资源已变化，请重新预演")
        _, backup = run_file_transaction(root, [*transfers, book_path, index_path], commit, "community-nominations")
    report.update(applied=True, backup=backup)
    write_json(stage / "计划.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description="拉取已授权的共创待入典稿，预演本地精选图包增量。")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="核验后应用到本地")
    mode.add_argument("--interactive", action="store_true", help="先显示计划，再选择是否应用")
    args = parser.parse_args()
    token = os.environ.get("COMMUNITY_REVIEW_TOKEN") or getpass.getpass("审核口令（输入隐藏）：")
    if not token.strip():
        parser.error("需要审核口令")
    confirm = (lambda: input("写入上述新增条目与原图？[y/N] ").strip().lower() == "y") if args.interactive else None
    report = import_nominations(ROOT, ReviewSource(token.strip()), args.apply, confirm)
    if report["blocked"]:
        raise SystemExit(1)
    if report["applied"]:
        print("本地已收录。核查后可按现有流程发布数据。")


if __name__ == "__main__":
    main()
