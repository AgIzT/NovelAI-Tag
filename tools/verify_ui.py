# -*- coding: utf-8 -*-
"""Headless UI regression smoke checks for the NovelAI Tag Atlas.

This script intentionally uses only the Python standard library plus a local
Chrome/Edge executable. It starts the local preview server when needed, drives
the app through the Chrome DevTools Protocol, and writes a small report plus
screenshots to output/ui-regression/.
"""
from __future__ import annotations

import argparse
import base64
import datetime as _dt
import errno
import hashlib
import http.client
import json
import os
import random
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]

# 关掉最近浏览打开的灯箱后：当前列表记录与卡片是否在视口内（卡片只有序号，按标题找）。
RECENT_CARD_VISIBLE_JS = """
(() => {
  const title = __TITLE__;
  const rect = [...document.querySelectorAll('.card')]
    .find(card => card.querySelector('.card-title')?.textContent === title)?.getBoundingClientRect();
  return {
    codex: history.state?.route?.codex || '',
    path: JSON.stringify(history.state?.route?.path || []),
    entry: history.state?.route?.entry || '',
    cardVisible: Boolean(rect && rect.bottom > 0 && rect.top < innerHeight),
  };
})()
"""


class CheckFailed(RuntimeError):
    pass


def log(msg: str) -> None:
    print(msg, flush=True)


def now_stamp() -> str:
    return _dt.datetime.now().strftime("%Y%m%d-%H%M%S")


_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _urlopen(target, timeout: float = 5.0):
    raw_url = target.full_url if isinstance(target, urllib.request.Request) else str(target)
    host = (urllib.parse.urlparse(raw_url).hostname or "").lower()
    if host in _LOOPBACK_HOSTS:
        return _LOCAL_OPENER.open(target, timeout=timeout)
    return urllib.request.urlopen(target, timeout=timeout)


def url_ok(url: str, timeout: float = 2.0) -> bool:
    try:
        with _urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 500
    except Exception:
        return False


def wait_url(url: str, timeout: float = 10.0) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        if url_ok(url):
            return True
        time.sleep(0.25)
    return False


def _bind_loopback(bind):
    # Windows 动态端口可能落在浏览器拒绝导航的 6666、10080 等端口。
    # 只重试绑定冲突，不重试导航、断言或性能样本。
    for _ in range(20):
        address = ("127.0.0.1", random.randrange(20000, 60000))
        try:
            return bind(address)
        except OSError as error:
            if error.errno != errno.EADDRINUSE and getattr(error, "winerror", None) not in (10048, 10013):
                raise
    raise RuntimeError("无法分配本地浏览器测试端口")


def browser_server(server_type, handler):
    """在构造时直接绑定回环地址，避免先探测再启动测试服务的竞争窗口。"""
    return _bind_loopback(lambda address: server_type(address, handler))


def find_free_port() -> int:
    """外部程序需要显式端口号，探测后释放，由子进程实际绑定。"""
    def reserve(address):
        with socket.socket() as s:
            s.bind(address)
            return address[1]
    return _bind_loopback(reserve)


def start_preview(base_url: str, *, community: bool = False, dist: bool = False) -> subprocess.Popen | None:
    if url_ok(base_url):
        return None
    parsed = urllib.parse.urlparse(base_url)
    port = parsed.port or 8766
    cmd = [sys.executable, str(ROOT / "tools" / "preview_server.py"), "--offline", "--port", str(port)]
    if community:
        cmd = ["node", str(ROOT / "tools" / "community_hub_preview.mjs"), "--atlas", "--port", str(port)]
    if dist:
        cmd.append("--dist")
    proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if wait_url(base_url, timeout=12):
        return proc
    # 先停进程再读输出，避免子进程活着把 stdout.read() 永久堵死。
    proc.terminate()
    out = ""
    try:
        out = proc.communicate(timeout=3)[0] or ""
    except Exception:
        proc.kill()
        try:
            out = proc.communicate(timeout=2)[0] or ""
        except Exception:
            pass
    raise RuntimeError(f"Preview server did not start at {base_url}\n{out}")


def find_chrome() -> str:
    env = os.environ.get("CHROME_PATH")
    candidates = []
    if env:
        candidates.append(env)
    local = os.environ.get("LOCALAPPDATA", "")
    program_files = [os.environ.get("PROGRAMFILES", ""), os.environ.get("PROGRAMFILES(X86)", "")]
    candidates.extend(
        [
            shutil.which("chrome"),
            shutil.which("chrome.exe"),
            shutil.which("msedge"),
            shutil.which("msedge.exe"),
            *(str(Path(p) / "Google" / "Chrome" / "Application" / "chrome.exe") for p in program_files if p),
            *(str(Path(p) / "Microsoft" / "Edge" / "Application" / "msedge.exe") for p in program_files if p),
            str(Path(local) / "Google" / "Chrome" / "Application" / "chrome.exe") if local else "",
        ]
    )
    for item in candidates:
        if item and Path(item).is_file():
            return str(Path(item))
    raise RuntimeError("Chrome/Edge was not found. Install Chrome, or set CHROME_PATH to chrome.exe.")


