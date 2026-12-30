#!/usr/bin/env node
// browser-worker — 常驻进程：内存里握着 playwright（省掉每次 import 的 514ms），空闲 120s 自退。听 127.0.0.1:8797：
// POST /read {urls,jobs,wait,engine,fallback}；POST /render {url,allowPrivate,settleMs}；POST /shot {url,out,full,wait}；GET /health。
// 本进程在 browser-worker.service（MemoryMax=2G）里，chromium 继承同一 cgroup（I1）。
import http from "node:http";
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

enableCompileCache?.();
const isMain = !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const PORT = Number(process.env.BROWSER_WORKER_PORT || 8797), LP_PORT = Number(process.env.BROWSER_LP_PORT || 9223);
const HTTP_PORT = Number(process.env.BROWSER_HTTP_PORT || 8798);
const IDLE_MS = Number(process.env.BROWSER_WORKER_IDLE_MS || 120_000), LAUNCH = { headless: true, args: ["--no-sandbox"] };
const RENDER_MJS = process.env.BROWSER_RENDER_MJS || join(homedir(), "projects", "d-reach", "plugin", "scripts", "render.mjs");
const PW_CANDIDATES = ["playwright", join(homedir(), ".npm-global", "lib", "node_modules", "playwright", "index.mjs")];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), errStr = (e) => `出错:${e?.message ?? e}`.slice(0, 80);

// 判据（I5）：风控页标记在正文开头 3000 字内 → 风控页；去掉空白/数字/标点/符号后 <200 字 → 内容不足
const MARKERS = /百度安全验证|安全验证|安全限制|请求存在异常|暂时限制本次访问|IP at risk|访问过于频繁|请输入验证码|请完成验证|Just a moment|Verify you are human|Access Denied|拒绝访问|40362|unusual traffic|环境异常|Performing security verification|Additional Verification Required/;
export function verdict(text) {
  if (!text) return "内容不足";
  if (MARKERS.test(text.slice(0, 3000))) return "风控页";
  return text.replace(/[\s\p{N}\p{P}\p{S}_]/gu, "").length < 200 ? "内容不足" : "ok";
}

let pw = null;
async function loadPlaywright() {
  if (pw) return pw;
  let last;
  for (const c of PW_CANDIDATES) { try { return (pw = (await import(c.startsWith("/") ? pathToFileURL(c).href : c)).chromium); } catch (e) { last = e; } }
  throw new Error(`找不到 playwright：${last?.message ?? ""}`);
}
async function withBrowser(fn, opts = LAUNCH) {
  const b = await (await loadPlaywright()).launch(opts);
  try { return await fn(b); } finally { await b.close().catch(() => {}); }
}

// lightpanda serve（CDP 9223）：没起就拉起，断线重连
let lpBrowser = null;
const lpReady = () => fetch(`http://127.0.0.1:${LP_PORT}/json/version`, { signal: AbortSignal.timeout(300) }).then((r) => r.ok, () => false);
async function ensureLp() {
  if (lpBrowser?.isConnected?.()) return lpBrowser;
  const chromium = await loadPlaywright();
  if (!(await lpReady())) {
    execFile("systemctl", ["--user", "start", "lightpanda-serve.service"], { timeout: 5000 }, () => {});
    for (const deadline = Date.now() + 4000; !(await lpReady());) {
      if (Date.now() > deadline) throw new Error("lightpanda serve 起不来");
      await sleep(60);
    }
  }
  lpBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${LP_PORT}`);
  lpBrowser.on?.("disconnected", () => (lpBrowser = null));
  return lpBrowser;
}

// 轻量 HTTP 档（browser-http.service，127.0.0.1:8798）：curl_cffi + trafilatura，空闲 120s 自退
const httpReady = () => fetch(`http://127.0.0.1:${HTTP_PORT}/health`, { signal: AbortSignal.timeout(300) }).then((r) => r.ok, () => false);
async function ensureHttp() {
  if (await httpReady()) return true;
  const started = await new Promise((resolve) => execFile("systemctl", ["--user", "start", "browser-http.service"], { timeout: 5000 }, (err) => resolve(!err)));
  if (!started) return false;
  for (const deadline = Date.now() + 4000; !(await httpReady());) {
    if (Date.now() > deadline) return false;
    await sleep(60);
  }
  return true;
}
async function httpRead(urls, jobs) {
  const fail = (note) => urls.map((url) => ({ url, engine: "http", ok: false, note, chars: 0, ms: 0, text: "" }));
  if (!(await ensureHttp())) return fail("出错:http 服务不可用");
  try {
    const r = await fetch(`http://127.0.0.1:${HTTP_PORT}/read`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls, jobs, timeout: 20 }),
      signal: AbortSignal.timeout(300_000),
    });
    if (!r.ok) return fail(`出错:HTTP ${r.status}`);
    const j = await r.json();
    return urls.map((url, k) => {
      const x = j.results?.[k] ?? {};
      return { url, engine: "http", ok: !!x.ok, note: x.note || "内容不足", chars: x.chars || 0, ms: x.ms || 0, text: x.text || "" };
    });
  } catch (e) { return fail(errStr(e)); }
}

