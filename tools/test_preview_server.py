"""本地预览的绘集和账号接口。内存 HTTP 请求，正式站完全由假响应替代。"""
import io
import json
import unittest
import urllib.error
from email.message import Message
from types import SimpleNamespace
from unittest.mock import patch

from tools import preview_server as preview


def upstream(body=b'{"entries":[]}', mime="application/json", **headers):
    result = io.BytesIO(body)
    result.status = 200
    result.headers = Message()
    result.headers["Content-Type"] = mime
    result.headers["Content-Length"] = str(len(body))
    for key, value in headers.items():
        result.headers[key] = value
    return result


def request(path, method="GET", headers="", body=b"", server=None):
    handler = object.__new__(preview.Handler)
    handler.server = server or SimpleNamespace(accounts=preview.PreviewAccounts(8123))
    handler.directory = preview.SITE
    handler.client_address = ("127.0.0.1", 12345)
    handler.rfile = io.BytesIO(f"{method} {path} HTTP/1.0\r\n{headers}\r\n".encode() + body)
    handler.wfile = io.BytesIO()
    handler.handle_one_request()
    head, body = handler.wfile.getvalue().split(b"\r\n\r\n", 1)
    return int(head.split()[1]), head, body


class PublicGalleryTests(unittest.TestCase):
    def setUp(self):
        opener = patch.object(preview.urllib.request, "build_opener")
        self.addCleanup(opener.stop)
        self.fetch = opener.start().return_value.open

    def test_only_public_data_and_no_credentials(self):
        for query, expected in [
            ("", "view=public"),
            ("?view=public&secret=private", "view=public"),
            ("?view=meta", "view=meta"),
            ("?view=meta&topic=1&extra=private", "view=meta&topic=1"),
            ("?view=activity", "view=activity"),
            ("?view=returns&entryId=a_1&entryId=b-2&codexId=book&token=private",
             "view=returns&codexId=book&entryId=a_1&entryId=b-2"),
        ]:
            with self.subTest(query=query):
                self.fetch.return_value = upstream(**{"Set-Cookie": "session=private"})
                status, headers, body = request("/api/community" + query, headers=(
                    "Cookie: private\r\nAuthorization: Bearer private\r\nReferer: private\r\n"))
                self.assertEqual((status, body), (200, b'{"entries":[]}'))
                self.assertIn(b"Cache-Control: no-store", headers)
                self.assertNotIn(b"Set-Cookie", headers)
                sent = self.fetch.call_args.args[0]
                self.assertEqual(sent.get_method(), "GET")
                self.assertEqual(sent.full_url, preview.PUBLIC_SITE + "/api/community?" + expected)
                self.assertNotIn("private", str(sent.header_items()))

    def test_images_and_avatars(self):
        for path in ["/r2/community/protected-img/12345678/1.preview.webp",
                     "/r2/community/img/12345678/1.png",
                     "/api/community-avatar/123?v=01234567-89ab-cdef-0123-456789abcdef"]:
            self.fetch.return_value = upstream(b"image", "image/webp")
            status, headers, body = request(path)
            self.assertEqual((status, body), (200, b"image"))
            self.assertIn(b"Content-Type: image/webp", headers)
            self.assertEqual(self.fetch.call_args.args[0].full_url, preview.PUBLIC_SITE + path)

    def test_offline_private_and_write_requests_never_forwarded(self):
        with patch.object(preview, "OFFLINE", True):
            self.assertEqual(request("/api/community?view=public")[0], 404)
        self.assertIn(b'"available":false', request("/api/community?view=my-likes")[2])
        for path in ["/api/community?view=unknown", "/api/community?view=returns&codexId=x",
                     "/api/community-owner", "/api/account/me", "/api/community-avatar/1",
                     "/r2/community/protected-img/12345678/../1.jpg", "/r2/community/private/a.png"]:
            self.assertGreaterEqual(request(path)[0], 400)
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            self.assertGreaterEqual(request("/api/community", method)[0], 400)
        self.fetch.assert_not_called()

    def test_conditional_list_and_failures(self):
        etag = 'W/"cp-0123456789abcdef-abc"'
        path = "/api/community?view=public"
        self.fetch.side_effect = urllib.error.HTTPError(path, 304, "", {}, None)
        self.assertEqual(request(path, headers=f"If-None-Match: {etag}\r\n")[0], 304)
        self.assertEqual(self.fetch.call_args.args[0].get_header("If-none-match"), etag)
        for code, expected in [(302, 502), (404, 404), (503, 503)]:
            self.fetch.side_effect = urllib.error.HTTPError(path, code, "", {}, None)
            self.assertEqual(request(path)[0], expected)
        self.fetch.side_effect = TimeoutError()
        self.assertEqual(request(path)[0], 502)
        self.fetch.side_effect = None
        self.fetch.return_value = upstream(b"error", "text/html")
        self.assertEqual(request(path)[0], 502)


