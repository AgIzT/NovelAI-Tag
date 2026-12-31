"""合订本编号工具：两个库的真实迁移 SQL + 内存 SQLite，不联网。"""

import contextlib
from datetime import timedelta
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest

from tools import freeze_bound_2026 as bound

ROOT = Path(__file__).resolve().parents[1]
DAY_MS = 86_400_000


def database(folder):
    db = sqlite3.connect(":memory:", isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    for path in sorted((ROOT / folder).glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))
    return db


class FreezeBoundTest(unittest.TestCase):
    def setUp(self):
        self.dbs = {"users": database("migrations-users"), "community": database("migrations")}

    def tearDown(self):
        for db in self.dbs.values():
            db.close()

    def execute(self, sql, name="users"):
        return [dict(row) for row in self.dbs[name].execute(sql).fetchall()]

    def add(self, user, created):
        self.dbs["users"].execute("INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, 'a***@x', ?)", (user, user, created))

    def post(self, item, created, user=None, status="approved", featured=0):
        self.dbs["community"].execute(
            "INSERT INTO submissions (id, status, revision, op_id, record, featured, created_at) VALUES (?, ?, 1, 'op', '{}', ?, ?)",
            (item, status, featured, created))
        if user:
            self.dbs["users"].execute("INSERT INTO submission_owners VALUES (?, ?, ?, 'submit', 'production')", (item, user, created))

    def pages(self):
        return {row["user_id"]: row["page"] for row in self.execute("SELECT * FROM bound_2026_pages")}

    def works(self):
        return {row["submission_id"]: row["no"] for row in self.execute("SELECT * FROM bound_2026_works")}

    def run_main(self, *argv, now=bound.DEADLINE, roster=None):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = bound.main(list(argv), execute=self.execute, now=now, roster=roster or Path("unused"))
        return code, out.getvalue() + err.getvalue()

    def test_order_and_deadline(self):
        last = bound.DEADLINE_MS - 1
        self.add("b", 1000)
        self.add("a", 1000)                       # 同一毫秒按编号排，次序固定
        self.add("late", bound.DEADLINE_MS)       # 24:00 整算 2027 年
        self.add("eve", last)
        self.post("w2", 2000, "a")
        self.post("w1", 2000)                     # 没登录投的也占一个编号
        self.post("w-eve", last, "late")          # 2026 年投、2027 年才注册认领，也有编号
        self.post("w-late", bound.DEADLINE_MS, "a")
        for status in ("rejected", "hidden", "deleted"):
            self.post("w-" + status, 1500, "a", status)
        self.assertEqual(bound.freeze(self.execute, bound.DEADLINE), (3, 3))
        self.assertEqual(self.pages(), {"a": 1, "b": 2, "eve": 3})
        self.assertEqual(self.works(), {"w1": 1, "w2": 2, "w-eve": 3})

    def test_refuses_early_and_twice(self):
        self.add("a", 1000)
        self.post("w", 1000, "a")
        code, text = self.run_main("--apply", now=bound.DEADLINE - timedelta(seconds=1))
        self.assertEqual(code, 1)
        self.assertIn("还没到", text)
        self.assertEqual((self.pages(), self.works()), ({}, {}))
        self.assertEqual(self.run_main("--apply")[0], 0)
        self.add("b", 500)
        self.post("w0", 500, "b")
        code, text = self.run_main("--apply")
        self.assertEqual(code, 1)
        self.assertEqual((self.pages(), self.works()), ({"a": 1}, {"w": 1}))

    def test_waits_for_pending(self):
        self.add("a", 1000)
        self.post("w", 1000, "a")
        self.post("waiting", 2000, "a", "pending")
        self.post("next-year", bound.DEADLINE_MS, "a", "pending")
        code, text = self.run_main("--apply")
        self.assertEqual(code, 1)
        self.assertIn("还有 1 篇", text)
        self.assertEqual((self.pages(), self.works()), ({}, {}))
        self.assertEqual(self.run_main("--apply", "--ignore-pending")[0], 0)
        self.assertEqual(self.works(), {"w": 1})

    def test_resumes_after_interruption(self):
        self.add("a", 1000)
        for index in range(bound.CHUNK * 2 + 5):
            self.post(f"w{index:03}", 1000 + index, "a")
        calls = 0

        def flaky(sql, name="users"):
            nonlocal calls
            if sql.startswith("INSERT INTO bound_2026_works"):
                calls += 1
                if calls == 2:
                    raise bound.FreezeError("断网")
            return self.execute(sql, name)

        with self.assertRaises(bound.FreezeError):
            bound.freeze(flaky, bound.DEADLINE)
        self.assertEqual((len(self.works()), self.pages()), (bound.CHUNK, {}))
        self.assertEqual(bound.freeze(self.execute, bound.DEADLINE), (1, bound.CHUNK * 2 + 5))
        self.assertEqual(sorted(self.works().values()), list(range(1, bound.CHUNK * 2 + 6)))

    def test_missing_table_and_read_only_default(self):
        self.add("a", 1000)
        self.post("w", 1000, "a")
        self.assertEqual(self.run_main()[0], 0)
        self.assertEqual((self.pages(), self.works()), ({}, {}))
        self.dbs["users"].executescript("DROP TRIGGER bound_2026_after_user_delete; DROP TABLE bound_2026_pages; DROP TABLE bound_2026_works")
        self.assertEqual(self.run_main()[0], 0)
        self.assertIn("还没建表", self.run_main("--apply")[1])

    def test_deletions_keep_other_numbers(self):
        for index in range(4):
            self.add(f"u{index}", 1000 + index)
            self.post(f"w{index}", 1000 + index, f"u{index}")
        bound.freeze(self.execute, bound.DEADLINE)
        self.dbs["users"].execute("DELETE FROM users WHERE id = 'u1'")
        self.dbs["community"].execute("UPDATE submissions SET status = 'deleted' WHERE id IN ('w1', 'w3')")
        self.assertEqual(self.pages(), {"u0": 1, "u2": 3, "u3": 4})
        summary = bound.summarize(bound.read_all(self.execute))
        self.assertEqual((summary["total"], summary["works"]), (4, 4))
        for key, total in (("days", 4), ("weeks", 4), ("months", 4)):
            self.assertEqual(sum(count for _, count in summary[key]), total)

    def test_roster(self):
        day = bound.DEADLINE_MS - DAY_MS   # 12.31，周四
        for index in range(7):
            self.add(f"d1-{index}", day - DAY_MS + index)
        for index in range(6):
            self.add(f"d2-{index}", day + index)
        self.post("s-old", day - 60 * DAY_MS, "d1-5")             # 11.01，周日
        self.post("s-new", day, "d1-5", featured=1)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "roster.js"
            self.run_main("--roster", roster=target)
            self.assertIn("final: false", target.read_text(encoding="utf-8"))
            self.run_main("--apply")
            self.run_main("--roster", roster=target)
            source = target.read_text(encoding="utf-8")
        self.assertIn("final: true", source)
        self.assertIn("total: 13", source)
        self.assertIn("days: [['12.30', 7], ['12.31', 6]]", source)
        self.assertIn("weeks: [['10.26', 1], ['11.02', 0]", source)
        self.assertIn("['12.28', 1]]", source)
        self.assertIn("months: [['11 月', 1], ['12 月', 1]]", source)
        self.assertIn("featured: [2]", source)
        self.assertNotIn("d1-", source)
        self.assertNotIn("s-", source)

    def test_star_slots_hide_exact_page(self):
        self.assertEqual(bound.star_slots([6], 100), bound.star_slots([10], 100))
        self.assertEqual(len(set(bound.star_slots([1, 2, 3, 4, 5, 98, 99], 99))), 7)
        self.assertTrue(all(1 <= slot <= 99 for slot in bound.star_slots([96, 97, 98, 99], 99)))


if __name__ == "__main__":
    unittest.main()
