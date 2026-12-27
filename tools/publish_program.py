"""Review one program publication. No credentials, data upload or Git network read."""
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
CANCELLED = 3
PRIVATE = ("site/data", "site/images", "site/cards", "originals", "output", "docs",
           "tools/data/image_takedowns.json", "tools/data/tag_zh", "tools/data/danbooru_picker",
           "tools/githooks/blocklist.local.txt", "法典源_已转换")
PRIVATE_COMPONENTS = {".env", ".dev.vars", "r2_config.json", ".r2_sync_manifest.json", "publish.log",
                      "agents.md", "claude.md", "handoff.md", "blocklist.local.txt", ".claude", ".wrangler",
                      ".playwright-cli", "output", "docs", "originals", "node_modules"}


def git(*args, index=None, stdin=None):
    env = dict(os.environ, GIT_OPTIONAL_LOCKS="0")
    if index is not None:
        env["GIT_INDEX_FILE"] = str(index)
    result = subprocess.run(["git", "--literal-pathspecs", *args], cwd=ROOT, env=env,
                            input=stdin, stdout=subprocess.PIPE, check=False)
    if result.returncode:
        raise RuntimeError(f"git {args[0]} 失败，已停止。请核对当前分支、暂存区和远端状态。")
    return result.stdout.decode("utf-8").rstrip("\r\n")


def split_paths(text):
    return tuple(path for path in text.split("\0") if path)


def protect(paths):
    for path in paths:
        normalized = path.replace("\\", "/").casefold()
        parts = normalized.split("/")
        if (any(normalized == blocked or normalized.startswith(blocked + "/") for blocked in PRIVATE)
                or any(p in PRIVATE_COMPONENTS or p.startswith((".env.", ".dev.vars.", "chrome-profile-")) for p in parts)
                or not normalized or any(p in ("", ".", "..") or p != p.rstrip(". ") for p in parts)):
            raise RuntimeError(f"本地私有文件禁止随程序提交或推送：{path!r}")


def check_index():
    if any(os.environ.get(name) for name in ("GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE")):
        raise RuntimeError("检测到自定义 Git 工作区或暂存区，请从项目目录重新启动。")
    if Path(git("rev-parse", "--show-toplevel")).resolve() != ROOT:
        raise RuntimeError("Git 根目录与当前项目不一致。")
    staged = split_paths(git("diff", "--cached", "--name-only", "--no-renames", "-z"))
    if staged:
        raise RuntimeError("已有暂存或冲突，原样保留。请先自行处理：" + ", ".join(map(repr, staged)))
    git_dir = Path(git("rev-parse", "--absolute-git-dir"))
    if any((git_dir / name).exists() for name in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD",
                                                 "rebase-merge", "rebase-apply", "index.lock")):
        raise RuntimeError("Git 正在执行其他操作，已停止。")
    return git_dir / "index"


def index_content(path):
    if path.is_symlink() or not path.is_file():
        raise RuntimeError("暂存区不存在或不是普通文件，已停止。")
    return path.read_bytes()


@dataclass(frozen=True)
class Destination:
    branch: str
    remote: str
    target: str
    upstream: str
    endpoint_digest: str


def destination():
    branch = git("symbolic-ref", "--quiet", "HEAD")
    remote = git("config", "--get", f"branch.{branch.removeprefix('refs/heads/')}.remote")
    target = git("config", "--get", f"branch.{branch.removeprefix('refs/heads/')}.merge")
    if (not branch.startswith("refs/heads/") or branch != target or not remote
            or remote.startswith(("-", ".")) or any(c in remote for c in "/\\:\r\n")):
        raise RuntimeError("请先核对当前分支与远端同名跟踪分支。")
    endpoints = git("remote", "get-url", "--push", "--all", remote).splitlines()
    if len(endpoints) != 1:
        raise RuntimeError("推送地址不唯一，请先核对当前远端配置。")
    endpoint_digest = hashlib.sha256(endpoints[0].encode("utf-8")).hexdigest()
    return Destination(branch, remote, target, git("rev-parse", "--verify", "@{upstream}"), endpoint_digest)


@dataclass(frozen=True)
class Plan:
    dest: Destination
    head: str
    commits: str
    pending_paths: tuple
    changes: tuple
    index_digest: str


