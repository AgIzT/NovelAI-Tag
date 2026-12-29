# -*- coding: utf-8 -*-
"""
卡片小图档：从缩略图生成瀑布流卡片用的 WebP 小图。

  site/images/<codexId>/<name>.<ext>  ->  site/cards/<codexId>/<name>.webp
  R2 key: cards/<codexId>/<name>.webp

只给本站 R2 的词条图（主图和 images[] 里的副图）与显式声明同版 coverCardRev 的封面生成小图；外部书照旧。
前端按卡片实际像素挑档（site/assets/app/media.js 的 cardUrl），两边的规格常量由
tools/test_card_images.py 对齐。改规格时同时改 PREFIX（如 cards2），让网址随之变化，
否则浏览器和 CDN 会继续用旧图。

`sync_r2.py` 在上传前调用 ensure_cards()；也可以单独运行：

  python tools/card_images.py [--codex ID ...] [--dry-run] [--workers N]
"""
import argparse
import concurrent.futures
import json
import os
import sys
from pathlib import Path, PurePosixPath

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
CARD_DIR = ROOT / "site" / "cards"
SOURCES_NAME = ".sources.json"

PREFIX = "cards"
PORTRAIT_WIDTH = 480
LANDSCAPE_WIDTH = 960
LANDSCAPE_MIN_ASPECT = 1.2
QUALITY = 75
METHOD = 6
SPEC = f"w{PORTRAIT_WIDTH}/{LANDSCAPE_WIDTH}@{LANDSCAPE_MIN_ASPECT}-q{QUALITY}-m{METHOD}"

# 小批量直接在本进程里做，免得为几张图起进程池。
POOL_THRESHOLD = 16
SAVE_EVERY = 1000


def card_size(width, height):
    """宽高比 >= 1.2 的横图（瀑布流里跨两列）给 960 宽，其余 480 宽；不放大。"""
    try:
        width, height = int(width), int(height)
    except (TypeError, ValueError):
        return None
    if width <= 0 or height <= 0:
        return None
    target = LANDSCAPE_WIDTH if width / height >= LANDSCAPE_MIN_ASPECT else PORTRAIT_WIDTH
    card_width = min(target, width)
    return card_width, max(1, round(height * card_width / width))


def card_name(image):
    return PurePosixPath(str(image).replace("\\", "/")).with_suffix(".webp").as_posix()


def card_key(cid, name, prefix=PREFIX):
    return f"{prefix.strip('/')}/{cid}/{name}"