// 轮询到正文就绪：每 30ms 看 innerText 是否过判据，超时即止
async function pollText(page, deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  let text = "", note = "内容不足";
  for (;;) {
    try { text = await page.evaluate(() => (document.body ? document.body.innerText || "" : "")); } catch { text = ""; }
    note = verdict(text);
    if (note !== "内容不足" || Date.now() > deadline) return { text, note };
    await page.waitForTimeout(30);
  }
}

async function lpRead(browser, url, deadlineMs) {
  const t0 = Date.now();
  let page;
  try {
    // lightpanda 同时只允许一个 context（newContext 并发报错）→ 共用默认 context、每 URL 一个 page
    const ctx = browser.contexts?.()[0] ?? (await browser.newContext());
    page = await ctx.newPage();
    // commit = 响应头到就返回，不等 load（sina load 要 8.5s，commit 40ms）
    await page.goto(url, { waitUntil: "commit", timeout: 15_000 }).catch(() => {});
    const { text, note } = await pollText(page, deadlineMs);
    return { engine: "lp", ok: note === "ok", note, chars: Buffer.byteLength(text), ms: Date.now() - t0, text };
  } catch (e) { return { engine: "lp", ok: false, note: errStr(e), chars: 0, ms: Date.now() - t0, text: "" }; }
  finally { await page?.close().catch(() => {}); }
}

// Chrome 回落：一个浏览器进程，每 URL 独立 context，并行 jobs 个
function chromeRead(urls, deadlineMs, jobs) {
  return withBrowser(async (browser) => {
    const out = new Array(urls.length);
    let i = 0;
    const one = async () => {
      while (i < urls.length) {
        const k = i++, url = urls[k], t0 = Date.now();
        let ctx;
        try {
          ctx = await browser.newContext({ locale: "zh-CN", timezoneId: "Asia/Shanghai", viewport: { width: 1440, height: 900 } });
          const page = await ctx.newPage();
          await page.goto(url, { timeout: 30_000, waitUntil: "domcontentloaded" });
          const { text, note } = await pollText(page, Math.max(deadlineMs, 2000));
          out[k] = { engine: "chrome", ok: note === "ok", note, chars: Buffer.byteLength(text), ms: Date.now() - t0, text };
        } catch (e) { out[k] = { engine: "chrome", ok: false, note: errStr(e), chars: 0, ms: Date.now() - t0, text: "" }; }
        finally { await ctx?.close().catch(() => {}); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, urls.length) }, one));
    return out;
  });
}

