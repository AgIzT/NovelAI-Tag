"""Local catalogue, sandboxed static preview and Pages publishing for Atlas snapshots."""

from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from urllib.parse import unquote, urlsplit
import argparse
import json
import re
import subprocess
import webbrowser

from history_publish import DEFAULT_PROJECT, SNAPSHOT_HEADERS, build_package, publish_snapshot, snapshot_info
from history_snapshot import FIRST_RELEASE, MAX_PAGES_FILES, ROOT, SLUG, STORAGE, git, make_snapshot, read_json, safe_path


PORT = 8767
HTML = Path(__file__).with_name("history_launcher.html")
NO_CACHE = "no-store"


def public_snapshot(snapshot):
    stats = snapshot["media"]
    return {
        **{key: snapshot[key] for key in ("id", "commit", "date", "title", "release", "saved")},
        "visible": stats["files"], "gitImages": stats["gitFiles"], "missing": len(stats["missing"]),
        "mismatches": len(stats["revisionMismatches"]), "externalBooks": len(stats["externalBooks"]),
        "externalImages": len(stats["externalImages"]), "verifiedEntries": stats["verifiedEntries"],
        "largeArchive": stats["files"] > MAX_PAGES_FILES,
    }


class Launcher:
    def __init__(self, storage, preview_url):
        self.storage = storage
        self.preview_url = preview_url
        self.job = {"state": "idle"}
        self.lock = Lock()

    def catalog(self):
        old = read_json(self.storage / "deployments.json", {})
        recovered = read_json(self.storage / "source-recovery.json", {})
        releases = read_json(self.storage / "releases.json", {}).get("releases", [])
        if not any(row["id"] == FIRST_RELEASE for row in releases):
            releases.append({"id": FIRST_RELEASE, "stored": "2026-07-26"})
        rows = git(ROOT, "log", "main", "--first-parent", "--format=%H%x1f%aI%x1f%s", "--", "site", "functions")
        history = [
            {"commit": commit, "created": stamp, "title": title}
            for commit, stamp, title in [line.split("\x1f", 2) for line in rows.stdout.decode("utf-8").splitlines()]
        ]
        snapshots = [
            public_snapshot(read_json(path)) for path in sorted((self.storage / "snapshots").glob("*/snapshot.json"))
        ]
        binding = read_json(self.storage / "archive-project.json", {})
        return {"deployments": old.get("deployments", []), "retrieved": old.get("retrieved"), "git": history,
                "unavailable": recovered.get("unavailable", []), "releases": releases, "snapshots": snapshots,
                "preview": self.preview_url, "project": binding.get("project", DEFAULT_PROJECT),
                "domain": binding.get("domain")}

    def progress(self, message):
        with self.lock:
            self.job = {"state": "running", "message": message}

    def start(self, action, payload):
        def run():
            try:
                if action == "freeze":
                    snapshot = make_snapshot(payload["revision"], payload.get("release", ""),
                                             payload.get("download") is True, self.storage, progress=self.progress)
                    result = {"id": snapshot["id"], "message": "快照已保存"}
                elif action == "package":
                    slug = payload["id"]
                    snapshot_info(slug, self.storage)
                    folder = self.storage / "packages" / slug
                    if not folder.exists():
                        self.progress("正在准备本地 Pages 发布包")
                        folder.parent.mkdir(parents=True, exist_ok=True)
                        with TemporaryDirectory(prefix="package-", dir=folder.parent) as tmp:
                            package = Path(tmp) / "site"
                            build_package([slug], package, self.storage)
                            package.rename(folder)
                    result = {"message": "发布包已保存", "path": str(folder)}
                else:
                    snapshot = snapshot_info(payload["id"], self.storage)
                    media = snapshot["media"]
                    has_gaps = any(media[key] for key in ("missing", "revisionMismatches", "externalBooks", "externalImages"))
                    if has_gaps and payload.get("acceptGaps") is not True:
                        raise ValueError("这个快照有缺图、原图修订不符或外链。请检查本地预览后再决定是否发布。")
                    link = publish_snapshot(payload["id"], payload["project"], self.storage, self.progress)
                    result = {"message": "归档链接已核验", "link": link}
            except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
                result = {"state": "error", "message": str(error)}
            with self.lock:
                self.job = {"state": "done", **result}

        if action not in {"freeze", "package", "publish"} or not isinstance(payload, dict):
            raise ValueError("不支持的操作。")
        with self.lock:
            if self.job["state"] == "running":
                raise ValueError("已有任务在运行，请等待完成。")
            self.job = {"state": "running", "message": "正在准备"}
        Thread(target=run, daemon=True).start()