def http_json(url: str, timeout: float = 5.0):
    with _urlopen(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def first_imaged_entry_id(codex_id: str, data_dir: Path) -> str:
    data_path = data_dir / f"{codex_id}.json"
    data = json.loads(data_path.read_text(encoding="utf-8"))
    for entry in data.get("entries", []):
        images = entry.get("images") or []
        if entry.get("image") or images:
            entry_id = entry.get("id")
            if entry_id:
                return str(entry_id)
    raise RuntimeError(f"No imaged entry was found in {data_path}")


def load_codex_list(data_dir: Path) -> list[dict]:
    """书目现况。分类下有几本会随收录变化，别在用例里写死。"""
    index_path = data_dir / "codexes.json"
    return json.loads(index_path.read_text(encoding="utf-8"))


def update_filter_config(codex_id: str, data_dir: Path) -> list[dict]:
    index = load_codex_list(data_dir)
    meta = next((item for item in index if item.get("id") == codex_id), None)
    if not meta:
        raise RuntimeError(f"No codex metadata is configured for {codex_id}")
    data_path = data_dir / f"{codex_id}.json"
    data = json.loads(data_path.read_text(encoding="utf-8"))
    filters = meta.get("updateFilters") if isinstance(meta.get("updateFilters"), list) else []
    if not filters and str(meta.get("newFilterLabel") or "").strip():
        filters = [{
            "id": str(meta.get("version") or "latest"),
            "label": str(meta["newFilterLabel"]).strip().removeprefix("本次"),
            "latest": True,
        }]
    result = []
    for item in filters:
        filter_id = str(item.get("id") or "").strip() if isinstance(item, dict) else ""
        label = str(item.get("label") or "").strip().removeprefix("本次") if isinstance(item, dict) else ""
        latest = item.get("latest") is True if isinstance(item, dict) else False
        if not filter_id or not label:
            continue
        count = sum(
            filter_id in [str(value) for value in (entry.get("updateBatches") or [])]
            or (latest and entry.get("isNew") is True)
            for entry in data.get("entries", [])
        )
        # 同一条可以被多批改到：记下这批里又带 isNew 的条数，
        # 让用例能挑一个与最新一期不重叠的历史批次去断言「NEW 角标应为 0」。
        new_overlap = sum(
            filter_id in [str(value) for value in (entry.get("updateBatches") or [])]
            and entry.get("isNew") is True
            for entry in data.get("entries", [])
        )
        # 与前端 codexUpdateFilters 同口径：登记了却没有词条的批次（如某次导入这本零新增）页面上不显示，这里也跳过。
        if count <= 0:
            continue
        result.append({
            "id": filter_id, "label": label, "latest": latest,
            "count": count, "newOverlap": 0 if latest else new_overlap,
        })
    if not result:
        raise RuntimeError(f"No usable update filters are configured for {codex_id}")
    # 前端的 updateFilterDefinitions 按批次日期倒序渲染（codexes.json 里各书正序倒序都有），
    # 期望值必须用同一个口径排，否则换一本书就擞红。排不出日期的保留原次序并沉底。
    def _batch_time(value: str):
        parts = re.fullmatch(r"(\d{4})\.(\d{1,2})\.(\d{1,2})", value)
        if not parts:
            return None
        return (int(parts[1]), int(parts[2]), int(parts[3]))

    ordered = sorted(
        enumerate(result),
        key=lambda pair: (
            _batch_time(pair[1]["id"]) is None,
            tuple(-part for part in (_batch_time(pair[1]["id"]) or (0, 0, 0))),
            pair[0],
        ),
    )
    return [item for _, item in ordered]


class WebSocket:
    def __init__(self, ws_url: str):
        parsed = urllib.parse.urlparse(ws_url)
        if parsed.scheme != "ws":
            raise ValueError(f"Only ws:// URLs are supported: {ws_url}")
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 80
        self.path = parsed.path
        if parsed.query:
            self.path += "?" + parsed.query
        self.sock = socket.create_connection((self.host, self.port), timeout=10)
        self.sock.settimeout(10)
        self._handshake()

    def _handshake(self) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {self.path} HTTP/1.1\r\n"
            f"Host: {self.host}:{self.port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        data = b""
        while b"\r\n\r\n" not in data:
            data += self.sock.recv(4096)
        if b" 101 " not in data.split(b"\r\n", 1)[0]:
            raise RuntimeError(f"WebSocket handshake failed: {data[:200]!r}")

    def send_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        header = bytearray([0x81])
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(header + masked)

    def recv_text(self) -> str:
        while True:
            first = self._read_exact(2)
            opcode = first[0] & 0x0F
            masked = bool(first[1] & 0x80)
            length = first[1] & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else b""
            payload = self._read_exact(length) if length else b""
            if masked:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            if opcode == 0x8:
                raise RuntimeError("WebSocket closed")
            if opcode == 0x9:
                self._send_pong(payload)
                continue
            # TODO: CDP normally sends one text frame; add continuation support if large payloads need it.
            if opcode == 0x1:
                return payload.decode("utf-8")

    def _send_pong(self, payload: bytes) -> None:
        header = bytearray([0x8A, 0x80 | len(payload)])
        mask = os.urandom(4)
        header.extend(mask)
        header.extend(bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
        self.sock.sendall(header)

    def _read_exact(self, n: int) -> bytes:
        data = b""
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise RuntimeError("Socket closed")
            data += chunk
        return data

    def close(self) -> None:
        try:
            self.sock.close()
        except Exception:
            pass


class CDP:
    def __init__(self, ws_url: str):
        self.ws = WebSocket(ws_url)
        self.next_id = 1
        self.events: list[dict] = []
        self.dialog_commands: set[int] = set()

    def _send_command(self, method: str, params: dict | None = None) -> int:
        msg_id = self.next_id
        self.next_id += 1
        self.ws.send_text(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        return msg_id

    def command(self, method: str, params: dict | None = None, timeout: float = 10.0):
        msg_id = self._send_command(method, params)
        end = time.time() + timeout
        while time.time() < end:
            raw = self.ws.recv_text()
            msg = json.loads(raw)
            if msg.get("id") == msg_id:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} failed: {msg['error']}")
                return msg.get("result")
            if msg.get("id") in self.dialog_commands:
                self.dialog_commands.remove(msg["id"])
                if "error" in msg:
                    raise RuntimeError(f"CDP Page.handleJavaScriptDialog failed: {msg['error']}")
                continue
            if (msg.get("method") == "Page.javascriptDialogOpening"
                    and msg.get("params", {}).get("type") == "beforeunload"):
                # 只离开隔离测试页。不能递归等待确认响应：导航响应可能先到，
                # 被内层 command 消费后，外层就会一直等不到自己的响应。
                dialog_id = self._send_command("Page.handleJavaScriptDialog", {"accept": True})
                self.dialog_commands.add(dialog_id)
            self.events.append(msg)
        raise TimeoutError(f"Timed out waiting for {method}")

    def eval(self, expression: str, timeout: float = 10.0):
        result = self.command(
            "Runtime.evaluate",
            {
                "expression": expression,
                "awaitPromise": True,
                "returnByValue": True,
                "timeout": int(timeout * 1000),
            },
            timeout=timeout + 2,
        )
        value = result.get("result", {})
        if value.get("subtype") == "error":
            raise RuntimeError(value.get("description") or value.get("value") or "Runtime evaluation failed")
        if "exceptionDetails" in result:
            raise RuntimeError(json.dumps(result["exceptionDetails"], ensure_ascii=False))
        return value.get("value")

    def close(self) -> None:
        self.ws.close()


def start_chrome(out_dir: Path, port: int) -> subprocess.Popen:
    chrome = find_chrome()
    profile = out_dir / "chrome-profile"
    profile.mkdir(parents=True, exist_ok=True)
    cmd = [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        f"--remote-debugging-port={port}",
        f"--user-data-dir={profile}",
        "--window-size=1280,720",
        "about:blank",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def page_ws_url(port: int, chrome_proc: subprocess.Popen | None = None) -> str:
    base = f"http://127.0.0.1:{port}"
    end = time.time() + 10
    last = None
    while time.time() < end:
        if chrome_proc is not None and chrome_proc.poll() is not None:
            code = chrome_proc.returncode
            raise RuntimeError(f"Chrome exited early with code {code} (0x{code & 0xFFFFFFFF:08x}) before DevTools became ready")
        try:
            pages = http_json(base + "/json/list")
            for page in pages:
                if page.get("type") == "page" and page.get("webSocketDebuggerUrl"):
                    return page["webSocketDebuggerUrl"]
            req = urllib.request.Request(base + "/json/new?about:blank", method="PUT")
            with _urlopen(req, timeout=3) as resp:
                page = json.loads(resp.read().decode("utf-8"))
                return page["webSocketDebuggerUrl"]
        except Exception as exc:
            last = exc
            time.sleep(0.25)
    raise RuntimeError(f"Could not connect to Chrome DevTools: {last}")


def js_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def wait_for(cdp: CDP, expr: str, label: str, timeout: float = 12.0, interval: float = 0.25):
    # 近 2 万词条的真实数据 + 机器有其他负载时，8s 不够渲染完：copyable cards /
    # nsfw confirm 等用例会随机超时（失败点还会漂移，看着像回归其实是等不够）。
    # 条件一满足就立即返回，所以调高只延长「失败前的等待」，绿灯路径不会变慢。
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = cdp.eval(expr, timeout=3)
            if last:
                return last
        except Exception as exc:
            last = str(exc)
        time.sleep(interval)
    raise CheckFailed(f"Timed out waiting for {label}; last={last!r}")


def disable_motion(cdp: CDP) -> None:
    """截图器要的是静止帧：把「开场动画」偏好预置成关闭，全站动画/过渡时长随之压到 0。

    走文档启动脚本而不是 ?motion=off，是因为站点的 URL 由 atlasUrlForRoute 从路由重建，
    附加的查询参数会在第一次 syncUrlState 后消失，反而让「前进后退 URL 应完全一致」这类断言漂移。
    """
    cdp.command("Page.enable")
    cdp.command(
        "Page.addScriptToEvaluateOnNewDocument",
        {"source": "try{localStorage.setItem('fadian-motion','off')}catch(e){}"},
    )


def navigate(cdp: CDP, url: str) -> None:
    cdp.eval("window.__qaNavigating = true")
    result = cdp.command("Page.navigate", {"url": url}, timeout=10)
    if result.get("errorText"):
        raise CheckFailed(f"Navigation failed for {url}: {result['errorText']}")
    # Page.navigate 返回时旧文档可能仍是 complete；等新文档替换后再验页面。
    new_document = "!window.__qaNavigating && " if result.get("loaderId") else ""
    wait_for(cdp, new_document + "(document.readyState === 'complete' || document.readyState === 'interactive')", "document ready", timeout=10)


def reload(cdp: CDP, *, ignore_cache: bool = False) -> None:
    # The old document can still satisfy every history/DOM assertion after the
    # reload command returns. Wait for its replacement before resuming actions.
    cdp.eval("window.__qaNavigating = true")
    cdp.command("Page.reload", {"ignoreCache": ignore_cache}, timeout=10)
    wait_for(cdp, "!window.__qaNavigating && (document.readyState === 'complete' || document.readyState === 'interactive')",
             "reloaded document ready", timeout=10)


def settle(cdp: CDP, ms: int = 350) -> None:
    cdp.command("Runtime.evaluate", {"expression": f"new Promise(r => setTimeout(r, {ms}))", "awaitPromise": True}, timeout=5)


def screenshot(cdp: CDP, out_dir: Path, name: str) -> str:
    data = cdp.command("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False}, timeout=10)["data"]
    path = out_dir / f"{name}.png"
    path.write_bytes(base64.b64decode(data))
    return str(path.relative_to(out_dir.parent.parent))


def page_errors(cdp: CDP) -> list[str]:
    errors = cdp.eval("window.__qaErrors || []", timeout=3) or []
    event_errors = []
    for ev in cdp.events:
        if ev.get("method") == "Runtime.exceptionThrown":
            details = ev.get("params", {}).get("exceptionDetails", {})
            event_errors.append(details.get("text") or json.dumps(details, ensure_ascii=False))
    return [str(x) for x in errors + event_errors]


def clear_errors(cdp: CDP) -> None:
    cdp.events.clear()
    cdp.eval("window.__qaErrors = []", timeout=3)


def check_no_errors(cdp: CDP) -> None:
    errors = page_errors(cdp)
    if errors:
        raise CheckFailed("; ".join(errors[:5]))


def run_check(results: list[dict], name: str, func, *, required: bool = True) -> None:
    started = time.time()
    try:
        detail = func() or {}
        status = "PASS"
        if isinstance(detail, dict):
            status = detail.get("status", "SKIP" if "skipped" in detail else "PASS")
            if status not in ("PASS", "FAIL", "SKIP", "BLOCKED"):
                raise CheckFailed(f"Invalid check status: {status!r}")
            if "skipped" in detail and status == "PASS":
                raise CheckFailed("Check cannot be both skipped and PASS")
        results.append({"name": name, "status": status, "ok": status == "PASS", "required": required,
                        "seconds": round(time.time() - started, 2), "detail": detail})
        log(f"[{status}] {name}")
    except Exception as exc:
        results.append({"name": name, "status": "FAIL", "ok": False, "required": required,
                        "seconds": round(time.time() - started, 2), "error": str(exc)})
        log(f"[FAIL] {name}: {exc}")


def summarize_results(results: list[dict]) -> dict:
    counts = {status: 0 for status in ("PASS", "FAIL", "SKIP", "BLOCKED")}
    for result in results:
        counts[result["status"]] += 1
    if counts["FAIL"]:
        status = "FAIL"
    elif not results or counts["BLOCKED"] or any(
        result["status"] == "SKIP" and result.get("required", True) for result in results
    ):
        status = "BLOCKED"
    elif counts["PASS"]:
        status = "PASS"
    else:
        status = "SKIP"
    return {"status": status, "ok": status == "PASS", "counts": counts,
            "exitCode": 0 if status == "PASS" else (1 if status == "FAIL" else 2)}


def install_error_capture(cdp: CDP) -> None:
    source = r"""
(() => {
  window.__qaErrors = [];
  window.addEventListener('error', ev => {
    window.__qaErrors.push(`${ev.message || 'error'} @ ${ev.filename || ''}:${ev.lineno || 0}`);
  });
  window.addEventListener('unhandledrejection', ev => {
    window.__qaErrors.push(`unhandledrejection: ${ev.reason && (ev.reason.stack || ev.reason.message || ev.reason)}`);
  });
})();
"""
    cdp.command("Page.addScriptToEvaluateOnNewDocument", {"source": source})


def run_suite(base_url: str, out_dir: Path, cdp: CDP, only: str = "", data_dir: Path | None = None) -> list[dict]:
    base = base_url.rstrip("/") + "/"
    if data_dir is None:
        data_dir = ROOT / "site" / "data"
        if not (data_dir / "codexes.json").is_file():
            data_dir = ROOT.parent / "NovelAI-Tag" / "site" / "data"
    results: list[dict] = []
    cdp.command("Page.enable")
    cdp.command("Runtime.enable")
    cdp.command("Log.enable")
    install_error_capture(cdp)
    entry_id = first_imaged_entry_id("suozhang", data_dir)
    no_original_entry_id = first_imaged_entry_id("composition_style", data_dir)
    update_filters = update_filter_config("suozhang", data_dir)
    # 分类下有几本是会变的（2026-09 新增《更衣人偶》），按书目现况取，别写死。
    composition_ids = [
        str(item.get("id"))
        for item in load_codex_list(data_dir)
        if str(item.get("type") or "") == "composition"
    ]
    # 挑最新的、且没有条目同时带 isNew 的历史批次：后面要用它断言
    # 「选了历史批次就不该混进最新一期的卡」，选到重叠批次会把自己撞红。
    old_update = next(
        (item for item in update_filters if not item["latest"] and not item["newOverlap"]),
        next((item for item in update_filters if not item["latest"]), None),
    )
    latest_update = next((item for item in update_filters if item["latest"]), None)
    if not old_update or not latest_update:
        raise RuntimeError("Expected one historical and one latest update filter for the Suozhang regression")
    # 2026-08-31 两本社区图包并成 nai45_community_pack；这三个用例只取杂图那一片，
    # 深链仍按旧 id 进（下面几处 ?codex=community_ai_misc），顺带钉住别名路由没断。
    pack_data = json.loads((data_dir / "nai45_community_pack.json").read_text(encoding="utf-8"))
    pack_entries = [
        entry for entry in (pack_data.get("entries") or [])
        if str(entry.get("id") or "").startswith("community_ai_misc-")
    ]
    artist_data = json.loads((data_dir / "artist_nai45_personal.json").read_text(encoding="utf-8"))
    legacy_artist_entry = next(
        entry for entry in (artist_data.get("entries") or [])
        if entry.get("assetCodexId") == "artist_nai45_strings"
        and (entry.get("image") or entry.get("images"))
        and list(entry.get("path") or [])[:1] == ["画风组词典"]
    )
    legacy_artist_path = list(legacy_artist_entry["path"])
    legacy_artist_source_path = legacy_artist_path[1:]
    multi_character_entry = next(
        entry for entry in pack_entries
        if entry.get("rating") == "safe" and len(entry.get("characterPrompts") or []) >= 2
    )
    negative_character_entry = next(
        entry for entry in pack_entries
        if entry.get("rating") == "safe"
        and any(item.get("negative") for item in entry.get("characterPrompts") or [])
    )
    no_character_entry = next(
        entry for entry in pack_entries
        if entry.get("rating") == "safe" and not entry.get("characterPrompts")
    )

    def assert_copy_feedback(label: str, success_fragment: str = "已复制") -> dict:
        success_literal = js_string(success_fragment)
        outcome_expr = """
(() => {
  const toast = document.querySelector('#toast')?.textContent || '';
  return toast.includes(__SUCCESS__) || toast.includes('自动复制未成功');
})()
""".replace("__SUCCESS__", success_literal)
        wait_for(cdp, outcome_expr, label, timeout=6)

        snapshot_expr = """
(() => {
  const toast = document.querySelector('#toast')?.textContent || '';
  const mask = document.querySelector('#clipboardFallback');
  return {
    toast,
    success: toast.includes(__SUCCESS__),
    failure: toast.includes('自动复制未成功'),
    fallbackVisible: Boolean(mask && !mask.hidden && mask.classList.contains('show')),
    manualText: mask?.querySelector('.clipboard-fallback-text')?.value || '',
  };
})()
""".replace("__SUCCESS__", success_literal)
        feedback = cdp.eval(snapshot_expr)
        if feedback["success"] == feedback["failure"]:
            raise CheckFailed(f"Copy feedback was not a truthful exclusive outcome: {feedback}")
        if feedback["success"] and feedback["fallbackVisible"]:
            raise CheckFailed(f"Copy claimed success while the manual fallback was open: {feedback}")
        if feedback["failure"]:
            wait_for(
                cdp,
                """(() => {
                  const mask = document.querySelector('#clipboardFallback');
                  return Boolean(
                    mask
                    && !mask.hidden
                    && mask.classList.contains('show')
                    && mask.querySelector('.clipboard-fallback-text')?.value.trim()
                  );
                })()""",
                f"{label} manual fallback",
                timeout=6,
            )
            feedback = cdp.eval(snapshot_expr)
            if feedback["success"] or not feedback["fallbackVisible"] or not feedback["manualText"].strip():
                raise CheckFailed(f"Failed copy did not expose a truthful manual fallback: {feedback}")

        manual_text = feedback.pop("manualText", "") or ""
        feedback["manualLength"] = len(manual_text)
        if feedback["fallbackVisible"]:
            cdp.eval("document.querySelector('#clipboardFallback [data-clipboard-close]')?.click()")
            wait_for(
                cdp,
                "document.querySelector('#clipboardFallback')?.hidden === true && !document.querySelector('#clipboardFallback')?.classList.contains('show')",
                f"{label} fallback close",
                timeout=6,
            )
            feedback["fallbackClosed"] = True
        return feedback

    def desktop_load():
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "desktop cards")
        settle(cdp)
        info = cdp.eval("({title: document.title, cards: document.querySelectorAll('.card').length, result: document.querySelector('#resultInfo')?.textContent || '', overlay: /Vite|Webpack|Next\\.js|Error Overlay/i.test(document.body.textContent)})")
        if info["overlay"]:
            raise CheckFailed("Framework error overlay text was found")
        check_no_errors(cdp)
        shot = screenshot(cdp, out_dir, "desktop-home")
        return {**info, "screenshot": shot}

    def tag_relay_responsive():
        """Exercise the relay as dock, drawer, and bottom sheet with real geometry."""
        image_fixture = "data:image/svg+xml," + urllib.parse.quote(
            '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160">'
            '<rect width="120" height="160" fill="#9cafd0"/>'
            '<circle cx="60" cy="55" r="28" fill="#f2cfb6"/></svg>'
        )
        fixture = {
            "version": 3,
            # 一屏化之后素材区必须一起验：它和编排区共用同一列高度，
            # 空着的话「两个分区同屏」这条断言等于只验了一半。
            "inbox": [{
                "key": f"entry:qa:{index}",
                "codexId": "qa",
                "entryId": f"qa-{index}",
                "title": title,
                "prompt": f"style sample {index}, soft lighting",
                "negative": "lowres" if index % 2 == 0 else "",
                "book": "UI 回归法典",
                "path": ["各种风格"],
                "image": image_fixture,
                "access": {"nsfw": False, "r18g": False},
                "accessKnown": True,
                "addedAt": "2026-08-19T00:00:00.000Z",
            } for index, title in enumerate([
                "厚涂 · 油画质感", "赛博霓虹", "水彩淡彩",
                "胶片颗粒", "日系动画风", "逆光剪影",
            ], start=1)],
            "plans": [{
                "id": "qa-plan",
                "name": "UI 回归方案",
                "items": [{
                    "id": f"qa-block-{index}",
                    "kind": "entry",
                    "codexId": "qa",
                    "entryId": f"qa-plan-image-{index}",
                    "nodeType": "group",
                    "channel": "positive",
                    "access": {"nsfw": False, "r18g": False},
                    "accessKnown": True,
                    "title": f"测试块 {index}",
                    "prompt": f"portrait test segment {index}, detailed lighting, balanced composition",
                    "negative": f"artifact {index}, low quality",
                    "image": image_fixture,
                    "weight": 1,
                    "enabled": True,
                } for index in range(1, 9)],
                "createdAt": "2026-08-19T00:00:00.000Z",
                "updatedAt": "2026-08-19T00:00:00.000Z",
            }, {
                "id": "qa-plan-alt",
                "name": "UI 空方案",
                "items": [],
                "createdAt": "2026-08-19T00:00:00.000Z",
                "updatedAt": "2026-08-19T00:00:00.000Z",
            }],
            "activePlanId": "qa-plan",
            "history": [],
        }

        # Establish the origin before writing localStorage, then reload so the
        # store module reads the fixture rather than retaining its first load.
        cdp.command("Emulation.setDeviceMetricsOverride", {
            "width": 1440, "height": 820, "deviceScaleFactor": 1, "mobile": False,
        })
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "relay fixture app")
        cdp.eval(
            "localStorage.removeItem('fadian-tag-relay-v4'); localStorage.setItem('fadian-tag-relay-v3', "
            + js_string(json.dumps(fixture, ensure_ascii=False))
            + "); localStorage.setItem('fadian-tag-relay-rail', 'closed');"
            + " localStorage.setItem('fadian-onboarding-v1-done', '1'); true"
        )
        navigate(cdp, base + "?codex=suozhang")
        wait_for(
            cdp,
            "document.querySelectorAll('.card').length >= 1"
            " && document.querySelector('#tagRelayRail')?.classList.contains('closed')"
            " && document.querySelector('#tagRelayRail')?.inert === true",
            "relay fixture reload",
            timeout=15,
        )

        def assert_relay_undo_toast(label: str, expected_message: str = "已移出方案") -> dict:
            wait_for(
                cdp,
                "document.querySelector('#toast')?.classList.contains('show')"
                " && document.querySelector('#toast')?.classList.contains('has-action')"
                " && document.querySelector('#toast .toast-action')?.textContent.trim() === '撤销'",
                label,
            )
            data = cdp.eval(r"""
(() => {
  const toast = document.querySelector('#toast');
  const message = toast?.querySelector('.toast-message');
  const action = toast?.querySelector('.toast-action');
  const rect = toast?.getBoundingClientRect();
  const actionRect = action?.getBoundingClientRect();
  return {
    message: message?.textContent.trim() || '',
    action: action?.textContent.trim() || '',
    width: rect?.width || 0,
    height: rect?.height || 0,
    left: rect?.left ?? -1,
    right: rect?.right ?? -1,
    top: rect?.top ?? -1,
    bottom: rect?.bottom ?? -1,
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    actionWidth: actionRect?.width || 0,
    actionHeight: actionRect?.height || 0,
    actionInside: Boolean(
      rect && actionRect
      && actionRect.left >= rect.left - 1
      && actionRect.right <= rect.right + 1
      && actionRect.top >= rect.top - 1
      && actionRect.bottom <= rect.bottom + 1
    ),
  };
})()
""")
            max_compact_width = min(280, data["viewportWidth"] - 24)
            if (
                expected_message not in data["message"]
                or data["action"] != "撤销"
                or data["width"] <= 0
                or data["width"] > max_compact_width + 1
                or data["height"] < 36
                or data["height"] > 45
                or data["left"] < 11
                or data["right"] > data["viewportWidth"] - 11
                or data["top"] < 8
                or data["bottom"] > data["viewportHeight"] - 8
                or data["actionWidth"] < 36
                or data["actionHeight"] < 36
                or not data["actionInside"]
            ):
                raise CheckFailed(f"{label} is oversized or outside the viewport: {data}")
            return data

        def wait_relay_plan(label: str, expected_text: str) -> None:
            # 由被测页自身的保存计时器和关栏事件落盘，合并版不能调用源码的第二份编辑器。
            wait_for(
                cdp,
                "JSON.parse(localStorage.getItem('fadian-tag-relay-v4') || '{}')"
                ".plans?.find(plan => plan.id === 'qa-plan')?.positive.text === " + js_string(expected_text),
                label,
            )

        cases = [
            ("dock", 1440, 820, False, "dock"),
            # 1240px 以下必须转抽屉；继续停靠会把 440px 侧栏与 248px 目录
            # 同时压进页面，让主瀑布流退化成单列。
            ("edge-drawer", 1220, 720, False, "drawer"),
            ("drawer", 900, 620, False, "drawer"),
            ("sheet-boundary", 600, 760, False, "sheet"),
            ("sheet", 390, 640, True, "sheet"),
            ("sheet-short", 390, 600, True, "sheet"),
            ("sheet-small", 320, 640, True, "sheet"),
        ]
        details = {}
        shots = []

        for mode, width, height, mobile, shape in cases:
            clear_errors(cdp)
            cdp.command("Emulation.setDeviceMetricsOverride", {
                "width": width,
                "height": height,
                "deviceScaleFactor": 1,
                "mobile": mobile,
            })
            cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": mobile})
            wait_for(cdp, f"innerWidth === {width} && innerHeight === {height}", f"relay {mode} viewport")
            settle(cdp, 120)

            cdp.eval("document.querySelector('#tagRelayBtn')?.click()")
            wait_for(
                cdp,
                "!document.querySelector('#tagRelayRail')?.classList.contains('closed')"
                " && document.querySelector('#tagRelayBtn')?.getAttribute('aria-expanded') === 'true'"
                " && document.querySelector('#tagRelayRail')?.inert === false",
                f"relay {mode} opens",
            )
            settle(cdp, 160)

            shell = cdp.eval(r"""
(() => {
  const rail = document.querySelector('#tagRelayRail');
  const main = document.querySelector('#main');
  const backdrop = document.querySelector('#tagRelayRailBackdrop');
  const sourceTabs = document.querySelector('.tag-relay-source-tabs');
  const sourceList = document.querySelector('#relaySourceList');
  const firstSourceChip = sourceList.querySelector('.tag-relay-chip');
  const sourceButtons = [...sourceTabs.querySelectorAll('[role="tab"]')];
  const sourceSlider = sourceTabs.querySelector('.tag-relay-source-slider');
  const planPicker = document.querySelector('#relayPlanPickerBtn');
  const planSelect = document.querySelector('#relayPlanSelect');
  const planList = document.querySelector('#relayPlanList');
  const rr = rail.getBoundingClientRect();
  const mr = main.getBoundingClientRect();
  const sr = sourceTabs.getBoundingClientRect();
  const clientWidth = document.documentElement.clientWidth;
  const first = sourceButtons[0]?.getBoundingClientRect();
  const last = sourceButtons.at(-1)?.getBoundingClientRect();
  const sourceSliderRect = sourceSlider?.getBoundingClientRect();
  const planPickerRect = planPicker?.getBoundingClientRect();
  const planSelectRect = planSelect?.getBoundingClientRect();
  const sourceListRect = sourceList.getBoundingClientRect();
  const firstSourceRect = firstSourceChip?.getBoundingClientRect();
  const relayFloat = document.querySelector('#tagRelayBtn');
  const randomFloat = document.querySelector('#randomBtn');
  const relayFloatRect = relayFloat?.getBoundingClientRect();
  const visibleFloatRects = [...document.querySelectorAll('.float-actions .float-btn')]
    .filter(button => button !== relayFloat)
    .filter(button => {
      const style = getComputedStyle(button);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > .01;
    })
    .map(button => button.getBoundingClientRect());
  const relayFloatStyle = relayFloat ? getComputedStyle(relayFloat) : null;
  const randomFloatStyle = randomFloat ? getComputedStyle(randomFloat) : null;
  return {
    position: getComputedStyle(rail).position,
    rail: {left: rr.left, top: rr.top, right: rr.right, bottom: rr.bottom, width: rr.width},
    main: {left: mr.left, right: mr.right, width: mr.width},
    backdropDisplay: getComputedStyle(backdrop).display,
    role: rail.getAttribute('role'),
    ariaModal: rail.getAttribute('aria-modal'),
    docked: document.body.classList.contains('rail-docked'),
    planZoneH: document.querySelector('.tag-relay-zone-plan')?.getBoundingClientRect().height || 0,
    sourceZoneH: document.querySelector('.tag-relay-zone-source')?.getBoundingClientRect().height || 0,
    planChips: document.querySelectorAll('#relayPlanLane .relay-editor-surface:not([hidden]) .relay-token.is-fold').length,
    sourceChips: document.querySelectorAll('#relaySourceList .tag-relay-chip').length,
    sourceListH: sourceListRect.height,
    firstSourceFullyVisible: !!firstSourceRect
      && firstSourceRect.height >= 29
      && firstSourceRect.top >= sourceListRect.top - 1
      && firstSourceRect.bottom <= Math.min(sourceListRect.bottom, innerHeight) + 1,
    outputCollapsed: document.querySelector('#relayOutputBoxes')?.hidden === true
      && getComputedStyle(document.querySelector('#relayOutputBoxes')).display === 'none',
    mobileSourceHidden: document.querySelector('#relaySourceDrawer')?.hidden === true,
    mobileSourceEntryHeight: document.querySelector('#relayMobileSources')?.getBoundingClientRect().height || 0,
    mobileMoreHidden: document.querySelector('#relayOutputMore')?.hidden === true,
    mobilePicsHidden: document.querySelector('.relay-pics')?.hidden === true,
    sourceTabCount: sourceButtons.length,
    sourceTabWidthDelta: first && last ? Math.abs(first.width - last.width) : 999,
    sourceRightGap: last ? Math.abs(sr.right - last.right) : 999,
    sourceSliderLeft: sourceSliderRect?.left ?? -1,
    sourceSliderWidth: sourceSliderRect?.width || 0,
    planPickerVisible: Boolean(
      planPickerRect
      && planPickerRect.width > 20
      && planPickerRect.height > 20
      && getComputedStyle(planPicker).display !== 'none'
      && getComputedStyle(planPicker).visibility !== 'hidden'
    ),
    planSelectHidden: Boolean(
      planSelect
      && planSelect.getAttribute('aria-hidden') === 'true'
      && planSelect.tabIndex === -1
      && planSelectRect
      && planSelectRect.width <= 2
      && planSelectRect.height <= 2
    ),
    planListInitiallyHidden: planList?.hidden === true
      && getComputedStyle(planList).display === 'none',
    relayFloatTopmost: Boolean(relayFloatRect)
      && visibleFloatRects.every(rect => relayFloatRect.bottom <= rect.top + 1),
    relayFloatMatchesGroup: Boolean(relayFloatStyle && randomFloatStyle)
      && relayFloatStyle.width === randomFloatStyle.width
      && relayFloatStyle.height === randomFloatStyle.height
      && relayFloatStyle.borderRadius === randomFloatStyle.borderRadius
      && relayFloatStyle.borderColor === randomFloatStyle.borderColor
      && relayFloatStyle.backgroundColor === randomFloatStyle.backgroundColor
      && relayFloatStyle.color === randomFloatStyle.color,
    documentOverflow: document.scrollingElement.scrollWidth - clientWidth,
    clientWidth,
    /* html uses scrollbar-gutter:stable. Fixed drawers are therefore positioned
       against its scrollport, which is narrower than window.innerWidth on desktop. */
    viewportRight: document.documentElement.getBoundingClientRect().right,
  };
})()
""")
            # 手机优先保留正文，素材默认只占一行入口；桌面继续同时显示两个分区。
            if shell["planZoneH"] < 40 or shell["sourceZoneH"] < (30 if shape == "sheet" else 40):
                raise CheckFailed(f"Relay {mode} does not show both zones at once: {shell}")
            if shell["planChips"] < 1 or shell["sourceChips"] < 1:
                raise CheckFailed(f"Relay {mode} did not render chips in both zones: {shell}")
            if shape != "sheet" and (shell["sourceListH"] < 30 or not shell["firstSourceFullyVisible"]):
                raise CheckFailed(f"Relay {mode} does not leave one complete clickable source row: {shell}")
            if shape == "sheet" and (not shell["mobileSourceHidden"] or not shell["mobileMoreHidden"]
                                     or not shell["mobilePicsHidden"] or not 30 <= shell["mobileSourceEntryHeight"] <= 44):
                raise CheckFailed(f"Relay {mode} auxiliary panels should start collapsed: {shell}")
            if not shell["outputCollapsed"]:
                raise CheckFailed(f"Relay {mode} output should start collapsed: {shell}")
            if shell["sourceTabCount"] != 2 or (shape != "sheet" and (shell["sourceTabWidthDelta"] > 2 or shell["sourceRightGap"] > 8)):
                raise CheckFailed(f"Relay {mode} source tabs do not fill two equal segments: {shell}")
            if (
                not shell["planPickerVisible"]
                or not shell["planSelectHidden"]
                or not shell["planListInitiallyHidden"]
            ):
                raise CheckFailed(f"Relay {mode} plan picker did not replace the legacy select cleanly: {shell}")
            if shape != "sheet" and shell["sourceSliderWidth"] <= 8:
                raise CheckFailed(f"Relay {mode} source slider has no usable geometry: {shell}")
            if not shell["relayFloatTopmost"] or not shell["relayFloatMatchesGroup"]:
                raise CheckFailed(f"Relay {mode} floating entry is not the topmost matching quick action: {shell}")
            if shell["documentOverflow"] > 1:
                raise CheckFailed(f"Relay {mode} causes horizontal page overflow: {shell}")

            if shape == "dock":
                if (
                    shell["position"] != "sticky"
                    or not 430 <= shell["rail"]["width"] <= 450
                    or shell["main"]["right"] > shell["rail"]["left"] + 2
                    or shell["backdropDisplay"] != "none"
                    or shell["role"] is not None
                    or shell["ariaModal"] is not None
                    or not shell["docked"]
                ):
                    raise CheckFailed(f"Relay desktop dock shape is wrong: {shell}")
            elif shape == "drawer":
                if (
                   shell["position"] != "fixed"
                   or not 430 <= shell["rail"]["width"] <= 450
                    or abs(shell["rail"]["right"] - (shell["viewportRight"] - 8)) > 2
                   or shell["backdropDisplay"] == "none"
                   or shell["role"] != "dialog"
                    or shell["ariaModal"] != "true"
                    or shell["docked"]
                ):
                    raise CheckFailed(f"Relay tablet drawer shape is wrong: {shell}")
            else:
                if (
                   shell["position"] != "fixed"
                   or abs(shell["rail"]["left"]) > 2
                    or abs(shell["rail"]["right"] - shell["viewportRight"]) > 2
                   or abs(shell["rail"]["bottom"] - height) > 2
                   or shell["rail"]["top"] < 36
                    or shell["backdropDisplay"] == "none"
                    or shell["role"] != "dialog"
                    or shell["ariaModal"] != "true"
                    or shell["docked"]
                ):
                    raise CheckFailed(f"Relay mobile sheet shape is wrong: {shell}")

            if shape == "sheet":
                cdp.eval("document.querySelector('#relayMobileSources').click()")
                wait_for(cdp, "document.querySelector('#relaySourceDrawer').hidden === false", f"relay {mode} source drawer")
                drawer = cdp.eval(r"""
(() => {
 const tabs=document.querySelector('.tag-relay-source-tabs'),buttons=[...tabs.querySelectorAll('[role=tab]')];
 const rect=tabs.getBoundingClientRect(),first=buttons[0].getBoundingClientRect(),last=buttons.at(-1).getBoundingClientRect();
 const surface=document.querySelector('.relay-editor-frame:not([hidden]) .relay-editor-surface');
 return {widthDelta:Math.abs(first.width-last.width),rightGap:Math.abs(rect.right-last.right),
   sliderWidth:tabs.querySelector('.tag-relay-source-slider').getBoundingClientRect().width,
   editorHeight:surface.getBoundingClientRect().height,hiddenFocus:!!document.activeElement.closest('[hidden],[inert]')};
})()
""")
                if drawer["widthDelta"] > 2 or drawer["rightGap"] > 8 or drawer["sliderWidth"] <= 8 or drawer["editorHeight"] < 150 or drawer["hiddenFocus"]:
                    raise CheckFailed(f"Relay {mode} source drawer squeezes or hides controls: {drawer}")

            # Desktop collapse retains two wrapped source rows; mobile uses the
            # separate disclosure above, whose hidden subtree is not focusable.
            shelf = cdp.eval(r"""
(() => {
 const rail=document.querySelector('#tagRelayRail'),list=document.querySelector('#relaySourceList');
 const items=[...list.children],rows=[...new Set(items.map(e=>e.offsetTop))].sort((a,b)=>a-b);
 const visible=items.filter(e=>!e.inert),cutoff=rows[1]??rows[0];
 const panel=document.querySelector('#relaySourcePanel').getBoundingClientRect();
 const bottom=Math.max(...visible.map(e=>e.getBoundingClientRect().bottom));
 return {rows:rows.length,visibleRows:new Set(visible.map(e=>e.offsetTop)).size,
   firstTwoComplete:items.filter(e=>e.offsetTop<=cutoff).every(e=>!e.inert&&e.getBoundingClientRect().bottom<=panel.bottom+1),
   clippedInert:items.filter(e=>e.offsetTop>cutoff).every(e=>e.inert&&e.getAttribute('aria-hidden')==='true'),
   blankBelowRows:rail.getBoundingClientRect().bottom-bottom,
   collapsedHeight:rail.getBoundingClientRect().height,
   collapsedPlanHeight:rail.querySelector('.tag-relay-zone-plan').getBoundingClientRect().height,
   canExpand:!document.querySelector('#relayShelfToggle').hidden};
})()
""")
            if shape != "sheet" and (shelf['visibleRows'] != min(2, shelf['rows']) or not shelf['firstTwoComplete'] or not shelf['clippedInert']):
                raise CheckFailed(f"Relay {mode} collapsed source rows are clipped or focusable: {shelf}")
            if shape != "sheet" and not 0 <= shelf['blankBelowRows'] <= 18:
                raise CheckFailed(f"Relay {mode} collapsed rail retained blank space: {shelf}")
            if shape != "sheet" and shelf['canExpand']:
                cdp.eval("document.querySelector('#relayShelfToggle').click()")
                wait_for(cdp, "[...document.querySelectorAll('#relaySourceList>*')].every(e=>!e.inert&&e.getAttribute('aria-hidden')!== 'true')", f"relay {mode} expanded sources accessible")
                settle(cdp, 120)
                shelf['expandedHeight'] = cdp.eval("document.querySelector('#tagRelayRail').getBoundingClientRect().height")
                shelf['expandedPlanHeight'] = cdp.eval("document.querySelector('.tag-relay-zone-plan').getBoundingClientRect().height")
                shelf['expandedSourcesReachable'] = cdp.eval("(() => { const list=document.querySelector('#relaySourceList'); return list.clientHeight>=30 && (list.scrollHeight<=list.clientHeight+1 || ['auto','scroll'].includes(getComputedStyle(list).overflowY)); })()")
                # 短桌面展开态允许素材内部滚动，实际可比两行 peek 更矮；
                # 守住侧栏尺寸与可用正文，不假定展开必然占更多高度。
                if abs(shelf['collapsedHeight'] - shelf['expandedHeight']) > 1 or shelf['expandedPlanHeight'] < 100 or not shelf['expandedSourcesReachable']:
                    raise CheckFailed(f"Relay {mode} shelf expansion changed the rail or squeezed the editor: {shelf}")
                cdp.eval("document.querySelector('#relayShelfToggle').click()")
                wait_for(cdp, "document.querySelector('.tag-relay-zone-source').classList.contains('is-peek') && [...document.querySelectorAll('#relaySourceList>*')].some(e=>e.inert)", f"relay {mode} shelf recollapse")
                settle(cdp, 120)
                shelf['restoredPlanHeight'] = cdp.eval("document.querySelector('.tag-relay-zone-plan').getBoundingClientRect().height")
                if abs(shelf['collapsedPlanHeight'] - shelf['restoredPlanHeight']) > 1:
                    raise CheckFailed(f"Relay {mode} recollapsed shelf did not restore editor space: {shelf}")

            cdp.eval("document.querySelector('#relayPlanPickerBtn')?.click()")
            wait_for(cdp, "document.querySelector('#relayPlanList')?.hidden === false", f"relay {mode} plan picker")
            options = cdp.eval("document.querySelectorAll('#relayPlanList [role=option]').length")
            if options != 2:
                raise CheckFailed(f"Relay {mode} migrated plan options are missing: {options}")
            cdp.eval("document.querySelector('#relayPlanList [data-value=\"qa-plan-alt\"]')?.click()")
            wait_for(cdp, "document.querySelector('#relayPlanSelect')?.value === 'qa-plan-alt' && document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea')?.value === ''", f"relay {mode} empty plan")
            cdp.eval("document.querySelector('#relayPlanPickerBtn')?.click(); document.querySelector('#relayPlanList [data-value=\"qa-plan\"]')?.click()")
            wait_for(cdp, "document.querySelector('#relayPlanSelect')?.value === 'qa-plan' && document.querySelectorAll('#relayPlanLane .relay-editor-surface:not([hidden]) .relay-token.is-fold').length === 8", f"relay {mode} restored plan")

            # The source chip inserts one fold; its source remains available.
            original = cdp.eval("document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value")
            if shape == "sheet":
                cdp.eval("if (document.querySelector('#relaySourceDrawer').hidden) document.querySelector('#relayMobileSources').click()")
            cdp.eval("document.querySelector('#relaySourceList .tag-relay-chip-main')?.click()")
            wait_for(cdp, "document.querySelectorAll('#relayPlanLane .relay-editor-surface:not([hidden]) .relay-token.is-fold').length === 9", f"relay {mode} source insertion")
            insertions = 1
            if shape == "sheet":
                # 手机抽屉加入后保持打开、焦点留在芯片上，才能连续加且不弹软键盘。
                cdp.eval("document.querySelectorAll('#relaySourceList .tag-relay-chip-main')[1]?.click()")
                wait_for(cdp, "document.querySelectorAll('#relayPlanLane .relay-editor-surface:not([hidden]) .relay-token.is-fold').length === 10", f"relay {mode} consecutive source insertion")
                insertions = 2
                kept = cdp.eval("({open: document.querySelector('#relaySourceDrawer').hidden === false && document.querySelector('#relayMobileSources').getAttribute('aria-expanded') === 'true', chipFocused: !!document.activeElement?.closest('#relaySourceList')})")
                if not kept["open"] or not kept["chipFocused"]:
                    raise CheckFailed(f"Relay {mode} source drawer did not stay open for consecutive insertion: {kept}")
            wait_for(cdp, "JSON.parse(localStorage.getItem('fadian-tag-relay-v4') || '{}').plans?.find(plan => plan.id === 'qa-plan')?.positive.text.includes('厚涂')", f"relay {mode} source persisted")

            # Undo is the editor's existing text operation, not removed chip UI.
            cdp.eval("(() => { const input = document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea'); input.focus(); for (let i = 0; i < " + str(insertions) + "; i++) document.execCommand('undo'); })()")
            wait_for(cdp, "document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value === " + js_string(original), f"relay {mode} native undo insertion")
            wait_relay_plan(f"relay {mode} undo insertion persisted", original)

            # Keyboard selection opens the same contextual actions as a single
            # click; double-click expansion is covered by verify_relay_editor.
            cdp.eval(r"""
(() => {
 const input = document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea');
 input.focus(); input.setSelectionRange(0, 0);
 input.dispatchEvent(new KeyboardEvent('keydown', {key:'Home', bubbles:true}));
 input.dispatchEvent(new KeyboardEvent('keyup', {key:'Home', bubbles:true}));
 [...document.querySelectorAll('.relay-token-panel button')].find(button => button.textContent === '展开')?.click();
})()
""")
            wait_for(cdp, "document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value.includes('portrait test segment 1')", f"relay {mode} expand fold")
            undo = assert_relay_undo_toast(f"relay {mode} expand undo toast", "已展开")
            cdp.eval("document.querySelector('#toast .toast-action')?.click()")
            wait_for(cdp, "document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value === " + js_string(original), f"relay {mode} toast undo fold")
            wait_relay_plan(f"relay {mode} undo fold persisted", original)

            compose = cdp.eval(r"""
(() => {
 const rail = document.querySelector('#tagRelayRail'), rect = rail.getBoundingClientRect();
 const surface = rail.querySelector('.relay-editor-surface:not([hidden])');
 const input = surface.querySelector('textarea'), mirror = surface.querySelector('.relay-editor-mirror');
 const keys = ['fontFamily','fontSize','fontWeight','fontStyle','fontStretch','fontVariant','lineHeight','letterSpacing','wordSpacing','textTransform','textIndent','textAlign','whiteSpace','overflowWrap','wordBreak','tabSize','boxSizing','paddingTop','paddingRight','paddingBottom','paddingLeft','borderWidth'];
 const a = getComputedStyle(input), b = getComputedStyle(mirror);
 const copyButton = rail.querySelector('.tag-relay-copy-main'), copy = copyButton.getBoundingClientRect();
 return {
   matchedCss: keys.filter(key => a[key] === b[key]).length,
   mismatchedCss: keys.filter(key => a[key] !== b[key]),
   contentWidthDelta: Math.abs(input.clientWidth - mirror.clientWidth),
   nativeEditor: input.tagName === 'TEXTAREA' && input.value.includes('\u200b#'),
   documentOverflow: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
   editorOverflow: surface.scrollWidth - surface.clientWidth,
   inputFillsSurface: input.getBoundingClientRect().height >= surface.getBoundingClientRect().height - 1,
   touch: matchMedia('(pointer:coarse)').matches,
   editorHeight: surface.getBoundingClientRect().height,
   primaryHeight: copy.height,
   moreHeight: rail.querySelector('#relayOutputMoreToggle').getBoundingClientRect().height,
   samePrimaryRow: Math.abs(copy.top-rail.querySelector('#relayOutputMoreToggle').getBoundingClientRect().top)<2,
   moreCollapsed: rail.querySelector('#relayOutputMore').hidden,
   photosCollapsed: rail.querySelector('.relay-pics').hidden,
   repeatedPictureHidden: ![...rail.querySelectorAll('.relay-token-pic')].some(e=>e.getBoundingClientRect().height>0),
   secondaryHeights: [...rail.querySelectorAll('.tag-relay-output-actions>button')].map(e=>e.getBoundingClientRect().height),
   secondaryRows: new Set([...rail.querySelectorAll('.tag-relay-output-actions>button')].map(e=>Math.round(e.getBoundingClientRect().top))).size,
   copyVisible: copy.left >= rect.left - 1 && copy.right <= rect.right + 1 && copy.top >= 0 && copy.bottom <= innerHeight + 1,
   sourceVisible: rail.querySelector('.tag-relay-zone-source').getBoundingClientRect().height >= 30,
   caption: copyButton.textContent,
   mainAction: copyButton.id,
   secondaryCaption: rail.querySelector('#relayCopyAll').textContent.trim(),
   summary: rail.querySelector('#relayOutputSummary').textContent.trim(),
   contextualActions: !rail.querySelector('.relay-token-actions-toggle') && !rail.querySelector('#relayAddBlock'),
   unifiedFrame: getComputedStyle(rail.querySelector('.relay-editor')).borderTopWidth === '1px'
     && rail.querySelector('.relay-editor').contains(rail.querySelector('[role=tablist]')),
 };
})()
""")
            if compose["matchedCss"] != 22 or compose["contentWidthDelta"] > 1:
                raise CheckFailed(f"Relay {mode} mirror/input alignment differs: {compose}")
            if not compose["nativeEditor"] or not compose["copyVisible"] or not compose["contextualActions"] or not compose["unifiedFrame"] or not compose["inputFillsSurface"]:
                raise CheckFailed(f"Relay {mode} editor/copy actions are inaccessible: {compose}")
            if compose["documentOverflow"] > 1 or compose["editorOverflow"] > 1:
                raise CheckFailed(f"Relay {mode} horizontal overflow: {compose}")
            if shape == "sheet" and ((mobile and not compose['touch']) or compose['editorHeight'] < 150
                                      or not 38 <= compose['primaryHeight'] <= 48 or not 38 <= compose['moreHeight'] <= 48
                                      or not compose['samePrimaryRow'] or not compose['moreCollapsed']
                                      or not compose['photosCollapsed'] or not compose['repeatedPictureHidden']):
                raise CheckFailed(f"Relay {mode} touch controls squeeze the editor: {compose}")
            if compose["mainAction"] != "relayCopyPositive" or "复制正向提示词" not in compose["caption"] or compose["secondaryCaption"] != "复制全部提示词" or not re.fullmatch(r"(NAI|SD|纯文本) · (逗号|逗号换行)", compose["summary"]):
                raise CheckFailed(f"Relay {mode} output labels differ: {compose}")
            shots.append(screenshot(cdp, out_dir, f"tag-relay-{mode}"))

            if shape == "sheet":
                cdp.eval("document.querySelector('#relayOutputMoreToggle').click(); document.querySelector('#relayOutputToggle').click()")
                wait_for(cdp, "!document.querySelector('#relayOutputMore').hidden && !document.querySelector('#relayOutputBoxes').hidden", f"relay {mode} output options")
                cdp.eval("document.querySelector('[data-format=plain]').click(); document.querySelector('[data-join=newline]').click()")
                wait_for(cdp, "document.querySelector('#relayOutputSummary').textContent === '纯文本 · 逗号换行'", f"relay {mode} long format summary")
                if cdp.eval("[...document.querySelectorAll('.tag-relay-output-actions>button')].some(e=>e.scrollWidth>e.clientWidth+1)"):
                    raise CheckFailed(f"Relay {mode} long format label overlaps adjacent controls")
                cdp.eval("document.querySelector('[data-format=nai]').click(); document.querySelector('[data-join=comma]').click()")
                cdp.eval("document.querySelector('#relayOutputToggle').click(); document.querySelector('#relayOutputMoreToggle').click()")

            # Closing and reopening must not discard the input's unblurred tail.
            tail = f", tail-{mode}"
            cdp.eval("(() => { const input = document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea'); input.focus(); input.setSelectionRange(input.value.length,input.value.length); })()")
            cdp.command("Input.insertText", {"text": tail})
            cdp.eval("document.querySelector('#tagRelayRailClose')?.click()")
            wait_for(cdp, "document.querySelector('#tagRelayRail')?.inert === true", f"relay {mode} close inert")
            cdp.eval("document.querySelector('#tagRelayBtn')?.click()")
            wait_for(cdp, "document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value.endsWith(" + js_string(tail) + ")", f"relay {mode} close preserves tail")
            wait_relay_plan(f"relay {mode} close tail persisted", original + tail)
            cdp.eval("(() => { const input = document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea'); input.focus(); document.execCommand('undo'); })()")
            wait_for(cdp, "document.querySelector('#relayPlanLane .relay-editor-surface:not([hidden]) textarea').value === " + js_string(original), f"relay {mode} restore fixture")
            cdp.eval("document.querySelector('#tagRelayRailClose')?.click()")
            wait_for(cdp, "document.querySelector('#tagRelayRail')?.inert === true && document.querySelector('#tagRelayRail')?.getAttribute('aria-hidden') === 'true'", f"relay {mode} final close")
            wait_relay_plan(f"relay {mode} restored fixture persisted", original)
            check_no_errors(cdp)
            details[mode] = {"shell": shell, "shelf": shelf, "compose": compose, "expandUndoToast": undo}

        # A keyboard-sized viewport must keep a usable editor even with token
        # actions open. The whole rail may scroll when all controls cannot fit.
        cdp.command("Emulation.setDeviceMetricsOverride", {"width":390,"height":440,"deviceScaleFactor":1,"mobile":True})
        cdp.eval("document.querySelector('#tagRelayBtn').click(); document.querySelector('.relay-pics-toggle').click(); document.querySelector('.relay-pic').click()")
        short_original = cdp.eval("document.querySelector('.relay-editor-frame:not([hidden]) textarea').value")
        cdp.eval("document.querySelector('.relay-editor-frame:not([hidden]) textarea').focus()")
        settle(cdp, 120)
        short = cdp.eval(r"""
(() => {
 const rail=document.querySelector('#tagRelayRail'),surface=rail.querySelector('.relay-editor-surface:not([hidden])');
 const r=surface.getBoundingClientRect(),panel=rail.querySelector('.relay-token-panel');
 return {editorHeight:r.height,editorTop:r.top,editorBottom:r.bottom,panelVisible:!panel.hidden,
   railScrollable:rail.scrollHeight>rail.clientHeight&&getComputedStyle(rail).overflowY==='auto'};
})()
""")
        if short['editorHeight'] < 150 or short['editorTop'] < 0 or short['editorBottom'] > 440 or not short['panelVisible']:
            raise CheckFailed(f"Relay short viewport squeezed away the editor: {short}")
        shots.append(screenshot(cdp, out_dir, 'tag-relay-keyboard-height'))
        cdp.eval("document.querySelector('#relayCopyPositive').scrollIntoView({block:'nearest'})")
        short['copyReachable'] = cdp.eval("(() => {const r=document.querySelector('#relayCopyPositive').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()")
        if not short['copyReachable']:
            raise CheckFailed(f"Relay short viewport copy button is unreachable: {short}")
        cdp.eval("document.querySelector('#tagRelayRailClose')?.click()")
        wait_for(cdp, "document.querySelector('#tagRelayRail')?.inert === true", "relay short viewport final close")
        wait_relay_plan("relay short viewport draft persisted", short_original)
        check_no_errors(cdp)
        cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": False})
        return {"viewports": details, "shortViewport": short, "screenshots": shots}

    def announcements_panel():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "app before announcements")
        cdp.eval("document.querySelector('#announcementsBtn')?.click()")
        # ⚠ 桌面宽度下这颗按钮开的是顶栏动态气泡，不是三页签面板（见 ui.js 的 announceBtn.onclick）；
        #    面板要再点气泡里的「公告」才进。移动端才是一步直达。
        wait_for(
            cdp,
            "!document.querySelector('#updatesPopover')?.hidden",
            "updates popover",
            timeout=12,
        )
        cdp.eval("document.querySelector('#updatesPopover [data-updates-open=\"announcements\"]')?.click()")
        wait_for(cdp, "!document.querySelector('#announcementsPanel')?.hidden && document.querySelectorAll('.announcement-item').length >= 2", "announcements panel", timeout=12)
        settle(cdp, 280)
        data = cdp.eval("""
(() => {
  const panel = document.querySelector('#announcementsPanel .announcements-panel');
  const items = [...document.querySelectorAll('.announcement-item')];
  const probe = items.map(item => ({
    title: item.querySelector('h3')?.textContent.trim() || '',
    lead: item.querySelector('.announcement-lead strong')?.textContent.trim() || '',
    icon: item.querySelector('.announcement-icon')?.dataset.icon || '',
    iconSvg: Boolean(item.querySelector('.announcement-icon svg')),
    bodyLen: (item.querySelector('.announcement-body')?.textContent || '').trim().length,
  }));
  return {
    count: items.length,
    titled: probe.filter(item => item.title).length,
    leaded: probe.filter(item => item.lead).length,
    iconed: probe.filter(item => item.icon && item.iconSvg).length,
    bodied: probe.filter(item => item.bodyLen > 0).length,
    longestBody: probe.reduce((max, item) => Math.max(max, item.bodyLen), 0),
    icons: probe.map(item => item.icon),
    horizontalOverflow: panel ? panel.scrollWidth > panel.clientWidth + 1 : true,
  };
})()
""")
        # ⚠ 不要再断言具体公告的标题 / 顺序 / 正文原句。公告是维护者随时会改的**数据**，
        #   把文案写死意味着每编辑一次公告这条检查就红一次（2026-08 新增一条公告后就红了），
        #   而它真正要守的是**渲染契约**：每条都得渲染出标题、图标 svg 与正文，
        #   强调 lead 的 <strong> 通路还在，面板不横向溢出。
        if data["count"] < 2:
            raise CheckFailed(f"Announcements panel rendered too few items: {data}")
        if data["titled"] != data["count"] or data["bodied"] != data["count"]:
            raise CheckFailed(f"Some announcements rendered without a title or body: {data}")
        if data["iconed"] != data["count"]:
            raise CheckFailed(f"Announcement icons did not render as svg: {data}")
        if data["leaded"] < 1:
            raise CheckFailed(f"No announcement kept its <strong> lead emphasis: {data}")
        if data["longestBody"] < 40:
            raise CheckFailed(f"Announcement body text looks truncated: {data}")
        if data["horizontalOverflow"]:
            raise CheckFailed("Announcements panel has horizontal overflow")
        shot = screenshot(cdp, out_dir, "announcements-feedback-collaboration")
        cdp.eval("document.querySelector('#announcementsClose')?.click()")
        wait_for(cdp, "document.querySelector('#announcementsPanel')?.hidden === true", "close announcements")
        check_no_errors(cdp)
        return {**data, "screenshot": shot}

    def feedback_panel_responsive():
        def stub_public_feedback():
            cdp.eval(r"""
(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    if (!url.includes('/api/feedback-public')) return originalFetch(input, init);
    const now = Date.now();
    const progress = [
      ['unread', '待查看'],
      ['accepted', '已受理'],
      ['investigating', '调查中'],
      ['in_progress', '处理中'],
      ['completed', '已完成'],
      ['declined', '暂不采纳'],
    ];
    return Promise.resolve(new Response(JSON.stringify({
      ok: true,
      updatedAt: now,
      summary: {total: 6, open: 4, closed: 2},
      items: progress.map(([progressStatus, progressStatusLabel], index) => ({
        id: `qa-public-feedback-${index}`,
        type: 'suggestion',
        typeLabel: '建议 / 想法',
        description: index
          ? `用于验证高密度方形布局的公开反馈 ${index + 1}。`
          : '希望处理进度在手机上也能清晰查看。',
        progressStatus,
        progressStatusLabel,
        progressDescription: progressStatus === 'accepted' ? '已经查看并纳入处理队列。' : '',
        adminReply: index ? '' : '已收到，正在安排检查。',
        createdAt: now - ((index + 1) * 60000),
        progressStatusUpdatedAt: now,
        replyUpdatedAt: now,
        updatedAt: now - (index * 60000),
        context: {
          codex: {id: 'qa', title: '回归测试法典'},
          entry: {id: `entry-qa-${index}`, title: `响应式反馈 ${index + 1}`, path: ['体验', '反馈']},
        },
      })),
    }), {headers: {'content-type': 'application/json'}}));
  };
  return true;
})()
""")

        def open_feedback():
            cdp.eval("document.querySelector('#moreBtn')?.click()")
            wait_for(cdp, "document.querySelector('#moreMenu')?.hidden === false", "feedback menu")
            settle(cdp, 100)
            cdp.eval("document.querySelector('#globalReportBtn')?.click()")
            wait_for(
                cdp,
                "document.querySelector('#feedbackPanel')?.classList.contains('show') && document.querySelector('#feedbackSubmitTab')?.getAttribute('aria-selected') === 'true' && document.querySelector('#moreMenu')?.hidden === true",
                "feedback submit panel",
            )

        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "desktop app before feedback")
        stub_public_feedback()
        open_feedback()
        desktop = cdp.eval(r"""
(() => {
  const panel = document.querySelector('#feedbackPanel .feedback-panel');
  return {
    menuTitle: document.querySelector('#globalReportBtn b')?.textContent.trim() || '',
    menuSubtitle: document.querySelector('#globalReportBtn small')?.textContent.trim() || '',
    tabs: [...document.querySelectorAll('[data-feedback-tab]')].map(tab => tab.textContent.trim()),
    selected: document.querySelector('[data-feedback-tab][aria-selected="true"]')?.dataset.feedbackTab || '',
    privacyOptionPresent: Boolean(document.querySelector('#feedbackPrivate, .feedback-privacy-optout')),
    contactPlaceholder: document.querySelector('#feedbackContact')?.getAttribute('placeholder') || '',
    progressTitle: document.querySelector('.feedback-progress-intro b')?.textContent.trim() || '',
    extraIntro: Boolean(document.querySelector('.feedback-progress-intro span:not(button span)')),
    panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 999,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()
""")
        if desktop["menuTitle"] != "反馈与进度" or desktop["menuSubtitle"] != "提交反馈 · 查看处理进展":
            raise CheckFailed(f"Feedback menu wording mismatch: {desktop}")
        if (
            len(desktop["tabs"]) != 2
            or desktop["tabs"][0] != "提交反馈"
            or not desktop["tabs"][1].startswith("处理进度")  # 进度 tab 可带「已结案/总数」计数徽标
            or desktop["selected"] != "submit"
            or desktop["privacyOptionPresent"]
            or desktop["contactPlaceholder"] != "QQ / 邮箱等"
            or desktop["progressTitle"] != "公开处理进度" or desktop["extraIntro"]
        ):
            raise CheckFailed(f"Feedback submit defaults mismatch: {desktop}")
        if desktop["panelOverflow"] > 1 or desktop["pageOverflow"] > 1:
            raise CheckFailed(f"Desktop feedback panel overflowed: {desktop}")
        cdp.eval("document.querySelector('#feedbackProgressRefresh')?.setAttribute('aria-busy', 'true')")
        settle(cdp, 120)
        refresh_busy = cdp.eval(r"""
(() => {
  const button = document.querySelector('#feedbackProgressRefresh');
  const icon = button?.querySelector('span');
  const buttonStyle = button ? getComputedStyle(button) : null;
  const iconStyle = icon ? getComputedStyle(icon) : null;
  return {
    buttonAnimation: buttonStyle?.animationName || '',
    buttonTransform: buttonStyle?.transform || '',
    iconAnimation: iconStyle?.animationName || '',
    buttonOverflow: button ? button.scrollWidth - button.clientWidth : 999,
  };
})()
""")
        cdp.eval("document.querySelector('#feedbackProgressRefresh')?.removeAttribute('aria-busy')")
        if (
            refresh_busy["buttonAnimation"] != "none"
            or refresh_busy["buttonTransform"] != "none"
            or refresh_busy["iconAnimation"] != "feedbackSpin"
            or refresh_busy["buttonOverflow"] > 1
        ):
            raise CheckFailed(f"Feedback refresh should spin only its icon: {refresh_busy}")
        cdp.eval("document.querySelector('#feedbackProgressTab')?.click()")
        wait_for(cdp, "document.querySelectorAll('.feedback-public-card').length === 6", "desktop public feedback")
        desktop_grid = cdp.eval(r"""
(() => {
  const list = document.querySelector('#feedbackPublicList');
  const cards = [...document.querySelectorAll('.feedback-public-card')];
  const columns = getComputedStyle(list).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
  return {
    columns,
    squareRatios: cards.map(card => {
      const rect = card.getBoundingClientRect();
      return rect.height ? rect.width / rect.height : 0;
    }),
  };
})()
""")
        if desktop_grid["columns"] != 3 or any(abs(ratio - 1) > 0.03 for ratio in desktop_grid["squareRatios"]):
            raise CheckFailed(f"Desktop feedback cards are not a three-column square grid: {desktop_grid}")
        cdp.eval("document.querySelector('.feedback-public-card summary')?.click()")
        settle(cdp, 300)
        unread = cdp.eval(r"""
(() => {
  const card = document.querySelector('.feedback-public-card[open]');
  return {
    text: card?.innerText || '',
    flow: Boolean(card?.querySelector('.feedback-flow')),
    extraCopy: Boolean(card?.querySelector('.feedback-public-progress-copy')),
  };
})()
""")
        if (not unread["flow"] or unread["extraCopy"]
                or not all(text in unread["text"] for text in ["待查看", "已收到，正在安排检查。"])):
            raise CheckFailed(f"Unread feedback should show its status, flow and reply: {unread}")
        # 已受理仍有补充说明，继续核对说明样式和展开布局。
        cdp.eval("document.querySelector('.feedback-public-card[open] summary').click()")
        cdp.eval("document.querySelectorAll('.feedback-public-card summary')[1].click()")
        settle(cdp, 300)
        desktop_progress = cdp.eval(r"""
(() => {
  const view = document.querySelector('#feedbackProgressView');
  const openCard = document.querySelector('.feedback-public-card[open]');
  const progressCopy = document.querySelector('.feedback-public-card[open] .feedback-public-progress-copy');
  const progressStyle = progressCopy ? getComputedStyle(progressCopy) : null;
  return {
    text: view?.innerText || '',
    openCardWidth: openCard?.getBoundingClientRect().width || 0,
    listWidth: document.querySelector('#feedbackPublicList')?.getBoundingClientRect().width || 0,
    progressEmphasis: progressStyle ? {
      fontSize: parseFloat(progressStyle.fontSize),
      fontWeight: parseInt(progressStyle.fontWeight, 10),
      backgroundColor: progressStyle.backgroundColor,
    } : null,
  };
})()
""")
        if (
            not all(text in desktop_progress["text"] for text in ["已受理", "已经查看并纳入处理队列。"])
            or abs(desktop_progress["openCardWidth"] - desktop_progress["listWidth"]) > 1
            or not desktop_progress["progressEmphasis"]
            or desktop_progress["progressEmphasis"]["fontSize"] < 13
            or desktop_progress["progressEmphasis"]["fontWeight"] < 700
            or desktop_progress["progressEmphasis"]["backgroundColor"] in ("transparent", "rgba(0, 0, 0, 0)")
        ):
            raise CheckFailed(f"Desktop public feedback content mismatch: {desktop_progress!r}")
        desktop_shot = screenshot(cdp, out_dir, "feedback-desktop")

        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "mobile app before feedback")
        stub_public_feedback()
        open_feedback()
        mobile_submit = cdp.eval(r"""
(() => {
  const panel = document.querySelector('#feedbackPanel .feedback-panel');
  const rect = panel?.getBoundingClientRect();
  return {
    viewport: [innerWidth, innerHeight],
    panel: rect ? {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom} : null,
    panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 999,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    privacyOptionPresent: Boolean(document.querySelector('#feedbackPrivate, .feedback-privacy-optout')),
    contactPlaceholder: document.querySelector('#feedbackContact')?.getAttribute('placeholder') || '',
    submitVisible: Boolean(document.querySelector('#feedbackSubmit')?.offsetParent),
  };
})()
""")
        panel = mobile_submit["panel"] or {}
        if (
            mobile_submit["viewport"] != [390, 844]
            or panel.get("left", -1) < -1
            or panel.get("right", 999) > 391
            or mobile_submit["panelOverflow"] > 1
            or mobile_submit["pageOverflow"] > 1
            or mobile_submit["privacyOptionPresent"]
            or mobile_submit["contactPlaceholder"] != "QQ / 邮箱等"
            or not mobile_submit["submitVisible"]
        ):
            raise CheckFailed(f"Mobile feedback submit panel is unusable: {mobile_submit}")
        cdp.eval("document.querySelector('#feedbackProgressTab')?.click()")
        wait_for(cdp, "document.querySelectorAll('.feedback-public-card').length === 6", "mobile public feedback")
        settle(cdp, 300)
        mobile_progress = cdp.eval(r"""
(() => {
  const view = document.querySelector('#feedbackProgressView');
  const list = document.querySelector('#feedbackPublicList');
  const cards = [...document.querySelectorAll('.feedback-public-card')];
  return {
    text: view?.innerText || '',
    viewOverflow: view ? view.scrollWidth - view.clientWidth : 999,
    cardOverflow: Math.max(...cards.map(card => card.scrollWidth - card.clientWidth)),
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    columns: getComputedStyle(list).gridTemplateColumns.split(/\s+/).filter(Boolean).length,
    squareRatios: cards.map(card => {
      const rect = card.getBoundingClientRect();
      return rect.height ? rect.width / rect.height : 0;
    }),
  };
})()
""")
        if (
            "待查看" not in mobile_progress["text"]
            or mobile_progress["columns"] != 2
            or any(abs(ratio - 1) > 0.03 for ratio in mobile_progress["squareRatios"])
            or any(
            mobile_progress[key] > 1 for key in ["viewOverflow", "cardOverflow", "pageOverflow"]
            )
        ):
            raise CheckFailed(f"Mobile feedback progress overflowed: {mobile_progress}")
        mobile_shot = screenshot(cdp, out_dir, "feedback-mobile")
        check_no_errors(cdp)
        return {
            "desktop": desktop,
            "refreshBusy": refresh_busy,
            "desktopGrid": desktop_grid,
            "mobileSubmit": mobile_submit,
            "mobileProgress": mobile_progress,
            "screenshots": [desktop_shot, mobile_shot],
        }

    def feedback_session():
        """All feedback traffic and clipboard writes stay inside this fresh browser page."""
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('.card') && !!document.querySelector('#globalReportBtn').onclick", "app before feedback")
        result = cdp.eval(r"""
(async () => {
  const $ = s => document.querySelector(s);
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const until = async test => {
    for (let i = 0; i < 240; i++) {
      if (test()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out: ' + test);
  };
  const key = 'fadian-feedback-owned-v1';
  const previous = localStorage.getItem(key);
  const fetch = window.fetch.bind(window);
  let gets = 0, answer, copied;
  const posts = [];
  const response = (data, status = 200) => new Response(JSON.stringify(data), {status});
  const rows = ['unread', 'deferred', 'completed', 'declined'].map((progressStatus, i) => ({
    id: 'qa-public-' + i, progressStatus, createdAt: Date.now(),
    description: '<i>反馈</i>', adminReply: i ? '' : '<b>回复</b>', contact: 'private-contact',
    context: {codex: {title: '测试法典'}, environment: {userAgent: 'private-environment'}},
  }));
  window.fetch = (input, init) => {
    const path = new URL(input.url || input, location.href).pathname;
    if (path === '/api/feedback-public') {
      gets++;
      return Promise.resolve(gets === 2 ? response({ok:false}, 503) : response({ok:true, items:rows}));
    }
    if (path !== '/api/feedback') return fetch(input, init);
    posts.push(JSON.parse(init.body));
    return new Promise(resolve => { answer = resolve; });
  };
  Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText: async text => { copied = text; }}});
  try {
    localStorage.removeItem(key);
    $('#moreBtn').click();
    $('#globalReportBtn').click();
    await until(() => $('#feedbackPublicCount')?.textContent === '2/4');
    check(!$('.feedback-public-card'), 'built hidden progress cards');
    const desc = $('#feedbackDesc'), send = $('#feedbackSubmit');
    desc.value = '太短';
    send.click();
    await until(() => $('#feedbackStatus').textContent.includes('至少 10'));
    check(!posts.length, 'sent invalid feedback');
    desc.value = '  这是一段仅用于测试的反馈内容  ';
    $('#feedbackContact').value = '  qa-contact  ';
    $('#feedbackHoneypot').value = 'qa-field';
    send.click(); send.click();
    await until(() => send.disabled && send.getAttribute('aria-busy') === 'true');
    check(posts.length === 1 && posts[0].description === desc.value.trim() && posts[0].contact === 'qa-contact'
      && posts[0].type === 'site_bug' && posts[0].honeypot === 'qa-field' && posts[0].context.source === 'global', 'submission fields');
    answer(response({ok:false}, 503));
    await until(() => !$('#feedbackFallback').hidden && !send.disabled);
    $('#feedbackCopyFallback').click();
    await until(() => copied && copied === $('#feedbackFallbackText').value);
    check(!copied.includes('qa-contact') && !copied.includes('自动打包上下文') && copied.includes(desc.value.trim()), 'unsafe default feedback text');
    $('#feedbackDiagnostic').click();
    await until(() => $('#feedbackFallbackText').value.includes('qa-contact'));
    $('#feedbackCopyFallback').click();
    await until(() => copied === $('#feedbackFallbackText').value);
    check(copied.includes('qa-contact') && copied.includes('自动打包上下文'), 'private diagnostic text missing');
    send.click();
    answer(response({ok:true, id:'qa-public-2'}));
    await until(() => $('#feedbackStatus').classList.contains('success'));
    check(posts.length === 2 && !desc.value && !$('#feedbackContact').value && !$('#feedbackHoneypot').value
      && $('#feedbackFallback').hidden && !$('#feedbackFallbackText').value, 'success did not clear form');
    const records = JSON.parse(localStorage.getItem(key));
    check(records.length === 1 && Object.keys(records[0]).sort().join() === 'createdAt,id', 'local receipt fields');
    desc.value = '切换页签应当保留这段草稿';
    const tab = $('#feedbackProgressTab');
    $('#feedbackSubmitTab').dispatchEvent(new KeyboardEvent('keydown', {key:'End', bubbles:true}));
    await until(() => $('.feedback-public-card.is-owned'));
    check(gets === 1 && document.activeElement === tab && tab.tabIndex === 0 && $('.feedback-public-card').classList.contains('is-owned'), 'tab/ownership');
    const list = $('#feedbackPublicList');
    check(!list.textContent.includes('private-') && !list.querySelector('i'), 'private data or HTML in list');
    $('.feedback-public-card summary').click();
    await until(() => $('.feedback-public-card[open] .feedback-flow .is-done'));
    tab.click();
    check($('.feedback-public-card[open] .feedback-public-reply.is-empty'), 'lost expanded details');
    $('[data-feedback-filter="open"]').click();
    await until(() => list.querySelectorAll('details').length === 2);
    for (const summary of list.querySelectorAll('summary')) summary.click();
    await until(() => list.querySelector('.is-paused') && list.querySelector('.feedback-public-reply p'));
    check(list.querySelector('.feedback-public-reply p').textContent === '<b>回复</b>', 'unsafe reply');
    $('#feedbackProgressRefresh').click();
    await until(() => $('[data-feedback-retry]'));
    $('[data-feedback-retry]').click();
    await until(() => list.querySelectorAll('details').length === 2);
    $('#feedbackSubmitTab').click();
    await until(() => desc.offsetWidth);
    check(gets === 3 && desc.value.includes('草稿'), 'refresh or draft');
    return {posts:posts.length, gets, draft:true, retry:true, receipt:true};
  } finally {
    if (previous === null) localStorage.removeItem(key); else localStorage.setItem(key, previous);
    window.fetch = fetch;
    delete navigator.clipboard;
  }
})()
""", timeout=20)
        check_no_errors(cdp)
        return result

    def new_update_filter():
        r18_update_filters = update_filter_config("suozhang_r18", data_dir)
        # 最新一期可能这本零新增（例如 10.27 色色上 0 条）：那时验证空批次不出 NEW 胶囊，而不是挑别的批次硬测。
        r18_latest_update = next((item for item in r18_update_filters if item["latest"]), None)
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        # 批次只增不减，所以最新一期常驻成 NEW 胶囊，其余全收进「往期更新」下拉。
        # ⚠ 不要写死期数：胶囊恒为 1 枚，往期项数＝总数 - 1，写死就等着下一批数据把它撞红。
        past_updates = [item for item in update_filters if not item["latest"]]
        wait_for(cdp, "document.querySelectorAll('#updateFilterControls [data-update-filter]').length === 1", "latest update chip")
        wait_for(cdp, f"document.querySelectorAll('#updateFilterControls .ui-select-option').length === {len(past_updates)}", "past update options")
        initial = cdp.eval("""
(() => {
  const chip = document.querySelector('#updateFilterControls [data-update-filter]');
  const select = document.querySelector('.update-filter-select');
  return {
    chip: chip && {id: chip.dataset.updateFilter, text: chip.innerText.replace(/\\s+/g,' ').trim(), pressed: chip.getAttribute('aria-pressed'), latest: chip.classList.contains('is-latest')},
    trigger: select?.querySelector('.ui-select-label')?.textContent || '',
    triggerActive: select ? select.classList.contains('is-active') : null,
    options: [...document.querySelectorAll('#updateFilterControls .ui-select-option')].map(opt => ({value: opt.dataset.value, label: opt.querySelector('.ui-select-option-label')?.textContent || '', note: opt.querySelector('.ui-select-option-note')?.textContent || ''})),
  };
})()
""")
        chip_expected = f"NEW {latest_update['label']} · {latest_update['count']}"
        chip = initial["chip"] or {}
        if chip.get("text") != chip_expected or chip.get("id") != latest_update["id"] \
                or chip.get("pressed") != "false" or not chip.get("latest"):
            raise CheckFailed(f"Latest update chip mismatch: expected={chip_expected!r}, actual={initial}")
        if initial["trigger"] != f"往期 · {len(past_updates)} 期" or initial["triggerActive"] is not False:
            raise CheckFailed(f"Past updates trigger mismatch: {initial}")
        expected_options = [
            {"value": item["id"], "label": f"{item['label']} · {item['count']}"}
            for item in past_updates
        ]
        actual_options = [{"value": item["value"], "label": item["label"]} for item in initial["options"]]
        if actual_options != expected_options:
            raise CheckFailed(f"Past update options mismatch: expected={expected_options!r}, actual={actual_options}")
        if any(not item["note"] for item in initial["options"]):
            raise CheckFailed(f"Past update options lost their relative-day note: {initial['options']}")

        old_id = json.dumps(old_update["id"], ensure_ascii=False)
        latest_id = json.dumps(latest_update["id"], ensure_ascii=False)
        # 往期批次现在只能从下拉里选；选完菜单要关、焦点要回到触发按钮。
        cdp.eval(f"""(() => {{
  const select = document.querySelector('.update-filter-select');
  select.querySelector('.ui-select-button').click();
  [...select.querySelectorAll('.ui-select-option')].find(opt => opt.dataset.value === {old_id}).click();
}})()""")
        wait_for(cdp, f"new URL(location.href).searchParams.get('update') === {old_id} && document.querySelector('.update-filter-select')?.classList.contains('is-active') === true && document.querySelector('.update-filter-select .ui-select-list')?.hidden === true", "historical update filter active")
        settle(cdp, 420)
        active = cdp.eval("""
(() => {
  const cards = [...document.querySelectorAll('.card')];
  return {
    chip: (() => { const btn = document.querySelector('#updateFilterControls [data-update-filter]'); return btn && {id: btn.dataset.updateFilter, pressed: btn.getAttribute('aria-pressed')}; })(),
    trigger: document.querySelector('.update-filter-select .ui-select-label')?.textContent || '',
    result: document.querySelector('#resultInfo')?.textContent || '',
    cards: cards.length,
    newCards: cards.filter(card => card.querySelector('.badge-new')?.hidden === false).length,
    url: location.href,
  };
})()
""")
        if old_update["label"] not in active["result"] or str(old_update["count"]) not in active["result"]:
            raise CheckFailed(f"Historical update result mismatch: expected={old_update!r}, actual={active}")
        if active["cards"] <= 0 or active["newCards"] != 0:
            raise CheckFailed(f"Historical update entries unexpectedly carry the latest NEW badge: {active}")
        if active["trigger"] != f"{old_update['label']} · {old_update['count']}":
            raise CheckFailed(f"Past updates trigger did not adopt the active batch: {active}")
        if not cdp.eval("document.activeElement === document.querySelector('.update-filter-select .ui-select-button')"):
            raise CheckFailed("Past updates trigger lost keyboard focus after rerender")
        shot = screenshot(cdp, out_dir, "new-update-filter")

        cdp.eval(f"(() => {{ const btn = [...document.querySelectorAll('[data-update-filter]')].find(item=>item.dataset.updateFilter==={latest_id}); btn.focus(); btn.click(); }})()")
        wait_for(cdp, f"document.querySelector('[data-update-filter=\"{latest_update['id']}\"]')?.getAttribute('aria-pressed') === 'true' && document.querySelectorAll('[data-update-filter][aria-pressed=\"true\"]').length === 1 && document.querySelector('.update-filter-select')?.classList.contains('is-active') === false && new URL(location.href).searchParams.get('update') === {latest_id}", "latest update filter active")
        settle(cdp, 320)
        latest_cards = cdp.eval("({cards:document.querySelectorAll('.card').length,newCards:[...document.querySelectorAll('.card')].filter(card=>card.querySelector('.badge-new')?.hidden===false).length,result:document.querySelector('#resultInfo')?.textContent||''})")
        if latest_cards["cards"] <= 0 or latest_cards["newCards"] != latest_cards["cards"] or latest_update["label"] not in latest_cards["result"]:
            raise CheckFailed(f"Latest update filter did not select only NEW entries: {latest_cards}")
        if cdp.eval("document.activeElement?.dataset?.updateFilter || ''") != latest_update["id"]:
            raise CheckFailed("Latest update filter lost keyboard focus after rerender")

        cdp.eval(f"[...document.querySelectorAll('[data-update-filter]')].find(btn=>btn.dataset.updateFilter==={latest_id}).click()")
        wait_for(cdp, "document.querySelectorAll('[data-update-filter][aria-pressed=\"true\"]').length === 0 && !new URL(location.href).searchParams.has('update')", "update filter exit")

        # Legacy ?new=1 links still resolve to the latest batch after deploy.
        navigate(cdp, base + "?codex=suozhang&new=1")
        wait_for(cdp, f"document.querySelector('[data-update-filter=\"{latest_update['id']}\"]')?.getAttribute('aria-pressed') === 'true'", "legacy NEW update URL", timeout=12)
        reload(cdp, ignore_cache=True)
        wait_for(cdp, f"document.querySelector('[data-update-filter=\"{latest_update['id']}\"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('#resultInfo')?.textContent.includes({json.dumps(latest_update['label'], ensure_ascii=False)})", "NEW update reload", timeout=12)

        # The same data switch is enabled independently for the R18 codex.
        cdp.eval("localStorage.setItem('fadian-nsfw-ok','1'); localStorage.removeItem('fadian-r18g-ok')")
        navigate(cdp, base + "?codex=suozhang_r18&new=1")
        if r18_latest_update:
            wait_for(cdp, f"document.body.classList.contains('nsfw-unlocked') && document.querySelector('[data-update-filter=\"{r18_latest_update['id']}\"]')?.getAttribute('aria-pressed') === 'true'", "R18 NEW update filter", timeout=12)
            r18_expected = f"NEW {r18_latest_update['label']} · {r18_latest_update['count']}"
        else:
            wait_for(cdp, "document.body.classList.contains('nsfw-unlocked') && document.querySelectorAll('.card').length >= 1", "R18 codex without a non-empty latest batch", timeout=12)
            if cdp.eval("document.querySelectorAll('[data-update-filter][aria-pressed=\"true\"]').length") != 0:
                raise CheckFailed("R18 ?new=1 pressed an update filter although its latest batch has no entries")
            r18_expected = ""
        r18_text = cdp.eval("document.querySelector('#updateFilterControls .is-latest')?.innerText.replace(/\\s+/g,' ').trim() || ''")
        if r18_text != r18_expected:
            raise CheckFailed(f"R18 NEW update button mismatch: expected={r18_expected!r}, actual={r18_text!r}")

        # Removing the index field is sufficient to withdraw the entry; an
        # unsupported codex never exposes the generic control.
        cdp.eval("localStorage.removeItem('fadian-nsfw-ok'); localStorage.removeItem('fadian-r18g-ok')")
        navigate(cdp, base + "?codex=composition_style&update=2026.8.14")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "codex without NEW update entry")
        if not cdp.eval("document.querySelector('#updateFilterControls')?.hidden === true"):
            raise CheckFailed("A codex without update filters exposed the update controls")
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "regular codex after NEW checks")
        check_no_errors(cdp)
        return {**active, "latest": latest_cards, "r18Text": r18_text, "unsupportedHidden": True, "screenshot": shot}

    def search_highlight():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 960, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length > 0", "search highlight source cards")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'hair';
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'hair' }));
  return true;
})()
""")
        wait_for(cdp, "document.querySelector('#searchFilterChips')?.textContent.includes('hair') && document.querySelector('#resultInfo')?.textContent.includes('条图片结果')", "search result")
        settle(cdp, 350)
        layout = """(() => {
  const bar = document.querySelector('.result-bar');
  const rail = document.querySelector('#chipRail');
  const banner = document.querySelector('#codexBanner');
  return {
    head: document.body.classList.contains('site-search-head'),
    bannerHidden: getComputedStyle(banner).display === 'none',
    barBeforeRail: Boolean(bar.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING),
    railFollowsStuckSentinel: rail.previousElementSibling?.getAttribute('aria-hidden') === 'true',
    railCounts: rail.querySelectorAll('.rc-n').length,
  };
})()"""
        data = cdp.eval("({result: document.querySelector('#resultInfo')?.textContent || '', marks: document.querySelectorAll('mark').length, cards: document.querySelectorAll('.card').length})")
        if data["marks"] <= 0:
            raise CheckFailed("Search did not render highlight marks")
        head = cdp.eval(layout)
        if not (head["head"] and head["bannerHidden"] and head["barBeforeRail"] and head["railFollowsStuckSentinel"]) or head["railCounts"]:
            raise CheckFailed(f"Site search head layout is wrong: {head}")
        tab_order = cdp.eval("[...document.querySelectorAll('.result-bar button:not([hidden])')].filter(node => node.offsetParent !== null && !node.closest('#chipRail')).map(node => node.id || node.className.split(' ')[0])")
        if tab_order[-1] != "searchClearAllBtn" or "blockingResultBtn" in tab_order:
            raise CheckFailed(f"Site search head keyboard order is wrong: {tab_order}")
        cdp.eval("document.querySelector('#searchClearAllBtn').click(); true")
        wait_for(cdp, "!document.body.classList.contains('site-search-head') && Boolean(document.querySelector('#codexBanner .banner-title')) && Boolean(document.querySelector('#chipRail .rc-n'))", "book banner after clearing search")
        book = cdp.eval(layout)
        if book["bannerHidden"] or book["barBeforeRail"] or not book["railFollowsStuckSentinel"]:
            raise CheckFailed(f"Book layout did not recover after search: {book}")
        check_no_errors(cdp)
        return {**data, "head": head, "tabOrder": tab_order}

    def site_search_incomplete_notice():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 960, "deviceScaleFactor": 1, "mobile": False})
        cdp.command("Network.enable")
        cdp.command("Network.setBlockedURLs", {"urls": ["*/data/qianteng.json*"]})
        type_query = """
