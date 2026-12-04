"""只读：把正式桶里投稿与反馈记录相关的对象原样存到本机私密目录，供 migrate_records_to_d1.mjs export --from-raw 使用。

只调用 R2 S3 接口的列表与读取（GET），不写、不删。wrangler 远程绑定要连 *.workers.dev，本机直连会在 TLS 握手断开，
所以改走发布数据用的 r2.cloudflarestorage.com 直连（sync_r2.R2Client，自带重试）。

用法：python tools/dump_record_objects_r2.py --out output/<目录> [--config <r2_config.json>]
输出：<out>/private/raw.json（含反馈联系方式等，output/ 不进 Git，用完删）
"""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import sync_r2  # noqa: E402

BUCKET = "novelai-strings"
PREFIXES = (
    "community/records", "community/pending", "community/approved", "community/hidden", "community/rejected", "community/deleted",
    "feedback/records", "feedback/pending", "feedback/resolved", "feedback/ignored",
)
SINGLE_KEYS = ("community/community.json", "feedback/public.json")


def out_dir(value):
    path = (ROOT / value).resolve()
    output = (ROOT / "output").resolve()
    if path == output or output not in path.parents:
        raise SystemExit("--out 必须在仓库 output/ 下")
    return path


def read(client, key):
    status, headers, body = client.get(key)
    if status == 404:
        return {"key": key, "missing": True}
    if status != 200:
        raise RuntimeError(f"GET {key} 返回 {status}")
    item = {"key": key, "etag": (headers.get("etag") or "").strip('"'), "size": len(body)}
    try:
        item["text"] = body.decode("utf-8")
    except UnicodeDecodeError:
        item["base64"] = base64.b64encode(body).decode("ascii")
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True)
    parser.add_argument("--config", help="r2_config.json 路径；默认用仓库根目录那份")
    args = parser.parse_args()
    target = out_dir(args.out) / "private" / "raw.json"
    if target.exists():
        raise SystemExit(f"{target} 已存在；换一个新目录")
    if args.config:
        sync_r2.CONFIG_PATH = Path(args.config).resolve()
    config = sync_r2.load_config(required=True)
    client = sync_r2.R2Client({**config, "bucket": BUCKET})
    try:
        before = {key: read(client, key) for key in SINGLE_KEYS}
        listed = {}
        for prefix in PREFIXES:
            listed.update(client.list_objects_v2(prefix, quiet=True))
        keys = sorted(key for key in listed if key.endswith(".json"))
        with ThreadPoolExecutor(max_workers=6) as pool:
            objects = list(pool.map(lambda key: read(client, key), keys))
        after = read(client, "community/community.json")
    finally:
        client.close()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({
        "version": 1, "bucket": BUCKET, "prefixes": PREFIXES,
        "aggregateBefore": before["community/community.json"], "aggregateAfterEtag": after.get("etag", ""),
        "feedbackPublic": before["feedback/public.json"], "objects": objects,
    }, ensure_ascii=False), encoding="utf-8")
    summary = {"objects": len(objects), "missingAfterList": sum(1 for item in objects if item.get("missing")),
               "bytes": sum(item.get("size", 0) for item in objects),
               "aggregateChangedDuringDump": before["community/community.json"].get("etag") != after.get("etag")}
    (target.parent.parent / "dump-summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
