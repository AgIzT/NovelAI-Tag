"""本机预览的账号与收藏同步。浏览器独立登录，正式站会话只在当前进程内存中。"""
import http.client
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from http.cookies import CookieError, SimpleCookie

PUBLIC_SITE = "https://novelai.quicktagcloud.com"
SESSION = "__Host-nat_session"
GET = re.compile(
    r"/api/(?:account/(?:me|avatar\?v=[0-9a-f-]{36}|submissions(?:\?cursor=[0-9]{1,15}\.[\w-]+)?)"
    r"|sync/snapshots(?:/[0-9]{4}-[0-9]{2}-[0-9]{2})?)", re.ASCII)
POST = {
    "/api/account/code": 4096, "/api/account/login": 4096, "/api/account/logout": 4096,
    "/api/account/profile": 100 * 1024, "/api/sync/pull": 4096, "/api/sync/push": 1024 * 1024,
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class PreviewAccounts:
    def __init__(self, port):
        self.authorities = {f"localhost:{port}", f"127.0.0.1:{port}"}
        self.cookie = f"__Host-atlas_preview_{port}"
        self.sessions = {}
        self.lock = threading.Lock()

    def serve(self, handler):
        path = handler.path
        post = handler.command == "POST"
        host = handler.headers.get("Host", "")
        origin = handler.headers.get("Origin")
        # 只接当前预览页面发来的请求。别的本机端口也是不同的来源。
        if (host not in self.authorities or handler.headers.get("Sec-Fetch-Site") != "same-origin"
                or ((post or origin is not None) and origin != "http://" + host)):
            return handler.send_error(403)
        if (post and path not in POST) or (not post and not GET.fullmatch(path)):
            return self._error(handler, 403, "MAIN_ONLY", "请到正式站进行此操作")

        cookies = SimpleCookie()
        try:
            cookies.load(handler.headers.get("Cookie", ""))
        except CookieError:
            return handler.send_error(400)
        key = (host, cookies[self.cookie].value if self.cookie in cookies else "")
        with self.lock:
            now = time.monotonic()
            for old, (_, until) in list(self.sessions.items()):
                if until <= now:
                    del self.sessions[old]
            token = self.sessions.get(key, (None,))[0]
        if not token and path not in ("/api/account/code", "/api/account/login"):
            return self._error(handler, 401, "SIGNED_OUT", "请先登录")

        headers = {"User-Agent": "NovelAI-Tag-Preview/1.0"}
        if token:
            headers["Cookie"] = SESSION + "=" + token
        if path == "/api/account/me" and handler.headers.get("X-Account-Renew") == "1":
            headers["X-Account-Renew"] = "1"
        if path.startswith("/api/sync/"):
            expected = handler.headers.get("X-Expected-User-Id", "")
            if not re.fullmatch(r"[0-9a-fA-F-]{36}", expected):
                return self._error(handler, 409, "ACCOUNT_CHANGED", "请重新核对当前账号")
            headers["X-Expected-User-Id"] = expected

        body = None
        if post:
            length = handler.headers.get("Content-Length", "")
            if handler.headers.get("Transfer-Encoding") or not re.fullmatch(r"[0-9]{1,8}", length):
                return handler.send_error(400)
            if int(length) > POST[path]:
                return handler.send_error(413)
            mime = handler.headers.get_content_type()
            if mime != "application/json" and not (path == "/api/account/profile" and mime == "multipart/form-data"):
                return handler.send_error(415)
            body = handler.rfile.read(int(length))
            if len(body) != int(length):
                return handler.send_error(400)
            if path == "/api/account/code":
                try:
                    data = json.loads(body.decode("utf-8"))
                except (ValueError, RecursionError):
                    return handler.send_error(400)
                if not isinstance(data, dict) or data.get("purpose", "login") != "login":
                    return self._error(handler, 403, "MAIN_ONLY", "换绑和注销请到正式站操作")
            headers.update({"Origin": PUBLIC_SITE, "Content-Type": handler.headers["Content-Type"]})

        request = urllib.request.Request(PUBLIC_SITE + path, headers=headers, data=body)
        try:
            try:
                response = urllib.request.build_opener(NoRedirect).open(request, timeout=20)
            except urllib.error.HTTPError as error:
                response = error  # 401、409、429 和人机验证提示也要原样交给前端处理。
            with response:
                mime = response.headers.get_content_type()
                avatar = path.startswith("/api/account/avatar?") and response.status == 200
                if (300 <= response.status < 400 or
                        mime not in (("image/webp", "image/jpeg") if avatar else ("application/json",))):
                    raise ValueError("unexpected account response")
                content = response.read()
                local_cookie = self._update_session(key, path, response)
        except (OSError, ValueError, CookieError, http.client.HTTPException):
            return self._error(handler, 502, "NETWORK", "暂时连不上正式站账号服务，请稍后重试")
        self._reply(handler, response.status, mime, content, local_cookie, response.headers.get("Retry-After"))

    def _update_session(self, key, path, response):
        # 登录才换本机标识。迟到的续期、登出和同步响应不能覆盖另一标签页的新登录。
        with self.lock:
            if response.status == 401 or (path == "/api/account/logout" and response.status == 200):
                self.sessions.pop(key, None)
            if response.status != 200:
                return None
            cookies = SimpleCookie()
            for header in response.headers.get_all("Set-Cookie", []):
                cookies.load(header)
            item = cookies.get(SESSION)
            login = path == "/api/account/login"
            if not item and not login:
                return None
            if not item or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", item.value) or not item["httponly"] or not item["secure"]:
                raise ValueError("invalid account session")
            expires = time.monotonic() + int(item["max-age"])
            if login:
                self.sessions.pop(key, None)
                handle = secrets.token_urlsafe(32)
                self.sessions[(key[0], handle)] = (item.value, expires)
                return f"{self.cookie}={handle}; Path=/; HttpOnly; Secure; SameSite=Strict"
            if key in self.sessions and self.sessions[key][0] == item.value:
                self.sessions[key] = (item.value, expires)
        return None

    def _error(self, handler, status, code, message):
        body = json.dumps({"ok": False, "code": code, "error": message}).encode()
        self._reply(handler, status, "application/json", body)

    @staticmethod
    def _reply(handler, status, mime, body, cookie=None, retry=None):
        handler.send_response(status)
        handler.send_header("Content-Type", mime)
        handler.send_header("Content-Length", str(len(body)))
        handler.send_header("Cache-Control", "private, no-store")
        handler.send_header("Cross-Origin-Resource-Policy", "same-origin")
        handler.send_header("X-Content-Type-Options", "nosniff")
        if cookie:
            handler.send_header("Set-Cookie", cookie)
        if retry and retry.isdigit():
            handler.send_header("Retry-After", retry)
        handler.end_headers()
        handler.wfile.write(body)