(() => {
  const input = document.querySelector('#search');
  input.value = %s;
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
  return true;
})()
"""
        status = """({
  hidden: document.querySelector('#searchStatus').hidden,
  kind: document.querySelector('#searchStatus').dataset.kind || '',
  title: document.querySelector('#searchStatusTitle').textContent,
  text: document.querySelector('#searchStatusLive').textContent,
  actions: [...document.querySelectorAll('#searchStatusActions button')].map(node => ({label: node.textContent, primary: node.dataset.primary === 'true'})),
  cards: document.querySelectorAll('.card').length,
  historyLength: history.length,
})"""
        try:
            navigate(cdp, base + "?codex=suozhang")
            wait_for(cdp, "document.querySelectorAll('.card').length > 0", "incomplete notice source cards")
            cdp.eval(type_query % json.dumps("hair"))
            wait_for(cdp, "document.querySelector('#searchStatusLive')?.textContent.includes('结果不完整')", "partial results notice", timeout=20)
            partial = cdp.eval(status)
            if partial["kind"] != "info" or "1 本法典没有加载完" not in partial["text"] or partial["cards"] <= 0:
                raise CheckFailed(f"Partial results notice is wrong: {partial}")
            if [item["label"] for item in partial["actions"]] != ["重新加载"]:
                raise CheckFailed(f"Partial results notice should offer reload: {partial}")
            cdp.eval(type_query % json.dumps("zzzqqqxxnothing"))
            wait_for(cdp, "document.querySelector('#searchStatusLive')?.textContent.includes('已加载的法典里没有结果')", "partial zero notice", timeout=20)
            zero = cdp.eval(status)
            if zero["kind"] != "empty" or not zero["actions"] or zero["actions"][0] != {"label": "重新加载", "primary": True}:
                raise CheckFailed(f"Partial zero notice should lead with reload: {zero}")
            # 恢复网络后点重新加载：不增加历史，提示消失，回到普通零结果说法
            cdp.command("Network.setBlockedURLs", {"urls": []})
            cdp.eval("document.querySelector('#searchStatusActions button').click(); true")
            wait_for(cdp, "document.querySelector('#searchStatusTitle')?.innerText === '法典与共创里暂时没有「zzzqqqxxnothing」' && !document.querySelector('#searchStatus').hidden", "complete site-wide zero notice", timeout=20)
            recovered = cdp.eval(status)
            if (recovered["text"] or [item["label"] for item in recovered["actions"]] != ["清空整个搜索"]
                    or recovered["historyLength"] != zero["historyLength"]):
                raise CheckFailed(f"Reload should recover in place: {recovered}")
            cdp.eval(type_query % json.dumps("hair"))
            wait_for(cdp, "document.querySelector('#searchStatus').hidden && document.querySelectorAll('.card').length > 0", "complete results without notice", timeout=20)
        finally:
            cdp.command("Network.setBlockedURLs", {"urls": []})
        check_no_errors(cdp)
        return {"partial": partial["text"], "zero": zero["text"], "recovered": recovered["title"]}

    def blocking_access():
        """Use a second same-origin document and actual storage events, without changing the user's preferences."""
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('.card') && !!document.querySelector('#blockingMenuBtn').onclick", "app before blocking")
        result = cdp.eval(r"""
(async () => {
  const q = s => document.querySelector(s);
  const wait = async test => {
    for (let i = 0; i < 300; i++) {
      if (test()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out: ' + test);
  };
  const frame = document.createElement('iframe');
  frame.hidden = true;
  document.body.appendChild(frame);
  const storage = frame.contentWindow.localStorage;
  const access = 'fadian-nsfw-ok', key = 'fadian-content-blocking-v1';
  const old = [access, key].map(name => [name, storage.getItem(name)]);
  const check = (condition, name) => { if (!condition) throw new Error(name); };
  try {
    // 使用已加载的真实来源。未知书目不得凭清单里保存的旧标题放行。
    const current = q('.card')._entry;
    check(Boolean(current?.id && current.title), 'current blocking source');
    storage.setItem(access, '1');
    const entries = Array.from({length: 41}, (_, i) => ({
      key: 'qa:' + i, codexId:'qa', codexTitle:'测试法典', title:'测试标题' + i, rating: i === 0 ? 'r18' : 'safe',
    }));
    entries[0] = { ...entries[0], key: 'suozhang:' + current.id, codexId: 'suozhang' };
    const save = () => storage.setItem(key, JSON.stringify({version:1, enabled:true, words:['qa word'], entries}));
    save();
    await wait(() => document.body.classList.contains('nsfw-unlocked') && !q('#blockingResultBtn').hidden);
    check(!q('#contentBlocking li'), 'manager created rows before first use');
    q('#moreBtn').click();
    q('#blockingMenuBtn').click();
    await wait(() => q('#blockingEntriesTab')?.offsetWidth);
    check(!q('[data-restore-entry]'), 'unvisited entries page populated');
    q('#blockingEntriesTab').click();
    await wait(() => q('#blockingEntryList b')?.offsetWidth);
    const list = q('#blockingEntryList');
    const first = list.querySelector('li');
    await wait(() => first.querySelector('b').textContent === current.title);
    check(list.children.length === 40 && !list.textContent.includes('测试标题'), 'stale or unknown title in blocking page');
    q('#blockingMoreEntries').click();
    await wait(() => list.children.length === 41);
    const matches = text => first.querySelector('b').textContent === text
      && first.querySelector('button').getAttribute('aria-label') === '恢复 ' + text;
    storage.setItem(access, '0');
    await wait(() => !document.body.classList.contains('nsfw-unlocked'));
    check(first === list.querySelector('li') && matches('受限卡片'), 'stale blocking title or accessible name');
    q('#blockingWordsTab').click();
    storage.setItem(access, '1');
    await wait(() => document.body.classList.contains('nsfw-unlocked'));
    q('#blockingEntriesTab').click();
    await wait(() => matches(current.title));
    first.querySelector('button').focus();
    entries.shift();
    save();
    await wait(() => list.querySelectorAll('[data-restore-entry]').length === 40);
    check(document.activeElement === list.querySelector('[data-restore-entry]'), 'focus after external restore');
    // 持锁跨过一帧，确保焦点不会在异步保存前就被浏览器收走。
    const button = document.activeElement;
    await navigator.locks.request(key + ':lock', async () => {
      button.click();
      button.click();
      await new Promise(requestAnimationFrame);
      check(button.getAttribute('aria-disabled') === 'true' && document.activeElement === button, 'focus during save');
    });
    await wait(() => list.querySelectorAll('[data-restore-entry]').length === 39);
    check(document.activeElement === list.querySelector('[data-restore-entry]'), 'focus after button restore');
    q('#blockingWordsTab').click();
    const input = q('#blockingWordInput');
    input.value = 'qa_word';
    q('#blockingWordForm button').click();
    await wait(() => !q('#blockingWordError').hidden);
    check(input.value === 'qa_word', 'lost duplicate input');
    input.value = 'second_word，第三个测试词';
    q('#blockingWordForm button').click();
    await wait(() => !input.value && document.querySelectorAll('[data-remove-word]').length === 3);
    const word = q('[data-remove-word]');
    word.focus();
    word.click();
    await wait(() => document.querySelectorAll('[data-remove-word]').length === 2);
    check(document.activeElement === q('[data-remove-word]'), 'focus after removing word');
    q('#blockingEnabled').click();
    await wait(() => !q('#blockingPaused').hidden && !q('#blockingEnabled').disabled);
    q('#blockingEnabled').click();
    await wait(() => q('#blockingPaused').hidden && q('#blockingEnabled').checked);
    return {pageSize:40, more:true, revoke:true, grant:true, storage:true, focus:true, words:true, pause:true};
  } finally {
    for (const [name, value] of old) {
      if (value === null) storage.removeItem(name);
      else storage.setItem(name, value);
    }
    frame.remove();
  }
})()
""", timeout=20)
        check_no_errors(cdp)
        return result

    def browse_result_bar():
        clear_errors(cdp)
        storage_key = "fadian-content-blocking-v1"
        bar = """(() => {
  const button = document.querySelector('#blockingResultBtn');
  return {
    barHeight: Math.round(document.querySelector('.result-bar').getBoundingClientRect().height),
    crumbs: document.querySelectorAll('#resultInfo .crumb').length,
    blockingVisible: Boolean(button.offsetParent),
    blockingText: button.textContent,
  };
})()"""
        book_ready = "document.querySelectorAll('.card').length > 0 && Boolean(document.querySelector('#codexBanner .banner-title'))"
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang_nai5")
        try:
            cdp.eval(f"localStorage.removeItem({json.dumps(storage_key)}); true")
            navigate(cdp, base + "?codex=suozhang_nai5")
            wait_for(cdp, book_ready, "mobile book")
            settle(cdp, 350)
            # 手机根目录一行，受限提示和更新入口都还在，条数在分类轨上
            mobile = cdp.eval(bar)
            kept = cdp.eval("""({
  hint: document.querySelector('#resultInfo .access-hidden-hint')?.innerText || '',
  latest: document.querySelector('.update-filter-btn.is-latest')?.innerText.replace(/\\s+/g, ' ') || '',
  railCount: document.querySelector('#chipRail .rail-chip.active .rc-n')?.textContent || '',
})""")
            if mobile["barHeight"] > 36 or mobile["crumbs"] or mobile["blockingVisible"]:
                raise CheckFailed(f"Mobile root result bar should stay on one row: {mobile}")
            if "条受限" not in kept["hint"] or "NEW" not in kept["latest"] or not kept["railCount"]:
                raise CheckFailed(f"Mobile root result bar lost state: {kept}")
            # 进目录后面包屑回来，点「全部」退回根目录
            cdp.eval("document.querySelectorAll('#chipRail .rail-chip')[1].click(); true")
            wait_for(cdp, "document.querySelectorAll('#resultInfo button.crumb').length === 1", "path crumbs")
            cdp.eval("document.querySelector('#resultInfo button.crumb').click(); true")
            wait_for(cdp, "document.querySelectorAll('#resultInfo .crumb').length === 0", "root without crumbs")

            # 「更多」是常驻入口；关闭后焦点回到「更多」
            cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 960, "deviceScaleFactor": 1, "mobile": False})
            cdp.eval("document.querySelector('#moreBtn').click(); document.querySelector('#blockingMenuBtn').click(); true")
            wait_for(cdp, "document.querySelector('#contentBlocking').classList.contains('show') && document.querySelector('#moreMenu').hidden", "manager from more menu")
            cdp.eval("document.querySelector('#blockingClose').click(); true")
            wait_for(cdp, "!document.querySelector('#contentBlocking').classList.contains('show') && document.activeElement === document.querySelector('#moreBtn')", "manager closed to more button")

            # 第一次隐藏卡片时，结果栏就地出现入口；清单清空后再次收起
            cdp.eval("document.querySelector('#masonry .card .hide-card-btn').click(); true")
            wait_for(cdp, "Boolean(document.querySelector('#blockingResultBtn').offsetParent) && document.querySelector('#blockingResultBtn').textContent.includes('已屏蔽 1 项')", "blocking entry after hiding a card")
            cdp.eval("document.querySelector('#blockingResultBtn').click(); true")
            wait_for(cdp, "document.querySelector('#contentBlocking').classList.contains('show')", "manager from result bar")
            cdp.eval("document.querySelector('#blockingClose').click(); true")
            wait_for(cdp, "!document.querySelector('#contentBlocking').classList.contains('show')", "manager closed")
            cdp.eval(f"localStorage.setItem({json.dumps(storage_key)}, JSON.stringify({{version: 1, enabled: true, words: ['zzzqqqxxnothing'], entries: []}})); true")
            navigate(cdp, base + "?codex=suozhang_nai5")
            wait_for(cdp, book_ready, "book with a blocked word")
            settle(cdp, 350)
            unaffected = cdp.eval(bar)
            if not unaffected["blockingVisible"] or unaffected["blockingText"] != "屏蔽管理":
                raise CheckFailed(f"Saved blocking should keep the result bar entry: {unaffected}")
        finally:
            # 手机上选分类会写入侧栏偏好，留着会让后面的桌面用例把它改成展开，再盖住手机用例的卡片
            cdp.eval(f"localStorage.removeItem({json.dumps(storage_key)}); localStorage.removeItem('fadian-sidebar'); true")
        navigate(cdp, base + "?codex=suozhang_nai5")
        wait_for(cdp, book_ready, "book after clearing blocking")
        settle(cdp, 350)
        cleared = cdp.eval(bar)
        if cleared["blockingVisible"]:
            raise CheckFailed(f"Empty blocking list should hide the result bar entry: {cleared}")
        check_no_errors(cdp)
        return {"mobile": mobile, "kept": kept}

    def stage2_controls():
        clear_errors(cdp)
        storage_key = "fadian-content-blocking-v1"
        ready = "document.querySelectorAll('#masonry .card').length > 0 && Boolean(document.querySelector('#codexBanner .banner-title'))"
        float_state = """(() => {
  const box = id => { const el = document.getElementById(id); const s = getComputedStyle(el); if (s.visibility === 'hidden') return null; return Math.round(el.getBoundingClientRect().top); };
  return { relay: box('tagRelayBtn'), random: box('randomBtn'), backTop: box('backTop'), density: Boolean(document.getElementById('densityQuickBtn')) };
})()"""
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, ready, "mobile book")
        settle(cdp, 350)
        top = cdp.eval(float_state)
        cdp.eval("scrollTo(0, 1500); true")
        wait_for(cdp, "document.getElementById('backTop').classList.contains('show')", "back to top appears")
        settle(cdp, 350)
        scrolled = cdp.eval(float_state)
        # 去掉密度切换；回顶出现时中转站和随机不动，回顶在最上面
        if top["density"] or top["backTop"] is not None or scrolled["backTop"] is None:
            raise CheckFailed(f"Mobile float buttons are wrong: {top} {scrolled}")
        if top["relay"] != scrolled["relay"] or top["random"] != scrolled["random"] or scrolled["backTop"] >= scrolled["relay"]:
            raise CheckFailed(f"Mobile float buttons moved on scroll: {top} {scrolled}")

        # 桌面卡片底部：平时只有路径，操作不占位；移上去才出现，卡片不变高
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=nai5_community_pack")
        wait_for(cdp, ready, "pack book")
        settle(cdp, 500)
        foot = """(() => {
  const card = document.querySelector('#masonry .card');
  const actions = card.querySelector('.card-actions');
  return {
    cardH: Math.round(card.getBoundingClientRect().height),
    pathW: Math.round(card.querySelector('.card-path').getBoundingClientRect().width),
    opacity: getComputedStyle(actions).opacity,
    canClick: getComputedStyle(actions).pointerEvents !== 'none',
    miniVisible: [...card.querySelectorAll('.mini-copy:not([hidden])')].length,
  };
})()"""
        if not cdp.eval("matchMedia('(hover:hover)').matches"):
            raise CheckFailed("Desktop check needs a hover-capable pointer")
        rest = cdp.eval(foot)
        if rest["opacity"] != "0" or rest["canClick"] or rest["pathW"] < 200:
            raise CheckFailed(f"Card footer should show only the path at rest: {rest}")
        pointer = cdp.eval("(() => { const r = document.querySelector('#masonry .card').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height - 16 }; })()")
        cdp.command("Input.dispatchMouseEvent", {"type": "mouseMoved", **pointer})
        settle(cdp, 250)
        hover = cdp.eval(foot)
        cdp.command("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 2, "y": 2})
        if hover["opacity"] != "1" or not hover["canClick"] or hover["miniVisible"] < 2 or hover["cardH"] != rest["cardH"]:
            raise CheckFailed(f"Card footer hover is wrong: rest={rest} hover={hover}")
        cdp.eval("document.querySelector('#masonry .card .copy-negative').focus(); true")
        settle(cdp, 200)
        if cdp.eval(foot)["opacity"] != "1":
            raise CheckFailed("Card footer should show on keyboard focus")
        cdp.eval("document.activeElement.blur(); true")

        # 详情：实色和描边的复制按钮同高，角色负面的按钮不折行，全称留在读屏文字里
        pack = json.loads((data_dir / 'nai5_community_pack.json').read_text(encoding='utf8'))
        entry = next((item['id'] for item in pack['entries'] if item.get('rating', 'safe') == 'safe'
                      and not item.get('nsfw') and item.get('negative')
                      and any(p.get('negative', '').strip() for p in (item.get('characterPrompts') or []))), None)
        if not entry:
            raise CheckFailed("No pack entry with character negative")
        navigate(cdp, base + f"?codex=nai5_community_pack&entry={urllib.parse.quote(entry)}")
        wait_for(cdp, "!document.querySelector('#lightbox').hidden && !!document.querySelector('.character-prompt-negative')", "detail with character negative", timeout=20)
        settle(cdp, 500)
        detail = cdp.eval("""(() => {
  const h = sel => Math.round(document.querySelector(sel).getBoundingClientRect().height);
  const head = document.querySelector('.character-prompt-negative .section-head');
  const copy = head.querySelector('button:not(.prompt-selection-toggle)');
  return { positive: h('#copyPositive'), negative: h('#copyNegative'), char: h('.character-prompt > .section-head button:not(.prompt-selection-toggle)'), text: copy.textContent, aria: copy.getAttribute('aria-label'), label: head.querySelector('.section-label').textContent, headH: Math.round(head.getBoundingClientRect().height) };
})()""")
        if len({detail["positive"], detail["negative"], detail["char"]}) != 1:
            raise CheckFailed(f"Detail copy buttons differ in height: {detail}")
        if detail["text"] != "复制" or detail["aria"] != f"复制 {detail['label']}" or detail["headH"] > 40:
            raise CheckFailed(f"Character negative copy button is wrong: {detail}")

        # 已屏蔽是状态：不用实色
        try:
            cdp.eval(f"localStorage.setItem({json.dumps(storage_key)}, JSON.stringify({{version: 1, enabled: true, words: ['hair'], entries: []}})); true")
            navigate(cdp, base + "?codex=suozhang_nai5")
            wait_for(cdp, ready, "book with blocking")
            wait_for(cdp, "document.querySelector('#blockingResultBtn').textContent.includes('已屏蔽')", "blocking state")
            settle(cdp, 300)
            colors = cdp.eval("""(() => {
  const probe = document.createElement('i');
  probe.style.color = 'var(--accent)';
  document.body.append(probe);
  const accent = getComputedStyle(probe).color;
  probe.remove();
  return { accent, bg: getComputedStyle(document.querySelector('#blockingResultBtn')).backgroundColor };
})()""")
            if colors["bg"] == colors["accent"]:
                raise CheckFailed(f"Blocking state should not be solid: {colors}")
        finally:
            cdp.eval(f"localStorage.removeItem({json.dumps(storage_key)}); true")

        # 本书零结果只在有目录时才提目录；全站的独立标题由 site_search_incomplete_notice 检查。
        navigate(cdp, base + "?codex=suozhang&scope=codex")
        wait_for(cdp, "document.querySelector('#searchScopeBtn')?.dataset.scope === 'codex'", "single book search scope")
        wait_for(cdp, ready, "book before zero result")
        cdp.eval("""(() => {
  const input = document.querySelector('#search');
  input.value = 'zzzqqqxxnothing';
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
  return true;
})()""")
        wait_for(cdp, "document.querySelector('#searchStatusLive')?.textContent.includes('0 条图片结果')", "zero result notice", timeout=30)
        zero = cdp.eval("document.querySelector('#searchStatusLive').textContent")
        if "个相关目录" in zero:
            raise CheckFailed(f"Zero result should not mention empty directories: {zero}")
        check_no_errors(cdp)
        return {"top": top, "scrolled": scrolled, "rest": rest, "hover": hover, "detail": detail, "zero": zero}

    def stage3_first_time():
        clear_errors(cdp)
        ready = "document.querySelectorAll('#masonry .card').length > 0"
        hint_key = "fadian-relay-intake-hint-v1"
        toast_text = "(document.querySelector('#toast')?.textContent || '')"
        origin = urllib.parse.urlparse(base)
        cdp.command("Emulation.setFocusEmulationEnabled", {"enabled": True})
        cdp.command("Browser.grantPermissions", {"origin": origin.scheme + "://" + origin.netloc, "permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"]})
        reset = """(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith('fadian-favs') || key.startsWith('fadian-tag-relay') || key === %s) localStorage.removeItem(key);
  return true;
})()""" % js_string(hint_key)

        # 引导：手机第 4 步指向详情，第 2 步没有语法
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, ready, "mobile book")
        guide = """(async () => {
  document.querySelector('#moreBtn').click();
  document.querySelector('#onboardingBtn').click();
  const read = () => document.querySelector('#onboardingBody').textContent;
  const next = () => document.querySelector('#onboardingNext').click();
  const steps = [read()];
  for (let i = 0; i < 3; i += 1) { next(); steps.push(read()); }
  next();
  return steps;
})()"""
        steps = cdp.eval(guide)
        if "path:" in steps[1] or "「⋯」" not in steps[3] or "卡片上的反馈" in steps[3]:
            raise CheckFailed(f"Mobile onboarding text is wrong: {steps}")

        try:
            # 收藏为空：有下一步，没有用不上的控件。「登录同步云端」是账号槽位，账号功能开着才显示，
            # 说明句随之换成云同步版；没开时只剩「返回法典」「恢复收藏」和本机浏览器的原句
            cdp.eval(reset)
            navigate(cdp, base + "?codex=suozhang")
            wait_for(cdp, ready, "book before favorites")
            cdp.eval("document.querySelector('#onlyFav').click(); true")
            wait_for(cdp, "Boolean(document.querySelector('#empty .empty-actions'))", "empty favorites actions", timeout=10)
            # 「全部」没有夹子管理菜单。备份入口常驻，新增首条收藏后才显示排序、来源和批量整理。
            controls = """(() => {
  const vis = sel => { const el = document.querySelector(sel); return Boolean(el && el.getClientRects().length); };
  const buttons = [...document.querySelectorAll('#empty .empty-actions button')];
  return {
    buttons: buttons.filter(n => n.getClientRects().length).map(n => n.textContent),
    text: document.querySelector('#empty').textContent, actions: vis('#empty .empty-actions'),
    sort: vis('.favorites-sort button'), sources: vis('#favoritesSources'),
    batch: vis('.favorites-selection-toggle'), more: vis('.favorites-head-more'),
    backup: vis('.favorites-storage #favoritesViewBackupBtn'),
  };
})()"""
            shown = cdp.eval(controls)
            account_on = shown["buttons"][:1] == ["登录同步云端"]
            expected_buttons = (["登录同步云端"] if account_on else []) + ["返回法典", "恢复收藏"]
            expected_notes = ("未登录时收藏保存在当前浏览器", "跨设备同步") if account_on else ("本机浏览器",)
            if (shown["buttons"] != expected_buttons or not all(note in shown["text"] for note in expected_notes)
                    or not shown["backup"] or not shown["actions"]
                    or any(shown[k] for k in ("sort", "sources", "batch", "more"))):
                raise CheckFailed(f"Empty favorites state is wrong: {shown}")
            # 恢复收藏打开备份面板，关闭后焦点回到按钮。进入收藏页后还有一次异步重绘，等它过去
            settle(cdp, 800)
            cdp.eval("(() => { const b = [...document.querySelectorAll('#empty .empty-actions button')].find(n => n.textContent === '恢复收藏'); b.focus(); b.click(); return true; })()")
            wait_for(cdp, "document.querySelector('#favoritesBackupPanel')?.classList.contains('show')", "backup from empty favorites")
            cdp.eval("document.querySelector('#favoritesBackupClose').click(); true")
            wait_for(cdp, "!document.querySelector('#favoritesBackupPanel')?.classList.contains('show') && document.activeElement?.textContent === '恢复收藏'", "focus returns to restore button")
            # 返回法典回到原来那本书
            cdp.eval("[...document.querySelectorAll('#empty .empty-actions button')].find(n => n.textContent === '返回法典').click(); true")
            # 这一步刚好落在开场包期间（整本还没到），兼当「开场包期间进收藏再返回」的回归。
            wait_for(cdp, ready + " && !document.body.classList.contains('favorites-library-view') && history.state?.route?.codex === 'suozhang'", "back to the book", timeout=15)
            # 有收藏后控件回来
            cdp.eval("document.querySelector('#masonry .fav-btn').click(); true")
            settle(cdp, 300)
            cdp.eval("document.querySelector('#onlyFav').click(); true")
            wait_for(cdp, "document.querySelectorAll('#masonry .card').length > 0 && document.querySelector('#onlyFav').checked", "favorites with an item", timeout=10)
            settle(cdp, 400)
            filled = cdp.eval(controls)
            if (not all(filled[k] for k in ("sort", "sources", "batch", "backup"))
                    or filled["more"] or filled["actions"]):
                raise CheckFailed(f"Favorites controls did not return: {filled}")

            # 中转站：手机素材条为空时有说明
            cdp.eval(reset)
            navigate(cdp, base + "?codex=suozhang")
            wait_for(cdp, ready, "book before relay")
            settle(cdp, 400)
            bar = cdp.eval("document.querySelector('#relayMobileSourceCount').textContent")
            if bar != "复制过的词条会出现在这里":
                raise CheckFailed(f"Mobile relay source bar is wrong: {bar}")

            # 第一次收录说去向，第二次不说
            cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 1000, "deviceScaleFactor": 1, "mobile": False})
            navigate(cdp, base + "?codex=suozhang")
            wait_for(cdp, ready, "desktop book")
            settle(cdp, 400)
            cdp.eval("document.querySelectorAll('#masonry .card:not(.no-img)')[0].click(); true")
            wait_for(cdp, toast_text + ".includes('已复制')", "first copy toast")
            settle(cdp, 200)
            first = cdp.eval(toast_text)
            clipped = cdp.eval("(() => { const m = document.querySelector('#toast .toast-message'); return m.scrollWidth > m.clientWidth + 1; })()")
            if "，已存入中转站" not in first or clipped or cdp.eval(f"localStorage.getItem({js_string(hint_key)})") != "1":
                raise CheckFailed(f"First intake should explain where it went: {first} clipped={clipped}")
            cdp.eval("document.querySelectorAll('#masonry .card:not(.no-img)')[1].click(); true")
            wait_for(cdp, "document.querySelector('#tagRelayCount')?.textContent === '2'", "second intake")
            settle(cdp, 200)
            second = cdp.eval(toast_text)
            if "已存入中转站" in second:
                raise CheckFailed(f"Intake hint should show only once: {second}")

            # 已经用过中转站的人不提示，只记标记
            cdp.eval(f"localStorage.removeItem({js_string(hint_key)}); true")
            cdp.eval("document.querySelectorAll('#masonry .card:not(.no-img)')[2].click(); true")
            wait_for(cdp, "document.querySelector('#tagRelayCount')?.textContent === '3'", "third intake")
            settle(cdp, 200)
            returning = cdp.eval(toast_text)
            if "已存入中转站" in returning or cdp.eval(f"localStorage.getItem({js_string(hint_key)})") != "1":
                raise CheckFailed(f"Returning relay user should not see the hint: {returning}")

            # 中转站复制反馈不带条数
            cdp.eval("document.querySelector('#tagRelayBtn').click(); true")
            wait_for(cdp, "!document.querySelector('#tagRelayRail').classList.contains('closed')", "relay opens")
            settle(cdp, 500)
            cdp.eval("[...document.querySelectorAll('#tagRelayPaneWarehouse [role=button]')].filter(n => n.getClientRects().length)[0].click(); true")
            wait_for(cdp, "!document.querySelector('#relayCopyPositive').disabled", "plan has content")
            cdp.eval("document.querySelector('#relayCopyPositive').click(); true")
            # 11-21 动效改版起，从按钮复制由按钮原地打勾，不再飘芯片（芯片只在抛进中转站时出现）。
            wait_for(cdp, "document.querySelector('#relayCopyPositive')?.classList.contains('copy-done')", "relay copy button check", timeout=6)
            done = cdp.eval("""({face: document.querySelector('#relayCopyPositive .copy-done-face')?.textContent || '',
              chip: [...document.querySelectorAll('.copy-seed-chip')].filter(n => n.getClientRects().length && getComputedStyle(n).opacity !== '0').map(n => n.textContent)})""")
            if done["face"] != "已复制" or any("tags" in text for text in done["chip"]):
                raise CheckFailed(f"Relay copy feedback should be the in-place check without a tag count: {done}")
            cdp.eval("document.querySelector('#tagRelayRailClose').click(); true")
        finally:
            cdp.eval(reset)
            cdp.command("Emulation.setFocusEmulationEnabled", {"enabled": False})
        check_no_errors(cdp)
        return {"steps": steps, "empty": shown, "first": first, "second": second, "relayCopy": done}

    def author_search():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "app cards")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'author:戒红所';
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'author:戒红所' }));
  input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', code: 'Enter' }));
  return true;
})()
""")
        wait_for(cdp, "history.state?.route?.q === '' && history.state?.route?.searchFilters?.includes('author:戒红所') && document.querySelectorAll('.card').length > 0", "author filter chip result")
        settle(cdp, 350)
        data = cdp.eval("({result: document.querySelector('#resultInfo')?.textContent || '', filters: history.state?.route?.searchFilters || [], chips: document.querySelector('#searchFilterChips')?.textContent || '', cards: document.querySelectorAll('.card').length, marks: document.querySelectorAll('mark').length})")
        if data["cards"] <= 0:
            raise CheckFailed("Author search returned no cards")
        check_no_errors(cdp)
        return data

    def desktop_search_clear_all():
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "history.state?.route?.codex === 'suozhang' && !!document.querySelector('#masonry .card')", "desktop browse view")
        clear_errors(cdp)
        browse_id = cdp.eval("history.state.id")
        cdp.eval("if (history.state.route.scope !== 'site') document.querySelector('#searchScopeBtn').click()")

        def search(query: str):
            cdp.eval("document.querySelector('#search').select()")
            cdp.command("Input.insertText", {"text": query})
            wait_for(cdp, f"history.state?.route?.siteSearch && history.state.route.q === {js_string(query)} && !document.querySelector('#searchClearAllBtn').hidden", f"site search for {query}", timeout=20)

        def clear(label: str):
            cdp.eval("document.querySelector('#searchClearAllBtn').click()")
            wait_for(cdp, """(() => {
              const route = history.state?.route;
              const params = new URLSearchParams(location.search);
              return route?.codex === 'suozhang' && !route.siteSearch && route.q === ''
                && !route.searchFilters.length && !params.has('q') && !params.has('f')
                && document.querySelector('#search').value === '' && document.querySelector('#searchClearAllBtn').hidden;
            })()""", label, timeout=5)

        search("dress")
        clear("clear all after a simple desktop search")
        if cdp.eval("history.state.id") != browse_id:
            raise CheckFailed("Simple desktop search did not return to its browse record")

        search("dress")
        first_search_id = cdp.eval("history.state.id")
        cdp.eval("""document.querySelector('#chipRail .rail-chip:not(.locked):not([data-path=""])').click()""")
        wait_for(cdp, "history.state?.parentId === " + js_string(first_search_id)
                 + " && history.state.route.q === 'dress' && history.state.route.path.length === 1", "source chip records a narrowed search")
        source_id = cdp.eval("history.state.id")
        search("skirt")
        wait_for(cdp, "history.state.id === " + js_string(source_id) + " && history.state.route.path.length === 1", "edited search retains its source")
        clear("clear all after narrowing to a source and editing the query")
        if cdp.eval("history.state.id") != source_id:
            raise CheckFailed("Clear all should update the current record when its parent is a search")

        cdp.eval("history.back()")
        wait_for(cdp, "history.state?.id === " + js_string(first_search_id)
                 + " && history.state.route.siteSearch && document.querySelector('#search').value === 'dress'", "explicit Back restores the previous search")
        check_no_errors(cdp)
        return {"query": "skirt", "restoredByBack": "dress"}

    def copy_card_feedback():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "copyable cards")
        copied = cdp.eval("""