export async function handleRead(body) {
  const urls = Array.isArray(body.urls) ? body.urls.filter(Boolean) : [];
  const wait = Number(body.wait) > 0 ? Number(body.wait) : 1500, jobs = Math.max(1, Number(body.jobs) || 4), engine = body.engine || "";
  if (!urls.length) return { results: [] };
  const out = new Array(urls.length), prevs = urls.map(() => []);
  const setOut = (k, r) => {
    const trail = prevs[k].map((p) => `${p.engine}:${p.note}`).join(" → ");
    out[k] = { ...r, url: urls[k], trail, ms: r.ms + prevs[k].reduce((s, p) => s + p.ms, 0) };
  };
  const advance = (k, r) => prevs[k].push({ engine: r.engine, note: r.note, ms: r.ms });
  const all = urls.map((_, k) => k);
  const runLp = async (ks) => {
    const browser = await ensureLp(), res = new Array(ks.length);
    let i = 0;
    const worker = async () => { while (i < ks.length) { const j = i++; res[j] = await lpRead(browser, urls[ks[j]], wait); } };
    await Promise.all(Array.from({ length: Math.min(jobs, ks.length) }, worker));
    return res;
  };
  const runChrome = (ks) => chromeRead(ks.map((k) => urls[k]), wait, Math.min(jobs, 3));
  if (engine === "http") {
    (await httpRead(urls, jobs)).forEach((r, k) => setOut(k, r));
  } else if (engine === "lp") {
    (await runLp(all)).forEach((r, k) => setOut(k, r));
  } else if (engine === "chrome") {
    (await runChrome(all)).forEach((r, k) => setOut(k, r));
  } else {
    // 默认链：http（curl_cffi+trafilatura）→ lp → chrome；--no-fallback 只停掉最后的 chrome
    const hres = await httpRead(urls, jobs);
    hres.forEach((r, k) => setOut(k, r));
    let pending = all.filter((k) => !hres[k].ok);
    if (pending.length) {
      pending.forEach((k) => advance(k, hres[k]));
      const lres = await runLp(pending), next = [];
      pending.forEach((k, j) => {
        setOut(k, lres[j]);
        if (!lres[j].ok) { advance(k, lres[j]); next.push(k); }
      });
      pending = next;
    }
    if (pending.length && body.fallback !== false) {
      const cres = await runChrome(pending);
      pending.forEach((k, j) => setOut(k, cres[j]));
    }
  }
  return { results: out.map((r) => ({ url: r.url, engine: r.engine, ok: !!r.ok, note: r.note, chars: r.chars, ms: r.ms, trail: r.trail || "", text: r.text })) };
}

let renderPageFn = null;
export async function handleRender(body) {
  if (!body.url) return { ok: false, err: "no_url" };
  if (!renderPageFn) {
    if (!existsSync(RENDER_MJS)) return { ok: false, err: `找不到 ${RENDER_MJS}` };
    renderPageFn = (await import(pathToFileURL(RENDER_MJS).href)).renderPage;
  }
  return withBrowser((b) => renderPageFn(b, body.url, { allowPrivate: !!body.allowPrivate, settleMs: Number(body.settleMs) || 1200 }));
}

export async function handleShot(body) {
  const { url, out, full } = body;
  if (!url || !out) return { ok: false, err: "需要 url 和 out" };
  const t0 = Date.now();
  try {
    return await withBrowser(async (browser) => {
      const ctx = await browser.newContext({ locale: "zh-CN", viewport: { width: 1440, height: 900 } }), page = await ctx.newPage();
      await page.goto(url, { waitUntil: "load", timeout: 25_000 });
      // 正文过判据就拍（静态页 ~30ms），否则等到 wait 截止（默认 1200，JS 回填的页能拍到）
      const { note } = await pollText(page, Number(body.wait) > 0 ? Number(body.wait) : 1200);
      await page.screenshot({ path: out, fullPage: !!full });
      return { ok: true, ms: Date.now() - t0, note, bytes: statSync(out).size };
    });
  } catch (e) { return { ok: false, ms: Date.now() - t0, err: String(e?.message ?? e).slice(0, 200) }; }
}

if (isMain) {
  let lastActivity = Date.now();
  const handlers = { "/read": handleRead, "/render": handleRender, "/shot": handleShot };
  const server = http.createServer(async (req, res) => {
    lastActivity = Date.now();
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { ok: true, lp: await lpReady(), pw: !!pw, uptime: Math.round(process.uptime()), idleMs: IDLE_MS });
      if (req.method !== "POST") return send(404, { ok: false, err: "not found" });
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const h = handlers[req.url];
      return h ? send(200, await h(raw ? JSON.parse(raw) : {})) : send(404, { ok: false, err: "not found" });
    } catch (e) { send(500, { ok: false, err: String(e?.message ?? e).slice(0, 300) }); }
  });
  server.listen(PORT, "127.0.0.1", () => loadPlaywright().catch(() => {}));
  setInterval(() => { if (Date.now() - lastActivity > IDLE_MS) { server.close(); process.exit(0); } }, 10_000).unref?.();
}