def _load_sources(card_dir):
    try:
        data = json.loads((card_dir / SOURCES_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("spec") != SPEC or not isinstance(data.get("cards"), dict):
        return {}
    return data["cards"]


def _save_sources(card_dir, cards):
    card_dir.mkdir(parents=True, exist_ok=True)
    path = card_dir / SOURCES_NAME
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps({"spec": SPEC, "cards": cards}, ensure_ascii=False, separators=(",", ":")),
                         encoding="utf-8")
    os.replace(temporary, path)


def render_card(source, target):
    """Worker：读缩略图，按规格缩放并写出 WebP。返回 (宽, 高)。"""
    source, target = Path(source), Path(target)
    with Image.open(source) as opened:
        im = ImageOps.exif_transpose(opened)
        icc = opened.info.get("icc_profile")
        alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        im = im.convert("RGBA" if alpha else "RGB")
    size = card_size(*im.size)
    if size is None:
        raise ValueError(f"unusable image size {im.size}")
    if size != im.size:
        im = im.resize(size, Image.Resampling.LANCZOS)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    options = {"quality": QUALITY, "method": METHOD}
    if icc:
        options["icc_profile"] = icc
    try:
        im.save(temporary, "WEBP", **options)
        os.replace(temporary, target)
    finally:
        if temporary.exists():
            temporary.unlink()
    return size


def _render_job(job):
    rel, source, target = job
    try:
        return rel, render_card(source, target), None
    except Exception as ex:  # 一张坏图不拖垮整批
        return rel, None, f"{type(ex).__name__}: {ex}"


def default_workers():
    return max(1, min(8, (os.cpu_count() or 2) - 1))


def ensure_cards(jobs, generate=True, card_dir=None, workers=None, log=print):
    """jobs: (codexId, image, thumbPath, thumbSha256, (width, height) | None)，通常由
    sync_r2.collect_assets(card_jobs=...) 收集。

    缩略图哈希没变、规格没变、文件还在的跳过；其余在 generate=True 时重新生成。
    返回 (ready, issues, stats)：ready 是已就绪小图的 (codexId, name, path)。"""
    card_dir = Path(card_dir or CARD_DIR)
    stats = {"planned": 0, "ready": 0, "generated": 0, "would_generate": 0, "failed": 0, "skipped": 0}
    issues = []

    unique = {}
    for cid, image, thumb_path, thumb_sha, dims in jobs:
        unique.setdefault((cid, image), (cid, image, Path(thumb_path), thumb_sha, dims))
    by_name = {}
    for job in unique.values():
        by_name.setdefault((job[0], card_name(job[1])), []).append(job)

    sources = _load_sources(card_dir)
    ready, todo = [], []
    for (cid, name), group in sorted(by_name.items()):
        if len(group) > 1:
            images = ", ".join(sorted(job[1] for job in group))
            issues.append(f"card name collision in {cid}: {images} -> {name}; cards keep the thumbnail")
            stats["skipped"] += len(group)
            continue
        _cid, image, thumb_path, thumb_sha, dims = group[0]
        if not thumb_sha or (dims and card_size(*dims) is None):
            stats["skipped"] += 1
            continue
        stats["planned"] += 1
        rel = f"{cid}/{name}"
        target = card_dir / cid / name
        record = sources.get(rel)
        if record and record.get("source") == thumb_sha and target.is_file():
            ready.append((cid, name, target))
        else:
            todo.append((rel, cid, name, thumb_path, thumb_sha, target))

    if todo and not generate:
        stats["would_generate"] = len(todo)
    elif todo:
        log(f"generating {len(todo)} card image(s)", flush=True)
        by_rel = {item[0]: item for item in todo}
        work = [(rel, str(item[3]), str(item[5])) for rel, item in by_rel.items()]
        done = 0

        def accept(result):
            nonlocal done
            rel, size, error = result
            _rel, cid, name, _thumb, thumb_sha, target = by_rel[rel]
            done += 1
            if error:
                stats["failed"] += 1
                issues.append(f"card image failed {rel}: {error}")
            else:
                stats["generated"] += 1
                sources[rel] = {"source": thumb_sha, "w": size[0], "h": size[1]}
                ready.append((cid, name, target))
            if done % SAVE_EVERY == 0:
                _save_sources(card_dir, sources)
                log(f"card progress: {done}/{len(work)}, fail {stats['failed']}", flush=True)

        count = workers or default_workers()
        if len(work) < POOL_THRESHOLD or count <= 1:
            for job in work:
                accept(_render_job(job))
        else:
            with concurrent.futures.ProcessPoolExecutor(max_workers=count) as pool:
                for result in pool.map(_render_job, work, chunksize=32):
                    accept(result)
        _save_sources(card_dir, sources)
        log(f"card progress: {done}/{len(work)}, fail {stats['failed']}", flush=True)

    stats["ready"] = len(ready)
    return sorted(ready), issues, stats


def main(argv=None):
    parser = argparse.ArgumentParser(description="Generate WebP card images from local thumbnails.")
    parser.add_argument("--codex", action="append", help="Only this codex id (repeatable).")
    parser.add_argument("--dry-run", action="store_true", help="Report how many cards would be generated.")
    parser.add_argument("--workers", type=int, default=None, help="Parallel processes (default %d)." % default_workers())
    args = parser.parse_args(argv)

    if __package__:
        from . import sync_r2
    else:
        import sync_r2

    jobs = []
    sync_r2.collect_assets(apply_metadata=False, manifest_objects=sync_r2.load_manifest(), card_jobs=jobs)
    if args.codex:
        wanted = set(args.codex)
        jobs = [job for job in jobs if job[0] in wanted]
    _ready, issues, stats = ensure_cards(jobs, generate=not args.dry_run, workers=args.workers)
    print("card images: " + ", ".join(f"{key} {value}" for key, value in stats.items()))
    for issue in issues[:30]:
        print(f"- {issue}")
    if len(issues) > 30:
        print(f"... {len(issues) - 30} more issue(s)")
    return 1 if stats["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
