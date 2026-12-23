# -*- coding: utf-8 -*-
"""Local preview server for site/ plus originals/ image cache."""
import argparse
import http.server
import os
import re
import socketserver
import time
import urllib.parse

if __package__:
    from .site_shell import source_index
else:
    from site_shell import source_index


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
ORIG = os.path.join(ROOT, "originals")
PORT = 8766


DIST = False    # --dist：按线上写法用合并后的脚本；默认读原始模块，改完刷新就生效
SLOW_BOOK = 0   # --slow-book：有开头的整本晚几秒才给，用来看「其余还在加载」那一段


def is_whole_book(request_path, site=SITE):
    match = re.fullmatch(r"/data/([\w-]+)\.json", request_path)
    return bool(match) and os.path.exists(os.path.join(site, "data", "heads", match[1] + ".json"))


def stale_head(request_path, site=SITE):
    """heads/ 是从整本切出来的。本机改过数据还没重新生成时当它不存在，页面会改读整本。"""
    if not request_path.startswith("/data/heads/"):
        return False
    head = os.path.join(site, "data", "heads", os.path.basename(request_path))
    book = os.path.basename(request_path).split(".")[0]
    sources = [os.path.join(site, "data", book + ".json"), os.path.join(site, "data", "artist_styles.json")]
    try:
        made = os.path.getmtime(head)
        return any(os.path.getmtime(path) > made for path in sources if os.path.exists(path))
    except OSError:
        return True


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webp": "image/webp"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=SITE, **kwargs)

    def end_headers(self):
        request_path = self.path.split("?", 1)[0]
        if request_path == "/" or request_path.endswith((".html", ".json", ".js", ".css")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        request_path = self.path.split("?")[0]
        if request_path.startswith("/originals/"):
            return self._serve_original()
        if SLOW_BOOK and is_whole_book(request_path):
            time.sleep(SLOW_BOOK)
        if stale_head(request_path):
            return self.send_error(404)
        if request_path.startswith("/share/"):
            return self._serve_app_shell('<head>\n<base href="/">')
        if request_path in ("/", "/index.html"):
            return self._serve_app_shell()
        return super().do_GET()

    def _serve_app_shell(self, head="<head>"):
        """首页和词条深链的外壳。

        词条深链 /share/<法典>/<词条> 在线上由 Pages Function 交付 App 外壳。

        本地预览只补上"能开、能刷新"这一半：注入 <base href="/"> 让子路径下的相对资源
        仍然指向站点根。OG 卡片要连分享索引，本地验卡请用 wrangler pages dev
        （见 docs/decisions/分享卡OG预览.md「维护」一节），别在这里复刻一份 Function 逻辑。
        """
        index = os.path.join(SITE, "index.html")
        if not os.path.isfile(index):
            self.send_error(404)
            return
        with open(index, "r", encoding="utf-8") as fh:
            html = fh.read()
        html = html.replace("<head>", head, 1)
        if not DIST:
            html = source_index(html)
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _serve_original(self):
        rel = urllib.parse.unquote(self.path.split("?", 1)[0].lstrip("/")).replace("/", os.sep)
        target = os.path.abspath(os.path.join(ROOT, rel))
        base = os.path.abspath(ORIG)
        if not (target == base or target.startswith(base + os.sep)):
            self.send_error(403)
            return
        if not os.path.isfile(target):
            self.send_error(404)
            return
        with open(target, "rb") as fh:
            body = fh.read()
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(target))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--slow-book", type=float, default=0, metavar="秒")
    parser.add_argument("--dist", action="store_true", help="用 site/assets/dist 的合并脚本，和线上一致")
    args = parser.parse_args()
    SLOW_BOOK = args.slow_book
    DIST = args.dist
    with Server(("127.0.0.1", args.port), Handler) as server:
        print(f"Preview -> http://localhost:{args.port}")
        server.serve_forever()