def plan():
    current_index = check_index()
    index_digest = hashlib.sha256(index_content(current_index)).hexdigest()
    dest = destination()
    head = git("rev-parse", "--verify", "HEAD")
    git("merge-base", "--is-ancestor", dest.upstream, head)
    span = f"{dest.upstream}..{head}"
    commits = git("log", "--format=%h %s", span)
    # A merge can add a file which was in neither parent. Include merge diffs
    # as well as files introduced and removed between the two tips.
    pending = tuple(sorted(set(split_paths(git("log", "-m", "--format=", "--name-only", "-z",
                                               "--no-renames", span)))))
    protect(pending)
    changes = []
    for row in split_paths(git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames")):
        status, name = row[:2], row[3:]
        if status not in (" M", " D", "??") or row[2:3] != " ":
            raise RuntimeError(f"已有暂存、冲突或特殊变更，请先自行处理：{row!r}")
        protect((name,))
        path = ROOT / name
        digest = ""
        if status != " D":
            if path.is_symlink() or not path.is_file():
                raise RuntimeError(f"不自动提交链接或目录：{name!r}")
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
        changes.append((status, name, digest))
    return Plan(dest, head, commits, pending, tuple(changes), index_digest)


def verify_staged_files(index, changes):
    # 暂存期间工作区可能短暂被其他编辑覆盖，之后又恢复到用户看到的版本。
    # 对照暂存对象本身。让 Git 按路径执行与 add 一致的换行和属性转换。
    entries = {}
    for row in split_paths(git("ls-files", "--stage", "-z", index=index)):
        meta, path = row.split("\t", 1)
        mode, oid, stage = meta.split()
        entries[path] = mode, oid, stage
    for status, name, digest in changes:
        if status == " D":
            if name in entries:
                raise RuntimeError(f"暂存区未删除确认的文件：{name!r}")
            continue
        path = ROOT / name
        if path.is_symlink() or not path.is_file():
            raise RuntimeError(f"确认后路径发生变化：{name!r}")
        body = path.read_bytes()
        mode, oid, stage = entries.get(name, ("", "", ""))
        if (mode not in ("100644", "100755") or stage != "0" or hashlib.sha256(body).hexdigest() != digest
                or git("hash-object", "--path=" + name, "--stdin", index=index, stdin=body) != oid):
            raise RuntimeError(f"暂存文件与确认内容不一致，未提交：{name!r}")


def commit_approved(review):
    paths = tuple(change[1] for change in review.changes)
    specs = ("\0".join(paths) + "\0").encode("utf-8")
    add = ("add", "--pathspec-from-file=-", "--pathspec-file-nul")
    # 在独立副本中暂存，保留用户原索引的文件标志。真实索引从不运行 add。
    current = check_index()
    before = index_content(current)
    if hashlib.sha256(before).hexdigest() != review.index_digest:
        raise RuntimeError("暂存区在确认后发生变化，已保留，未提交。")
    with tempfile.TemporaryDirectory(prefix="program-publish-") as directory:
        index = Path(directory) / "approved.index"
        index.write_bytes(before)
        # 保留原索引时间，让 Git 对同一时钟刻度内等长改写的文件继续核对正文。
        stat = current.stat()
        os.utime(index, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        git(*add, index=index, stdin=specs)
        tree = git("write-tree", index=index)
        approved = split_paths(git("diff", "--cached", "--name-only", "-z", "--no-renames", index=index))
        protect(approved)
        if set(approved) != set(paths) or plan() != review:
            raise RuntimeError("确认后的文件或分支已变化，未提交。请重新预览。")
        verify_staged_files(index, review.changes)
        # 按 Git 自己的互斥约定取得 index.lock，再对照预览时的原始字节。即使别人暂存了
        # 同名文件的另一版，也不能用工作区内容冲掉它。只清理自己独占创建的锁。
        lock = current.with_suffix(".lock")
        try:
            stream = lock.open("xb")
        except FileExistsError as error:
            raise RuntimeError("其他程序正在修改暂存区，未提交。") from error
        installed = False
        try:
            with stream:
                if index_content(current) != before:
                    raise RuntimeError("暂存区在确认后发生变化，已保留，未提交。")
                git("diff", "--cached", "--quiet", "--", "site/data", index=index)
                if (git("write-tree", index=index) != tree or git("rev-parse", "--verify", "HEAD") != review.head
                        or destination() != review.dest):
                    raise RuntimeError("暂存结果与确认范围不一致，未提交。请重新预览。")
                stream.write(index_content(index))
                stream.flush()
                os.fsync(stream.fileno())
            stat = index.stat()
            os.utime(lock, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            print(git("commit", "-m", "更新站点程序", index=index))
            head = git("rev-parse", "--verify", "HEAD")
            if git("rev-parse", head + "^") != review.head or git("rev-parse", head + "^{tree}") != tree:
                raise RuntimeError("本地提交与确认范围不一致，未推送。请先核对。")
            if index_content(current) != before:
                raise RuntimeError("提交期间暂存区发生变化，已原样保留，未推送。")
            try:
                os.replace(lock, current)
            except OSError as error:
                raise RuntimeError("本地提交已写成，但暂存区无法更新，未推送。请核对 Git 状态。") from error
            installed = True
            return head
        finally:
            if not installed:
                lock.unlink(missing_ok=True)


def publish():
    review = plan()
    print(f"程序发布预览  {review.dest.branch} → {review.dest.remote}/{review.dest.target}")
    if review.commits:
        print("以下已有本地提交也会一起推送：")
        print(review.commits)
        for path in review.pending_paths:
            print(f"  {path!r}")
    if review.changes:
        print(f"以下 {len(review.changes)} 个文件将提交并推送：")
        for status, path, _digest in review.changes:
            print("  " + {" M": "修改", " D": "删除", "??": "新增"}[status] + f"  {path!r}")
    if not review.commits and not review.changes:
        print("没有待提交或推送的程序变更。")
        return CANCELLED

    phrase = "PUSH " + hashlib.sha256(repr(review).encode("utf-8")).hexdigest()[:8]
    try:
        answer = input(f"如有无关改动请直接回车取消。确认发布以上全部范围请输入 {phrase}：")
    except EOFError:
        answer = ""
    if answer.strip() != phrase:
        print("已取消，未暂存、提交或推送。")
        return CANCELLED
    if plan() != review:
        raise RuntimeError("确认期间文件或分支已变化，未提交或推送。请重新预览。")
    head = commit_approved(review) if review.changes else review.head
    check_index()
    if destination() != review.dest or git("rev-parse", "--verify", "HEAD") != head:
        raise RuntimeError("推送前分支或提交已变化，已停止。")
    # Push only the reviewed tip, never any other branches, tags or a later HEAD.
    git("push", "--no-follow-tags", "--", review.dest.remote, f"{head}:{review.dest.target}")
    return 0


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--check-index"]:
            check_index()
        elif not sys.argv[1:]:
            sys.exit(publish())
        else:
            raise ValueError("unexpected argument")
    except (OSError, RuntimeError, ValueError, KeyboardInterrupt) as error:
        print(f"[ERROR] {error or '操作中断，请核对 Git 状态。'}", file=sys.stderr)
        sys.exit(1)