(() => {
  const card = [...document.querySelectorAll('.card')].find(node => !node.classList.contains('no-img')) || document.querySelector('.card');
  if (!card) return false;
  card.click();
  return true;
})()
""")
        if not copied:
            raise CheckFailed("No card was available to copy")
        feedback = assert_copy_feedback("copy feedback")
        data = {
            **feedback,
            "recent": cdp.eval("JSON.parse(localStorage.getItem('fadian-recent') || '[]').length"),
        }
        if data["recent"] <= 0:
            raise CheckFailed("Copy did not record a recent entry")
        check_no_errors(cdp)
        return data

    def card_double_click_lightbox():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('#masonry .card:not(.no-img)').length >= 1", "desktop image cards")
        cdp.eval("""
(() => {
  localStorage.removeItem('fadian-card-zoom');
  localStorage.removeItem('fadian-tag-relay-v4');
  localStorage.removeItem('fadian-card-dblclick-hint-v1');
  const toggle = document.querySelector('#cardZoomToggle');
  if (toggle && toggle.checked) toggle.click();
  const toast = document.querySelector('#toast');
  if (toast) toast.textContent = '';
  return true;
})()
""")
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('#masonry .card:not(.no-img)').length >= 1", "desktop image cards with hint")
        settle(cdp, 250)

        hint_info = cdp.eval("""
(() => {
  const hints = [...document.querySelectorAll('.card-dblclick-hint')];
  const bar = document.querySelector('.result-bar');
  const firstCard = document.querySelector('#masonry .card:not(.no-img)');
  const hint = hints[0] || null;
  const hr = hint?.getBoundingClientRect();
  const br = bar?.getBoundingClientRect();
  const cr = firstCard?.getBoundingClientRect();
  return {
    count: hints.length,
    inResultBar: Boolean(bar && hint && bar.contains(hint)),
    aboveCards: Boolean(hr && cr && hr.bottom <= cr.top + 8),
    withinBar: Boolean(hr && br && hr.left >= br.left - 1 && hr.right <= br.right + 1),
    text: hint?.querySelector('.card-dblclick-hint-text')?.textContent?.trim() || '',
    arrow: hint?.querySelector('.card-dblclick-hint-arrow')?.textContent?.trim() || '',
    textOverflow: Boolean(hint && hint.scrollWidth > hint.clientWidth + 1),
  };
})()
""")
        if (hint_info["count"] != 1 or not hint_info["inResultBar"] or not hint_info["aboveCards"]
                or not hint_info["withinBar"] or hint_info["arrow"] != "↓" or hint_info["textOverflow"]):
            raise CheckFailed(f"One-time card double-click hint rendered unexpectedly: {hint_info}")

        # 0a. 点放大镜进灯箱不算完成双击引导：关灯箱后引导仍在、localStorage 未写入
        cdp.eval("document.querySelector('#masonry .card:not(.no-img) .zoom-btn')?.click(); true")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "zoom btn opens lightbox", timeout=6)
        cdp.eval("document.querySelector('#lightboxClose').click(); true")
        wait_for(cdp, "document.querySelector('#lightbox')?.hidden === true", "lightbox closes after zoom btn", timeout=6)
        settle(cdp, 180)
        after_zoom_btn = cdp.eval("({stored: localStorage.getItem('fadian-card-dblclick-hint-v1'), count: document.querySelectorAll('.card-dblclick-hint').length})")
        if after_zoom_btn["stored"] is not None or after_zoom_btn["count"] != 1:
            raise CheckFailed(f"Zoom button click should not dismiss double-click hint: {after_zoom_btn}")

        # 0b. 点胶囊里的「知道了」永久关闭提示，不复制也不开灯箱
        cdp.eval("document.querySelector('.card-dblclick-hint-dismiss')?.click(); true")
        wait_for(cdp, "document.querySelectorAll('.card-dblclick-hint').length === 0", "dismiss button removes hint", timeout=4)
        settle(cdp, 280)
        after_dismiss = cdp.eval("""
({
  stored: localStorage.getItem('fadian-card-dblclick-hint-v1'),
  open: document.querySelector('#lightbox')?.classList.contains('is-open') === true,
  toast: document.querySelector('#toast')?.textContent || '',
})
""")
        if after_dismiss["stored"] != "1" or after_dismiss["open"] or "已复制" in after_dismiss["toast"]:
            raise CheckFailed(f"Hint dismiss button had unexpected side effects: {after_dismiss}")

        # 清除一次标记并重进，验证双击卡片也会永久关闭引导胶囊
        cdp.eval("localStorage.removeItem('fadian-card-dblclick-hint-v1'); true")
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card-dblclick-hint').length === 1", "hint returns after clearing storage", timeout=8)
        settle(cdp, 250)

        def mouse_click(x: float, y: float, click_count: int = 1):
            cdp.command("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
            cdp.command("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": click_count})
            cdp.command("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": click_count})

        def mouse_dblclick(x: float, y: float):
            mouse_click(x, y, 1)
            time.sleep(0.06)
            mouse_click(x, y, 2)

        target = cdp.eval("""
(() => {
  const card = document.querySelector('#masonry .card:not(.no-img)');
  if (!card) return null;
  card.scrollIntoView({ block: 'center', behavior: 'instant' });
  const titleEl = card.querySelector('.card-title');
  const favEl = card.querySelector('.fav-btn');
  const tr = titleEl.getBoundingClientRect();
  const fr = favEl.getBoundingClientRect();
  return {
    title: titleEl.textContent.trim(),
    tx: tr.left + Math.min(24, tr.width / 2),
    ty: tr.top + tr.height / 2,
    fx: fr.left + fr.width / 2,
    fy: fr.top + fr.height / 2,
    relayBefore: Number(document.querySelector('#tagRelayCount')?.textContent || '0'),
  };
})()
""")
        if not target:
            raise CheckFailed("No desktop image card found for double-click test")

        # 1. 双击卡片文字区：直接进灯箱，不触发误复制，也不选中文字，且永久关闭卡片引导
        mouse_dblclick(target["tx"], target["ty"])
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "double-click opens lightbox", timeout=6)
        settle(cdp, 340)
        after_dbl = cdp.eval("""
({
  open: document.querySelector('#lightbox')?.classList.contains('is-open') === true,
  lbTitle: document.querySelector('#lightboxTitle')?.textContent.trim() || '',
  toast: document.querySelector('#toast')?.textContent || '',
  relayCount: Number(document.querySelector('#tagRelayCount')?.textContent || '0'),
  selection: String(window.getSelection?.() || ''),
  hintRemaining: document.querySelectorAll('.card-dblclick-hint').length,
  hintStored: localStorage.getItem('fadian-card-dblclick-hint-v1'),
})
""")
        if not after_dbl["open"] or after_dbl["lbTitle"] != target["title"]:
            raise CheckFailed(f"Double-click did not open expected lightbox: {after_dbl} vs {target}")
        if "已复制" in after_dbl["toast"] or after_dbl["relayCount"] != target["relayBefore"]:
            raise CheckFailed(f"Double-click should not trigger copy or relay intake: {after_dbl}")
        if after_dbl["selection"]:
            raise CheckFailed(f"Double-click left stray text selection: {after_dbl['selection']!r}")
        if after_dbl["hintRemaining"] != 0 or after_dbl["hintStored"] != "1":
            raise CheckFailed(f"Double-click did not permanently dismiss card hint: {after_dbl}")

        # 2. 关闭灯箱，双击收藏按钮不得误开灯箱
        cdp.eval("document.querySelector('#lightboxClose').click(); true")
        wait_for(cdp, "document.querySelector('#lightbox')?.hidden === true", "lightbox closes", timeout=6)
        settle(cdp, 200)
        mouse_dblclick(target["fx"], target["fy"])
        settle(cdp, 300)
        fav_open = cdp.eval("document.querySelector('#lightbox')?.classList.contains('is-open') === true")
        if fav_open:
            raise CheckFailed("Double-clicking card fav button should not open lightbox")

        # 3. 真实鼠标单击卡片：延迟判定后正常复制，不开灯箱
        cdp.eval("const t = document.querySelector('#toast'); if (t) t.textContent = ''; true")
        mouse_click(target["tx"], target["ty"], 1)
        feedback = assert_copy_feedback("single click delayed copy")
        still_closed = cdp.eval("document.querySelector('#lightbox')?.classList.contains('is-open') !== true")
        if not still_closed:
            raise CheckFailed("Single click should copy without opening lightbox")
        check_no_errors(cdp)
        return {"title": target["title"], "hintVerified": True, "dblclickNoCopy": True, "singleClickCopied": feedback["success"]}

    def pack_character_prompts():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        multi_id = urllib.parse.quote(multi_character_entry["id"])
        navigate(cdp, base + f"?codex=community_ai_misc&entry={multi_id}")
        expected = multi_character_entry["characterPrompts"]
        wait_for(
            cdp,
            f"document.querySelector('#lightbox')?.classList.contains('is-open') && document.querySelectorAll('#lightboxCharacterPrompts .character-prompt').length === {len(expected)}",
            "multi-character prompt boxes",
            timeout=12,
        )
        settle(cdp, 350)
        data = cdp.eval("""
