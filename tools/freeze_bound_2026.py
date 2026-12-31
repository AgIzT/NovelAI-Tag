"""2026 合订本：截止后把注册和投稿的编号一次写进账号库，并生成页面用的公开汇总。

默认只读，打印会写入多少：
  python tools/freeze_bound_2026.py
写入编号（截止前拒绝，写完再跑也拒绝；改正式账号库，要维护者当次授权。中断后重跑会接着写）：
  python tools/freeze_bound_2026.py --apply
生成 site/assets/app/bound-2026-roster.js（只读两个库；编号还没写入时生成的是草稿）：
  python tools/freeze_bound_2026.py --roster

库里只存账号、投稿的内部编号和先后次序。汇总只有每天的注册人数、每周每月的投稿篇数和星位，不含账号或投稿编号。
"""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
ROSTER = ROOT / "site" / "assets" / "app" / "bound-2026-roster.js"
BEIJING = timezone(timedelta(hours=8))
DEADLINE = datetime(2027, 1, 1, tzinfo=BEIJING)
DEADLINE_MS = int(DEADLINE.timestamp() * 1000)
STAR_STEP = 5    # 注册那本的星位取整到 5 页一格，免得有人据此推出某个匿名账号投过稿
CHUNK = 80       # Windows 命令行一次放不下全部投稿编号
DATABASES = {"users": ("novelai-tag-users", "wrangler.users.jsonc"),
             "community": ("novelai-tag-community", "wrangler.likes.jsonc")}

DAY = "(u.created_at + 28800000) / 86400000"
PAGES = (f"SELECT u.id AS user_id, ROW_NUMBER() OVER (ORDER BY u.created_at, u.id) AS page, {DAY} AS day"
         f" FROM users u WHERE u.created_at < {DEADLINE_MS}")
# 只在还空着时写。以后有人注销，重排会让别人的页码变掉。
FREEZE = (f"INSERT INTO bound_2026_pages (user_id, page) SELECT user_id, page FROM ({PAGES})"
          " WHERE NOT EXISTS (SELECT 1 FROM bound_2026_pages)")
FROZEN = f"SELECT b.user_id AS user_id, b.page AS page, {DAY} AS day FROM bound_2026_pages b JOIN users u ON u.id = b.user_id"
WORKS = ("SELECT id, featured, status, (created_at + 28800000) / 86400000 AS day FROM submissions"
         f" WHERE status IN ('approved', 'pending') AND created_at > 0 AND created_at < {DEADLINE_MS} ORDER BY created_at, id")


class FreezeError(RuntimeError):
    pass


def remote(sql: str, database: str = "users") -> list[dict]:
    npx = shutil.which("npx")
    if not npx:
        raise FreezeError("没有找到 npx，请先安装 Node.js")
    name, config = DATABASES[database]
    result = subprocess.run(
        [npx, "--yes", "wrangler@4", "d1", "execute", name, "--remote", "--config", config, "--json", "--command", sql],
        cwd=ROOT, capture_output=True, encoding="utf-8", errors="replace", timeout=300)
    start = result.stdout.find("[")
    if result.returncode or start < 0:
        raise FreezeError(f"访问 {name} 失败：" + (result.stderr or result.stdout).strip()[-400:])
    return json.loads(result.stdout[start:])[0]["results"]


