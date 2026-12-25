#!/usr/bin/env python3
"""本地夹具站：把网络噪声拿掉，只量浏览器栈自己的开销。

  /static   纯静态文章（无 JS）
  /js       正文由 XHR 回填（200ms 后）
  /slow     正文由 setTimeout 回填（800ms 后）
  /blank    空壳页（测风控/内容不足判据）
"""
import http.server, socketserver, sys

PARA = "这是一段用于性能夹具的正文，讲的是页面渲染完成之后文本应当出现的位置。" * 3

def article(extra=""):
    body = "".join(f"<p>{PARA}</p>" for _ in range(12))
    return f"<!doctype html><html><head><meta charset='utf-8'><title>夹具</title></head><body><article><h1>夹具文章</h1>{body}{extra}</article></body></html>"

JS_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div id=c>loading</div>
<script>setTimeout(function(){document.getElementById('c').innerText=%r;},200)</script></body></html>"""

SLOW_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div id=c>loading</div>
<script>setTimeout(function(){document.getElementById('c').innerText=%r;},800)</script></body></html>"""

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/static": html = article()
        elif p == "/js": html = JS_PAGE % ("".join(f"<p>{PARA}</p>" for _ in range(12)))
        elif p == "/slow": html = SLOW_PAGE % ("".join(f"<p>{PARA}</p>" for _ in range(12)))
        elif p == "/blank": html = "<!doctype html><html><body><div>请完成验证</div></body></html>"
        else: html = article()
        b = html.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

class S(socketserver.ThreadingTCPServer):
    allow_reuse_address = True

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    S(("127.0.0.1", port), H).serve_forever()