(() => {
  const items = [...document.querySelectorAll('#lightboxCharacterPrompts .character-prompt')];
  const info = document.querySelector('#lightboxInfo');
  return {
    hidden: document.querySelector('#characterPromptsBlock')?.hidden,
    labels: items.map(item => item.querySelector(':scope > .section-head .section-label')?.textContent || ''),
    // 中文对照默认打开：去掉中文小字后必须与原文逐字一致
    prompts: items.map(item => {
      const pre = item.querySelector(':scope > pre')?.cloneNode(true);
      pre?.querySelectorAll('.tag-zh-zh').forEach(node => node.remove());
      return pre?.textContent || '';
    }),
    horizontalOverflow: info ? info.scrollWidth > info.clientWidth + 1 : true,
  };
})()
""")
        expected_labels = [item["label"] for item in expected]
        expected_prompts = [item.get("prompt", "") for item in expected]
        if data["hidden"] or data["labels"] != expected_labels or data["prompts"] != expected_prompts:
            raise CheckFailed(f"Character prompt boxes do not match pack data: expected={expected_labels}, actual={data}")
        if data["horizontalOverflow"]:
            raise CheckFailed(f"Character prompt actions overflowed: {data}")
        cdp.eval("document.querySelector('#lightboxCharacterPrompts .character-prompt > .section-head button:not(.prompt-selection-toggle)')?.click()")
        copy_feedback = assert_copy_feedback("character prompt copy feedback", "已复制 char1")
        data["toast"] = copy_feedback["toast"]
        data["copyFeedback"] = copy_feedback
        shot = screenshot(cdp, out_dir, "pack-character-prompts")

        negative_id = urllib.parse.quote(negative_character_entry["id"])
        navigate(cdp, base + f"?codex=community_ai_misc&entry={negative_id}")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open') && !!document.querySelector('.character-prompt-negative')", "character negative prompt box", timeout=12)
        negative_labels = cdp.eval("[...document.querySelectorAll('.character-prompt-negative .section-label')].map(node => node.textContent)")
        expected_negative_labels = [
            f"{item['label']} 负面"
            for item in negative_character_entry["characterPrompts"]
            if item.get("negative")
        ]
        if negative_labels != expected_negative_labels:
            raise CheckFailed(f"Character negative labels do not match pack data: {negative_labels}")

        no_character_id = urllib.parse.quote(no_character_entry["id"])
        navigate(cdp, base + f"?codex=community_ai_misc&entry={no_character_id}")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "entry without character prompts", timeout=12)
        if not cdp.eval("document.querySelector('#characterPromptsBlock')?.hidden === true && document.querySelectorAll('#lightboxCharacterPrompts .character-prompt').length === 0"):
            raise CheckFailed("Character prompt block stayed visible on an entry without character prompts")
        check_no_errors(cdp)
        return {
            **data,
            "multiEntry": multi_character_entry["id"],
            "negativeEntry": negative_character_entry["id"],
            "emptyEntry": no_character_entry["id"],
            "negativeLabels": negative_labels,
            "screenshot": shot,
        }

    def deep_link_lightbox():
        clear_errors(cdp)
        navigate(cdp, base + f"?codex=suozhang&entry={entry_id}")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "deep-link lightbox", timeout=10)
        settle(cdp, 500)
        data = cdp.eval("({url: location.href, title: document.querySelector('#lightboxTitle')?.textContent || '', open: document.querySelector('#lightbox')?.classList.contains('is-open')})")
        if not data["title"]:
            raise CheckFailed("Lightbox title is empty")
        shot = screenshot(cdp, out_dir, "deep-link-lightbox")
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open')", "deep-link lightbox close")
        wait_for(cdp, "!new URL(location.href).searchParams.has('entry')", "deep-link URL normalization")
        data["closedUrl"] = cdp.eval("location.href")
        check_no_errors(cdp)
        return {**data, "screenshot": shot}

    def lightbox_scrolled_chrome():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 960, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length > 0", "scroll-lock source cards")
        cdp.eval("if (document.querySelector('#sidebar').classList.contains('closed')) document.querySelector('#menuBtn').click(); true")
        wait_for(cdp, "!document.querySelector('#sidebar').classList.contains('closed')", "desktop directory visible")
        geometry = """(() => {
          const rect = selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return {x:r.x,y:r.y,width:r.width,height:r.height};
          };
          return {y:scrollY,topbar:rect('.topbar'),sidebar:rect('#sidebar'),
            topbarHidden:document.body.classList.contains('tb-hidden'),
            rootLocked:document.documentElement.classList.contains('lightbox-open'),
            bodyLocked:document.body.classList.contains('lightbox-open')};
        })()"""
        results = []
        for hidden in [False, True]:
            cdp.eval("scrollTo(0, Math.min(1600, document.documentElement.scrollHeight - innerHeight - 100)); true")
            wait_for(cdp, "scrollY > 800", "scrolled desktop list")
            settle(cdp, 350)
            if not hidden:
                cdp.eval("scrollBy(0, -100); true")
                settle(cdp, 350)
            before = cdp.eval(geometry)
            if before["topbarHidden"] != hidden:
                raise CheckFailed(f"Scroll-lock fixture did not establish the expected topbar state: {before}")
            opener_index = cdp.eval("""(() => {
              const card = [...document.querySelectorAll('.card')].find(node => {
                const r = node.getBoundingClientRect();
                return r.top > 80 && r.top < innerHeight - 100 && node.querySelector('.zoom-btn');
              });
              if (!card) throw new Error('No visible source card for scroll-lock regression');
              const opener = card.querySelector('.zoom-btn');
              opener.focus({preventScroll:true});
              opener.click();
              return card.dataset.index;
            })()""")
            wait_for(cdp, "document.querySelector('#lightbox').classList.contains('is-open')", "scrolled lightbox opens")
            settle(cdp, 600)
            opened = cdp.eval(geometry)
            detail_url = cdp.eval("location.href")
            if not opened["rootLocked"] or not opened["bodyLocked"]:
                raise CheckFailed(f"Open lightbox did not lock both roots: {opened}")
            cdp.command("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": 4, "y": 900, "deltaX": 0, "deltaY": 600})
            settle(cdp, 180)
            wheel = cdp.eval(geometry)
            phases = [("open", opened), ("wheel", wheel)]
            if not hidden:
                cdp.eval("document.querySelector('#lightboxClose').click(); true")
                wait_for(cdp, "!document.querySelector('#lightbox').classList.contains('is-open')", "detail begins closing before forward")
                cdp.eval("history.forward(); true")
                wait_for(cdp, "document.querySelector('#lightbox').classList.contains('is-open')", "detail reopens during close")
                settle(cdp, 600)
                phases.append(("forward", cdp.eval(geometry)))
                if cdp.eval("location.href") != detail_url:
                    raise CheckFailed("Forward changed the detail/list route instead of restoring it")
            cdp.eval("document.querySelector('#lightboxClose').click(); true")
            wait_for(cdp, "document.querySelector('#lightbox').hidden", "scrolled lightbox closes")
            settle(cdp, 350)
            closed = cdp.eval(geometry)
            phases.append(("closed", closed))
            for phase, actual in phases:
                unchanged = abs(actual["y"] - before["y"]) <= 1 and actual["topbarHidden"] == before["topbarHidden"]
                unchanged = unchanged and all(
                    abs(actual[node][axis] - before[node][axis]) <= 1
                    for node in ["topbar", "sidebar"] for axis in ["x", "y", "width", "height"]
                )
                if not unchanged:
                    raise CheckFailed(f"Lightbox moved scrolled page chrome at {phase}: before={before!r}, actual={actual!r}")
            if closed["rootLocked"] or closed["bodyLocked"]:
                raise CheckFailed(f"Closed lightbox left a scroll lock: {closed}")
            if not cdp.eval("document.activeElement?.classList.contains('zoom-btn') && document.activeElement.closest('.card')?.dataset.index === " + js_string(opener_index)):
                raise CheckFailed("Closing a reopened detail did not return focus to its original card")
            results.append({"hiddenTopbar": hidden, "before": before, "opened": opened, "closed": closed})
        check_no_errors(cdp)
        return {"scenarios": results}

    def tag_zh_lightbox():
        """中文对照：默认打开、原文不改、开关同步、点 tag 出说明；缺必需夹具记 BLOCKED。"""
        core_path = data_dir / "tag_zh" / "core.json"
        if not core_path.exists():
            return {"status": "BLOCKED", "reason": "site/data/tag_zh/core.json 不存在（未运行 build_tag_zh.py）"}
        import build_tag_zh as btz

        core = json.loads(core_path.read_text(encoding="utf-8"))
        known = set(core.get("m", {})) | set(core.get("d", {})) | set(core.get("a", {}))
        book = json.loads((data_dir / "suozhang.json").read_text(encoding="utf-8"))
        target = next(
            item for item in book.get("entries", [])
            if (item.get("image") or item.get("images")) and item.get("tags")
            and sum(btz.tag_key(piece) in known for piece in btz.split_pieces(item["tags"])) >= 3
        )
        navigate(cdp, base)
        wait_for(cdp, "document.readyState === 'complete'", "tag zh home ready")
        cdp.eval("localStorage.removeItem('fadian-tag-zh')")
        clear_errors(cdp)
        navigate(cdp, base + f"?codex=suozhang&entry={target['id']}")
        wait_for(cdp, "document.querySelector('#lightboxTags')?.classList.contains('tag-zh-on')", "tag zh rendered", timeout=15)
        raw_text = """(() => {
  const pre = document.querySelector('#lightboxTags').cloneNode(true);
  pre.querySelectorAll('.tag-zh-zh').forEach(node => node.remove());
  return pre.textContent;
})()"""
        state_expr = """({
  pressed: document.querySelector('#tagZhToggle')?.getAttribute('aria-pressed'),
  setting: document.querySelector('#tagZhSettingToggle')?.checked,
  on: document.querySelector('#lightboxTags')?.classList.contains('tag-zh-on'),
  boxes: document.querySelectorAll('#lightboxTags .tag-zh-tok').length,
  selectable: (() => { const zh = document.querySelector('#lightboxTags .tag-zh-zh'); return zh ? getComputedStyle(zh).userSelect : ''; })(),
  stored: localStorage.getItem('fadian-tag-zh'),
  title: document.querySelector('#lightboxTitle')?.textContent || '',
  html: (document.querySelector('#lightboxTags')?.innerHTML || '').slice(0, 160),
})"""
        before = cdp.eval(state_expr)
        if before["pressed"] != "true" or not before["setting"] or before["boxes"] < 3:
            raise CheckFailed(f"中文对照没有默认打开：{before}")
        if before["selectable"] != "none":
            raise CheckFailed(f"中文小字仍可被选中复制：{before['selectable']}")
        if cdp.eval(raw_text) != target["tags"]:
            raise CheckFailed("对照排版去掉中文后与词条原文不一致")
        if not cdp.eval("!!document.querySelector('#lightboxTags')?.parentElement?.querySelector('.section-head > #tagZhToggle')"):
            raise CheckFailed("电脑上中文对照开关应归位在正向提示词标题栏内")
        shot = screenshot(cdp, out_dir, "tag-zh-lightbox")
        cdp.eval("document.querySelector('#lightboxTags .tag-zh-tok')?.click()")
        detail = wait_for(cdp, "document.querySelector('#lightboxInfo .tag-zh-detail')?.textContent || ''", "tag zh detail row")
        cdp.eval("document.querySelector('#tagZhToggle')?.click()")
        wait_for(cdp, "!document.querySelector('#lightboxTags')?.classList.contains('tag-zh-on')", "tag zh off")
        off = cdp.eval(state_expr)
        if off["pressed"] != "false" or off["setting"] or off["stored"] != "0" or cdp.eval("document.querySelector('#lightboxTags').textContent") != target["tags"]:
            raise CheckFailed(f"关闭中文对照后状态不对：{off}")
        if cdp.eval("!!document.querySelector('#lightboxInfo .tag-zh-detail')"):
            raise CheckFailed("关闭中文对照后说明行没有收起")
        cdp.eval("document.querySelector('#tagZhToggle')?.click()")
        wait_for(cdp, "document.querySelector('#lightboxTags')?.classList.contains('tag-zh-on')", "tag zh on again")
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open')", "tag zh lightbox close")
        check_no_errors(cdp)
        # 还原成默认（开）：留着「关」会让后面手机灯箱用例的长提示词变短、滚动夹具量错。
        cdp.eval("localStorage.removeItem('fadian-tag-zh')")
        return {"entry": target["id"], "boxes": before["boxes"], "detail": detail, "screenshot": shot}

    def lightbox_prompt_fold():
        """长提示词折起：限高带「展开全部」，展开 / 收起、选择 tag 时整框显示；短提示词不折。"""
        book_path = data_dir / "nai5_community_pack.json"
        if not book_path.exists():
            return {"status": "BLOCKED", "reason": "site/data/nai5_community_pack.json 不存在"}
        book = json.loads(book_path.read_text(encoding="utf-8"))
        usable = [
            item for item in book.get("entries", [])
            if (item.get("image") or item.get("images")) and item.get("rating") not in ("r18", "r18g")
        ]
        long_entry = next((item for item in usable if len(item.get("tags") or "") > 900), None)
        short_entry = next((item for item in usable if 0 < len(item.get("tags") or "") < 60), None)
        if not long_entry or not short_entry:
            return {"status": "BLOCKED", "reason": "社区图包里找不到公开的长 / 短提示词词条"}
        state_expr = """(() => {
  const pre = document.querySelector('#lightboxTags');
  const toggle = pre?.parentElement.querySelector('.prompt-fold-toggle');
  return {
    folded: pre?.classList.contains('prompt-folded'),
    height: Math.round(pre?.getBoundingClientRect().height || 0),
    limit: parseFloat(getComputedStyle(pre).getPropertyValue('--prompt-fold')) || 0,
    toggleShown: Boolean(toggle && !toggle.hidden),
    toggleText: toggle?.textContent || '',
    expanded: toggle?.getAttribute('aria-expanded') || '',
    title: document.querySelector('#lightboxTitle')?.textContent || '',
  };
})()"""
        click_toggle = "document.querySelector('#lightboxTags').parentElement.querySelector('.prompt-fold-toggle').click()"
        navigate(cdp, base)
        wait_for(cdp, "document.readyState === 'complete'", "prompt fold home ready")
        clear_errors(cdp)
        navigate(cdp, base + f"?codex=nai5_community_pack&entry={long_entry['id']}")
        wait_for(cdp, "document.querySelector('#lightboxTags')?.classList.contains('prompt-folded')", "long prompt folded", timeout=15)
        folded = cdp.eval(state_expr)
        if not folded["toggleShown"] or folded["toggleText"] != "展开全部" or folded["expanded"] != "false" \
                or folded["height"] > folded["limit"] + 1:
            raise CheckFailed(f"长提示词没有按限高折起：{folded}")
        shot = screenshot(cdp, out_dir, "prompt-fold")
        cdp.eval(click_toggle)
        opened = wait_for(cdp, f"(() => {{ const s = {state_expr}; return !s.folded && s.toggleText === '收起' ? s : null; }})()", "prompt expanded")
        if opened["expanded"] != "true" or opened["height"] <= folded["limit"] + 56:
            raise CheckFailed(f"展开后没有显示全文：{opened}")
        cdp.eval(click_toggle)
        wait_for(cdp, "document.querySelector('#lightboxTags')?.classList.contains('prompt-folded')", "prompt folded again")
        cdp.eval("document.querySelector('#lightboxTags').parentElement.querySelector('.prompt-selection-toggle').click()")
        selecting = wait_for(cdp, f"(() => {{ const s = {state_expr}; return !s.folded && !s.toggleShown ? s : null; }})()", "selection shows whole prompt")
        # 两栏窄列里操作栏排成一行，计数并进复制按钮
        bar = cdp.eval("""(() => {
  const pre = document.querySelector('#lightboxTags');
  const bar = pre.parentElement.querySelector('.prompt-selection-bar');
  [...pre.querySelectorAll('.prompt-selection-token')].slice(0, 2).forEach(token => token.click());
  const rows = new Set([...bar.querySelectorAll('button')].map(b => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2)));
  // 正向还在选时，负面开了又退出，底栏仍复制正向的所选（底栏在电脑上藏着，但文字照样同步）
  const negativeToggle = document.querySelector('#negativeBlock:not([hidden]) .prompt-selection-toggle');
  let dockAfterOther = null;
  if (negativeToggle) {
    negativeToggle.click();
    negativeToggle.click();
    dockAfterOther = document.querySelector('#copyPositiveDock').textContent;
  }
  return { rows: rows.size, copy: bar.querySelector('.prompt-selection-copy').textContent,
    columns: document.querySelector('#lightbox').classList.contains('lb-two-columns'), dockAfterOther };
})()""")
        if bar["copy"] != "复制 2 项" or (bar["columns"] and bar["rows"] != 1):
            raise CheckFailed(f"选择操作栏没有压成一行或计数不对：{bar}")
        if bar["dockAfterOther"] is not None and bar["dockAfterOther"] != "复制 2 项":
            raise CheckFailed(f"另一框退出选择后底栏没有交回正向的所选：{bar}")
        # 选 tag 沿用阅读排版：框高与展开后的阅读状态相近，不再变成一块块卡片
        if selecting["height"] > opened["height"] * 1.15:
            raise CheckFailed(f"选择状态比阅读状态高出太多：阅读 {opened['height']}px，选择 {selecting['height']}px")
        cdp.eval("document.querySelector('#lightboxTags').parentElement.querySelector('.prompt-selection-toggle').click()")
        wait_for(cdp, "document.querySelector('#lightboxTags')?.classList.contains('prompt-folded')", "prompt folded after selection")
        navigate(cdp, base + f"?codex=nai5_community_pack&entry={short_entry['id']}")
        wait_for(cdp, f"document.querySelector('#lightboxTitle')?.textContent === {js_string(short_entry['title'])}", "short prompt opened", timeout=15)
        short = cdp.eval(state_expr)
        if short["folded"] or short["toggleShown"]:
            raise CheckFailed(f"短提示词不应折起：{short}")
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open')", "prompt fold lightbox close")
        check_no_errors(cdp)
        return {"long": long_entry["id"], "short": short_entry["id"], "folded": folded, "opened": opened["height"],
                "selecting": selecting["height"], "selectionBar": bar, "screenshot": shot}

    def lightbox_shift_selection():
        """Shift 连选双端包含、正反向补选、清空与退出重置、分框隔离及重画后保留起点。"""
        book_path = data_dir / "nai5_community_pack.json"
        if not book_path.exists():
            return {"status": "BLOCKED", "reason": "社区图包夹具不存在"}
        entries = json.loads(book_path.read_text(encoding="utf-8")).get("entries", [])
        target = next((item for item in entries if (item.get("image") or item.get("images"))
                       and item.get("rating") not in ("r18", "r18g")
                       and len(item.get("tags") or "") > 900 and item.get("negative")), None)
        if not target:
            return {"status": "BLOCKED", "reason": "找不到公开的长提示词及负面夹具"}
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + f"?codex=nai5_community_pack&entry={target['id']}")
        wait_for(cdp, "document.querySelector('#lightbox.is-open #lightboxTags')?.textContent.trim()", "shift selection detail")
        clear_errors(cdp)
        result = cdp.eval("""(() => {
  const pre = document.querySelector('#lightboxTags');
  const toggle = box => box.parentElement.querySelector('.prompt-selection-toggle').click();
  const tokens = box => [...box.querySelectorAll('.prompt-selection-token')];
  const click = (box, index, shiftKey = false) => tokens(box)[index].dispatchEvent(
    new MouseEvent('click', { bubbles: true, shiftKey }));
  const selected = box => tokens(box).flatMap((token, i) => token.getAttribute('aria-pressed') === 'true' ? [i] : []);
  const checks = [];
  const expect = (name, box, wanted) => {
    const actual = selected(box);
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) throw new Error(name + ': ' + JSON.stringify(actual));
    checks.push({ name, selected: actual });
  };
  const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => start + i);
  toggle(pre);
  if (tokens(pre).length < 12) throw new Error('Expected at least twelve selectable fragments');
  click(pre, 10);
  click(pre, 2);
  click(pre, 6, true);
  expect('forward preserves other picks', pre, [...range(2, 6), 10]);
  click(pre, 0, true);
  expect('reverse keeps original anchor', pre, [...range(0, 6), 10]);
  click(pre, 4);
  click(pre, 8, true);
  expect('ordinary click moves anchor', pre, [...range(0, 8), 10]);
  const all = pre.parentElement.querySelector('.prompt-selection-bar button');
  all.click();
  all.click();
  click(pre, 1, true);
  expect('clear resets anchor', pre, [1]);
  click(pre, 3, true);
  expect('shift without anchor becomes start', pre, range(1, 3));
  const zh = document.querySelector('#tagZhToggle');
  if (!zh.hidden) zh.click();
  click(pre, 5, true);
  expect('annotation redraw keeps anchor', pre, range(1, 5));
  toggle(pre);
  toggle(pre);
  click(pre, 6, true);
  expect('exit resets anchor', pre, [6]);
  const negative = document.querySelector('#lightboxNegative');
  toggle(negative);
  if (tokens(negative).length < 7) throw new Error('Expected seven negative fragments');
  click(negative, 3, true);
  click(negative, 6, true);
  expect('negative has its own anchor', negative, range(3, 6));
  click(pre, 9, true);
  expect('positive anchor survives other box', pre, range(6, 9));
  tokens(pre)[11].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
  expect('shift space', pre, range(6, 11));
  tokens(pre)[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  expect('shift enter', pre, range(4, 11));
  click(pre, 5);
  expect('ordinary deselection still works', pre, [4, ...range(6, 11)]);
  return { checks, copyLabel: pre.parentElement.querySelector('.prompt-selection-copy').textContent };
})()""")
        if result["copyLabel"] != "复制 7 项":
            raise CheckFailed(f"连选后的复制计数不对：{result}")
        shot = screenshot(cdp, out_dir, "lightbox-shift-selection")
        cdp.eval("document.querySelector('#lightboxClose').click()")
        wait_for(cdp, "document.querySelector('#lightbox').hidden", "shift selection closes")
        check_no_errors(cdp)
        return {**result, "screenshot": shot}

    def theme_axes():
        """换肤/字体/深浅色三条轴：六套皮肤都能挂上、素墨深色档的前景色压得住、
        字体换档不碰 prompt 等宽、纯黑档压到真黑、auto 跟随系统且旧键继续同步。"""

        def contrast(fg, bg):
            def lin(c):
                c = c / 255
                return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

            def lum(rgb_):
                r, g, b = (lin(v) for v in rgb_)
                return 0.2126 * r + 0.7152 * g + 0.0722 * b

            hi, lo = sorted((lum(fg), lum(bg)), reverse=True)
            return (hi + 0.05) / (lo + 0.05)

        def rgb(text):
            # Chrome 对 color-mix() 结果回的是 color(srgb 0.049 0.043 0.087)，不是 rgb(0,0,0)；
            # 直接按整数扫会把小数拆成 0 / 490588 两段，必须分格式解析。
            nums = [float(n) for n in re.findall(r"-?\d*\.\d+|-?\d+", text)]
            if text.strip().startswith("color("):
                return tuple(max(0, min(255, round(v * 255))) for v in nums[:3])
            return tuple(int(v) for v in nums[:3])

        def emulate_scheme(value):
            features = [] if value is None else [{"name": "prefers-color-scheme", "value": value}]
            cdp.command("Emulation.setEmulatedMedia", {"features": features})

        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        emulate_scheme("light")
        navigate(cdp, base)
        wait_for(cdp, "document.readyState === 'complete'", "theme axes ready")
        wait_for(cdp, "!!document.querySelector('#darkModeControl [aria-pressed=\"true\"]')", "theme axes bound", timeout=15)
        clear_errors(cdp)

        state_expr = """({
  body: document.body.className,
  accent: getComputedStyle(document.body).getPropertyValue('--accent').trim(),
  prompt: getComputedStyle(document.body).getPropertyValue('--font-prompt').trim().split(',')[0],
  uiFont: getComputedStyle(document.body).fontFamily.split(',')[0],
  brandFont: getComputedStyle(document.querySelector('.brand')).fontFamily.split(',')[0],
  darkMode: document.querySelector('#darkModeControl [aria-pressed="true"]')?.dataset.darkMode,
  font: document.querySelector('#fontControl [aria-pressed="true"]')?.dataset.font,
  skin: document.querySelector('#themeControl [aria-pressed="true"]')?.dataset.theme,
  legacy: localStorage.getItem('fadian-dark'),
})"""

        def click(sel):
            cdp.eval("document.querySelector(%s).click()" % json.dumps(sel))

        # 首次进入与旧紫调（空字符串）都进入梦境，移除的主题不能再出现在设置里。
        for stored in [None, ""]:
            cdp.eval("localStorage.removeItem('fadian-theme')" if stored is None else
                     "localStorage.setItem('fadian-theme', '')")
            navigate(cdp, base)
            wait_for(cdp, "!!document.querySelector('#themeBtn svg')", "default theme bound", timeout=15)
            initial = cdp.eval(state_expr)
            if initial["skin"] != "dream" or "theme-dream" not in initial["body"].split():
                raise CheckFailed("首次进入或旧紫调没有切到梦境：%s" % initial)
            options = cdp.eval("[...document.querySelectorAll('#themeControl [data-theme]')].map(b => b.dataset.theme)")
            if options != ["dream", "teal", "sakura", "amber", "indigo", "ink"]:
                raise CheckFailed("主题选项没有用梦境替换紫调：%s" % options)

        # 1) 每套皮肤都要真的换掉 accent，不许两套撞色
        accents = {}
        for skin in ["dream", "teal", "sakura", "amber", "indigo", "ink"]:
            click('#themeControl [data-theme="%s"]' % skin)
            settle(cdp, 120)
            now = cdp.eval(state_expr)
            if now["skin"] != skin:
                raise CheckFailed("皮肤 %r 没有被选中：%s" % (skin, now))
            accents[skin] = now["accent"]
        if len(set(accents.values())) != len(accents):
            raise CheckFailed("有皮肤共用同一个 accent：%s" % accents)

        # 1b) 页面光晕：每套皮肤都只在浅色档铺、铺在内容后面、颜色各不相同；手机选择栏静止透明，吸顶后恢复蒙层
        wash_expr = """(() => {
  const s = getComputedStyle(document.body, '::before');
  return { content: s.content, image: s.backgroundImage, position: s.position, zIndex: s.zIndex };
})()"""
        rail_bg_expr = "getComputedStyle(document.querySelector('#chipRail')).backgroundColor"
        skins = ["dream", "teal", "sakura", "amber", "indigo", "ink"]
        click('#darkModeControl [data-dark-mode="light"]')
        washes = {}
        for skin in skins:
            click('#themeControl [data-theme="%s"]' % skin)
            settle(cdp, 120)
            wash = cdp.eval(wash_expr)
            if "radial-gradient" not in wash["image"] or wash["position"] != "fixed" or wash["zIndex"] != "-1":
                raise CheckFailed("%s 浅色档没有铺光晕：%s" % (skin, wash))
            washes[skin] = wash["image"]
        if len(set(washes.values())) != len(washes):
            raise CheckFailed("有皮肤的光晕配色相同：%s" % washes)
        click('#darkModeControl [data-dark-mode="dark"]')
        for skin in skins:
            click('#themeControl [data-theme="%s"]' % skin)
            settle(cdp, 80)
            if cdp.eval(wash_expr)["content"] != "none":
                raise CheckFailed("%s 深色档不该有光晕：%s" % (skin, cdp.eval(wash_expr)))
        click('#darkModeControl [data-dark-mode="light"]')
        click('#themeControl [data-theme="dream"]')
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        wait_for(cdp, "document.querySelector('#chipRail .rail-chip') && document.querySelectorAll('.card').length >= 4", "theme axes rail", timeout=15)
        cdp.eval("scrollTo(0, 0)")
        settle(cdp, 400)
        rail_rest = cdp.eval(rail_bg_expr)
        if rail_rest != "rgba(0, 0, 0, 0)":
            raise CheckFailed("梦境手机选择栏静止时应透明：%s" % rail_rest)
        cdp.eval("scrollTo(0, 700)")
        settle(cdp, 500)
        rail_stuck = cdp.eval(rail_bg_expr)
        if rail_stuck == "rgba(0, 0, 0, 0)":
            raise CheckFailed("梦境手机选择栏吸顶后没有恢复蒙层")
        cdp.eval("scrollTo(0, 0)")
        settle(cdp, 200)
        click('#themeControl [data-theme="teal"]')
        settle(cdp, 400)
        rail_teal = cdp.eval(rail_bg_expr)
        if rail_teal != "rgba(0, 0, 0, 0)":
            raise CheckFailed("青翠手机选择栏静止时也应透明：%s" % rail_teal)
        click('#darkModeControl [data-dark-mode="dark"]')
        settle(cdp, 300)
        rail_dark = cdp.eval(rail_bg_expr)
        if rail_dark == "rgba(0, 0, 0, 0)":
            raise CheckFailed("深色档没有光晕，手机选择栏应保留蒙层：%s" % rail_dark)
        click('#darkModeControl [data-dark-mode="light"]')
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        settle(cdp, 200)

        # 2) 素墨深色档：accent 是亮灰，前景必须靠 --on-accent 压深，否则按钮上的字会糊掉
        click('#themeControl [data-theme="ink"]')
        click('#darkModeControl [data-dark-mode="dark"]')
        settle(cdp, 150)
        pair = cdp.eval("""(() => {
  const el = document.querySelector('#darkModeControl [aria-pressed="true"]');
  const s = getComputedStyle(el);
  return { color: s.color, background: s.backgroundColor };
})()""")
        ratio = contrast(rgb(pair["color"]), rgb(pair["background"]))
        if ratio < 4.5:
            raise CheckFailed("素墨深色档 accent 底上的前景对比度只有 %.2f:1（需 ≥4.5）：%s" % (ratio, pair))

        # 3) 深色就是纯黑：底色必须是真黑，面色靠 color-mix 掺 accent，所以既不是纯黑也不该等于底色
        page_bg = rgb(cdp.eval("getComputedStyle(document.body).backgroundColor"))
        if page_bg != (0, 0, 0):
            raise CheckFailed("深色档的底色不是纯黑：%s" % (page_bg,))
        panel = rgb(cdp.eval("getComputedStyle(document.body).getPropertyValue('--panel')"
                             " && (() => { const d = document.createElement('div');"
                             " d.style.background = 'var(--panel)'; document.body.appendChild(d);"
                             " const v = getComputedStyle(d).backgroundColor; d.remove(); return v; })()"))
        if panel == (0, 0, 0) or max(panel) > 60:
            raise CheckFailed("深色档的面色没有落在「近黑但可分辨」区间：%s" % (panel,))

        # 4) 字体三档换 UI/展示字族，prompt 永远等宽
        fonts = {}
        for fid in ["", "classic", "terminal"]:
            click('#fontControl [data-font="%s"]' % fid)
            settle(cdp, 120)
            now = cdp.eval(state_expr)
            if now["font"] != fid:
                raise CheckFailed("字体档 %r 没有被选中：%s" % (fid, now))
            if "IBM Plex Mono" not in now["prompt"]:
                raise CheckFailed("字体档 %r 动到了 prompt 等宽体：%s" % (fid, now["prompt"]))
            fonts[fid or "base"] = (now["uiFont"], now["brandFont"])
        if len(set(fonts.values())) != len(fonts):
            raise CheckFailed("字体档之间没有实际区别：%s" % fonts)

        # 5) 深浅色三档：显式档锁死、auto 跟随系统，legacy 键始终同步给 404/strings/review
        click('#themeControl [data-theme="dream"]')
        click('#fontControl [data-font=""]')
        click('#darkModeControl [data-dark-mode="light"]')
        settle(cdp, 120)
        light = cdp.eval(state_expr)
        if "dark" in light["body"].split() or light["legacy"] != "0":
            raise CheckFailed("显式浅色档不对：%s" % light)
        emulate_scheme("dark")
        settle(cdp, 300)
        if "dark" in cdp.eval("document.body.className").split():
            raise CheckFailed("显式浅色档不该被系统深色掰走")

        click('#darkModeControl [data-dark-mode="auto"]')
        settle(cdp, 200)
        auto_dark = cdp.eval(state_expr)
        if "dark" not in auto_dark["body"].split() or auto_dark["legacy"] != "1":
            raise CheckFailed("auto 档没跟上系统深色：%s" % auto_dark)
        emulate_scheme("light")
        settle(cdp, 400)
        auto_light = cdp.eval(state_expr)
        if "dark" in auto_light["body"].split() or auto_light["legacy"] != "0":
            raise CheckFailed("auto 档没跟上系统切回浅色（matchMedia change 没接住）：%s" % auto_light)

        # 6) 旧用户迁移：只有 fadian-dark 时必须落到对应的显式档，不能突然改成跟随系统
        cdp.eval("localStorage.removeItem('fadian-dark-mode');localStorage.setItem('fadian-dark','1')")
        navigate(cdp, base)
        wait_for(cdp, "!!document.querySelector('#darkModeControl [aria-pressed=\"true\"]')", "legacy migration bound", timeout=15)
        migrated = cdp.eval(state_expr)
        if migrated["darkMode"] != "dark" or "dark" not in migrated["body"].split():
            raise CheckFailed("旧 fadian-dark=1 没有迁成显式深色档：%s" % migrated)

        shot = screenshot(cdp, out_dir, "theme-axes")
        check_no_errors(cdp)
        # 收尾还原：这条用例是全套里唯一动 Emulation 媒体特性和主题键的，留脏会污染后面的用例
        emulate_scheme(None)
        cdp.eval("['fadian-dark-mode','fadian-dark','fadian-font','fadian-theme']"
                 ".forEach(k => localStorage.removeItem(k))")
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        return {"accents": accents, "fonts": {k: list(v) for k, v in fonts.items()},
                "inkContrast": round(ratio, 2), "screenshot": shot}

    def page_glow():
        """梦境动态背景：只在梦境浅色、开关开着、允许动效时跑；词条详情打开时暂停；
        开局那一帧与静态光晕同色；指尖光只认鼠标，触屏不亮；设置开关先存偏好再停。"""
        def emulate(features):
            cdp.command("Emulation.setEmulatedMedia", {"features": features})

        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        emulate([{"name": "prefers-color-scheme", "value": "light"}])
        navigate(cdp, base)
        wait_for(cdp, "!!document.querySelector('#darkModeControl [aria-pressed=\"true\"]')", "page glow bound", timeout=15)
        clear_errors(cdp)

        def click(sel):
            cdp.eval("document.querySelector(%s).click()" % json.dumps(sel))

        def state():
            return cdp.eval("document.querySelector('.page-glow')?.dataset.state || 'none'")

        def wait_state(value, label):
            wait_for(cdp, "document.querySelector('.page-glow')?.dataset.state === %s" % json.dumps(value), label, timeout=5)

        # 全套用例默认 motion=off，这里只在本页放开（与「手机连续阅读」同法），再让模块重新判断一次
        click('#darkModeControl [data-dark-mode="light"]')
        click('#themeControl [data-theme="dream"]')
        if state() not in ("none", "off"):
            raise CheckFailed("motion=off 时动态背景不该在跑：%s" % state())
        cdp.eval("""(async () => {
  document.documentElement.classList.remove('motion-off');
  document.querySelector('#pageGlowToggle').dispatchEvent(new Event('change'));
  return true;
})()""")
        wait_state("running", "page glow running")
        wait_for(cdp, "getComputedStyle(document.querySelector('.page-glow')).opacity === '1'", "page glow visible", timeout=5)
        layer = cdp.eval("""(() => {
  const el = document.querySelector('.page-glow');
  const s = getComputedStyle(el);
  return { parent: el.parentElement.tagName, position: s.position, zIndex: s.zIndex, pointer: s.pointerEvents, canvasW: el.querySelector('canvas').width };
})()""")
        if layer["parent"] != "BODY" or layer["position"] != "fixed" or layer["zIndex"] != "-1" or layer["pointer"] != "none":
            raise CheckFailed("动态背景层没有垫在最底层：%s" % layer)
        if not 200 <= layer["canvasW"] <= 230:
            raise CheckFailed("画布应为视口的 1/6（1280 宽约 214）：%s" % layer)

        pixel_expr = """(([x, y]) => {
  const c = document.querySelector('.page-glow canvas');
  const k = c.width / innerWidth;
  return [...c.getContext('2d').getImageData(Math.floor(x * k), Math.floor(y * k), 1, 1).data].slice(0, 3);
})(%s)"""
        def pixel(x, y):
            return cdp.eval(pixel_expr % json.dumps([x, y]))

        corner = pixel(2, 2)
        if max(abs(a - b) for a, b in zip(corner, (219, 221, 255))) > 14:
            raise CheckFailed("左上角应接近 --glow-1 #dbddff：%s" % corner)

        # 指尖：触屏移动不亮，鼠标移动亮起（合成事件只为区分 pointerType，鼠标路径另用真实输入）
        point = (640, 620)
        before = pixel(*point)
        cdp.eval("dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', clientX: %d, clientY: %d }))" % point)
        settle(cdp, 400)
        touched = pixel(*point)
        if max(abs(a - b) for a, b in zip(before, touched)) > 6:
            raise CheckFailed("触屏不该点亮指尖光：%s → %s" % (before, touched))
        cdp.command("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": point[0], "y": point[1]})
        settle(cdp, 500)
        lit = pixel(*point)
        if before[1] - lit[1] < 25:
            raise CheckFailed("鼠标处没有亮起指尖光：%s → %s" % (before, lit))

        # 词条详情打开时暂停，关掉接着跑
        cdp.eval("document.documentElement.classList.add('lightbox-open')")
        wait_state("paused", "page glow paused")
        cdp.eval("document.documentElement.classList.remove('lightbox-open')")
        wait_state("running", "page glow resumes")

        # 每套皮肤浅色档都跑，换皮肤立刻换成那套的光晕色；深色档不跑，换回浅色立刻恢复（不等淡入）
        for skin in ["teal", "sakura", "amber", "indigo", "ink", "dream"]:
            click('#themeControl [data-theme="%s"]' % skin)
            wait_state("running", "page glow on %s" % skin)
            want = cdp.eval("getComputedStyle(document.body).getPropertyValue('--glow-1').trim()")
            want_rgb = tuple(int(want[i:i + 2], 16) for i in (1, 3, 5))
            got = pixel(2, 2)
            if max(abs(a - b) for a, b in zip(got, want_rgb)) > 14:
                raise CheckFailed("%s 左上角应接近 --glow-1 %s：%s" % (skin, want, got))
        click('#darkModeControl [data-dark-mode="dark"]')
        if state() != "off":
            raise CheckFailed("深色档不该有动态背景：%s" % state())
        click('#themeControl [data-theme="teal"]')
        if state() != "off":
            raise CheckFailed("青翠深色档不该有动态背景：%s" % state())
        click('#themeControl [data-theme="dream"]')
        click('#darkModeControl [data-dark-mode="light"]')
        wait_state("running", "page glow back on light")

        # 设置开关：关掉先写偏好再停，打开恢复
        click('#pageGlowToggle')
        wait_state("off", "page glow toggled off")
        if cdp.eval("localStorage.getItem('fadian-page-glow')") != "0" or cdp.eval("document.querySelector('#pageGlowToggle').checked"):
            raise CheckFailed("关掉背景动效后偏好或勾选不对")
        click('#pageGlowToggle')
        wait_state("running", "page glow toggled on")
        if cdp.eval("localStorage.getItem('fadian-page-glow')") != "1":
            raise CheckFailed("打开背景动效后偏好没写回 1")

        # 系统「减少动态效果」：立刻停，取消后恢复
        emulate([{"name": "prefers-color-scheme", "value": "light"}, {"name": "prefers-reduced-motion", "value": "reduce"}])
        wait_state("off", "page glow reduced motion")
        emulate([{"name": "prefers-color-scheme", "value": "light"}])
        wait_state("running", "page glow motion restored")

        shot = screenshot(cdp, out_dir, "page-glow")
        check_no_errors(cdp)
        # 收尾还原：恢复全套的 motion-off、清掉本用例写过的键和媒体特性
        cdp.eval("""(async () => {
  document.documentElement.classList.add('motion-off');
  document.querySelector('#pageGlowToggle').dispatchEvent(new Event('change'));
  ['fadian-page-glow', 'fadian-theme', 'fadian-dark-mode', 'fadian-dark'].forEach(k => localStorage.removeItem(k));
  return true;
})()""")
        emulate([])
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
        return {"corner": corner, "spot": {"before": before, "lit": lit}, "screenshot": shot}

    def card_depth():
        """卡片悬停立体：鼠标悬停时朝鼠标倾斜、图片反向平移；移开后 transform 与悬停前逐字相同；悬停中重排测高不受倾斜影响；
        大图飞入量图片前卡片已摆正；打开词条详情放手；系统减少动效时不动；手机按住只缩放不倾斜、手指一挪就取消。"""
        def emulate(features):
            cdp.command("Emulation.setEmulatedMedia", {"features": features})

        def mouse(kind, x, y, button="none", clicks=0):
            cdp.command("Input.dispatchMouseEvent", {"type": kind, "x": x, "y": y, "button": button, "clickCount": clicks})

        def glide(x0, y0, x1, y1, steps=8):
            for i in range(1, steps + 1):
                mouse("mouseMoved", x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps)
                time.sleep(0.016)

        pick_js = """(() => {
  document.querySelectorAll('[data-qa-depth]').forEach(c => delete c.dataset.qaDepth);
  const cards = [...document.querySelectorAll('#masonry > .card')]
    .filter(c => !c.classList.contains('no-img') && c.querySelector('.card-img.is-loaded'))
    .filter(c => { const r = c.getBoundingClientRect(); return r.height < innerHeight - 200 && r.left > 0 && r.right < innerWidth; });
  const c = cards[0];
  if (!c) return null;
  scrollTo({ top: scrollY + c.getBoundingClientRect().top - 140, behavior: 'instant' });
  c.dataset.qaDepth = '1';
  return true;
})()"""
        vars_js = """(() => {
  const c = document.querySelector('[data-qa-depth]');
  const g = n => c.style.getPropertyValue(n);
  const r = c.getBoundingClientRect();
  return { live: c.classList.contains('depth-live'), rx: parseFloat(g('--depth-rx')) || 0, ry: parseFloat(g('--depth-ry')) || 0,
    s: parseFloat(g('--depth-s')) || 1, ix: parseFloat(g('--depth-ix')) || 0, iy: parseFloat(g('--depth-iy')) || 0,
    transform: getComputedStyle(c).transform, inline: c.style.transform, height: c.style.height,
    imgTransform: getComputedStyle(c.querySelector('.card-img')).transform,
    box: { x: r.left, y: r.top, w: r.width, h: r.height } };
})()"""

        def pick(label):
            wait_for(cdp, "[...document.querySelectorAll('#masonry > .card .card-img.is-loaded')].length >= 3", label + " loaded cards", timeout=20)
            if not cdp.eval(pick_js):
                raise CheckFailed("找不到可悬停的有图卡片：%s" % label)
            settle(cdp, 500)
            return cdp.eval(vars_js)

        def open_page():
            # 新档案会先弹新手引导，盖住卡片收不到鼠标；标成看过再进
            navigate(cdp, base)
            cdp.eval("localStorage.setItem('fadian-onboarding-v1-done','1'); localStorage.setItem('fadian-resume-prompt-dismissed-v1','1'); true")
            navigate(cdp, base)
            # 全套用例默认 motion=off，这里只在本页放开（与 page glow 同法）
            cdp.eval("document.documentElement.classList.remove('motion-off'); true")
            settle(cdp, 100)

        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False})
        open_page()
        rest = pick("desktop")
        if rest["live"] or rest["inline"] != "translate3d(var(--card-x), calc(var(--card-y) + var(--entry-offset, 0px)), 0) var(--card-tilt,)":
            raise CheckFailed("静止卡不该带立体状态，位置模板应带空后备槽：%s" % rest)
        # 平卡上，测高改用的布局高度与外包框高度一致
        drift = cdp.eval("""(() => {
  let worst = 0;
  for (const c of document.querySelectorAll('#masonry > .card')) {
    for (const el of [c.querySelector('.card-tags'), c.querySelector('.card-img-wrap'), c.querySelector('.card-body')]) {
      if (!el || getComputedStyle(el).display === 'none') continue;
      worst = Math.max(worst, Math.abs(parseFloat(getComputedStyle(el).height) - el.getBoundingClientRect().height));
    }
  }
  return worst;
})()""")
        if drift > 0.02:
            raise CheckFailed("平卡的布局高度与外包框不一致：%s" % drift)

        box = rest["box"]
        x, y = box["x"] + box["w"] * 0.85, box["y"] + box["h"] * 0.3
        glide(640, 60, x, y)
        settle(cdp, 700)
        hover = cdp.eval(vars_js)
        if not (hover["live"] and hover["ry"] > 2 and hover["rx"] > 0.5 and hover["ix"] < -1 and hover["transform"].startswith("matrix3d")):
            raise CheckFailed("悬停没有朝鼠标倾斜或图片没反向平移：%s" % hover)

        # 悬停中重排：测高不能把倾斜和放大算进去
        relayout = cdp.eval("""(async () => {
  const c = document.querySelector('[data-qa-depth]');
  const before = c.style.height;
  window.dispatchEvent(new Event('resize'));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { before, after: c.style.height };
})()""")
        if relayout["before"] != relayout["after"]:
            raise CheckFailed("悬停中重排改了卡片高度：%s" % relayout)
        settle(cdp, 300)

        # 移开：回到静止，transform 读数与悬停前逐字相同
        glide(x, y, 640, 60)
        settle(cdp, 1200)
        left = cdp.eval(vars_js)
        if left["live"] or left["transform"] != rest["transform"] or left["inline"] != rest["inline"]:
            raise CheckFailed("移开后没回到静止：%s vs %s" % (left, rest))

        # 放大镜开大图：飞入量图片的那一刻，倾斜和平移已归零
        glide(640, 60, x, y)
        settle(cdp, 600)
        cdp.eval("""(() => {
  const c = document.querySelector('[data-qa-depth]');
  const img = c.querySelector('.card-img');
  const orig = img.getBoundingClientRect.bind(img);
  img.getBoundingClientRect = () => {
    const g = n => c.style.getPropertyValue(n);
    window.__qaDepthAtMeasure ||= { rx: g('--depth-rx'), ry: g('--depth-ry'), ix: g('--depth-ix'), iy: g('--depth-iy'), is: g('--depth-is') };
    return orig();
  };
  window.__qaDepthAtMeasure = null;
  return true;
})()""")
        zoom = cdp.eval("(() => { const b = document.querySelector('[data-qa-depth] .zoom-btn').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()")
        glide(x, y, zoom["x"], zoom["y"], 3)
        mouse("mousePressed", zoom["x"], zoom["y"], "left", 1)
        mouse("mouseReleased", zoom["x"], zoom["y"], "left", 1)
        wait_for(cdp, "document.documentElement.classList.contains('lightbox-open')", "card depth lightbox", timeout=5)
        measured = cdp.eval("window.__qaDepthAtMeasure")
        if not measured or any(abs(float(str(measured[k]).rstrip("pxdeg") or 0)) > 1e-6 for k in ("rx", "ry", "ix", "iy")) or abs(float(measured["is"] or 1) - 1) > 1e-6:
            raise CheckFailed("大图飞入量图片时卡片还没摆正：%s" % measured)
        wait_for(cdp, "!document.querySelector('[data-qa-depth]').classList.contains('depth-live')", "card depth released under lightbox", timeout=3)
        cdp.eval("delete document.querySelector('[data-qa-depth] .card-img').getBoundingClientRect; true")
        cdp.command("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.command("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        wait_for(cdp, "!document.documentElement.classList.contains('lightbox-open')", "card depth lightbox closed", timeout=5)

        # 系统减少动态效果：悬停不接管
        emulate([{"name": "prefers-reduced-motion", "value": "reduce"}])
        rest = pick("reduced motion")
        box = rest["box"]
        x, y = box["x"] + box["w"] * 0.85, box["y"] + box["h"] * 0.3
        glide(640, 60, x, y)
        settle(cdp, 400)
        if cdp.eval(vars_js)["live"]:
            raise CheckFailed("减少动态效果时卡片不该立体")
        glide(x, y, 640, 60)
        emulate([])
        check_no_errors(cdp)

        # 手机：按住只缩放不倾斜，手指一挪就取消
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True})
        cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 5})
        try:
            open_page()
            rest = pick("mobile")
            box = rest["box"]
            tx, ty = box["x"] + box["w"] * 0.8, box["y"] + box["h"] * 0.3

            def touch(kind, points):
                cdp.command("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": px, "y": py} for px, py in points]})

            touch("touchStart", [(tx, ty)])
            touch("touchMove", [(tx, ty - 30)])
            settle(cdp, 200)
            moved = cdp.eval(vars_js)
            touch("touchEnd", [])
            if moved["live"] and moved["s"] < 0.99:
                raise CheckFailed("手指挪动后不该下沉：%s" % moved)
            settle(cdp, 600)
            touch("touchStart", [(tx, ty)])
            settle(cdp, 220)
            held = cdp.eval(vars_js)
            if not (held["live"] and held["s"] < 0.985 and held["rx"] == 0 and held["ry"] == 0 and held["ix"] == 0):
                raise CheckFailed("手机按住应只缩放、不倾斜不平移：%s" % held)
            touch("touchEnd", [])
            settle(cdp, 300)
            if cdp.eval("document.documentElement.classList.contains('lightbox-open')"):
                cdp.eval("history.back(); true")
                wait_for(cdp, "!document.documentElement.classList.contains('lightbox-open')", "mobile depth detail closed", timeout=5)
            check_no_errors(cdp)
        finally:
            cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": False})
            cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})
            cdp.eval("document.documentElement.classList.add('motion-off'); true")
        return {"hover": {k: hover[k] for k in ("rx", "ry", "ix", "iy", "s")}, "measuredAtFlyIn": measured,
                "pressed": {k: held[k] for k in ("s", "rx", "ry")}}

    def no_original_lightbox():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=composition_style")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "no-original codex cards", timeout=10)
        cdp.eval("""
