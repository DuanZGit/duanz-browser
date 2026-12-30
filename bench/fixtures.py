#!/usr/bin/env python3
"""本地夹具站：把网络噪声拿掉，只量浏览器栈自己的开销 / 当 e2e 用例的靶子。

  /static   纯静态文章（无 JS）           /js       正文由 XHR 回填（200ms 后）
  /slow     正文由 setTimeout 回填（800ms） /blank    风控页（正文只有「请完成验证」）
  /noscript 正文旁带 <noscript> 假正文     /iframe   正文在子框架里（主文档是空壳）
  /shadow   正文在 shadow DOM 里           /codeframe 子框架里是 JS 代码（不该当正文）
  /404      404 状态 + 文章正文            /pdf      直接下载（application/pdf）
  /redir-file 302 → file:///etc/passwd（SSRF 重定向校验）
"""
import http.server, socketserver, sys

PARA = "这是一段用于性能夹具的正文，讲的是页面渲染完成之后文本应当出现的位置。"

def paras(n=12):
    # 每段加编号，避免正文抽取把重复段落去重后字符不足
    return "".join(f"<p>{PARA}（第{i + 1}段）{PARA}{PARA}</p>" for i in range(n))

def article(extra=""):
    body = paras(12)
    return f"<!doctype html><html><head><meta charset='utf-8'><title>夹具</title></head><body><article><h1>夹具文章</h1>{body}{extra}</article></body></html>"

JS_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div id=c>loading</div>
<script>setTimeout(function(){document.getElementById('c').innerText=%r;},200)</script></body></html>"""

SLOW_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div id=c>loading</div>
<script>setTimeout(function(){document.getElementById('c').innerText=%r;},800)</script></body></html>"""

NOSCRIPT_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><noscript>var FAKE_JS_MARKER = "%s";</noscript><article>%s</article></body></html>""" % (
    "x" * 200, paras(6))

IFRAME_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div>请稍候</div><iframe src="/iframe-body"></iframe></body></html>"""
IFRAME_BODY = article()

CODE_FRAME_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div>loading</div><iframe src="/codeframe-body"></iframe></body></html>"""
CODE_FRAME_BODY = "<!doctype html><html><body><pre>var a=function(){return {x:1,y:2};};function b(){for(var i=0;i<10;i++){a[i]=i&1;}}</pre></body></html>"

SHADOW_PAGE = """<!doctype html><html><head><meta charset='utf-8'></head><body><div id=host></div>
<script>
const r = document.getElementById('host').attachShadow({mode:'open'});
r.innerHTML = '<article>' + %s + '</article>';
</script></body></html>""" % repr(paras(12))

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, html, ctype="text/html; charset=utf-8"):
        b = html.encode() if isinstance(html, str) else html
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/static": self.send(200, article())
        elif p == "/js": self.send(200, JS_PAGE % paras(12))
        elif p == "/slow": self.send(200, SLOW_PAGE % paras(12))
        elif p == "/blank": self.send(200, "<!doctype html><html><body><div>请完成验证</div></body></html>")
        elif p == "/noscript": self.send(200, NOSCRIPT_PAGE)
        elif p == "/iframe": self.send(200, IFRAME_PAGE)
        elif p == "/iframe-body": self.send(200, IFRAME_BODY)
        elif p == "/codeframe": self.send(200, CODE_FRAME_PAGE)
        elif p == "/codeframe-body": self.send(200, CODE_FRAME_BODY)
        elif p == "/shadow": self.send(200, SHADOW_PAGE)
        elif p == "/cf": self.send(200, "<!doctype html><html><body><article><p>Performing security verification</p>" + paras(6) + "</article></body></html>")
        elif p == "/404": self.send(404, article())
        elif p == "/pdf": self.send(200, b"%PDF-1.4\n%fake pdf body\n", "application/pdf")
        elif p == "/redir-file":
            self.send_response(302); self.send_header("Location", "file:///etc/passwd"); self.send_header("Content-Length", "0"); self.end_headers()
        else: self.send(200, article())

class S(socketserver.ThreadingTCPServer):
    allow_reuse_address = True

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    S(("127.0.0.1", port), H).serve_forever()
