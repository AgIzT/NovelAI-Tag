# -*- coding: utf-8 -*-
"""预览本机法典，在线浏览公开绘集，登录后同步正式账号。"""
import argparse
import http.client
import http.server
import os
import re
import shutil
import socketserver
import time
import urllib.error
import urllib.parse
import urllib.request

if __package__:
    from .preview_accounts import NoRedirect, PreviewAccounts, PUBLIC_SITE
    from .site_shell import source_index
else:
    from preview_accounts import NoRedirect, PreviewAccounts, PUBLIC_SITE
    from site_shell import source_index


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
ORIG = os.path.join(ROOT, "originals")
PORT = 8766


DIST = False    # --dist：按线上写法用合并后的脚本；默认读原始模块，改完刷新就生效
SLOW_BOOK = 0   # --slow-book：有开头的整本晚几秒才给，用来看「其余还在加载」那一段
OFFLINE = False


def community_query(query):
    """只重新构造公开查询。返图会按同一画师的多张来源图传多个 entryId。"""
    params = urllib.parse.parse_qs(query, keep_blank_values=True)
    view = params.get("view", ["public"])[0]
    if view == "meta" and params.get("topic") == ["1"]:
        return "view=meta&topic=1"
    if view in ("public", "meta", "activity", "my-likes"):
        return "view=" + view
    if view == "returns":
        codex = params.get("codexId", [""])[0]
        ids = params.get("entryId", [])
        if ids and all(re.fullmatch(r"[\w.-]+", key) for key in [codex, *ids]):
            return urllib.parse.urlencode({"view": view, "codexId": codex, "entryId": ids}, doseq=True)
    return None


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
        request_path, _, query = self.path.partition("?")
        if not OFFLINE:
            if request_path.startswith(("/api/account/", "/api/sync/")):
                return self.server.accounts.serve(self)
            if request_path == "/api/community-zh":
                params = urllib.parse.parse_qs(query)
                item = params.get("id", [""])[0]
                image = params.get("image", ["0"])[0]
                if not re.fullmatch(r"[0-9a-fA-F-]{8,40}", item) or not re.fullmatch(r"[0-9]{1,2}", image) or int(image) >= 25:
                    return self.send_error(400)
                return self._read_public(f"/api/community-zh?id={item}&image={image}")
            if request_path == "/api/community":
                return self._serve_community(query)
            # 绝对地址的图由浏览器直接加载。相对地址仍经正式站校验是否公开。
            if (re.fullmatch(r"/r2/community/(?:img|protected-img)/[0-9a-fA-F-]{8,40}/\w[\w.-]*", self.path, re.ASCII)
                    or re.fullmatch(r"/api/community-avatar/[1-9][0-9]{0,11}\?v=[0-9a-fA-F-]{36}", self.path)):
                return self._read_public(self.path, image=True)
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

    def do_POST(self):
        if not OFFLINE and self.path.startswith(("/api/account/", "/api/sync/")):
            return self.server.accounts.serve(self)
        self.send_error(405)

    def _serve_community(self, query):
        query = community_query(query)
        if not query:
            return self.send_error(400)
        if query == "view=my-likes":
            # 绘集仍只读，账号登录也不接入喜欢接口。
            body = b'{"available":false,"hasActor":false,"ids":[]}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self._read_public("/api/community?" + query)

    def _read_public(self, path, *, image=False):
        # 固定站点、只发 GET，不带浏览器 Cookie、授权或来源，不跟随跳转。
        headers = {"User-Agent": "NovelAI-Tag-Preview/1.0", "Accept": "image/*" if image else "application/json"}
        if not image and "gzip" in self.headers.get("Accept-Encoding", ""):
            headers["Accept-Encoding"] = "gzip"
        etag = self.headers.get("If-None-Match", "")
        if path == "/api/community?view=public" and re.fullmatch(r'W/"cp-[0-9a-f]{16}-[0-9a-z]+"', etag):
            headers["If-None-Match"] = etag
        request = urllib.request.Request(PUBLIC_SITE + path, headers=headers)
        try:
            response = urllib.request.build_opener(NoRedirect).open(request, timeout=10 if image else 7)
        except urllib.error.HTTPError as error:
            with error:
                if error.code == 304 and "If-None-Match" in headers:
                    self.send_response(304)
                    self.send_header("ETag", etag)
                    self.send_header("Cache-Control", "no-store")
                    return self.end_headers()
                return self.send_error(error.code if 400 <= error.code < 600 else 502)
        except (OSError, http.client.HTTPException):
            return self.send_error(502)

        with response:
            mime = response.headers.get_content_type()
            allowed = ("image/webp", "image/jpeg", "image/png") if image else ("application/json",)
            if response.status != 200 or mime not in allowed:
                return self.send_error(502)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key in ("Content-Length", "Content-Encoding", "ETag"):
                if response.headers.get(key):
                    self.send_header(key, response.headers[key])
            self.end_headers()
            try:
                shutil.copyfileobj(response, self.wfile)
            except (OSError, http.client.HTTPException):
                self.close_connection = True  # 切换作品时浏览器会取消在途请求。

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
        if not OFFLINE:
            html = html.replace("<head>", '<head>\n<meta name="atlas-preview-accounts" content="production">', 1)
        if not DIST:
            html = source_index(html)
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        if not OFFLINE:
            self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
        if self.path.startswith("/share/"):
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
    # 源码模式会密集请求模块，默认的 5 个等待位可能在页面启动时拒绝连接。
    request_queue_size = max(64, socketserver.ThreadingTCPServer.request_queue_size)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.accounts = PreviewAccounts(self.server_address[1])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--slow-book", type=float, default=0, metavar="秒")
    parser.add_argument("--dist", action="store_true", help="用 site/assets/dist 的合并脚本，和线上一致")
    parser.add_argument("--offline", action="store_true", help="不连接正式站绘集和账号，供离线回归使用")
    args = parser.parse_args()
    SLOW_BOOK = args.slow_book
    DIST = args.dist
    OFFLINE = args.offline
    with Server(("127.0.0.1", args.port), Handler) as server:
        print(f"Preview -> http://localhost:{args.port}")
        if not OFFLINE:
            print(f"Community (public, read-only) -> http://localhost:{args.port}/?c=community")
            print("登录后将同步正式账号的收藏和资料。关闭预览服务后需重新登录。")
        server.serve_forever()
