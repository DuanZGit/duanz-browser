#!/usr/bin/env python3
"""browser-httpd — 浏览器栈的轻量 HTTP 档：curl_cffi 抓页面（Chrome TLS 指纹）+ trafilatura 提正文。

听 127.0.0.1:8798：POST /read {urls,jobs,timeout}；GET /health。空闲 120s 自退（同 browser-worker）。
本进程在 browser-http.service（MemoryMax=512M）里，由 install.sh 装进独立 venv（requirements-http.txt）。
判据与 browser-worker.mjs 的 verdict 保持一致：风控标记（开头 3000 字）→ 风控页；有效字符 <200 → 内容不足。
"""
import json, os, re, sys, threading, time, unicodedata, warnings
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

warnings.filterwarnings("ignore", message=".*SOCKS support.*")
from curl_cffi import requests as creq
import trafilatura

PORT = int(os.environ.get("BROWSER_HTTP_PORT") or (sys.argv[1] if len(sys.argv) > 1 else 8798))
IDLE = float(os.environ.get("BROWSER_HTTP_IDLE_SECS") or 120)
# 与 browser-worker.mjs 的 MARKERS 保持一致（properties.mjs 会对照两边）
MARKERS = re.compile(
    r"百度安全验证|安全验证|安全限制|请求存在异常|暂时限制本次访问|IP at risk|访问过于频繁|"
    r"请输入验证码|请完成验证|Just a moment|Verify you are human|Access Denied|拒绝访问|40362|"
    r"unusual traffic|环境异常|Performing security verification|Additional Verification Required"
)
last = time.time()
t0 = time.time()


def effective_len(t):
    return sum(1 for ch in t if not (ch.isspace() or ch == "_" or unicodedata.category(ch)[0] in "NPS"))


def verdict(text):
    if not text:
        return "内容不足"
    if MARKERS.search(text[:3000]):
        return "风控页"
    return "内容不足" if effective_len(text) < 200 else "ok"


def fail(url, msg, started):
    return {"url": url, "engine": "http", "ok": False, "note": msg, "chars": 0,
            "ms": round((time.time() - started) * 1000), "text": ""}


def fetch(url, timeout=20):
    started = time.time()
    if urlparse(url).scheme not in ("http", "https"):
        return fail(url, "不支持的协议", started)
    try:
        r = creq.get(url, impersonate="chrome", timeout=timeout, allow_redirects=True)
        status, html = r.status_code, r.text
    except Exception as e:
        return fail(url, f"出错:{type(e).__name__}:{str(e)[:50]}".replace("\n", " "), started)
    try:
        txt = trafilatura.extract(html, include_comments=False) or ""
    except Exception:
        txt = ""
    note = verdict(txt)
    if status >= 400 and note == "ok":
        note = f"HTTP {status}"
    return {"url": url, "engine": "http", "ok": note == "ok", "note": note,
            "chars": len(txt.encode("utf-8")), "ms": round((time.time() - started) * 1000),
            "status": status, "text": txt}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def j(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        global last
        last = time.time()
        if self.path == "/health":
            return self.j({"ok": True, "uptime": round(time.time() - t0), "idleMs": IDLE * 1000})
        self.j({"error": "not found"}, 404)

    def do_POST(self):
        global last
        last = time.time()
        try:
            n = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self.j({"error": "bad json"}, 400)
        if self.path != "/read":
            return self.j({"error": "not found"}, 404)
        try:
            urls = [u for u in (body.get("urls") or []) if isinstance(u, str) and u]
            jobs = min(8, max(1, int(body.get("jobs") or 4)))
            timeout = min(60, max(3, int(body.get("timeout") or 20)))
            out = [None] * len(urls)
            idx, lock = [0], threading.Lock()

            def work():
                while True:
                    with lock:
                        i = idx[0]
                        idx[0] += 1
                    if i >= len(urls):
                        return
                    out[i] = fetch(urls[i], timeout)

            ths = [threading.Thread(target=work, daemon=True) for _ in range(min(jobs, len(urls)))]
            for t in ths:
                t.start()
            for t in ths:
                t.join()
            return self.j({"results": out})
        except Exception as e:
            return self.j({"error": str(e)[:200]}, 500)


def reaper():
    while True:
        time.sleep(5)
        if time.time() - last > IDLE:
            print("idle exit", flush=True)
            srv.shutdown()
            return


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    threading.Thread(target=reaper, daemon=True).start()
    print("ready", PORT, flush=True)
    srv.serve_forever()