class LocalHandler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def valid_host(self):
        return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

    def reply(self, value, status=200, mime="application/json; charset=utf-8"):
        body = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", NO_CACHE)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", SNAPSHOT_HEADERS)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.valid_host():
            return self.reply({"error": "只允许从本地启动器入口访问。"}, 403)
        try:
            if self.path == "/":
                return self.reply(HTML.read_bytes(), mime="text/html; charset=utf-8")
            if self.path == "/api/catalog":
                return self.reply(self.server.launcher.catalog())
            if self.path == "/api/job":
                with self.server.launcher.lock:
                    return self.reply(self.server.launcher.job.copy())
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            return self.reply({"error": str(error)}, 500)
        return self.reply({"error": "路径不存在。"}, 404)

    def do_POST(self):
        if not self.valid_host() or self.headers.get("Origin") != f"http://{self.headers.get('Host')}":
            return self.reply({"error": "请从本地启动器执行此操作。"}, 403)
        try:
            if not self.path.startswith("/api/"):
                return self.reply({"error": "路径不存在。"}, 404)
            length = int(self.headers.get("Content-Length", 0))
            if self.headers.get_content_type() != "application/json" or not 1 <= length <= 16_384:
                raise ValueError("请求格式有误。")
            self.server.launcher.start(self.path[5:], json.loads(self.rfile.read(length)))
            return self.reply({"state": "running"}, 202)
        except (KeyError, TypeError, ValueError) as error:
            return self.reply({"error": str(error)}, 400)


class SnapshotHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".webp": "image/webp", ".mjs": "text/javascript"}

    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header("Content-Security-Policy", SNAPSHOT_HEADERS)
        self.send_header("Cache-Control", NO_CACHE)
        super().end_headers()

    def list_directory(self, _):
        self.send_error(404)
        return None

    def translate_path(self, path):
        base = self.server.storage / "snapshots"
        missing = str(base / "_unavailable")
        parts = unquote(urlsplit(path).path).strip("/").split("/")
        if len(parts) < 2 or parts[0] != "versions" or not SLUG.fullmatch(parts[1]):
            return missing
        snapshot = base / parts[1] / "site"
        if parts[2:3] == ["share"]:
            return str(snapshot / "index.html")
        if len(parts) == 2:
            return str(snapshot)
        try:
            return str(snapshot / safe_path("/".join(parts[2:])))
        except ValueError:
            return missing


def serve(storage, port, open_browser):
    storage.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), SnapshotHandler) as preview:
        preview.storage = storage
        preview_url = f"http://127.0.0.1:{preview.server_port}"
        Thread(target=preview.serve_forever, daemon=True).start()
        try:
            with ThreadingHTTPServer(("127.0.0.1", port), LocalHandler) as server:
                server.launcher = Launcher(storage, preview_url)
                url = f"http://127.0.0.1:{server.server_port}"
                print(f"法典图鉴历史版本 -> {url}", flush=True)
                if open_browser:
                    webbrowser.open(url)
                server.serve_forever()
        finally:
            preview.shutdown()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--storage", type=Path, default=STORAGE)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--freeze", metavar="COMMIT_OR_PREVIEW_URL")
    parser.add_argument("--release", default="")
    parser.add_argument("--download-media", action="store_true")
    parser.add_argument("--package", nargs="+", metavar="SNAPSHOT")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    storage = args.storage.resolve()
    if args.freeze:
        snapshot = make_snapshot(args.freeze, args.release, args.download_media, storage, progress=print)
        print(json.dumps(public_snapshot(snapshot), ensure_ascii=True))
    elif args.package:
        if not args.output:
            parser.error("--package requires --output")
        print(json.dumps(build_package(args.package, args.output.resolve(), storage)))
    else:
        serve(storage, args.port, not args.no_browser)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