def read_all(execute) -> dict:
    """两个库的现状。编号已写入时以库里的为准，没写入时按现在的数据排。"""
    tables = {row["name"] for row in execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'bound_2026_%'")}
    ready = {"bound_2026_pages", "bound_2026_works"} <= tables
    queries = [(WORKS, "community"), ("SELECT submission_id, user_id FROM submission_owners", "users"), (PAGES, "users")]
    if ready:
        queries += [(FROZEN, "users"), ("SELECT submission_id, no FROM bound_2026_works ORDER BY no", "users")]
    with ThreadPoolExecutor(1 if execute is not remote else len(queries)) as pool:
        works, owners, live, *frozen = pool.map(lambda query: execute(*query), queries)
    pages, numbered = frozen or ([], [])
    return {"ready": ready, "works": [row for row in works if row["status"] == "approved"],
            "pending": sum(row["status"] == "pending" for row in works), "owners": owners,
            "live": live, "pages": pages, "numbered": numbered}


def freeze(execute, now: datetime, ignore_pending: bool = False) -> tuple[int, int]:
    if now < DEADLINE:
        raise FreezeError("还没到北京时间 2026-12-31 24:00，现在写入会漏掉后面注册和投稿的人")
    data = read_all(execute)
    if not data["ready"]:
        raise FreezeError("账号库还没建表，先执行迁移 0010_bound_2026.sql")
    order = [row["id"] for row in data["works"]]
    done = [row["submission_id"] for row in data["numbered"]]
    if data["pages"] and len(done) >= len(order):
        raise FreezeError("编号已经写过了，不要重排")
    if done != order[:len(done)]:
        raise FreezeError("库里已有的投稿编号和现在的次序对不上，不能接着写")
    if data["pending"] and not ignore_pending:
        raise FreezeError(f"还有 {data['pending']} 篇截止前的稿没审完，审完再写，或加 --ignore-pending 不等它们")
    if not all(re.fullmatch(r"[\w-]+", item) for item in order):
        raise FreezeError("投稿编号里有意外的字符")
    for start in range(len(done), len(order), CHUNK):
        rows = ", ".join(f"('{item}', {start + index})" for index, item in enumerate(order[start:start + CHUNK], 1))
        execute(f"INSERT INTO bound_2026_works (submission_id, no) VALUES {rows}")
    execute(FREEZE)
    counts = [int(execute(f"SELECT COUNT(*) AS n FROM {table}")[0]["n"]) for table in ("bound_2026_pages", "bound_2026_works")]
    if not data["pages"] and counts[0] != len(data["live"]) or counts[1] != len(order):
        raise FreezeError(f"写入 {counts[0]} 页、{counts[1]} 篇，预期 {len(data['live'])} 页、{len(order)} 篇，请核对")
    return counts[0], counts[1]


def star_slots(pages: list[int], total: int) -> list[int]:
    """每 5 页一格，格内按固定次序落位；人数不变，具体是哪一页看不出来。"""
    slots, used = [], Counter()
    for page in sorted(pages):
        cell = (page - 1) // STAR_STEP
        while True:
            spot = cell * STAR_STEP + (3, 1, 5, 2, 4)[used[cell] % STAR_STEP]
            used[cell] += 1
            if spot <= total:
                break
        slots.append(spot)
    return sorted(slots)


def day_label(value: int) -> str:
    return (datetime(1970, 1, 1) + timedelta(days=value)).strftime("%m.%d")


def month_of(day: int) -> int:
    date = datetime(1970, 1, 1) + timedelta(days=day)
    return date.year * 12 + date.month - 1


# 分组：[第几天 → 第几组, 第几组 → 标签]。1970-01-01 是周四，按周从周一起算。
DAILY = (lambda day: day, day_label)
WEEKLY = (lambda day: (day + 3) // 7, lambda week: day_label(week * 7 - 3))
MONTHLY = (month_of, lambda month: f"{month % 12 + 1} 月")


def tally(numbered: dict[int, int], total: int, grouping) -> list[list]:
    """按编号数每组有多少，连续列出，中间没有的组记 0。写入后消失的（注销、删稿）仍占一页，算在前一页那组。"""
    if not numbered:
        raise FreezeError("没有读到任何记录")
    group_of, label = grouping
    group = first = group_of(min(numbered.values()))
    counts = Counter()
    for number in range(1, total + 1):
        if number in numbered:
            group = max(group, group_of(numbered[number]))
        counts[group] += 1
    return [[label(value), counts[value]] for value in range(first, max(counts) + 1)]


def summarize(data: dict) -> dict:
    pages = data["pages"] or data["live"]
    page_days = {int(row["page"]): int(row["day"]) for row in pages}
    total = max(page_days, default=0)
    order = [row["submission_id"] for row in data["numbered"]] or [row["id"] for row in data["works"]]
    works = {row["id"]: row for row in data["works"]}
    work_days = {no: int(works[item]["day"]) for no, item in enumerate(order, 1) if item in works}
    page_of = {row["user_id"]: int(row["page"]) for row in pages}
    included = set(order)
    authors = {row["user_id"] for row in data["owners"] if row["submission_id"] in included}
    return {"total": total, "days": tally(page_days, total, DAILY),
            "stars": star_slots([page_of[user] for user in authors if user in page_of], total),
            "works": len(order), "weeks": tally(work_days, len(order), WEEKLY), "months": tally(work_days, len(order), MONTHLY),
            "authors": len(authors),
            "featured": [no for no, item in enumerate(order, 1) if item in works and int(works[item]["featured"])]}


def roster_source(summary: dict, draft: bool) -> str:
    pairs = lambda rows: ", ".join(f"['{label}', {count}]" for label, count in rows)
    numbers = lambda rows: ", ".join(map(str, rows))
    return (f"// 2026 合订本的公开汇总（{'草稿，截止后重新生成' if draft else '已定稿'}）。由 tools/freeze_bound_2026.py --roster 生成，不手改。\n"
            "// 注册：每天的人数和取整后的星位。投稿：每周（周一起）、每月公开的篇数和精选的编号。不含任何账号信息。\n"
            f"export const ROSTER = {{\n  final: {'false' if draft else 'true'},\n  total: {summary['total']},\n"
            f"  days: [{pairs(summary['days'])}],\n  step: {STAR_STEP},\n  stars: [{numbers(summary['stars'])}],\n"
            f"  works: {summary['works']},\n  weeks: [{pairs(summary['weeks'])}],\n  months: [{pairs(summary['months'])}],\n  featured: [{numbers(summary['featured'])}],\n}};\n")


def main(argv: list[str] | None = None, execute=remote, now: datetime | None = None, roster: Path = ROSTER) -> int:
    parser = argparse.ArgumentParser(description="2026 合订本编号")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--apply", action="store_true", help="把编号写进正式账号库")
    group.add_argument("--roster", action="store_true", help="生成页面用的公开汇总")
    parser.add_argument("--ignore-pending", action="store_true", help="不等截止前还没审完的稿")
    args = parser.parse_args(argv)
    now = now or datetime.now(BEIJING)
    try:
        if args.apply:
            pages, works = freeze(execute, now, args.ignore_pending)
            print(f"已写入 {pages} 页、{works} 篇")
            return 0
        data = read_all(execute)
        done, summary = bool(data["pages"] and data["numbered"]), summarize(data)
        print(f"{'编号已写入' if done else '编号还没写入，下面是现在的数'}：注册 {summary['total']} 人，公开投稿 {summary['works']} 篇、"
              f"作者 {summary['authors']} 位、精选 {len(summary['featured'])} 篇，待审 {data['pending']} 篇")
        if args.roster:
            roster.write_text(roster_source(summary, draft=not done), encoding="utf-8", newline="\n")
            print(f"已生成 {roster.name}{'（草稿）' if not done else ''}")
        elif not done:
            print("到时间后加 --apply 写入" if now < DEADLINE else "确认后加 --apply 写入")
        return 0
    except FreezeError as error:
        print(f"停止：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