class AccountPreviewTests(unittest.TestCase):
    def setUp(self):
        self.server = SimpleNamespace(accounts=preview.PreviewAccounts(8123))
        self.origin = "http://localhost:8123"
        opener = patch.object(preview.urllib.request, "build_opener")
        self.addCleanup(opener.stop)
        self.fetch = opener.start().return_value.open

    def call(self, path, payload=None, *, cookie="", extra="", origin=None, site="same-origin"):
        headers = f"Host: localhost:8123\r\nSec-Fetch-Site: {site}\r\nCookie: {cookie}\r\n" + extra
        if payload is None:
            return request(path, headers=headers, server=self.server)
        body = json.dumps(payload).encode()
        headers += f"Origin: {origin or self.origin}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n"
        return request(path, "POST", headers, body, self.server)

    def login(self, previous=""):
        token = "a" * 43
        self.fetch.return_value = upstream(b'{"ok":true}', **{
            "Set-Cookie": f"__Host-nat_session={token}; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax"})
        status, headers, body = self.call("/api/account/login", {}, cookie=previous)
        self.assertEqual(status, 200)
        self.assertNotIn(token.encode(), headers + body)
        self.assertIn(b"HttpOnly; Secure; SameSite=Strict", headers)
        return headers.split(b"Set-Cookie: ")[1].split(b";")[0].decode()

    def test_isolation_login_switch_logout_and_late_responses(self):
        self.assertEqual(self.call("/api/account/me")[0], 401)
        self.fetch.assert_not_called()
        first = self.login()
        self.fetch.return_value = upstream(b'{"ok":true}')
        self.assertEqual(self.call("/api/account/me", cookie=first + "; unrelated=private")[0], 200)
        self.assertEqual(self.fetch.call_args.args[0].get_header("Cookie"), "__Host-nat_session=" + "a" * 43)
        self.assertEqual(self.call("/api/account/me", cookie="__Host-nat_session=" + "b" * 43)[0], 401)
        other = self.login()
        second = self.login(first)
        self.assertNotEqual(second, first)
        self.fetch.return_value = upstream(b'{"ok":true}')
        self.assertEqual(self.call("/api/account/me", cookie=first)[0], 401)
        self.assertEqual(self.call("/api/account/logout", {}, cookie=first)[0], 401)
        self.assertEqual(self.call("/api/account/me", cookie=second)[0], 200)
        self.fetch.return_value = upstream(b'{"ok":true}')
        self.assertEqual(self.call("/api/account/logout", {}, cookie=second)[0], 200)
        self.assertEqual(self.call("/api/account/me", cookie=second)[0], 401)
        self.fetch.return_value = upstream(b'{"ok":true}')
        self.assertEqual(self.call("/api/account/me", cookie=other)[0], 200)

    def test_sync_and_conflict(self):
        cookie = self.login()
        uid = "12345678-1234-1234-1234-123456789abc"
        extra = f"X-Expected-User-Id: {uid}\r\n"
        self.fetch.return_value = upstream(b'{"ok":true}')
        self.assertEqual(self.call("/api/sync/push", {}, cookie=cookie)[0], 409)
        self.assertEqual(self.call("/api/sync/pull", {"since": 0}, cookie=cookie, extra=extra)[0], 200)
        sent = self.fetch.call_args.args[0]
        self.assertEqual(sent.get_header("X-expected-user-id"), uid)
        self.assertEqual(sent.get_header("Origin"), preview.PUBLIC_SITE)
        self.assertEqual(sent.full_url, preview.PUBLIC_SITE + "/api/sync/pull")
        self.assertEqual(json.loads(sent.data), {"since": 0})
        body = b'{"ok":false,"code":"RETRY"}'
        self.fetch.side_effect = urllib.error.HTTPError("", 409, "", upstream().headers, io.BytesIO(body))
        status, _, content = self.call("/api/sync/push", {}, cookie=cookie, extra=extra)
        self.assertEqual((status, content), (409, body))

    def test_only_allowed_paths_origin_and_purpose(self):
        for changes in [{"origin": "http://localhost:9000"}, {"site": "same-site"}, {"site": "cross-site"}]:
            self.assertEqual(self.call("/api/account/code", {}, **changes)[0], 403)
        for path in ("/api/account/delete", "/api/account/email", "/api/account/login?extra=1",
                     "/api/account/submissions/claim", "/api/sync/push/../push"):
            self.assertEqual(self.call(path, {})[0], 403)
        self.assertEqual(self.call("/api/account/code", {"purpose": "delete"})[0], 403)
        self.assertEqual(self.call("/api/account/login", {"field": "a"*4096})[0], 413)
        with patch.object(preview, "OFFLINE", True):
            self.assertEqual(self.call("/api/account/login", {})[0], 405)
            self.assertEqual(self.call("/api/account/me")[0], 404)
        self.fetch.assert_not_called()

    def test_verification_error_retry_after_and_redirect(self):
        for code in (400, 429):
            body = b'{"ok":false,"code":"HUMAN_CHECK_REQUIRED","siteKey":"fixture"}'
            hdr = upstream(**{"Retry-After": "60"}).headers
            self.fetch.side_effect = urllib.error.HTTPError("", code, "", hdr, io.BytesIO(body))
            status, head, content = self.call("/api/account/code", {"purpose": "login"})
            self.assertEqual((status, content), (code, body))
            self.assertIn(b"Retry-After: 60", head)
        self.fetch.side_effect = urllib.error.HTTPError("", 302, "", upstream().headers, io.BytesIO())
        self.assertEqual(self.call("/api/account/login", {})[0], 502)