(() => {
  performance.clearResourceTimings();
  const status = document.querySelector('#lightboxOriginalStatus');
  window.__qaOriginalStates = [];
  window.__qaOriginalObserver?.disconnect();
  const record = () => {
    const text = status?.textContent?.trim() || '';
    if (text && window.__qaOriginalStates.at(-1) !== text) window.__qaOriginalStates.push(text);
  };
  window.__qaOriginalObserver = new MutationObserver(record);
  window.__qaOriginalObserver.observe(status, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  record();
  const zoom = [...document.querySelectorAll('.card:not(.no-img) .zoom-btn')][0];
  if (!zoom) throw new Error('no image zoom button in no-original codex');
  zoom.click();
  return true;
})()
""")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "no-original lightbox", timeout=10)
        settle(cdp, 700)
        data = cdp.eval("""
(() => {
  const button = document.querySelector('#viewOriginal');
  const status = document.querySelector('#lightboxOriginalStatus');
  return {
    states: window.__qaOriginalStates || [],
    // 界面状态文案与框架的 PASS/FAIL 结论分开记录。
    statusText: status?.textContent?.trim() || '',
    statusState: status?.dataset.state || '',
    button: button?.textContent?.trim() || '',
    buttonDisabled: Boolean(button?.disabled),
    buttonHidden: Boolean(button?.hidden),
    tip: document.querySelector('#lightboxTip')?.textContent?.trim() || '',
    originalRequests: performance.getEntriesByType('resource')
      .map(item => item.name)
      .filter(name => /(?:^|[/])originals?(?:[/]|$)/i.test(new URL(name, location.href).pathname)),
  };
})()
""")
        forbidden = [state for state in data["states"] if state.startswith("原图加载中") or state == "原图 ✓"]
        if forbidden:
            raise CheckFailed(f"No-original codex entered original loading/ready states: {data}")
        if data["statusText"] != "无原图" or data["statusState"] != "unavailable":
            raise CheckFailed(f"No-original status is misleading: {data}")
        if data["button"] != "无原图" or not data["buttonDisabled"] or data["buttonHidden"]:
            raise CheckFailed(f"No-original action is not a visible disabled button: {data}")
        if data["originalRequests"]:
            raise CheckFailed(f"No-original codex requested original assets: {data['originalRequests']}")
        shot = screenshot(cdp, out_dir, "no-original-lightbox")
        cdp.eval("window.__qaOriginalObserver?.disconnect(); document.querySelector('#lightboxClose')?.click()")
        check_no_errors(cdp)
        return {"original": data, "entry": no_original_entry_id, "screenshot": shot}

    def random_explore():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelector('#randomBtn') && document.querySelectorAll('.card').length >= 1", "random button")
        cdp.eval("document.querySelector('#randomBtn').click()")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "random lightbox", timeout=8)
        settle(cdp, 350)
        data = cdp.eval("({title: document.querySelector('#lightboxTitle')?.textContent || '', toast: document.querySelector('#toast')?.textContent || ''})")
        if not data["toast"] or (data["title"] and data["title"] not in data["toast"]):
            raise CheckFailed(f"Random explore toast was not shown: {data}")
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        check_no_errors(cdp)
        return data

    def resume_browse():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        cdp.eval("""
(() => {
  localStorage.setItem('fadian-last-browse', JSON.stringify({
    codexId:'suozhang',
    codexTitle:'所长常规NovelAI个人法典',
    path:['各式服装'],
    q:'',
    onlyFav:false,
    entryId:'',
    scrollY:420,
    at:Date.now()
  }));
  return true;
})()
""")
        reload(cdp)
        wait_for(cdp, "document.querySelector('#moreBtn') && document.querySelectorAll('.card').length >= 1", "reloaded app")
        cdp.eval("document.querySelector('#moreBtn').click(); document.querySelector('#historyBtn').click();")
        wait_for(cdp, "!document.querySelector('#historyPanel')?.hidden", "history panel")
        cdp.eval("document.querySelector('#resumeBrowse').click()")
        wait_for(cdp, "document.querySelector('#toast')?.textContent.includes('已恢复上次浏览位置')", "resume toast", timeout=6)
        wait_for(cdp, "window.scrollY >= 200", "resume scroll restore", timeout=8)
        data = cdp.eval("({toast: document.querySelector('#toast')?.textContent || '', url: location.href, y: Math.round(scrollY)})")
        if data["y"] < 200:
            raise CheckFailed("Scroll position was not restored")
        check_no_errors(cdp)
        return data

    def recent_entry_lightbox():
        clear_errors(cdp)
        # 本用例通过桌面卡片单击复制入库。独立运行或接在手机用例之后都应使用同一种交互。
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1366, "height": 860, "deviceScaleFactor": 1, "mobile": False})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "recent source cards")
        cdp.eval("localStorage.removeItem('fadian-recent'); true")
        reload(cdp)
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "recent source cards after reset")
        cdp.eval("""
(() => {
  const card = [...document.querySelectorAll('.card')].find(node => !node.classList.contains('no-img')) || document.querySelector('.card');
  card?.click();
  return true;
})()
""")
        wait_for(
            cdp,
            "JSON.parse(localStorage.getItem('fadian-recent') || '[]').length === 1",
            "recent entry recorded",
            timeout=6,
        )
        copy_feedback = assert_copy_feedback("recent copy feedback")
        cdp.eval("document.querySelector('#moreBtn').click(); document.querySelector('#historyBtn').click();")
        wait_for(cdp, "!document.querySelector('#historyPanel')?.hidden && !!document.querySelector('.recent-item')", "recent history item", timeout=6)
        cdp.eval("document.querySelector('.recent-item').click()")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", "recent entry lightbox", timeout=10)
        settle(cdp, 350)
        data = cdp.eval("({url: location.href, title: document.querySelector('#lightboxTitle')?.textContent || '', open: document.querySelector('#lightbox')?.classList.contains('is-open')})")
        if not data["title"]:
            raise CheckFailed("Recent entry did not open a titled lightbox")
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open')", "recent lightbox closed", timeout=6)

        # 跨法典打开最近记录：关灯箱停在原书那张卡片上，再退一步才回到来处。
        navigate(cdp, base + "?codex=qianteng")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1 && history.state?.route?.codex === 'qianteng'", "recent cross-codex origin", timeout=10)
        cdp.eval("document.querySelector('#moreBtn').click(); document.querySelector('#historyBtn').click();")
        wait_for(cdp, "!document.querySelector('#historyPanel')?.hidden && !!document.querySelector('.recent-item')", "recent cross-codex item", timeout=6)
        cdp.eval("document.querySelector('.recent-item').click()")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.transition === 'detail' && history.state?.route?.codex === 'suozhang'", "recent cross-codex lightbox", timeout=10)
        settle(cdp, 350)
        cdp.eval("document.querySelector('#lightboxClose')?.click()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.route && !history.state.route.entry", "recent cross-codex close", timeout=6)
        settle(cdp, 500)
        landed = cdp.eval(RECENT_CARD_VISIBLE_JS.replace("__TITLE__", json.dumps(data["title"], ensure_ascii=False)))
        if landed["codex"] != "suozhang" or not landed["cardVisible"]:
            raise CheckFailed(f"Closing a cross-codex recent entry did not land on its card: {landed}")
        cdp.eval("history.back()")
        wait_for(cdp, "history.state?.route?.codex === 'qianteng' && document.querySelectorAll('.card').length >= 1", "recent cross-codex second back", timeout=10)
        check_no_errors(cdp)
        return {**data, "copyFeedback": copy_feedback, "crossCodexLanded": landed}

    def codex_switch():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelector('#codexBtn') && document.querySelectorAll('.card').length >= 1", "codex picker ready")
        cdp.eval(("""
(() => {
  document.querySelector('#codexBtn')?.click();
  const stringType = document.querySelector('#codexMenu .codex-type[data-type="string"]');
  if (!stringType) throw new Error('artist-string type item not found');
  stringType.click();
  const stringIds = [...document.querySelectorAll('#codexMenu .codex-item[data-id]')].map(node => node.dataset.id);
  // 2026-08-26 起画风串多了 V5 画师词典，按 codexes.json 的顺序排在最前。
  // 2026-08-31「构图」大分类拆走构图风格与千藤衣柜，v4.5 两本又合并成一册，
  // 画风这一类只剩 v5 与 v4.5 两本（decisions/法典重归类.md）。
  const expected = ['artist_nai5_personal', 'artist_nai45_personal'];
  if (JSON.stringify(stringIds) !== JSON.stringify(expected)) {
    throw new Error(`artist-string order mismatch: ${stringIds.join(',')}`);
  }
  const compositionType = document.querySelector('#codexMenu .codex-type[data-type="composition"]');
  if (!compositionType) throw new Error('composition type item not found');
  compositionType.click();
  const compositionIds = [...document.querySelectorAll('#codexMenu .codex-item[data-id]')].map(node => node.dataset.id);
  const expectedComposition = __COMPOSITION_IDS__;
  if (JSON.stringify(compositionIds) !== JSON.stringify(expectedComposition)) {
    throw new Error(`composition order mismatch: ${compositionIds.join(',')}`);
  }
  const target = document.querySelector('#codexMenu .codex-item[data-id="qianteng"]');
  if (!target) throw new Error('wardrobe codex item not found');
  target.click();
  return true;
})()
""").replace("__COMPOSITION_IDS__", json.dumps(composition_ids, ensure_ascii=False)))
        wait_for(cdp, "document.querySelector('#codexBtnText')?.textContent.includes('衣柜')", "wardrobe selected", timeout=10)
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "wardrobe cards", timeout=10)
        settle(cdp, 350)
        data = cdp.eval("({codex: document.querySelector('#codexBtnText')?.textContent || '', url: location.href, cards: document.querySelectorAll('.card').length, result: document.querySelector('#resultInfo')?.textContent || '', type: 'composition', position: 2})")
        if "衣柜" not in data["codex"]:
            raise CheckFailed("Codex switch did not select wardrobe")
        check_no_errors(cdp)
        return data

    def favorites_backup_retry():
        """A blocked import keeps the history layer dismissible. A file arriving after Back is discarded."""
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('.card')", "source for backup retry")
        seed = json.dumps([f"suozhang:{entry_id}"])
        cdp.eval("localStorage.removeItem('fadian-favs-v2'); localStorage.setItem('fadian-favs', JSON.stringify(" + seed + ")); true")
        navigate(cdp, base + "?codex=suozhang&fav=1")
        wait_for(cdp, "document.querySelector('#favoritesViewBackupBtn')?.hidden === false && !!history.state?.id", "backup source")
        cdp.command("Network.enable")
        cdp.command("Network.setCacheDisabled", {"cacheDisabled": True})
        try:
            cdp.command("Network.setBlockedURLs", {"urls": ["*/community/generated/backup.js*", "*/assets/dist/backup-*.js*"]})
            cdp.eval("""window.favUi = id => document.getElementById('favorites' + id);
                     window.initialHistory = history.state.id;
                     window.beforeBackup = localStorage.getItem('fadian-favs-v2');
                     favUi('ViewBackupBtn').click(); true""")
            wait_for(cdp, "!favUi('BackupRetry').hidden", "failed import retry")
            if not cdp.eval("history.state.layers.at(-1)?.id === 'favoritesBackupPanel' && !favUi('ImportFile')"):
                raise CheckFailed("The loading shell lost its history layer or mounted duplicate controls")
        finally:
            cdp.command("Network.setBlockedURLs", {"urls": []})
            cdp.command("Network.setCacheDisabled", {"cacheDisabled": False})
        cdp.eval("favUi('BackupRetry').click(); true")
        ready = ("favUi('BackupPanel').classList.contains('show') && favUi('ImportFile')?.disabled === false"
                 " && favUi('BackupPanel').getAttribute('aria-busy') === 'false'")
        wait_for(cdp, ready, "retry loaded backup controls")
        cdp.eval("""const delayed = new File(['{}'], 'slow.json'); const dt = new DataTransfer();
                 dt.items.add(delayed); favUi('ImportFile').files = dt.files;
                 favUi('ImportFile').files[0].text = () => new Promise(f => window.releaseBackupRead = f);
                 favUi('ImportFile').dispatchEvent(new Event('change', {bubbles:true})); true""")
        wait_for(cdp, "!!window.releaseBackupRead && favUi('RestoreBtn').disabled", "pending backup preview")
        cdp.eval("history.back(); true")
        wait_for(cdp, "history.state?.id === initialHistory && document.activeElement === favUi('ViewBackupBtn')", "return to favorites")
        cdp.eval("favUi('ViewBackupBtn').click(); true")
        wait_for(cdp, ready, "reopened backup controls")
        cdp.eval("releaseBackupRead('bad JSON'); true")
        settle(cdp, 100)
        if not cdp.eval("""!favUi('BackupError').textContent && favUi('ImportPreview').hidden && favUi('RestoreBtn').disabled
                     && document.querySelectorAll('#favoritesImportFile').length===1
                     && beforeBackup===localStorage.getItem('fadian-favs-v2')"""):
            raise CheckFailed("Late file leaked to a new backup session")
        cdp.eval("favUi('BackupClose').click(); true")
        wait_for(cdp, "document.activeElement === favUi('ViewBackupBtn')", "exit backup retry")
        # 前进会同步打开弹层，异步恢复底层路由。此时点关闭也须退掉那条历史记录。
        cdp.eval("""window.closedOnForward = false;
                 addEventListener('popstate', () => {
                   if (history.state?.layers?.at(-1)?.id === 'favoritesBackupPanel'
                       && favUi('BackupPanel').classList.contains('show')) {
                     favUi('BackupClose').click();
                     window.closedOnForward = true;
                   }
                 }, {once:true});
                 history.forward(); true""")
        wait_for(cdp, "closedOnForward && history.state?.id === initialHistory && !favUi('BackupPanel').classList.contains('show')"
                      " && document.activeElement === favUi('ViewBackupBtn')", "close during backup history replay")
        if not cdp.eval("beforeBackup === localStorage.getItem('fadian-favs-v2')"):
            raise CheckFailed("History replay modified favorites")
        cdp.eval("localStorage.removeItem('fadian-favs'); localStorage.removeItem('fadian-favs-v2'); true")
        check_no_errors(cdp)
        return {"retry": True, "back": True, "lateReadDiscarded": True, "closeDuringForward": True}

    def favorites_backup_entry():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "favorite source cards")
        normal_hidden = cdp.eval("document.querySelector('#favoritesViewBackupBtn')?.hidden === true")
        favorite_keys = json.dumps([
            f"suozhang:{entry_id}",
            "mengshen_pack:mengshen_pack-0001",
            "codex_6e699406:codex_6e699406-0001",
        ])
        cdp.eval(
            "localStorage.setItem('fadian-nsfw-ok', '1'); "
            "localStorage.removeItem('fadian-favs-v2'); "
            "localStorage.removeItem('fadian-favs-v2:lock'); "
            "localStorage.removeItem('fadian-favs-v2:signal'); "
            f"localStorage.setItem('fadian-favs', JSON.stringify({favorite_keys}))"
        )
        # 故意仍按旧 id 进：合并后 artist_nai45_strings 只是别名，这一行顺带钉住别名路由没断
        navigate(cdp, base + "?codex=artist_nai45_strings&fav=1")
        wait_for(cdp, "!document.querySelector('#favoritesViewBackupBtn')?.hidden", "favorites backup entry")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 3", "favorite cards", timeout=15)
        # 先清 V2 再整页导航，明确测试首次迁移，不能让旧镜像注入绕过唯一真相。
        migrated_library = cdp.eval("JSON.parse(localStorage.getItem('fadian-favs-v2') || 'null')")
        expected_keys = {
            f"suozhang:{entry_id}",
            "artist_nai45_personal:mengshen_pack-0001",
            "suozhang_r18:codex_6e699406-0001",
        }
        if (
            not migrated_library
            or migrated_library.get("migratedFrom") != "v1"
            or {item.get("key") for item in migrated_library.get("items", [])} != expected_keys
            or any(item.get("addedAt") is not None or not item.get("importedAt") for item in migrated_library.get("items", []))
            or [folder.get("name") for folder in migrated_library.get("folders", [])] != ['角色', '画风', '动作', '场景', '素材参考']
            or migrated_library.get("presetsSeeded") != 1
            or migrated_library.get("memberships") != []
        ):
            raise CheckFailed(f"Historical favorites did not migrate completely to unclassified V2: {migrated_library!r}")
        if cdp.eval("!!document.querySelector('#favoritesImportFile')"):
            raise CheckFailed("Backup form mounted before opening")
        cdp.eval("document.querySelector('#favoritesViewBackupBtn').click()")
        wait_for(cdp, "document.querySelector('#favoritesBackupPanel')?.classList.contains('show')", "favorites backup dialog")
        wait_for(cdp, "document.querySelector('#favoritesImportFile')?.disabled === false && document.querySelector('#favoritesBackupPanel').getAttribute('aria-busy') === 'false'", "favorites backup controls")
        data = cdp.eval("({button: document.querySelector('#favoritesViewBackupBtn')?.textContent.trim() || '', dialog: document.querySelector('#favoritesBackupTitle')?.textContent || '', atlas: document.querySelector('#favoritesCurrentAtlas')?.textContent || '', migrationTitle: document.querySelector('#favoritesMigrationTitle')?.textContent || '', migrationButton: document.querySelector('.favorites-migration-section [data-favorites-migration-start]')?.textContent.trim() || '', migrationFallback: document.querySelector('[data-favorites-migration-fallback]')?.href || '', migrationHidden: document.querySelector('.favorites-migration-section')?.hidden === true, sections: [...document.querySelectorAll('#favoritesBackupPanel .favorites-backup-section:not([hidden])')].map(section => section.getAttribute('aria-labelledby')), result: document.querySelector('#resultInfo')?.textContent || '', cards: [...document.querySelectorAll('.card')].map(card => ({key: card.dataset.favoriteKey || '', title: card.querySelector('.card-title')?.textContent || '', path: card.querySelector('.card-path')?.textContent || '', favorite: card.querySelector('.fav-btn')?.textContent || ''})), normalHidden: " + ("true" if normal_hidden else "false") + "})")
        if not data["normalHidden"]:
            raise CheckFailed("Favorites backup entry was visible outside the favorites view")
        if "备份与恢复" not in data["button"] or data["dialog"] != "收藏备份与恢复":
            raise CheckFailed("Favorites backup entry did not open the shared dialog")
        # 只核条数，不锁结果栏措辞（结果栏改版后是「3 条 · 收藏全部」）。
        if data["atlas"] != "3" or not re.match(r"3\s*条", data["result"]):
            raise CheckFailed(f"Historical favorite owners did not render all three cards: {data!r}")
        # 迁移归属由稳定 id 钉住；书名来自现行索引，避免正常更名把回归夹具变陈旧。
        # 收藏分组与前端 fav-codex.js 同口径：有「选择器短标题」就用短标题。
        codex_titles = {item["id"]: item.get("selectorTitle") or item["title"] for item in load_codex_list(data_dir)}
        if len(data["cards"]) != len(expected_keys) or {card["key"] for card in data["cards"]} != expected_keys:
            raise CheckFailed(f"Migrated favorite cards did not retain their canonical identities: {data['cards']!r}")
        for card in data["cards"]:
            owner = card["key"].split(":", 1)[0]
            if not card["path"].startswith(codex_titles[owner] + " ›"):
                raise CheckFailed(f"Migrated favorite path does not match its current canonical codex: {card!r}")
        if any(card["favorite"] != "★" for card in data["cards"]):
            raise CheckFailed(f"Resolved historical favorites lost their active star: {data['cards']!r}")
        # 旧 pages.dev 找回入口 2026-09-29 起暂时关闭：节点保留便于恢复，但必须隐藏。
        if data["migrationTitle"] != "从旧 pages.dev 找回" or data["migrationButton"] != "找回旧收藏" or not data["migrationHidden"]:
            raise CheckFailed("Favorites backup dialog should keep the pages.dev migration entry in DOM but hidden")
        if data["sections"] != ["favoritesPickupTitle", "favoritesCurrentTitle", "favoritesImportTitle"]:
            raise CheckFailed(f"Favorites backup sections are out of order: {data['sections']!r}")
        fallback_url = urllib.parse.urlparse(data["migrationFallback"])
        fallback_query = urllib.parse.parse_qs(fallback_url.query)
        if (
            fallback_url.netloc != "novelai-tag.pages.dev"
            or fallback_url.path != "/_favorites-migration-202607.html"
            or fallback_query.get("bridge") != ["20260721"]
        ):
            raise CheckFailed("Favorites migration fallback does not target the rescue page")
        cdp.eval("document.querySelector('#favoritesBackupClose')?.click(); localStorage.removeItem('fadian-favs'); localStorage.removeItem('fadian-favs-v2'); localStorage.removeItem('fadian-favs-v2:lock'); localStorage.removeItem('fadian-favs-v2:signal'); localStorage.removeItem('fadian-nsfw-ok')")
        check_no_errors(cdp)
        return data

    def nsfw_toggle():
        clear_errors(cdp)
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelector('#moreBtn') && document.querySelectorAll('.card').length >= 1", "app ready")
        cdp.eval("document.querySelector('#moreBtn').click(); document.querySelector('#settingsBtn').click();")
        wait_for(cdp, "!document.querySelector('#settings')?.hidden", "settings panel")
        cdp.eval("""
(() => {
  const toggle = document.querySelector('#nsfwToggle');
  if (!toggle.checked) toggle.click();
  return true;
})()
""")
        wait_for(cdp, "!document.querySelector('#nsfwConfirm')?.hidden", "nsfw confirm")
        cdp.eval("document.querySelector('#nsfwAccept').click()")
        wait_for(cdp, "document.body.classList.contains('nsfw-unlocked')", "nsfw unlocked")
        cdp.eval("document.querySelector('#nsfwToggle').click()")
        wait_for(cdp, "!document.body.classList.contains('nsfw-unlocked')", "nsfw locked")
        cdp.eval("document.querySelector('#settingsClose')?.click(); document.querySelector('#codexBtn')?.click(); document.querySelector('#codexMenu .codex-type[data-type=\"codex\"]')?.click();")
        wait_for(cdp, "document.querySelectorAll('#codexMenu .codex-item').length >= 1", "codex menu rebuilt")
        data = cdp.eval("({checked: document.querySelector('#nsfwToggle')?.checked, lockedItems: document.querySelectorAll('#codexMenu .codex-item.locked').length, toast: document.querySelector('#toast')?.textContent || ''})")
        if data["lockedItems"] < 2:
            raise CheckFailed("NSFW codex items were not locked again")
        check_no_errors(cdp)
        return data

    def reader_fixture(kind):
        """在当前页面的读书请求中选实测样本，源码和合并版都通过卡片自身打开详情。"""
        # 合并版另行 import 单个源码模块会得到第二份状态。只在这一份测试文档里裁短书，
        # 目录和图片仍用原书，原生筛选、瀑布流、灯箱、路由和触摸事件都由被测页面处理。
        script = """(() => {
          const kind = KIND, get = window.fetch;
          window.fetch = async function(input, options) {
            const target = new URL(input?.url || input, location.href);
            if (target.origin !== location.origin || !target.pathname.endsWith('/data/suozhang.json'))
              return get.call(this, input, options);
            const response = await get.call(this, input, options);
            if (!response.ok) return response;
            const book = await response.json();
            const rows = book.entries.filter(e => !e.nsfw && (!e.rating || e.rating === 'safe'));
            const images = rows.filter(e => e.image && (e.images?.length || 1) === 1);
            const text = rows.find(e => !e.image && !e.images?.length);
            const long = images.find(e => e.id === 'suozhang-0210' && String(e.tags || '').length > 900)
              || images.find(e => String(e.tags || '').length > 900);
            const prompts = images.filter(e => e.tags?.trim() && e.negative?.trim());
            const copy = prompts.find(e => e.characterPrompts?.some(p => p.negative?.trim())) || prompts[0];
            const next = images.find(e => e !== long);
            const multi = rows.find(e => e.images?.length > 1) || (long && next && {
              ...long, id: 'reader-fixture-pair',
              images: [long, next].map(e => ({ path: e.image, original: e.original, width: e.imageWidth, height: e.imageHeight })),
            });
            const selection = { details: [long, next, text], gestures: [long, next, multi],
              targets: [images[0], text], copy: [copy, images.find(e => e !== copy)] }[kind];
            window.__qaReaderIds = selection.map(e => e?.id);
            if (selection.some(e => !e)) return Response.json(book);
            return Response.json({ ...book, entries: selection, entryCount: selection.length,
              imagedCount: selection.filter(e => e.image).length });
          };
          window.__qaReaderOpen = (i = 0) => {
            window.__qaReaderRoot ??= navigation.currentEntry.key;
            const card = document.querySelector('#masonry .card[data-index="' + i + '"]');
            if (!card?._entry || card._entry.id !== window.__qaReaderIds[i]) throw Error('Reader fixture changed');
            card.querySelector('.card-detail-btn').click();
          };
        })()""".replace('KIND', js_string(kind))
        token = cdp.command("Page.addScriptToEvaluateOnNewDocument", {"source": script})["identifier"]
        try:
            navigate(cdp, base + "?codex=suozhang&scope=codex")
            wait_for(cdp, "window.__qaReaderIds && document.querySelector('#masonry .card')", "reader fixtures")
            if cdp.eval("window.__qaReaderIds.some(id => !id)"):
                return None
            wait_for(cdp, """window.__qaReaderIds.every((id,i) =>
              document.querySelector('#masonry .card[data-index="' + i + '"]')?._entry?.id === id)""",
                     "accessible reader cards")
            return cdp.eval("window.__qaReaderIds")
        finally:
            cdp.command("Page.removeScriptToEvaluateOnNewDocument", {"identifier": token})

    def close_reader(*, reset=False):
        if reset:
            # 同一手势用例多次触发卡片入口。回到这组卡片原先的历史记录，不叠加多层详情。
            cdp.eval("navigation.traverseTo(window.__qaReaderRoot).finished.then(() => true)")
        else:
            cdp.eval("document.querySelector('#lightboxClose').click(); true")
        wait_for(cdp, "document.querySelector('#lightbox').hidden", "reader closed", interval=.025)

    def mobile_lightbox_details():
        """手机原生滚动的按钮、翻页与详情生命周期，桌面及无图仍用原布局。"""
        try:
            clear_errors(cdp)
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled':True,'maxTouchPoints':1})
            ids = reader_fixture('details')
            fixture = dict(zip(('long', 'next', 'text'), ids)) if ids else None
            if fixture:
                cdp.eval("localStorage.setItem('fadian-lbinfo','open');window.__qaReaderOpen(0)")
            if not fixture:
                return {'status':'BLOCKED','reason':'缺少单图长提示词、另一单图或无图词条'}
            wait_for(cdp, "document.querySelector('#lightboxImg').naturalWidth>0", 'reader image ready')
            settle(cdp, 400)
            read = """(() => {
              const lb=document.querySelector('#lightbox'),s=document.querySelector('#lightboxScroll');
              const info=document.querySelector('#lightboxInfo'),r=info.getBoundingClientRect();
              const dock=document.querySelector('#lightboxActions').getBoundingClientRect();
              const toggle=document.querySelector('#lightboxImageToggle');
              const native=lb.classList.contains('native-reader');
              return {native,top:r.top,visibleHeight:Math.max(0,Math.min(r.bottom,dock.top)-Math.max(r.top,native?s.getBoundingClientRect().top:0)),
                scroll:s.scrollTop,height:r.height,dock:dock.bottom,expanded:lb.classList.contains('details-expanded'),
                toggleVisible:!!toggle.offsetWidth,toggleText:toggle.textContent,hidden:lb.hidden};
            })()"""
            initial=cdp.eval(read)
            if not initial['native'] or initial['expanded'] or not initial['toggleVisible']:
                raise CheckFailed(f'手机初始图片区或入口不正确：{initial}')
            screenshot(cdp,out_dir,'lightbox-reader-image')
            mobile_tap('#lightboxImageToggle')
            expanded=wait_for(cdp, "document.querySelector('#lightbox').classList.contains('details-expanded')", 'button hides image')
            expanded=cdp.eval(read)
            if expanded['visibleHeight']<initial['visibleHeight']+180 or abs(expanded['dock']-834)>2:
                raise CheckFailed(f'收图后的阅读范围或底栏不正确：{initial};{expanded}')
            if expanded['toggleText']!='显示图片' or not cdp.eval("document.querySelector('#lightboxMedia').inert"):
                raise CheckFailed(f'收图后的入口和隐藏媒体语义不正确：{expanded}')
            if cdp.eval("getComputedStyle(document.querySelector('#lightboxFold')).visibility")!='hidden':
                raise CheckFailed('收图后把手仍突出在正文顶部')
            screenshot(cdp,out_dir,'lightbox-reader-text')
            mobile_tap('#lightboxImageToggle')
            wait_for(cdp, "document.querySelector('#lightboxScroll').scrollTop<=1", 'button restores full image')
            if cdp.eval("document.querySelector('#lightboxStage').inert"):
                raise CheckFailed('恢复图片后媒体仍不可交互')
            # 横滑仍跨条，下一条从图片位置开始。
            cdp.command('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':260,'y':180,'id':1}]})
            for x in [235,210,180,150,120]:
                cdp.command('Input.dispatchTouchEvent', {'type':'touchMove','touchPoints':[{'x':x,'y':181,'id':1}]})
                settle(cdp,25)
            cdp.command('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
            wait_for(cdp, "history.state?.route?.entry==="+js_string(fixture['next']), 'horizontal navigation')
            if cdp.eval("document.querySelector('#lightboxScroll').scrollTop")>1:
                raise CheckFailed('换条没有重置图片位置')
            mobile_tap('#lightboxImageToggle')
            wait_for(cdp, "document.querySelector('#lightbox').classList.contains('details-expanded')", 'next entry hides image')
            close_reader()
            cdp.eval("window.__qaReaderOpen(0)")
            if cdp.eval("document.querySelector('#lightboxScroll').scrollTop")>1:
                raise CheckFailed('关闭重开未重置滚动')
            cdp.eval("window.__qaReaderOpen(2)")
            settle(cdp,150)
            no_image=cdp.eval(read)
            if no_image['native'] or no_image['toggleVisible'] or no_image['height']<764:
                raise CheckFailed(f'无图阅读布局回归：{no_image}')
            if cdp.eval("document.querySelector('#lightboxActions').parentElement.id")!='lightboxInfo':
                raise CheckFailed('无图底栏没有回到信息栏')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':1280,'height':800,'deviceScaleFactor':1,'mobile':False})
            cdp.eval("window.__qaReaderOpen(0)")
            settle(cdp,150)
            desktop=cdp.eval(read)
            if desktop['native'] or desktop['toggleVisible'] or desktop['expanded']:
                raise CheckFailed(f'桌面仍采用手机阅读布局：{desktop}')
            if cdp.eval("document.querySelector('#lightboxActions').parentElement.id")!='lightboxTopbar':
                raise CheckFailed('桌面动作组没有恢复到顶栏右侧')
            check_no_errors(cdp)
            return {'fixture':fixture,'initial':initial,'expanded':expanded,'noImage':no_image,'desktop':desktop,
                    'screenshot':screenshot(cdp,out_dir,'lightbox-reader-desktop')}
        finally:
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled':False})
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':1280,'height':720,'deviceScaleFactor':1,'mobile':False})

    def mobile_lightbox_interruptions():
        """全动效真实触摸：同一原生滚动轴跨过图片/正文，含惯性、反向和生命周期。"""
        samples=[]
        touching=False
        read="""(() => {
          const lb=document.querySelector('#lightbox'),s=document.querySelector('#lightboxScroll');
          const h=document.querySelector('#lightboxMedia').offsetHeight;
          return {native:lb.classList.contains('native-reader'),hidden:lb.hidden,offset:s.scrollTop,
            body:Math.max(0,s.scrollTop-h),reveal:Math.max(0,h-s.scrollTop),mediaHeight:h,
            top:document.querySelector('#lightboxInfo').getBoundingClientRect().top,
            footer:document.querySelector('#lightboxActions').getBoundingClientRect().bottom,
            expanded:lb.classList.contains('details-expanded'),inert:document.querySelector('#lightboxMedia').inert};
        })()"""
        def touch(kind,y=350,x=100,*,timestamp=None):
            nonlocal touching
            points=[] if kind in ('touchEnd','touchCancel') else [{'x':x,'y':y,'id':1}]
            params={'type':kind,'touchPoints':points}
            if timestamp is not None: params['timestamp']=timestamp
            cdp.command('Input.dispatchTouchEvent',params)
            touching=bool(points)
        def move(y,x=100):
            touch('touchMove',y,x)
            settle(cdp,22)
        def stroke(start=350,end=750,steps=16,hold=0,x=100):
            touch('touchStart',start,x)
            if hold: settle(cdp,hold)
            for i in range(1,steps+1): move(start+(end-start)*i/steps,x)
            value=cdp.eval(read)
            touch('touchEnd')
            return value
        def sample(label,value=None):
            value=value or cdp.eval(read)
            samples.append({'label':label,**value})
            if not value['native'] or value['hidden'] or abs(value['footer']-834)>2:
                raise CheckFailed(f'{label}：滚动容器或固定底栏不正确：{value}')
            return value
        try:
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled':True,'maxTouchPoints':2})
            cdp.command('Emulation.setEmulatedMedia', {'features':[{'name':'prefers-reduced-motion','value':'no-preference'}]})
            # 夹具的滚动距离按默认排版量：中文对照要是被前面的用例关掉，长提示词变短，甩动会提前到顶。
            cdp.eval("(() => { try { localStorage.removeItem('fadian-tag-zh'); } catch {} return true; })()")
            ids = reader_fixture('gestures')
            fixture=cdp.eval("""(async()=>{
              const [long,next,multi] = window.__qaReaderIds;
              if (!long || !next || !multi) return null;
              window.__qaContinuousOpen = window.__qaReaderOpen;
              localStorage.setItem('fadian-lbinfo','open');localStorage.setItem('fadian-motion','on');
              document.documentElement.classList.remove('motion-off');
              window.__qaReaderTrusted=0;window.__qaReaderClicks=0;
              document.querySelector('#lightbox').addEventListener('touchmove',e=>{if(e.isTrusted)window.__qaReaderTrusted++},{passive:true});
              document.querySelector('#lightbox').addEventListener('touchstart',e=>{
                window.__qaReaderTarget=e.target.id;
                window.__qaReaderTouchOffset=document.querySelector('#lightboxScroll').scrollTop;
              },{passive:true});
              document.querySelector('#tagZhToggle').addEventListener('click',()=>window.__qaReaderClicks++);
              window.__qaContinuousOpen();await document.fonts.ready;
              return {long,next,multi};
            })()""",timeout=30)
            if not fixture:
                return {'status':'BLOCKED','reason':'缺少长提示词图片与另一图片词条'}
            wait_for(cdp,"document.querySelector('#lightboxImg').naturalWidth>0",'continuous image ready',timeout=20)
            clear_errors(cdp)
            cdp.eval("document.querySelector('#lightbox').addEventListener('touchend',()=>window.__qaReaderEndState="+read+",{passive:true})")
            def reset(body=0,visible=False,index=0):
                close_reader(reset=True)
                cdp.eval(f"window.__qaContinuousOpen({index})")
                settle(cdp,400)
                cdp.eval("""(() => {
                  const p=document.querySelector('#lightboxTags');
                  if(p.classList.contains('prompt-folded'))p.parentElement.querySelector('.prompt-fold-toggle').click();
                })()""")
                settle(cdp,250)
                cdp.eval("document.querySelector('#lightboxScroll').scrollTo({top:"+
                         ("0" if visible else "document.querySelector('#lightboxMedia').offsetHeight+"+str(body))+
                         ",behavior:'instant'})")
                settle(cdp,80)
            for distance in [2,12,60,180]:
                reset(distance)
                value=sample('continuous pull from '+str(distance),stroke())
                if value['body']>1 or value['reveal']<80:
                    raise CheckFailed(f'正文到顶后同一滑动没有继续露图：{distance}px：{value}')
            reset(180)
            # 固定输入时间戳，避免CDP往返/机器负载改变甩动速度；仍由浏览器产生真实触摸。
            cdp.eval("window.__qaReaderEndState=null")
            at=time.time()
            touch('touchStart',timestamp=at)
            for i,y in enumerate([383,417,450],1):
                touch('touchMove',y,timestamp=at+i/60)
                settle(cdp,12)
            touch('touchEnd',timestamp=at+4/60)
            before=sample('flick before release',wait_for(cdp,"window.__qaReaderEndState",'native fling touchend'))
            if before['body']<20:
                raise CheckFailed(f'惯性夹具在松手前已经到顶：{before}')
            try:
                wait_for(cdp,"document.querySelector('#lightboxScroll').scrollTop<document.querySelector('#lightboxMedia').offsetHeight-40",'momentum continues into image')
            except CheckFailed as exc:
                raise CheckFailed(f'{exc}; release={before}; current={cdp.eval(read)}') from exc
            sample('flick after momentum')
            reset(visible=True)
            value=sample('one stroke hides image and reads',stroke(700,100,20))
            if value['body']<80:
                raise CheckFailed(f'收图后吞掉了同一滑动的正文余量：{value}')
            reset()
            touch('touchStart',400)
            for y in [430,470,510,550]: move(y)
            first=sample('finger pulls image')
            for y in [510,470,430,390,350,310,270,230]: move(y)
            second=sample('same contact reverses into text')
            if first['reveal']<60 or second['body']<60:
                raise CheckFailed(f'同一接触反向不连续：{first};{second}')
            touch('touchEnd')
            reset()
            value=sample('slow hold then drag',stroke(end=470,steps=8,hold=780))
            if value['reveal']<50:
                raise CheckFailed(f'慢起滑仍被丢弃：{value}')
            reset()
            pos=cdp.eval("(()=>{const r=document.querySelector('#tagZhToggle').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()")
            clicks=cdp.eval('window.__qaReaderClicks')
            value=sample('drag starts on button',stroke(pos['y'],pos['y']+120,8,x=pos['x']))
            if cdp.eval('window.__qaReaderTarget')!='tagZhToggle' or value['reveal']<50 or cdp.eval('window.__qaReaderClicks')!=clicks:
                raise CheckFailed(f'按钮起滑被排除或误点击：{value}')
            # 平滑按钮滚动被新触摸立刻停住，保持手指不动时不能继续漂移。
            reset(visible=True)
            cdp.eval("document.querySelector('#lightboxImageToggle').click()")
            settle(cdp,60)
            cdp.eval("window.__qaReaderTouchOffset=null")
            touch('touchStart',650)
            # passive touchstart 的 CDP 回执可早于页面回调；等真实处理后再量停住位置。
            wait_for(cdp,"window.__qaReaderTouchOffset!==null",'native touchstart delivered',interval=.01)
            # 原生滚动的合成线程可能还有一个已提交的末帧；按实际绘制帧检查停止后的漂移。
            frames=cdp.eval("new Promise(resolve=>{const frames=[];const tick=()=>{frames.push(document.querySelector('#lightboxScroll').scrollTop);if(frames.length<4)requestAnimationFrame(tick);else resolve(frames)};requestAnimationFrame(tick)})")
            stopped=sample('button scroll interrupted by touch')
            samples.append({'label':'native scroll stop frames','frames':frames})
            if abs(frames[-1]-frames[-2])>2:
                raise CheckFailed(f'触摸后按钮滚动仍持续运行：{frames}')
            settle(cdp,160)
            held=sample('held finger stays still')
            if abs(held['offset']-stopped['offset'])>2:
                raise CheckFailed(f'新触摸没有停住按钮滚动：{stopped};{held}')
            move(690);move(730)
            touch('touchEnd')
            # 新按钮目标能立刻反向，最后一次显示目标必须回到完整图片。
            reset(visible=True)
            cdp.eval("document.querySelector('#lightboxImageToggle').click()")
            settle(cdp,45)
            cdp.eval("document.querySelector('#lightboxImageToggle').click()")
            wait_for(cdp,"document.querySelector('#lightboxScroll').scrollTop<=1",'rapid button reversal')
            reset()
            touch('touchStart');move(400);touch('touchCancel')
            sample('cancel leaves usable position')
            stroke(400,250,6)
            sample('fresh stroke after cancel')
            # 换条/重开时仍按着的旧接触不能把新内容拖走。
            for reopen in [False,True]:
                reset(visible=True)
                touch('touchStart',650);move(600)
                if reopen:
                    close_reader(reset=True)
                    cdp.eval("window.__qaContinuousOpen()")
                else:
                    cdp.eval("window.__qaContinuousOpen(1)")
                move(540);move(480);touch('touchEnd')
                settle(cdp,120)
                value=sample('lifecycle cancels old contact '+str(reopen))
                if value['offset']>1:
                    raise CheckFailed(f'旧触摸移动了新内容（重开={reopen}）：{value}')
                value=sample('new contact after lifecycle',stroke(700,100,20))
                if value['offset']<100:
                    raise CheckFailed(f'新接触没有立即解锁：{value}')
            reset(index=2,visible=True)
            if cdp.eval("document.querySelector('#lightboxThumbs').hidden"):
                raise CheckFailed('多图缩略条未显示')
            thumb=cdp.eval("(()=>{const e=document.querySelectorAll('#lightboxThumbs button')[1],r=e?.getBoundingClientRect();return r?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()")
            if not thumb:
                raise CheckFailed('多图夹具缺少第二张')
            touch('touchStart',thumb['y'],thumb['x']);touch('touchEnd')
            wait_for(cdp,"document.querySelectorAll('#lightboxThumbs button')[1]?.classList.contains('active')",'thumbnail selects second image')
            sample('multi image thumbnail tap')
            mobile_tap('#lightboxFold')
            if cdp.eval("document.querySelector('#lightbox').classList.contains('native-reader')"):
                raise CheckFailed('收起信息栏没有释放原生阅读布局')
            mobile_tap('#lightboxFold')
            sample('unfold restores native reader')
            # 原生双指操作不应被脚本误判成横向翻页或按钮点击。
            reset(visible=True)
            entry=cdp.eval("history.state.route.entry")
            touch('touchStart',200,170)
            cdp.command('Input.dispatchTouchEvent', {'type':'touchStart','touchPoints':[{'x':170,'y':200,'id':1},{'x':220,'y':200,'id':2}]})
            cdp.command('Input.dispatchTouchEvent', {'type':'touchMove','touchPoints':[{'x':145,'y':175,'id':1},{'x':245,'y':225,'id':2}]})
            touch('touchCancel')
            if cdp.eval("history.state.route.entry")!=entry:
                raise CheckFailed('双指手势误触发翻页')
            cdp.command('Emulation.setPageScaleFactor', {'pageScaleFactor':1})
            # 同断点高度变化保留正文偏移；转桌面后恢复传统排版。
            reset(100)
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':390,'height':760,'deviceScaleFactor':1,'mobile':True})
            settle(cdp,150)
            resized=cdp.eval(read)
            if abs(resized['body']-100)>3:
                raise CheckFailed(f'高度变化丢失阅读位置：{resized}')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':900,'height':760,'deviceScaleFactor':1,'mobile':False})
            settle(cdp,150)
            if cdp.eval("document.querySelector('#lightbox').classList.contains('native-reader')"):
                raise CheckFailed('桌面断点没有释放原生阅读布局')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
            cdp.command('Emulation.setEmulatedMedia', {'features':[{'name':'prefers-reduced-motion','value':'reduce'}]})
            reset(visible=True)
            cdp.eval("document.querySelector('#lightboxImageToggle').click()")
            if cdp.eval(read)['offset']<cdp.eval(read)['mediaHeight']-1:
                raise CheckFailed('减少动态效果时按钮没有立即落到阅读位置')
            sample('reduced motion button')
            # 从顶部宽遮罩区点按，10px边缘触点可能被Chrome吸附到正文。
            touch('touchStart',20,150);touch('touchEnd')
            wait_for(cdp,"document.querySelector('#lightbox').hidden",'backdrop tap closes reader')
            trusted=cdp.eval('window.__qaReaderTrusted')
            if trusted<100:
                raise CheckFailed(f'真实触摸覆盖不足：{trusted}')
            check_no_errors(cdp)
            return {'fixture':fixture,'trustedTouchMoves':trusted,'samples':samples}
        finally:
            if touching: touch('touchCancel')
            cdp.eval("localStorage.setItem('fadian-motion','off');document.documentElement.classList.add('motion-off')")
            cdp.command('Emulation.setEmulatedMedia', {'features':[]})
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled':False})
            cdp.command('Emulation.setDeviceMetricsOverride', {'width':1280,'height':720,'deviceScaleFactor':1,'mobile':False})

    def mobile_tap(selector, *, edge=False, right=False):
        """真实触摸，先等控件的实际命中点；edge 用来验扩大后的触区。"""
        literal = js_string(selector)
        block = 'center' if selector.startswith('#masonry') else 'nearest'
        cdp.eval(f"document.querySelector({literal})?.scrollIntoView({{block:'{block}'}}); true")
        pos = wait_for(cdp, f"""(() => {{
          const e = document.querySelector({literal}), r = e?.getBoundingClientRect();
          if (!r?.width || !r.height) return null;
          const x = r.left + {"r.width - 3" if right else "3" if edge else "r.width / 2"}, y = r.top + {"3" if edge else "r.height / 2"};
          const hit=document.elementFromPoint(x,y);
          if(!e.contains(hit))throw new Error('Touch target covered by '+(hit?.id||hit?.className||'nothing'));
          return {{x,y,width:r.width,height:r.height}};
        }})()""", "touchable " + selector)
        point = {"x": pos['x'], "y": pos['y'], "id": 1}
        cdp.command("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [point]})
        cdp.command("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        settle(cdp, 120)
        return {"width": pos['width'], "height": pos['height']}

    def mobile_touch_targets_reader():
        clear_errors(cdp)
        cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 1})
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 375, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        try:
            ids = reader_fixture('targets')
            fixture = {'image': ids[0], 'text': ids[1]} if ids else None
            if not fixture:
                return {"status": "BLOCKED", "reason": "当前列表缺少有图或无图词条"}
            results = []
            for width in (375, 390):
                cdp.command("Emulation.setDeviceMetricsOverride", {"width": width, "height": 844, "deviceScaleFactor": 1, "mobile": True})
                if cdp.eval("document.querySelector('#sidebar').classList.contains('closed')"):
                    mobile_tap('#menuBtn')
                arrow_selector = '#tree .tree-row:not(.locked) .tw-arrow[role="button"]'
                before = cdp.eval("""(() => {
                  const a=document.querySelector('#tree .tree-row:not(.locked) .tw-arrow[role="button"]');
                  return {expanded:a?.getAttribute('aria-expanded'),active:document.querySelector('#tree .tree-row.active')?.dataset.path||''};
                })()""")
                arrow = mobile_tap(arrow_selector, edge=True)
                wait_for(cdp, f"document.querySelector({js_string(arrow_selector)})?.getAttribute('aria-expanded') !== {js_string(before['expanded'])}", "arrow toggles branch")
                if cdp.eval("document.querySelector('#tree .tree-row.active')?.dataset.path||''") != before['active']:
                    raise CheckFailed("目录箭头触区边缘点击意外选择了父目录")
                mobile_tap(arrow_selector, edge=True)
                if cdp.eval("document.querySelector('#tree .tree-row.active')?.dataset.path||''") != before['active'] or cdp.eval("document.querySelector('#sidebar').classList.contains('closed')"):
                    raise CheckFailed("连续点击目录箭头触区意外选择了父目录并关闭抽屉")
                mobile_tap('#sidebarBackdrop', right=True)
                try:
                    wait_for(cdp, "document.querySelector('#sidebar').classList.contains('closed')", "directory drawer closes")
                except CheckFailed as exc:
                    state = cdp.eval("({sidebar:document.querySelector('#sidebar').className,scale:visualViewport.scale,route:history.state})")
                    raise CheckFailed(f"{exc}; sidebar={state}") from exc
                star_selector = '#masonry .card[data-index="0"] .fav-btn'
                selected = cdp.eval(f"document.querySelector({js_string(star_selector)}).classList.contains('on')")
                star = mobile_tap(star_selector, edge=True)
                wait_for(cdp, f"document.querySelector({js_string(star_selector)})?.classList.contains('on') !== {js_string(selected)}", "star toggles favorite")
                if not cdp.eval("document.querySelector('#lightbox').hidden"):
                    raise CheckFailed("收藏星标触区边缘点击意外打开了卡片详情")
                mobile_tap(star_selector, edge=True)
                wait_for(cdp, f"document.querySelector({js_string(star_selector)})?.classList.contains('on') === {js_string(selected)}", "star restores favorite state")
                if not cdp.eval("document.querySelector('#lightbox').hidden"):
                    raise CheckFailed("连续点击收藏星标触区意外打开了卡片详情")
                for name, rect in [('arrow', arrow), ('favorite', star)]:
                    if min(rect.values()) < 44:
                        raise CheckFailed(f"{width}px手机{name}触区不足44px：{rect}")
                mobile_tap('#masonry .card[data-index="1"] .card-title')
                reader = wait_for(cdp, """(() => {
                  const lb=document.querySelector('#lightbox'), r=document.querySelector('#lightboxInfo').getBoundingClientRect();
                  const d=document.querySelector('#copyPositiveDock').getBoundingClientRect(), a=document.querySelector('#lightboxActions').getBoundingClientRect();
                  return !lb.hidden && lb.classList.contains('no-image-reader') ? {
                    height:r.height,viewport:innerHeight,dock:d.top>=r.top&&d.bottom<=r.bottom+1,
                    infoBottom:r.bottom,dockBottom:a.bottom,buttonBottom:d.bottom,bottomGap:r.bottom-a.bottom,
                    overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
                    title:document.querySelector('#lightboxTitle').textContent} : null;
                })()""", "full-height text reader")
                if reader['height'] < reader['viewport'] - 80 or not reader['dock'] or abs(reader['bottomGap']) > 3 or reader['overflow']:
                    raise CheckFailed(f"{width}px无图阅读空间或底栏错误：{reader}")
                if width == 390:
                    # 仅注入编辑器的 CSS 能力标记夹具，不启动编辑服务器或编辑数据。
                    compatibility = cdp.eval("""(async () => {
                      const layoutLightboxFrame = () => window.dispatchEvent(new Event('resize'));
                      if(document.getElementById('editModeCss'))throw new Error('Expected read-only preview without editor CSS');
                      const marker=document.createElement('style');marker.id='editModeCss';document.head.append(marker);
                      try {
                        layoutLightboxFrame();
                        return {reader:document.querySelector('#lightbox').classList.contains('no-image-reader'),
                          inert:['lightboxStage','lightboxPrev','lightboxNext'].map(id=>document.getElementById(id).inert)};
                      } finally {marker.remove();layoutLightboxFrame();}
                    })()""")
                    if compatibility['reader'] or any(compatibility['inert']):
                        raise CheckFailed(f"编辑器延迟出现后未释放无图阅读舞台：{compatibility}")
                    wait_for(cdp, "document.querySelector('#lightbox').classList.contains('no-image-reader') && document.querySelector('#lightboxStage').inert", "reader restores after editor capability marker")
                results.append({"width": width, "arrow": arrow, "favorite": star, "reader": reader})
                shot = screenshot(cdp, out_dir, 'mobile-text-reader-' + str(width))
                mobile_tap('#lightboxClose')
                wait_for(cdp, "document.querySelector('#lightbox').hidden", "text reader closes")
            cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False})
            mobile_tap('#masonry .card[data-index="1"] .card-title')
            wait_for(cdp, "!document.querySelector('#lightbox').hidden", "desktop text detail")
            if cdp.eval("document.querySelector('#lightbox').classList.contains('no-image-reader')"):
                raise CheckFailed("桌面无图详情误用了手机阅读布局")
            check_no_errors(cdp)
            return {"fixture": fixture, "sizes": results, "editorCapabilityMarker": compatibility, "screenshot": shot}
        finally:
            cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": False})
            cdp.command("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False})

    def mobile_copy_and_organize():
        clear_errors(cdp)
        cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 1})
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        try:
            ids = reader_fixture('copy')
            origin = urllib.parse.urlsplit(base)
            cdp.command("Browser.grantPermissions", {"origin": origin.scheme + '://' + origin.netloc,
                "permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"]})
            fixture = cdp.eval("""(() => {
              const [entry, next] = [0, 1].map(i => document.querySelector('#masonry .card[data-index="' + i + '"]')?._entry);
              if (!entry || !next || window.__qaReaderIds.some(id => !id)) return null;
              localStorage.setItem('fadian-lbinfo','open');
              return {id:entry.id,next:next.id,title:entry.title,positive:entry.tags,negative:entry.negative,
                characterNegatives:(entry.characterPrompts||[]).filter(p=>String(p.negative||'').trim()).length};
            })()""")
            if not fixture:
                return {"status": "BLOCKED", "reason": "当前列表缺少单图正负面词条与另一张单图"}
            mobile_tap('#masonry .card[data-index="0"] .card-img')
            wait_for(cdp, "!document.querySelector('#lightbox').hidden", "copy source detail")
            if not cdp.eval("document.querySelector('#copyNegativeDock').hidden"):
                raise CheckFailed("尚未复制正向时提前出现下一步负面按钮")
            mobile_tap('#copyPositiveDock')
            wait_for(cdp, "!document.querySelector('#copyNegativeDock').hidden", "positive copy exposes persistent negative")
            copied_positive = cdp.eval("navigator.clipboard.readText()").replace('\r\n', '\n')
            if copied_positive != fixture['positive'].replace('\r\n', '\n'):
                expected = fixture['positive'].replace('\r\n', '\n')
                mismatch = next((i for i, pair in enumerate(zip(copied_positive, expected)) if pair[0] != pair[1]), min(len(copied_positive),len(expected)))
                raise CheckFailed(f"正向剪贴板不等：actual={len(copied_positive)},expected={len(expected)},firstDiff={mismatch},actualCR={copied_positive.count(chr(13))},expectedCR={expected.count(chr(13))}")
            # 复制成功后立即开菜单：短横屏菜单与复制提示位于同一高度，不能等提示消失再验。
            cdp.command("Emulation.setDeviceMetricsOverride", {"width":600,"height":320,"deviceScaleFactor":1,"mobile":True})
            if not cdp.eval("document.querySelector('#toast').classList.contains('show')"):
                raise CheckFailed('未覆盖复制提示仍显示时打开更多的路径')
            mobile_tap('#lightboxMore')
            immediate_menu = cdp.eval("""(() => {
              const buttons = ['shareLightbox','copyAll'].map(id => {
                const e = document.getElementById(id), r = e.getBoundingClientRect();
                const hit = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
                return {id, inMenu:Boolean(e.closest('#lightboxActionsMinor')), hit:e.contains(hit), target:hit?.id||hit?.className};
              });
              return {buttons, negativeVisible:!document.querySelector('#copyNegativeDock').hidden};
            })()""")
            if not immediate_menu['negativeVisible'] or not all(b['inMenu'] and b['hit'] for b in immediate_menu['buttons']):
                raise CheckFailed(f"复制后立即打开更多时菜单被遮挡：{immediate_menu}")
            mobile_tap('#lightboxMore')
            cdp.command("Emulation.setDeviceMetricsOverride", {"width":390,"height":844,"deviceScaleFactor":1,"mobile":True})
            cdp.eval("new Promise(resolve=>setTimeout(resolve,5500))", timeout=8)
            if cdp.eval("document.querySelector('#copyNegativeDock').hidden"):
                raise CheckFailed("超过提示条显示时间后负面复制入口消失")
            sizes=[]
            for width in (375,390):
                cdp.command("Emulation.setDeviceMetricsOverride", {"width": width, "height": 844, "deviceScaleFactor": 1, "mobile": True})
                fit=cdp.eval("""(() => {const e=document.querySelector('#copyNegativeDock'),r=e.getBoundingClientRect();return {
                  width:innerWidth,visible:!e.hidden&&r.top>=0&&r.bottom<=innerHeight,
                  overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
                  originalInStrip:Boolean(document.querySelector('#viewOriginal')?.closest('#lightboxOrigStrip')),
                  shareInMore:Boolean(document.querySelector('#shareLightbox')?.closest('#lightboxActionsMinor'))};})()""")
                if not fit['visible'] or fit['overflow'] or not fit['originalInStrip'] or not fit['shareInMore']:
                    raise CheckFailed(f"手机持续负面复制底栏布局错误：{fit}")
                sizes.append(fit)
            mobile_tap('#copyNegativeDock')
            if cdp.eval("navigator.clipboard.readText()").replace('\r\n', '\n') != fixture['negative'].replace('\r\n', '\n'):
                raise CheckFailed("负面按钮复制了不完整内容或混入角色负面")
            select='#lightboxInfo .lightbox-section:has(#lightboxTags) .prompt-selection-toggle'
            mobile_tap(select)
            wait_for(cdp, "document.querySelector('#copyNegativeDock').hidden", "selection owns copy dock")
            mobile_tap('#lightboxInfo .lightbox-section:has(#lightboxTags) .prompt-selection-close')
            wait_for(cdp, "!document.querySelector('#copyNegativeDock').hidden", "leaving selection restores negative next step")
            favorite_before=cdp.eval("document.querySelector('#favoriteLightbox').getAttribute('aria-pressed')")
            if favorite_before != 'true':
                mobile_tap('#favoriteLightbox')
            wait_for(cdp, "document.querySelector('#favoriteLightbox').getAttribute('aria-pressed')==='true'", "favorite source entry")
            mobile_tap('#lightboxMore')
            mobile_tap('#organizeLightbox')
            wait_for(cdp, "!!document.querySelector('#favoritesOrganize.show #favoritesOrganizeSubtitle')", "existing organize panel opens")
            if fixture['title'] not in cdp.eval("document.querySelector('#favoritesOrganizeSubtitle').textContent"):
                raise CheckFailed("整理面板丢失当前词条上下文")
            mobile_tap('#favoritesOrganize .favorites-dialog-footer button:last-child')
            wait_for(cdp, "document.querySelector('#favoritesOrganize').hidden", "organize closes to detail")
            mobile_tap('#favoriteLightbox')
            wait_for(cdp, "document.querySelector('#favoriteLightbox').getAttribute('aria-pressed')==='false'", "unfavorite entry")
            mobile_tap('#lightboxMore')
            if not cdp.eval("document.querySelector('#organizeLightbox').hidden"):
                raise CheckFailed("取消收藏后仍显示整理入口")
            mobile_tap('#lightboxMore')
            shot=screenshot(cdp,out_dir,'mobile-persistent-negative-copy')
            mobile_tap('#lightboxNext')
            wait_for(cdp, "history.state?.route?.entry === "+js_string(fixture['next']), "next entry after copy")
            if not cdp.eval("document.querySelector('#copyNegativeDock').hidden && document.querySelector('#organizeLightbox').hidden === (document.querySelector('#favoriteLightbox').getAttribute('aria-pressed') !== 'true')"):
                raise CheckFailed("换条后保留了上一条复制或收藏整理状态")
            mobile_tap('#lightboxClose')
            wait_for(cdp,"document.querySelector('#lightbox').hidden","copy detail closes")
            wait_for(cdp, "document.querySelector('#masonry .card')?._entry?.id === " + js_string(fixture["id"]),
                     "copy flow source stays mounted")
            mobile_tap('#masonry .card[data-index="0"] .card-img')
            wait_for(cdp,"!document.querySelector('#lightbox').hidden","copy detail reopens")
            if not cdp.eval("document.querySelector('#copyNegativeDock').hidden"):
                raise CheckFailed("关闭重开保留了旧的复制下一步")
            mobile_tap('#copyPositiveDock')
            wait_for(cdp,"!document.querySelector('#copyNegativeDock').hidden","next step before desktop resize")
            cdp.command("Emulation.setDeviceMetricsOverride", {"width":1280,"height":800,"deviceScaleFactor":1,"mobile":False})
            desktop=wait_for(cdp,"""(() => {const n=document.querySelector('#copyNegativeDock');return n.hidden?{
              actionsHost:document.querySelector('#lightboxActions')?.parentElement?.id,
              originalInStrip:Boolean(document.querySelector('#viewOriginal')?.closest('#lightboxOrigStrip')),
              shareInMore:Boolean(document.querySelector('#shareLightbox')?.closest('#lightboxActionsMinor')),
              zhInSection:Boolean(document.querySelector('#lightboxTags')?.parentElement?.querySelector('.section-head > #tagZhToggle'))}:null;})()""","desktop copy controls restore")
            if desktop['actionsHost']!='lightboxTopbar' or not desktop['originalInStrip'] or not desktop['shareInMore'] or not desktop['zhInSection']:
                raise CheckFailed(f"桌面复制控件没有归位：{desktop}")
            check_no_errors(cdp)
            return {"entry":fixture['id'],"characterNegatives":fixture['characterNegatives'],
                "positiveCharacters":len(fixture['positive']),"negativeCharacters":len(fixture['negative']),
                "waitedMs":5500,"immediateMenu":immediate_menu,"sizes":sizes,"desktop":desktop,"screenshot":shot}
        finally:
            cdp.command("Browser.resetPermissions")
            cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": False})
            cdp.command("Emulation.setDeviceMetricsOverride", {"width":1280,"height":720,"deviceScaleFactor":1,"mobile":False})

    def mobile_card_details():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('#masonry .card')", "mobile detail cards")
        cdp.eval("localStorage.setItem('fadian-onboarding-v1-done','1'); true")

        def key(value, code, number):
            params = {"type": "keyDown", "key": value, "code": code, "windowsVirtualKeyCode": number}
            if value == 'Enter':
                params['text'] = '\r'
            cdp.command("Input.dispatchKeyEvent", params)
            cdp.command("Input.dispatchKeyEvent", {"type": "keyUp", "key": value, "code": code, "windowsVirtualKeyCode": number})

        def click(selector):
            literal = js_string(selector)
            cdp.eval(f"document.querySelector({literal}).scrollIntoView({{block:'nearest'}}); true")
            # 刷新分享详情后，hidden 已复原不代表入口动画/遮罩已退出命中树。
            # 等中心点真正可点击，仍用原生鼠标事件并保留永久遮挡的失败诊断。
            pos = wait_for(cdp, f"""(() => {{
              const e = document.querySelector({literal});
              const r = e.getBoundingClientRect();
              const x = r.x + r.width / 2, y = r.y + r.height / 2;
              const hit = document.elementFromPoint(x, y);
              if (!e.contains(hit)) throw new Error('Control is covered: ' + {literal} + ' by ' + (hit?.outerHTML.slice(0, 300) || 'nothing'));
              return {{x, y}};
            }})()""", f"clickable mobile control {selector}", timeout=3, interval=0.1)
            for kind in ["mousePressed", "mouseReleased"]:
                cdp.command("Input.dispatchMouseEvent", {"type": kind, "button": "left", "clickCount": 1, **pos})

        # Use a real text entry so reload exercises the persisted route and real data.
        text_entry = cdp.eval("""(() => {
          const card = document.querySelector('#masonry .card.no-img');
          if (!card?._entry) throw new Error('No accessible text entry for detail regression');
          return {id:card._entry.id,title:card._entry.title};
        })()""")
        settle(cdp)
        click('#masonry .card.no-img .card-title')
        wait_for(cdp, "!document.querySelector('#lightbox').hidden", "text detail opens")
        detail_url = cdp.eval('location.href')
        # 底栏放不下中文对照，手机上它留在正向标题栏
        if not cdp.eval("!!document.querySelector('#lightboxTags').parentElement.querySelector('.section-head > #tagZhToggle')"):
            raise CheckFailed("手机上中文对照开关不在正向标题栏")
        # 选 tag 时底栏主按钮改为复制所选，没选时不可点，退出后恢复「复制正向」
        dock = cdp.eval("""(() => {
  const pre = document.querySelector('#lightboxTags');
  const toggle = pre.parentElement.querySelector('.prompt-selection-toggle');
  const dock = document.querySelector('#copyPositiveDock');
  if (!toggle) return null;
  const read = () => [dock.textContent, dock.disabled];
  toggle.click();
  const empty = read();
  pre.querySelector('.prompt-selection-token')?.click();
  const one = read();
  toggle.click();
  return { empty, one, after: read() };
})()""")
        if dock and (dock["empty"] != ["复制所选", True] or dock["one"] != ["复制 1 项", False] or dock["after"] != ["复制正向", False]):
            raise CheckFailed(f"选 tag 时手机底栏没有跟着切换：{dock}")
        # 手机底栏把反馈收在「⋯」里
        click('#lightboxMore')
        click('#reportLightbox')
        wait_for(cdp, "document.querySelector('#feedbackPanel').classList.contains('show')", "text feedback opens")
        feedback = cdp.eval("({type:document.querySelector('#feedbackType').value,context:document.querySelector('#feedbackContextPreview').textContent})")
        if feedback['type'] != 'card_content' or text_entry['title'] not in feedback['context']:
            raise CheckFailed(f"Text feedback lost its entry context: {feedback}")
        # Only open the form; no feedback is submitted.
        key('Escape', 'Escape', 27)
        wait_for(cdp, "!document.querySelector('#feedbackPanel').classList.contains('show') && !document.querySelector('#lightbox').hidden", "feedback closes to detail")
        cdp.eval('history.back()')
        wait_for(cdp, "document.querySelector('#lightbox').hidden", "text detail back")
        cdp.eval('history.forward()')
        wait_for(cdp, "!document.querySelector('#lightbox').hidden", "text detail forward")
        if cdp.eval('location.href') != detail_url:
            raise CheckFailed('Forward lost the text detail URL')
        reload(cdp)
        wait_for(cdp, "document.readyState === 'complete' && !document.querySelector('#lightbox').hidden && document.querySelector('#lightboxTitle').textContent === " + js_string(text_entry['title']), "text detail reload")
        if cdp.eval('location.href') != detail_url:
            raise CheckFailed('Reload lost the text detail URL')
        shot = screenshot(cdp, out_dir, 'mobile-text-detail')
        # Its keyboard entry works after refresh, and native Space does not scroll the page.
        click('#lightboxClose')
        wait_for(cdp, "document.querySelector('#lightbox').hidden", "text detail closes after reload")
        text_selector = cdp.eval("""(() => {
          const card = [...document.querySelectorAll('#masonry .card.no-img')].find(c => c._entry?.id === __ID__);
          if (!card) throw Error('Text entry missing after reload');
          return '#masonry .card[data-index="' + card.dataset.index + '"] .card-detail-btn';
        })()""".replace('__ID__', js_string(text_entry['id'])))
        cdp.eval('document.querySelector(' + js_string(text_selector) + ').focus();true')
        key(' ', 'Space', 32)
        wait_for(cdp, "!document.querySelector('#lightbox').hidden", "text detail keyboard Space")

        # A normal image card keeps native keyboard activation, visible focus, and independent star action.
        navigate(cdp, base + '?codex=suozhang')
        wait_for(cdp, "!!document.querySelector('#masonry .card:not(.no-img)')", "image card keyboard")
        settle(cdp)
        cdp.eval("document.querySelector('#masonry .card:not(.no-img) .card-detail-btn').focus();true")
        key('Tab', 'Tab', 9)
        # A failed image legitimately inserts its retry button before the star.
        if cdp.eval("document.activeElement.classList.contains('img-retry')"):
            key('Tab', 'Tab', 9)
        if cdp.eval('document.activeElement.className') != 'fav-btn':
            raise CheckFailed('Detail button is not followed by the independent favorite button: ' + cdp.eval('document.activeElement.outerHTML'))
        key('Tab', 'Tab', 9)
        focus = cdp.eval("({class:document.activeElement.className,opacity:getComputedStyle(document.activeElement).opacity,label:document.activeElement.getAttribute('aria-label'),index:document.activeElement.closest('.card')?.dataset.index})")
        if 'card-detail-btn' not in focus['class'].split() or focus['opacity'] != '1':
            raise CheckFailed(f"Keyboard detail entry is unreachable or invisible: {focus}")
        screenshot(cdp, out_dir, 'mobile-detail-focus')
        key('Enter', 'Enter', 13)
        wait_for(cdp, "!document.querySelector('#lightbox').hidden", "image detail keyboard Enter")
        key('Escape', 'Escape', 27)
        wait_for(cdp, "document.querySelector('#lightbox').hidden && document.activeElement.classList.contains('card-detail-btn')", "detail keyboard return focus")
        key('Tab', 'Tab', 9)
        previous_star = cdp.eval('document.activeElement.textContent')
        key('Enter', 'Enter', 13)
        wait_for(cdp, 'document.activeElement.textContent !== ' + js_string(previous_star), 'favorite changes')
        if not cdp.eval("document.querySelector('#lightbox').hidden"):
            raise CheckFailed('Favorite keyboard action also opened detail')
        key('Enter', 'Enter', 13)
        wait_for(cdp, 'document.activeElement.textContent === ' + js_string(previous_star), 'favorite restored')
        # CSS switches the native entry off on desktop without needing card reconstruction.
        cdp.command('Emulation.setDeviceMetricsOverride', {'width': 601, 'height': 844, 'deviceScaleFactor': 1, 'mobile': True})
        wait_for(cdp, "getComputedStyle(document.querySelector('.card-detail-btn')).display === 'none'", 'desktop detail button hidden')
        check_no_errors(cdp)
        return {'textEntry': text_entry, 'feedback': feedback, 'keyboardFocus': focus, 'forward': True, 'reload': True, 'screenshot': shot}

    def mobile_home():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "document.querySelectorAll('.card').length >= 1", "mobile cards")
        settle(cdp, 500)
        data = cdp.eval("({cards: document.querySelectorAll('.card').length, mobileSearch: !!document.querySelector('#mobileSearchBtn'), result: document.querySelector('#resultInfo')?.textContent || '', updates: [...document.querySelectorAll('#updateFilterControls [data-update-filter]')].map(btn=>btn.innerText.replace(/\\s+/g,' ').trim()), updateTrigger: document.querySelector('.update-filter-select .ui-select-label')?.textContent || '', updateRows: Math.round((document.querySelector('#updateFilterControls')?.getBoundingClientRect().height || 0) / 30), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth})")
        if not data["mobileSearch"]:
            raise CheckFailed("Mobile search button missing")
        # 重设的目的就是这一行不再随发版长高：手机上永远是一行两枚件。
        past_count = len([item for item in update_filters if not item["latest"]])
        expected_updates = [f"NEW {latest_update['label'].removesuffix('更新')} · {latest_update['count']}"]
        expected_trigger = f"往期 · {past_count} 期" if past_count else ""
        if data["updates"] != expected_updates or data["updateTrigger"] != expected_trigger or data["overflow"] > 1:
            raise CheckFailed(f"Mobile update controls are missing or overflowed: {data}")
        if data["updateRows"] > 1:
            raise CheckFailed(f"Mobile update controls must stay on a single row: {data}")
        check_no_errors(cdp)
        shot = screenshot(cdp, out_dir, "mobile-home")
        return {**data, "screenshot": shot}

    def legacy_codex_alias_routes():
        clear_errors(cdp)
        cdp.command("Emulation.clearDeviceMetricsOverride")
        navigate(cdp, base)
        cdp.eval("localStorage.setItem('fadian-onboarding-v1-done','1'); localStorage.setItem('fadian-nsfw-ok','0')")

        canonical_id = "artist_nai45_personal"
        legacy_id = "artist_nai45_strings"
        canonical_id_js = js_string(canonical_id)
        legacy_id_js = js_string(legacy_id)
        canonical_path_js = json.dumps(legacy_artist_path, ensure_ascii=False)
        entry_id_js = js_string(str(legacy_artist_entry["id"]))
        canonical_share_path_js = js_string(
            "/share/"
            + urllib.parse.quote(canonical_id, safe="")
            + "/"
            + urllib.parse.quote(str(legacy_artist_entry["id"]), safe="")
        )
        legacy_pairs = [("codex", legacy_id)]
        legacy_pairs.extend(("path", segment) for segment in legacy_artist_source_path)
        legacy_pairs.append(("path", ""))
        legacy_directory_url = base + "?" + urllib.parse.urlencode(legacy_pairs)

        # 首载旧书签：先用旧 id 迁目录，落稳后 URL/history 一律改成正式 id 和新目录。
        navigate(cdp, legacy_directory_url)
        wait_for(
            cdp,
            "history.state?.page === 'atlas'"
            + " && history.state.route.codex === " + canonical_id_js
            + " && new URL(location.href).searchParams.get('c') === " + canonical_id_js
            + " && new URL(location.href).searchParams.has('p')"
            + " && !new URL(location.href).searchParams.has('codex')"
            + " && !new URL(location.href).searchParams.has('path')"
            + " && JSON.stringify(history.state.route.path) === JSON.stringify(" + canonical_path_js + ")"
            + " && document.querySelectorAll('.card').length > 0",
            "legacy codex bookmark canonicalized",
            timeout=15,
        )
        bookmark = cdp.eval("({url:location.href,codex:history.state.route.codex,path:history.state.route.path})")

        # 词条深链同样保留词条并打开灯箱，但旧别名不能继续留在地址栏。
        legacy_entry_url = legacy_directory_url + "&entry=" + urllib.parse.quote(str(legacy_artist_entry["id"]), safe="")
        navigate(cdp, legacy_entry_url)
        wait_for(
            cdp,
            "document.querySelector('#lightbox')?.classList.contains('is-open')"
            + " && history.state?.route?.entry === " + entry_id_js
            + " && history.state.route.codex === " + canonical_id_js
            + " && location.pathname === " + canonical_share_path_js
            + " && location.search === ''"
            + " && JSON.stringify(history.state.route.path) === JSON.stringify(" + canonical_path_js + ")",
            "legacy codex entry deep link canonicalized",
            timeout=15,
        )
        deep_link = cdp.eval("({url:location.href,codex:history.state.route.codex,path:history.state.route.path,entry:history.state.route.entry})")

        # 旧部署留下的 Back 记录可能已经是新目录、却仍带旧书 id；此时 path 不变，
        # 也必须单独触发规范化。这正是地址栏曾残留旧别名的分支。
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "history.state?.page === 'atlas' && history.state.route.codex === 'suozhang'", "canonical history seed")
        adopted = cdp.eval(
            """
(() => {
  const target = structuredClone(history.state);
  target.route = {
    ...target.route,
    codex: __LEGACY_ID__, favorites: false, siteSearch: false, scope: 'codex',
    path: __CANONICAL_PATH__, searchReturnPath: [], q: '', entry: '', imageIndex: 0, updateFilter: '',
  };
  const targetUrl = new URL(location.href);
  targetUrl.search = '';
  targetUrl.searchParams.set('codex', __LEGACY_ID__);
  for (const segment of __CANONICAL_PATH__) targetUrl.searchParams.append('path', segment);
  history.replaceState(target, '', targetUrl);
  const dummy = structuredClone(target);
  dummy.id = `${target.id}-legacy-alias-${Date.now()}`;
  dummy.parentId = target.id;
  dummy.transition = 'route';
  dummy.route = {...target.route, codex:'suozhang', path:[]};
  history.pushState(dummy, '', '?codex=suozhang');
  history.back();
  return {id:target.id};
})()
"""
            .replace("__LEGACY_ID__", legacy_id_js)
            .replace("__CANONICAL_PATH__", canonical_path_js)
        )
        wait_for(
            cdp,
            "history.state?.id === " + js_string(adopted["id"])
            + " && history.state.route.codex === " + canonical_id_js
            + " && new URL(location.href).searchParams.get('c') === " + canonical_id_js
            + " && new URL(location.href).searchParams.has('p')"
            + " && !new URL(location.href).searchParams.has('codex')"
            + " && !new URL(location.href).searchParams.has('path')"
            + " && JSON.stringify(history.state.route.path) === JSON.stringify(" + canonical_path_js + ")"
            + " && document.querySelectorAll('.card').length > 0",
            "legacy codex Back record canonicalized",
            timeout=15,
        )
        back_record = cdp.eval("({url:location.href,codex:history.state.route.codex,path:history.state.route.path})")
        if cdp.eval("new URL(location.href).searchParams.get('c') === " + legacy_id_js):
            raise CheckFailed("Legacy codex alias remained in the address bar")
        check_no_errors(cdp)
        return {
            "sourcePath": legacy_artist_source_path,
            "bookmark": bookmark,
            "deepLink": deep_link,
            "backRecord": back_record,
        }

    def mobile_atlas_history():
        clear_errors(cdp)
        cdp.command("Emulation.setDeviceMetricsOverride", {"width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True})
        navigate(cdp, base + "?codex=suozhang")
        cdp.eval("localStorage.setItem('fadian-nsfw-ok','0'); localStorage.setItem('fadian-onboarding-v1-done','1'); localStorage.setItem('fadian-sidebar','closed')")
        reload(cdp, ignore_cache=True)
        wait_for(cdp, "history.state?.page === 'atlas' && document.querySelectorAll('.card').length >= 1", "managed atlas history")
        initial = cdp.eval("({length:history.length,id:history.state.id,url:location.href})")
        initial_scroll = cdp.eval("Math.min(500, Math.max(0, document.documentElement.scrollHeight - innerHeight - 20))") or 0
        cdp.eval(f"scrollTo(0,{int(initial_scroll)})")
        settle(cdp, 220)

        # Escape closes the mobile codex picker exactly once and restores focus.
        cdp.eval("document.querySelector('#codexBtn')?.click()")
        wait_for(cdp, "!document.querySelector('#codexMenu')?.hidden && history.state?.layers?.at(-1)?.id === 'codex-menu'", "codex menu history layer")
        cdp.eval("""
(() => {
  const item = document.querySelector('#codexMenu .codex-item');
  if (!item) throw new Error('No codex menu item was found');
  item.focus();
  item.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
  return true;
})()
""")
        wait_for(cdp, "document.querySelector('#codexMenu')?.hidden && document.activeElement?.id === 'codexBtn' && history.state?.id === " + js_string(initial["id"]), "codex menu Escape focus return")

        # Selecting the already-active directory only closes the sidebar; it
        # must not leave an identical child route in browser history.
        cdp.eval("document.querySelector('#menuBtn')?.click()")
        wait_for(cdp, "history.state?.layers?.at(-1)?.id === 'mobile-sidebar'", "sidebar history layer for active category")
        cdp.eval("""
(() => {
  const row = document.querySelector('#tree .tree-row.active');
  if (!row) throw new Error('No active atlas category was found');
  row.click();
  return true;
})()
""")
        wait_for(cdp, "document.querySelector('#sidebar')?.classList.contains('closed') && history.state?.id === " + js_string(initial["id"]), "active category avoids duplicate history")

        # The top bar stays usable over the drawer. Switching to the gallery
        # must put the new page below the drawer, not behind its close action.
        cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 1})
        try:
            mobile_tap('#menuBtn')
            mobile_tap('#communityHubEntry')
            wait_for(cdp, "history.state?.route?.codex === 'community' && history.state.layers.at(-1)?.id === 'mobile-sidebar'", "gallery under open sidebar")
            gallery = cdp.eval("({id:history.state.parentId,url:location.href})")
            mobile_tap('#menuBtn')
            wait_for(cdp, "document.querySelector('#sidebar').classList.contains('closed') && !history.state.layers.length", "tap closes only the sidebar")
            if cdp.eval("({id:history.state.id,url:location.href})") != gallery:
                raise CheckFailed("Closing the sidebar navigated away from the gallery")
            cdp.eval("history.back()")
            wait_for(cdp, "history.state?.id === " + js_string(initial["id"]) +
                     " && document.querySelector('#tree .tree-row.active') && !document.body.classList.contains('community-view')",
                     "one Back returns to the previous book without its sidebar")
        finally:
            cdp.command("Emulation.setTouchEmulationEnabled", {"enabled": False})

        cdp.eval(f"scrollTo(0,{int(initial_scroll)})")
        settle(cdp, 220)
        initial_scroll = cdp.eval("Math.round(scrollY)") or 0

        cdp.eval("document.querySelector('#menuBtn')?.click()")
        wait_for(cdp, "history.state?.layers?.at(-1)?.id === 'mobile-sidebar'", "sidebar history layer")
        cdp.eval("""
(() => {
  const row = [...document.querySelectorAll('#tree .tree-row[data-path]')].find(node => node.dataset.path);
  if (!row) throw new Error('No non-root atlas category was found');
  row.click();
  return true;
})()
""")
        wait_for(cdp, "document.querySelector('#sidebar')?.classList.contains('closed') && history.state?.route?.path?.length > 0", "category consumes sidebar")
        category_state = cdp.eval("({length:history.length,id:history.state.id,parentId:history.state.parentId,path:history.state.route.path,layers:history.state.layers})")
        if category_state["id"] == initial["id"] or category_state["parentId"] != initial["id"] or category_state["layers"]:
            raise CheckFailed(f"Sidebar/category history depth is wrong: {category_state}")

        # Return to the initial list, then verify detail push/forward and scroll restoration.
        cdp.eval("history.back()")
        wait_for(cdp, "history.state?.id === " + js_string(initial["id"]), "category back navigation")
        if initial_scroll > 80:
            wait_for(cdp, f"Math.abs(scrollY - {int(initial_scroll)}) < 90", "category scroll restoration", timeout=8)
        wait_for(cdp, "document.querySelectorAll('.zoom-btn').length >= 1", "atlas zoom controls")
        scroll_target = cdp.eval("Math.min(700, Math.max(0, document.documentElement.scrollHeight - innerHeight - 20))") or 0
        cdp.eval(f"scrollTo(0,{int(scroll_target)})")
        settle(cdp, 260)
        before_detail = cdp.eval("({length:history.length,y:Math.round(scrollY),saved:history.state.scrollY,id:history.state.id})")
        cdp.eval("document.querySelector('.zoom-btn')?.click()")
        wait_for(cdp, "history.state?.transition === 'detail' && document.querySelector('#lightbox')?.classList.contains('is-open')", "atlas detail history")
        detail = cdp.eval("({length:history.length,id:history.state.id,parentId:history.state.parentId,thumbs:document.querySelectorAll('#lightboxThumbs button').length,url:location.href})")
        if detail["id"] == before_detail["id"] or detail["parentId"] != before_detail["id"]:
            raise CheckFailed(f"Opening an atlas entry did not create a child history record: {detail}")
        if detail["thumbs"] > 1:
            cdp.eval("document.querySelectorAll('#lightboxThumbs button')[1]?.click()")
            settle(cdp, 120)
            if cdp.eval("history.length") != detail["length"]:
                raise CheckFailed("Atlas image paging increased history depth")

        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.id === " + js_string(before_detail["id"]), "atlas detail back")
        if not cdp.eval("matchMedia('(prefers-reduced-motion: reduce)').matches") and cdp.eval("document.querySelector('#lightbox')?.hidden"):
            raise CheckFailed("Atlas detail back skipped the lightbox close animation")
        if before_detail["y"] > 80:
            try:
                wait_for(cdp, f"Math.abs(scrollY - {before_detail['y']}) < 90", "atlas scroll restoration", timeout=8)
            except CheckFailed as exc:
                scroll_debug = cdp.eval("({y:Math.round(scrollY),saved:history.state?.scrollY,height:document.documentElement.scrollHeight,errors:window.__qaErrors||[]})")
                raise CheckFailed(f"{exc}; before={before_detail}; after={scroll_debug}") from exc
        cdp.eval("history.forward()")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.transition === 'detail'", "atlas detail forward")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open')", "atlas detail closes again")
        wait_for(cdp, "document.querySelector('#lightbox')?.hidden", "atlas detail close animation finishes", timeout=2)

        # Managed history entries written by older deployments still contain
        # onlyImaged/onlyNew. Adopt one through a real popstate, then prove a
        # detail Back takes the fast close path without flashing to the top.
        legacy_parent = cdp.eval("""
(() => {
  const target = structuredClone(history.state);
  delete target.route.updateFilter;
  target.route.onlyImaged = false;
  target.route.onlyNew = false;
  history.replaceState(target, '', location.href);
  const dummy = structuredClone(target);
  dummy.id = `${target.id}-legacy-adopt-${Date.now()}`;
  dummy.parentId = target.id;
  dummy.transition = 'route';
  history.pushState(dummy, '', location.href);
  history.back();
  return {id: target.id};
})()
""")
        wait_for(
            cdp,
            "history.state?.id === " + js_string(legacy_parent["id"])
            + " && !Object.hasOwn(history.state.route,'onlyImaged')"
            + " && !Object.hasOwn(history.state.route,'onlyNew')"
            + " && history.state.route.updateFilter === ''",
            "legacy atlas route canonicalized",
        )
        legacy_scroll_target = cdp.eval("Math.min(700, Math.max(0, document.documentElement.scrollHeight - innerHeight - 20))") or 0
        cdp.eval(f"scrollTo(0,{int(legacy_scroll_target)})")
        settle(cdp, 360)
        cdp.eval(f"scrollTo(0,{int(legacy_scroll_target)})")
        settle(cdp, 220)
        legacy_scroll_base = cdp.eval("Math.round(scrollY)") or 0
        if legacy_scroll_base > 120:
            cdp.eval("document.querySelector('.zoom-btn')?.click()")
            wait_for(cdp, "history.state?.transition === 'detail' && document.querySelector('#lightbox')?.classList.contains('is-open')", "legacy route detail history")
            cdp.eval("window.__legacyRouteScroll = []; window.__legacyRouteScrollOn = true; addEventListener('scroll', () => { if (window.__legacyRouteScrollOn) window.__legacyRouteScroll.push(Math.round(scrollY)); })")
            cdp.eval("history.back()")
            wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.id === " + js_string(legacy_parent["id"]), "legacy route detail back")
            settle(cdp, 450)
            cdp.eval("window.__legacyRouteScrollOn = false")
            legacy_scroll_log = cdp.eval("window.__legacyRouteScroll || []") or []
            legacy_scroll_now = cdp.eval("Math.round(scrollY)") or 0
            if any(value < legacy_scroll_base - 90 for value in legacy_scroll_log):
                raise CheckFailed(
                    "Legacy detail Back flashed the list toward the top: "
                    f"base={legacy_scroll_base}, log={legacy_scroll_log}"
                )
            if abs(legacy_scroll_now - legacy_scroll_base) > 5:
                raise CheckFailed(
                    "Legacy detail Back drifted the list scroll: "
                    f"base={legacy_scroll_base}, now={legacy_scroll_now}, log={legacy_scroll_log}"
                )

        # The retired onlyNew flag maps to the selected codex's latest durable
        # update batch and is removed from the adopted history record.
        legacy_latest = cdp.eval("""
(() => {
  const target = structuredClone(history.state);
  delete target.route.updateFilter;
  target.route.onlyImaged = false;
  target.route.onlyNew = true;
  history.replaceState(target, '', location.href);
  const dummy = structuredClone(target);
  dummy.id = `${target.id}-legacy-latest-${Date.now()}`;
  dummy.parentId = target.id;
  dummy.transition = 'route';
  history.pushState(dummy, '', location.href);
  history.back();
  return {id: target.id};
})()
""")
        latest_id = js_string(latest_update["id"])
        wait_for(
            cdp,
            "history.state?.id === " + js_string(legacy_latest["id"])
            + " && history.state.route.updateFilter === " + latest_id
            + " && !Object.hasOwn(history.state.route,'onlyImaged')"
            + " && !Object.hasOwn(history.state.route,'onlyNew')"
            + " && document.querySelector('[data-update-filter=\"" + latest_update["id"] + "\"]')?.getAttribute('aria-pressed') === 'true'",
            "legacy NEW history route canonicalized",
            timeout=12,
        )
        cdp.eval("document.querySelector('[data-update-filter=\"" + latest_update["id"] + "\"]')?.click()")
        wait_for(cdp, "history.state?.route?.updateFilter === ''", "legacy NEW filter reset")

        # Closing an overlay must not move the list at all (no flash to top):
        # record every scroll change while the settings layer closes via back.
        flash_scroll = cdp.eval("Math.min(500, Math.max(0, document.documentElement.scrollHeight - innerHeight - 20))") or 0
        cdp.eval(f"scrollTo(0,{int(flash_scroll)})")
        settle(cdp, 400)
        cdp.eval(f"scrollTo(0,{int(flash_scroll)})")   # re-assert after masonry relayout settles
        settle(cdp, 260)
        flash_base = cdp.eval("Math.round(scrollY)") or 0
        if flash_base > 120:
            cdp.eval("window.__scrollFlash = []; window.__scrollFlashOn = true; addEventListener('scroll', () => { if (window.__scrollFlashOn) window.__scrollFlash.push(Math.round(scrollY)); })")
            cdp.eval("document.querySelector('#settingsBtn')?.click()")
            wait_for(cdp, "document.querySelector('#settings')?.classList.contains('show')", "flash check settings open")
            cdp.eval("history.back()")
            wait_for(cdp, "!document.querySelector('#settings')?.classList.contains('show')", "flash check settings closed")
            settle(cdp, 450)
            cdp.eval("window.__scrollFlashOn = false")
            flash_log = cdp.eval("window.__scrollFlash || []") or []
            flash_now = cdp.eval("Math.round(scrollY)") or 0
            if any(v < flash_base - 90 for v in flash_log):
                raise CheckFailed(f"Closing the settings layer scrolled the list (flash to top): base={flash_base}, log={flash_log}")
            if abs(flash_now - flash_base) > 5:
                raise CheckFailed(f"Scroll position drifted after closing the settings layer: base={flash_base}, now={flash_now}, log={flash_log}")

        # Settings -> NSFW confirmation is a nested pair of returnable layers.
        cdp.eval("document.querySelector('#settingsBtn')?.click()")
        wait_for(cdp, "document.querySelector('#settings')?.classList.contains('show')", "settings layer")
        cdp.eval("document.querySelector('#nsfwToggle')?.click()")
        wait_for(cdp, "document.querySelector('#nsfwConfirm')?.classList.contains('show')", "nested NSFW layer")
        nested_length = cdp.eval("history.length")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#nsfwConfirm')?.classList.contains('show') && document.querySelector('#settings')?.classList.contains('show')", "nested confirm back")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#settings')?.classList.contains('show')", "settings back")

        cdp.eval("document.querySelector('#settingsBtn')?.click(); document.querySelector('#nsfwToggle')?.click()")
        wait_for(cdp, "document.querySelector('#settings')?.classList.contains('show') && document.querySelector('#nsfwConfirm')?.classList.contains('show')", "rapid-back nested layers")
        cdp.eval("history.back(); setTimeout(() => history.back(), 10); true")
        wait_for(cdp, "!document.querySelector('#nsfwConfirm')?.classList.contains('show') && !document.querySelector('#settings')?.classList.contains('show')", "rapid consecutive back", timeout=8)

        # Mobile search uses one layer record plus one stable result record.
        cdp.eval("document.querySelector('#mobileSearchBtn')?.click()")
        wait_for(cdp, "document.body.classList.contains('search-mode')", "mobile search layer")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'hair';
  input.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:'hair'}));
})()
""")
        wait_for(cdp, "history.state?.sessionId && history.state?.route?.q === 'hair'", "first mobile search")
        search_length = cdp.eval("history.length")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'hair long';
  input.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:' long'}));
})()
""")
        wait_for(cdp, "history.state?.route?.q === 'hair long'", "continuous mobile search")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'has:image hair long';
  input.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:'has:image '}));
})()
""")
        wait_for(cdp, "history.state?.route?.q === 'hair long' && history.state?.route?.searchFilters?.includes('has:image')", "continuous mobile image filter chip")
        if cdp.eval("history.length") != search_length:
            raise CheckFailed("Continuous search/filtering increased atlas history depth")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.body.classList.contains('search-mode') && history.state?.route?.q === 'hair long' && history.state?.route?.searchFilters?.includes('has:image')", "first search back")
        cdp.eval("history.back()")
        wait_for(cdp, "history.state?.route?.q === '' && !(history.state?.route?.searchFilters || []).length", "second search back")

        # Reload adopts the persisted managed record: identity and scroll
        # position survive pull-to-refresh instead of resetting to the top.
        reload_scroll = cdp.eval("Math.min(600, Math.max(0, document.documentElement.scrollHeight - innerHeight - 20))") or 0
        cdp.eval(f"scrollTo(0,{int(reload_scroll)})")
        settle(cdp, 260)
        saved_id = cdp.eval("history.state.id")
        reload(cdp)
        wait_for(cdp, "history.state?.page === 'atlas' && document.querySelectorAll('.card').length >= 1", "atlas reload keeps managed state")
        if cdp.eval("history.state.id") != saved_id:
            raise CheckFailed("Reload did not adopt the persisted managed history record")
        if reload_scroll > 80:
            wait_for(cdp, f"Math.abs(scrollY - {int(reload_scroll)}) < 90", "reload scroll restoration", timeout=8)

        # A layer that disappears during reload must be collapsed before the
        # user presses Back; otherwise the first Back only consumes an
        # invisible child record and appears broken.
        reload_layer_parent = cdp.eval("history.state.id")
        cdp.eval("document.querySelector('#settingsBtn')?.click()")
        wait_for(cdp, "document.querySelector('#settings')?.classList.contains('show') && history.state?.layers?.at(-1)?.id === 'settings'", "reload ghost settings layer")
        reload_layer_length = cdp.eval("history.length")
        reload(cdp)
        wait_for(
            cdp,
            "!document.querySelector('#settings')?.classList.contains('show') && history.state?.id === " + js_string(reload_layer_parent),
            "reload collapses discarded settings layer",
            timeout=12,
        )
        if cdp.eval("history.length") != reload_layer_length:
            raise CheckFailed("Collapsing the discarded settings layer changed physical history depth")

        # A recent entry first records the target list (query cleared, path
        # changed), then the detail above it: the first back only closes the
        # lightbox on that list, the second restores the previous context.
        cdp.eval("document.querySelector('#mobileSearchBtn')?.click()")
        wait_for(cdp, "document.body.classList.contains('search-mode')", "recent-entry search layer")
        cdp.eval("""
(() => {
  const input = document.querySelector('#search');
  input.value = 'hair';
  input.dispatchEvent(new InputEvent('input', {bubbles:true, inputType:'insertText', data:'hair'}));
})()
""")
        wait_for(cdp, "history.state?.route?.q === 'hair'", "recent-entry search context")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.body.classList.contains('search-mode') && history.state?.route?.q === 'hair'", "recent-entry search layer closed")
        cdp.eval("document.querySelector('#historyBtn')?.click()")
        wait_for(cdp, "document.querySelectorAll('#recentList .recent-item').length >= 1", "recent entries panel")
        cdp.eval("document.querySelector('#recentList .recent-item')?.click()")
        wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.transition === 'detail' && history.state?.route?.q === ''", "recent entry detail record")
        recent_detail = cdp.eval("({title: document.querySelector('#lightboxTitle')?.textContent || '', path: JSON.stringify(history.state?.route?.path || [])})")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open') && !history.state?.route?.entry && history.state?.route?.q === '' && document.querySelector('#search')?.value === ''", "recent entry back lands on target list")
        landed = cdp.eval(RECENT_CARD_VISIBLE_JS.replace("__TITLE__", json.dumps(recent_detail["title"], ensure_ascii=False)))
        if landed["path"] != recent_detail["path"] or not landed["cardVisible"]:
            raise CheckFailed(f"Closing a recent entry did not land on its card: {landed}")
        cdp.eval("history.back()")
        wait_for(cdp, "!document.querySelector('#lightbox')?.classList.contains('is-open') && history.state?.route?.q === 'hair' && document.querySelector('#search')?.value === 'hair'", "recent entry second back restores context")
        check_no_errors(cdp)
        return {
            "initialLength": initial["length"],
            "categoryLength": category_state["length"],
            "detailLength": detail["length"],
            "nestedLength": nested_length,
            "searchLength": search_length,
            "scrollY": before_detail["y"],
            "reloadScroll": reload_scroll,
        }

    def community_history():
        clear_errors(cdp)
        navigate(cdp, base + "?c=suozhang")
        wait_for(cdp, "history.state?.route?.codex === 'suozhang'", "atlas before legacy link")
        navigate(cdp, base + "strings.html")
        hub = "location.pathname === '/' && history.state?.page === 'atlas' && history.state?.route?.codex === 'community'"
        wait_for(cdp, hub + " && document.querySelector('.hub-card .card-img')?.offsetWidth > 0", "old URL enters main gallery")
        parent = cdp.eval("history.state.id")
        cdp.eval("document.querySelector('.hub-card .card-img').click()")
        wait_for(cdp, "!document.querySelector('#lightbox').hidden && Boolean(history.state?.route?.entry)", "gallery detail")
        entry = cdp.eval("history.state.route.entry")
        wait_for(cdp, "history.state.parentId === " + js_string(parent), "detail pushed above gallery")
        reload(cdp)
        wait_for(cdp, "!document.querySelector('#lightbox').hidden && history.state?.route?.entry === " + js_string(entry), "gallery detail restored after reload")
        cdp.eval("history.back()")
        back_on_hub = hub + " && history.state.id === " + js_string(parent)
        wait_for(cdp, back_on_hub + " && document.querySelector('#lightbox').hidden", "back from gallery detail")

        for trigger, mask in [('#communityCodexActions [data-open-submit]', 'submitMask'),
                              ('#communityHubNav [data-my-submissions-open]', 'mySubmissionsPanel')]:
            cdp.eval("document.querySelector(" + js_string(trigger) + ").click()")
            wait_for(cdp, f"document.getElementById('{mask}')?.classList.contains('show') && history.state.layers.at(-1)?.id === '{mask}'",
                     f"{mask} opened as history layer")
            cdp.eval("history.back()")
            wait_for(cdp, back_on_hub + f" && !document.getElementById('{mask}').classList.contains('show')", f"back closes {mask}")

        cdp.eval("history.back()")
        wait_for(cdp, "history.state?.route?.codex === 'suozhang' && !document.body.classList.contains('community-view')", "legacy redirect left no extra history stop")
        check_no_errors(cdp)
        return {"legacy": "strings.html", "page": "atlas", "reloadedEntry": entry, "backTo": "suozhang"}

    def relay_favorite_find():
        # 仅在本次回归的独立 Chrome 资料里构造收藏。真实书目的尾部标题首批没有挂载。
        cdp.command("Emulation.setDeviceMetricsOverride", {
            "width": 320, "height": 568, "deviceScaleFactor": 2, "mobile": True,
        })
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('#masonry .card')", "favorite lookup fixture")
        source = json.loads((data_dir / "suozhang.json").read_text(encoding="utf-8"))
        chosen = {}
        for entry in source["entries"]:
            title = str(entry.get("title") or "").strip()
            if (not title or len(title) > 100 or not entry.get("id")
                    or entry.get("rating") not in (None, "", "general", "safe")
                    or any(str(s).lower() == "nsfw" for s in entry.get("path", []))):
                continue
            chosen.setdefault(title, "suozhang:" + entry["id"])
            if len(chosen) == 100:
                break
        if len(chosen) != 100:
            raise CheckFailed("Not enough distinct safe titles for the relay search fixture")
        cdp.eval("localStorage.setItem('fadian-onboarding-v1-done', '1'); "
                 "localStorage.setItem('fadian-tag-relay-rail','closed'); "
                 "localStorage.setItem('fadian-nsfw-ok','0'); "
                 "localStorage.removeItem('fadian-favs-v2'); localStorage.removeItem('fadian-favs-v2:signal'); "
                 "localStorage.setItem('fadian-favs'," + js_string(json.dumps(list(chosen.values()))) + ")")
        reload(cdp)
        wait_for(cdp, "!!document.querySelector('#masonry .card')", "favorite lookup ready")
        cdp.eval("document.querySelector('#tagRelayBtn').click()")
        wait_for(cdp, "!document.querySelector('#tagRelayRail').inert", "favorite lookup rail")
        cdp.eval("document.querySelector('#relayMobileSources').click()")
        # 抽屉按钮先于按需组件出现，等收藏页签真正挂载并可见后再点。
        wait_for(cdp, "document.querySelector('#relaySourceTabFavorites')?.getClientRects().length > 0", "favorite source tab ready")
        cdp.eval("document.querySelector('#relaySourceTabFavorites').click()")
        shelf = "document.querySelector('#relaySourceList')"
        wait_for(cdp, f"{shelf}.dataset.total==='100' && {shelf}.children.length>0", "favorite shelf loaded", timeout=18)
        title = next(reversed(chosen))
        visible = "Array.from(document.querySelectorAll('#relaySourceList .tag-relay-chip-name'), n=>n.textContent)"
        mounted = cdp.eval(visible)
        if not 0 < len(mounted) < len(chosen) or title in mounted:
            raise CheckFailed("Expected a title outside the shelf's initial DOM batch")
        cdp.eval("document.querySelector('#relayFavoriteFindBtn').click()")
        wait_for(cdp, "document.activeElement.id==='relayFavoriteQuery'", "favorite lookup focus")
        cdp.command("Input.insertText", {"text": title})
        wait_for(cdp, f"{visible}.includes({js_string(title)})", "unmounted favorite found")
        retained = cdp.eval("""(() => {
          const field = document.querySelector('#relayFavoriteQuery');
          field.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
          const keep = field.dispatchEvent(new KeyboardEvent('keydown', {
            key:'Escape', bubbles:true, cancelable:true, isComposing:true
          }));
          field.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}));
          return keep && document.activeElement === field && !document.querySelector('#relaySourceDrawer').hidden;
        })()""")
        if not retained:
            raise CheckFailed("Canceling text composition must not dismiss the favorites lookup or the drawer")
        if cdp.eval("document.documentElement.scrollWidth>innerWidth+1"):
            raise CheckFailed("Favorite lookup overflows the mobile viewport")
        for kind in ("keyDown", "keyUp"):
            cdp.command("Input.dispatchKeyEvent", {"type": kind, "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        wait_for(cdp, "document.querySelector('#relayFavoriteFind').hidden && !document.querySelector('#relaySourceDrawer').hidden"
                 " && document.activeElement.id==='relayFavoriteFindBtn' && " + shelf + ".dataset.total==='100'", "exit lookup only")
        check_no_errors(cdp)
        return {"favorites": len(chosen), "initiallyMounted": len(mounted), "tailFound": True}

    def tag_relay_retry():
        """An unavailable lazy view must not block editing, saving or a later retry."""
        cdp.command("Emulation.setDeviceMetricsOverride", {
            "width": 390, "height": 844, "deviceScaleFactor": 1, "mobile": True,
        })
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('.card')", "relay retry origin")
        cdp.eval("""localStorage.removeItem('fadian-tag-relay-v4'); localStorage.removeItem('fadian-tag-relay-v3');
          localStorage.setItem('fadian-relay-join','newline'); localStorage.setItem('fadian-relay-format','nai');
          localStorage.setItem('fadian-tag-relay-rail','closed'); localStorage.setItem('fadian-onboarding-v1-done','1'); true""")
        cdp.command("Network.enable")
        cdp.command("Network.setCacheDisabled", {"cacheDisabled": True})
        cdp.command("Network.setBlockedURLs", {"urls": ["*/assets/community/generated/relay.js*", "*/assets/dist/relay-*.js*"]})
        try:
            reload(cdp)
            wait_for(cdp, "!!document.querySelector('.card') && document.querySelector('#tagRelayRail').inert", "closed relay")
            if cdp.eval("!!document.querySelector('#relayPlanLane textarea, #relaySourceList, #relayOutputBoxes')"):
                raise CheckFailed("The closed relay built a workspace at startup")
            cdp.eval("document.querySelector('#tagRelayBtn').click(); true")
            wait_for(cdp, "!document.querySelector('#relayPanelRetry').hidden", "retry after failed import")
            cdp.eval("""window.relayField=document.querySelector('#relayEditorSurface-positive textarea');
              relayField.focus(); true""")
            cdp.command("Input.insertText", {"text": "retry, sky"})
            wait_for(cdp, """JSON.parse(localStorage.getItem('fadian-tag-relay-v4') || '{}').plans?.[0].positive.text==='retry, sky'
                     && !document.querySelector('#relayCopyPositive').disabled""", "save without Vue")
        finally:
            cdp.command("Network.setBlockedURLs", {"urls": []})
            cdp.command("Network.setCacheDisabled", {"cacheDisabled": False})
        # Hold the idle callback. Opening the drawer must not wait or bind a second copy later.
        cdp.eval("""window.relayIdle=[]; window.normalIdle=window.requestIdleCallback;
          window.requestIdleCallback=fn=>relayIdle.push(fn);
          document.querySelector('#relayPanelRetry').click(); true""")
        try:
            wait_for(cdp, "document.querySelectorAll('#relayBackupFile').length===1 && relayIdle.length>0",
                     "views loaded after retry")
            if cdp.eval("!!document.querySelector('#relaySourceList')"):
                raise CheckFailed("The hidden drawer occupied the opening frame")
            cdp.eval("""document.querySelector('#relayMobileSources').click();
              window.openedShelf=document.querySelector('#relaySourceList'); true""")
        finally:
            cdp.eval("""window.requestIdleCallback=normalIdle; relayIdle.forEach(fn=>fn({didTimeout:true,timeRemaining:()=>0})); true""")
        if not cdp.eval("""!!openedShelf && document.querySelector('#relaySourceList')===openedShelf
                       && !document.querySelector('#relaySourceDrawer').hidden"""):
            raise CheckFailed("The drawer must open immediately and survive delayed idle work")
        cdp.eval("document.querySelector('#relayMobileSources').click(); true")
        if not cdp.eval(r"""document.querySelector('#relayPositiveOutput')?.value==='retry,\nsky'
                 && relayField.value==='retry, sky' && relayField===document.querySelector('#relayEditorSurface-positive textarea')"""):
            raise CheckFailed("Retry must use the original textarea, saved text and join preference")
        cdp.eval("document.querySelector('#relayOutputMoreToggle').click(); document.querySelector('#relayHistoryToggle').click(); true")
        wait_for(cdp, "document.activeElement.id==='relayHistoryClose' && document.querySelector('#relayOutputMore').hidden",
                 "phone switches to history")
        for kind in ("keyDown", "keyUp"):
            cdp.command("Input.dispatchKeyEvent", {"type": kind, "key": "Escape", "code": "Escape"})
        wait_for(cdp, "document.querySelector('#relayCopyHistory').hidden && !document.querySelector('#tagRelayRail').inert"
                 " && document.activeElement.id==='relayOutputMoreToggle'", "escape only closes history")
        cdp.eval("history.back(); true")
        wait_for(cdp, "document.querySelector('#tagRelayRail').inert", "back closes the relay")
        cdp.eval("localStorage.removeItem('fadian-relay-join');localStorage.removeItem('fadian-relay-format');true")
        check_no_errors(cdp)
        return {"savedWithoutPanels": True, "editorPreserved": True, "historyFocus": True, "openedBeforeIdle": True}

    def tag_relay_panels():
        """Use only shipped UI actions. The same scenario runs on source and distribution."""
        cdp.command("Emulation.setDeviceMetricsOverride", {
            "width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": False,
        })
        navigate(cdp, base + "?codex=suozhang")
        wait_for(cdp, "!!document.querySelector('.card')", "relay panels origin")
        cdp.eval("""for (const key of ['fadian-tag-relay-v4', 'fadian-tag-relay-v3', 'fadian-relay-format', 'fadian-relay-join'])
          localStorage.removeItem(key);
          localStorage.setItem('fadian-tag-relay-rail','closed');
          localStorage.setItem('fadian-onboarding-v1-done','1'); true""")
        reload(cdp)
        wait_for(cdp, "!!document.querySelector('.card') && document.querySelector('#tagRelayRail').inert", "relay panels home")
        cdp.eval("""window.relayButton = id => document.getElementById('relay' + id);
          window.relayDisk = () => JSON.parse(localStorage.getItem('fadian-tag-relay-v4') || '{}');
          window.relayWrites = [];
          Object.defineProperty(navigator, 'clipboard', { configurable:true,
            value:{ writeText: async text => { relayWrites.push(text); } } });
          document.querySelector('#tagRelayBtn').click(); true""")
        wait_for(cdp, "!!relayButton('NewPlan') && !!relayButton('OutputToggle') && !!relayButton('ImportBackup')", "relay panels mounted")

        def click(name):
            cdp.eval(f"relayButton({js_string(name)}).click(); true")

        def key(name):
            for kind in ("keyDown", "keyUp"):
                cdp.command("Input.dispatchKeyEvent", {"type": kind, "key": name, "code": name})

        def enter(channel, text):
            cdp.eval(f"relayButton('EditorSurface-{channel}').querySelector('textarea').focus(); true")
            cdp.command("Input.insertText", {"text": text})

        enter("positive", "sky, sky, water")
        click("OutputToggle")
        wait_for(cdp, "!relayButton('OutputBoxes').hidden && relayButton('PositiveOutput').value==='sky, water'"
                 " && !relayButton('OutputNote').hidden && relayButton('CopyNegative').disabled", "relay duplicate summary")
        click("Dedupe")
        wait_for(cdp, "relayButton('PositiveOutput').value==='sky, sky, water' && relayButton('OutputNote').hidden", "relay dedupe off")
        click("Dedupe")
        for kind, value in (("format", "plain"), ("join", "newline")):
            cdp.eval(f"""document.querySelector('#tagRelayRail [data-{kind}][aria-checked=true]').focus(); true""")
            key("End")
            wait_for(cdp, f"document.activeElement.dataset.{kind}==='{value}' && document.activeElement.getAttribute('aria-checked')==='true'",
                     f"relay keyboard {kind}")
        click("EditorTab-negative")
        enter("negative", "blur")
        wait_for(cdp, "!relayButton('CopyNegative').disabled && relayButton('NegativeOutput').value==='blur'", "relay negative")
        for name, expected in (("CopyNegative", "blur"), ("CopyAll", "sky,\nwater\n\nNegative:\nblur")):
            click(name)
            wait_for(cdp, f"relayWrites.at(-1)==={js_string(expected)} && relayDisk().history?.length===relayWrites.length", name)
        click("HistoryToggle")
        wait_for(cdp, "relayButton('HistoryList').children.length===2 && relayButton('HistoryToggle').getAttribute('aria-expanded')==='true'",
                 "relay history")
        cdp.eval("document.querySelector('.tag-relay-history-actions button').click(); true")
        wait_for(cdp, "relayWrites.length===3 && relayWrites[1]===relayWrites[2] && relayDisk().history.length===2", "repeat copy")
        cdp.eval("document.querySelector('.tag-relay-history-actions button:last-child').click(); true")
        wait_for(cdp, "relayDisk().plans.length===2 && relayButton('CopyHistory').hidden && document.activeElement===relayButton('HistoryToggle')",
                 "restore history as new plan")
        cdp.eval("relayButton('PlanMenuBtn').focus(); true")
        key("ArrowDown")
        wait_for(cdp, "document.activeElement===relayButton('NewPlan')", "relay menu keyboard open")
        key("End")
        wait_for(cdp, "document.activeElement===relayButton('ImportBackup')", "relay menu backup")
        key("Escape")
        wait_for(cdp, "relayButton('PlanMenu').hidden && document.activeElement===relayButton('PlanMenuBtn')", "relay menu escape")
        click("PlanMenuBtn")
        click("NewPlan")
        wait_for(cdp, "document.activeElement===relayButton('InlineActionInput')", "new relay plan name")
        cdp.eval("relayButton('InlineActionInput').value='键盘方案'; true")
        click("InlineActionConfirm")
        wait_for(cdp, "relayDisk().plans.length===3 && relayButton('PlanPickerBtn').textContent.includes('键盘方案')"
                 " && !relayButton('PositiveOutput').value && relayButton('CopyAll').disabled", "new plan and empty output")
        click("PlanMenuBtn")
        click("DeletePlan")
        wait_for(cdp, "document.activeElement===relayButton('InlineActionCancel')", "delete focuses cancel")
        click("InlineActionCancel")
        if not cdp.eval("relayDisk().plans.length===3 && document.querySelectorAll('#relayBackupFile').length===1"):
            raise CheckFailed("Cancel must keep the draft and backup binding")
        check_no_errors(cdp)
        cdp.eval("document.querySelector('#tagRelayRailClose').click(); true")
        return {"plans": 3, "copies": 3, "history": 2, "keyboard": True}

    checks = [
        ("desktop home renders", desktop_load),
        ("Tag relay responsive layout", tag_relay_responsive),
        ("Tag relay Vue panels", tag_relay_panels),
        ("Tag relay panel retry", tag_relay_retry),
        ("announcements render", announcements_panel),
        ("feedback panel responsive", feedback_panel_responsive),
        ("feedback session", feedback_session),
        ("NEW update filter", new_update_filter),
        ("search highlights text", search_highlight),
        ("site search incomplete notice", site_search_incomplete_notice),
        ("browse result bar", browse_result_bar),
        ("blocking access and storage", blocking_access),
        ("stage2 controls", stage2_controls),
        ("stage3 first time", stage3_first_time),
        ("author search syntax", author_search),
        ("desktop search clear all", desktop_search_clear_all),
        ("copy card shows feedback", copy_card_feedback),
        ("double click card opens lightbox", card_double_click_lightbox),
        ("pack character prompts render", pack_character_prompts),
        ("entry deep-link opens lightbox", deep_link_lightbox),
        ("lightbox preserves scrolled page chrome", lightbox_scrolled_chrome),
        ("tag zh lightbox", tag_zh_lightbox),
        ("lightbox long prompt folds", lightbox_prompt_fold),
        ("lightbox shift range selection", lightbox_shift_selection),
        ("theme axes", theme_axes),
        ("page glow", page_glow),
        ("card depth", card_depth),
        ("no-original codex disables original UI", no_original_lightbox),
        ("random explore opens lightbox", random_explore),
        ("resume last browse", resume_browse),
        ("recent entry opens lightbox", recent_entry_lightbox),
        ("codex switch loads wardrobe", codex_switch),
        ("favorites view opens backup dialog", favorites_backup_entry),
        ("favorites backup retry and back", favorites_backup_retry),
        ("legacy codex aliases canonicalize", legacy_codex_alias_routes),
        ("NSFW toggle locks back", nsfw_toggle),
        ("mobile home renders", mobile_home),
        ("mobile card details and keyboard", mobile_card_details),
        ("mobile lightbox expands prompt details", mobile_lightbox_details),
        ("mobile lightbox interruptible gestures", mobile_lightbox_interruptions),
        ("mobile touch targets and text reader", mobile_touch_targets_reader),
        ("mobile persistent negative copy and organize", mobile_copy_and_organize),
        ("mobile atlas back stack", mobile_atlas_history),
        ("community internal back stack", community_history),
        ("Tag relay finds unmounted favorite", relay_favorite_find),
    ]
    if only:
        needles = only.casefold().split('|')
        checks = [(name, func) for name, func in checks if any(needle in name.casefold() for needle in needles)]
        if not checks:
            raise CheckFailed(f"No UI check matched --only={only!r}")
    for name, func in checks:
        # Hidden documents suppress media/animation callbacks. Keep the target
        # active so these foreground UI checks exercise their actual precondition.
        cdp.command("Page.bringToFront")
        # 单个标签页的历史上限是 50 条，全量跑到上限后，断言历史深度的用例不可能成立
        cdp.command("Page.resetNavigationHistory")
        run_check(results, name, func)
    return results


def write_report(out_dir: Path, base_url: str, results: list[dict]) -> None:
    report = {
        **summarize_results(results),
        "baseUrl": base_url,
        "generatedAt": _dt.datetime.now().isoformat(timespec="seconds"),
        "results": results,
    }
    (out_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = [
        "# UI Regression Report",
        "",
        f"- Base URL: `{base_url}`",
        f"- Generated: `{report['generatedAt']}`",
        f"- Result: `{report['status']}`",
        f"- Counts: `{json.dumps(report['counts'])}`",
        "",
        "| Check | Result | Details |",
        "| --- | --- | --- |",
    ]
    for item in results:
        status = item["status"]
        detail = item.get("error", item.get("detail"))
        if isinstance(detail, dict):
            small = {k: v for k, v in detail.items() if k != "screenshot"}
            detail_text = json.dumps(small, ensure_ascii=False)
        else:
            detail_text = str(detail)
        detail_text = detail_text.replace("|", "\\|")
        lines.append(f"| {item['name']} | {status} | {detail_text} |")
    screenshots = [r.get("detail", {}).get("screenshot") for r in results if r.get("ok") and isinstance(r.get("detail"), dict) and r["detail"].get("screenshot")]
    if screenshots:
        lines.extend(["", "## Screenshots", ""])
        for shot in screenshots:
            lines.append(f"- `{shot}`")
    (out_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Run headless UI regression checks for site/index.html")
    parser.add_argument("--base-url", help="Use an existing preview with the community API; default starts an isolated loopback preview")
    parser.add_argument("--data-dir", type=Path, help="Read-only atlas JSON directory used by the preview")
    parser.add_argument("--out-dir", default="", help="Output directory. Defaults to output/ui-regression/<timestamp>")
    parser.add_argument("--dist", action="store_true", help="Check the bundled scripts that production serves instead of the source modules")
    parser.add_argument("--keep-browser", action="store_true", help="Keep Chrome running after checks")
    parser.add_argument("--only", default="", help="Run checks whose names contain this text; separate several with |")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve() if args.out_dir else ROOT / "output" / "ui-regression" / now_stamp()
    out_dir.mkdir(parents=True, exist_ok=True)
    base_url = args.base_url.rstrip("/") + "/" if args.base_url else f"http://127.0.0.1:{find_free_port()}/"
    preview_proc = None
    chrome_proc = None
    cdp = None
    try:
        if args.base_url and not url_ok(base_url):
            raise CheckFailed(f"指定的预览服务未启动：{base_url}")
        preview_proc = start_preview(base_url, community=True, dist=args.dist)
        port = find_free_port()
        chrome_proc = start_chrome(out_dir, port)
        ws_url = page_ws_url(port, chrome_proc=chrome_proc)
        cdp = CDP(ws_url)
        disable_motion(cdp)
        results = run_suite(base_url, out_dir, cdp, only=args.only, data_dir=args.data_dir)
        write_report(out_dir, base_url, results)
        log("")
        log(f"Report: {out_dir / 'report.md'}")
        summary = summarize_results(results)
        log("Result: " + summary["status"])
        return summary["exitCode"]
    except Exception as exc:
        (out_dir / "fatal.txt").write_text(traceback.format_exc(), encoding="utf-8")
        log(f"[FATAL] {exc}")
        log(f"Output: {out_dir}")
        return 1
    finally:
        if cdp:
            cdp.close()
        if chrome_proc and not args.keep_browser:
            chrome_proc.terminate()
        if preview_proc:
            preview_proc.terminate()


if __name__ == "__main__":
    raise SystemExit(main())
