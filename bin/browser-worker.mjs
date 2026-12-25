#!/usr/bin/env node
/**
 * browser-worker — 浏览器栈的常驻进程：内存里一直握着 playwright，省掉每次调用
 * 重新 import playwright（实测 514ms）和重新起 node 的开销。
 *
 * 为什么要有它：性能线目标是 read < 0.8s / render < 1.0s / shot < 1.5s / 热调用 < 0.2s，
 * 冷进程光 import 就 0.5s，达不到；同时 lightpanda serve 常驻后本地页 50ms 就能出正文。
 *
 * 用法：由 `browser` 门面按需拉起（systemctl --user start browser-worker.service），
 * 空闲 120s 自己退出。听 127.0.0.1:8797：
 *   POST /read   {urls, jobs, wait, engine, fallback}  → {results:[{url,engine,ok,note,chars,ms,trail,text}]}
 *   POST /render {url, allowPrivate}                  → render.mjs 的结果对象
 *   POST /shot   {url, out, full}                     → {ok, ms, bytes}
 *   GET  /health                                      → {ok, lp, pw, uptime}
 *
 * 内存：本进程在 browser-worker.service（MemoryMax=2G）里，它起的 chromium 子进程继承
 * 同一个 cgroup，所以不需要再套 browser-cap（隐式不变量：浏览器内核都在 2G 上限内）。
 */
import http from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

enableCompileCache?.();

const PORT = Number(process.env.BROWSER_WORKER_PORT || 8797);
const HOST = "127.0.0.1";
const LP_PORT = Number(process.env.BROWSER_LP_PORT || 9223);
const IDLE_MS = Number(process.env.BROWSER_WORKER_IDLE_MS || 120_000);
const RENDER_MJS =
  process.env.BROWSER_RENDER_MJS ||
  join(homedir(), "projects", "d-reach", "plugin", "scripts", "render.mjs");
const PW_CANDIDATES = [
  "playwright",
  join(homedir(), ".npm-global", "lib", "node_modules", "playwright", "index.mjs"),
];

// ── 判据：与旧 webread-check.py 同一套（风控页标记 / 去掉结构后少于 200 字=内容不足） ──
const MARKERS =
  /百度安全验证|安全验证|安全限制|请求存在异常|暂时限制本次访问|IP at risk|访问过于频繁|请输入验证码|请完成验证|Just a moment|Verify you are human|Access Denied|拒绝访问|40362|unusual traffic/;

/** 判据：返回 "ok" | "风控页" | "内容不足"。中文按字母算，所以用 Unicode 类而不是 \W。 */
function verdict(text) {
  if (!text) return "内容不足";
  if (MARKERS.test(text.slice(0, 3000))) return "风控页";
  const meaningful = text.replace(/[\s\p{N}\p{P}\p{S}_]/gu, "").length;
  return meaningful < 200 ? "内容不足" : "ok";
}

let pw = null; // playwright 模块（进程内只 import 一次）
async function loadPlaywright() {
  if (pw) return pw;
  let last;
  for (const c of PW_CANDIDATES) {
    try {
      const spec = c.startsWith("/") ? pathToFileURL(c).href : c;
      pw = (await import(spec)).chromium;
      return pw;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`找不到 playwright：${last?.message ?? ""}`);
}

// ── lightpanda serve（CDP 9223）：没起就 systemctl 拉起，连接断了就重连 ──
let lpBrowser = null;
async function lpReady() {
  try {
    const r = await fetch(`http://127.0.0.1:${LP_PORT}/json/version`, {
      signal: AbortSignal.timeout(300),
    });
    return r.ok;
  } catch {
    return false;
  }
}
function startLpService() {
  return new Promise((resolve) => {
    execFile(
      "systemctl",
      ["--user", "start", "lightpanda-serve.service"],
      { timeout: 5000 },
      () => resolve(),
    );
  });
}
async function ensureLp() {
  if (lpBrowser?.isConnected?.()) return lpBrowser;
  const chromium = await loadPlaywright();
  if (!(await lpReady())) {
    await startLpService();
    const deadline = Date.now() + 4000;
    while (!(await lpReady())) {
      if (Date.now() > deadline) throw new Error("lightpanda serve 起不来");
      await new Promise((r) => setTimeout(r, 60));
    }
  }
  lpBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${LP_PORT}`);
  lpBrowser.on?.("disconnected", () => (lpBrowser = null));
  return lpBrowser;
}

/** 轮询到正文就绪：先 commit 返回（不等 load），再每 30ms 看 innerText 是否过判据。 */
async function pollText(page, deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  let text = "";
  let note = "内容不足";
  while (true) {
    try {
      text = await page.evaluate(() =>
        document.body ? document.body.innerText || "" : "",
      );
    } catch {
      text = "";
    }
    note = verdict(text);
    if (note !== "内容不足") break;
    if (Date.now() > deadline) break;
    await page.waitForTimeout(30);
  }
  return { text, note };
}

async function lpRead(browser, url, deadlineMs) {
  const t0 = Date.now();
  let page;
  try {
    // lightpanda 同一时刻只允许一个 browser context（实测 newContext 并发报
    // "Cannot have more than one browser context at a time"）—— 共用默认 context，
    // 每 URL 一个 page，并发照样跑得动（实测 4 页并发 90ms）
    const ctx = browser.contexts?.()[0] ?? (await browser.newContext());
    page = await ctx.newPage();
    // commit = 响应头到就返回，不等 load（sina 等 load 要 8.5s，commit 只要 40ms）
    await page.goto(url, { waitUntil: "commit", timeout: 15_000 }).catch(() => {});
    const { text, note } = await pollText(page, deadlineMs);
    return {
      engine: "lp",
      ok: note === "ok",
      note,
      chars: Buffer.byteLength(text),
      ms: Date.now() - t0,
      text,
    };
  } catch (e) {
    return { engine: "lp", ok: false, note: `出错:${e?.message ?? e}`.slice(0, 80), chars: 0, ms: Date.now() - t0, text: "" };
  } finally {
    await page?.close().catch(() => {});
  }
}

/** Chrome 回落：一个浏览器进程，每 URL 独立 context，并行 jobs 个。 */
async function chromeRead(urls, deadlineMs, jobs) {
  const chromium = await loadPlaywright();
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const sem = { n: Math.max(1, jobs) };
  const queue = [];
  const release = () => {
    const next = queue.shift();
    if (next) next();
    else sem.n++;
  };
  const acquire = () =>
    sem.n > 0 ? (sem.n--, Promise.resolve()) : new Promise((r) => queue.push(r));

  const one = async (url) => {
    await acquire();
    const t0 = Date.now();
    let ctx;
    try {
      ctx = await browser.newContext({
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      await page.goto(url, { timeout: 30_000, waitUntil: "domcontentloaded" });
      const { text, note } = await pollText(page, Math.max(deadlineMs, 2000));
      return { engine: "chrome", ok: note === "ok", note, chars: Buffer.byteLength(text), ms: Date.now() - t0, text };
    } catch (e) {
      return { engine: "chrome", ok: false, note: `出错:${e?.message ?? e}`.slice(0, 80), chars: 0, ms: Date.now() - t0, text: "" };
    } finally {
      await ctx?.close().catch(() => {});
      release();
    }
  };
  try {
    return await Promise.all(urls.map(one));
  } finally {
    await browser.close().catch(() => {});
  }
}

async function handleRead(body) {
  const urls = Array.isArray(body.urls) ? body.urls.filter(Boolean) : [];
  const wait = Number(body.wait) > 0 ? Number(body.wait) : 1500;
  const jobs = Math.max(1, Number(body.jobs) || 4);
  const engine = body.engine || "";
  const fallback = body.fallback !== false;
  if (!urls.length) return { results: [] };

  const out = new Array(urls.length);
  if (engine !== "chrome") {
    const browser = await ensureLp();
    // 并发受 jobs 限制；lightpanda 一连接多 context
    let i = 0;
    const worker = async () => {
      while (i < urls.length) {
        const k = i++;
        out[k] = await lpRead(browser, urls[k], wait);
        out[k].url = urls[k];
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, urls.length) }, worker));
  }

  if (engine !== "lp" && fallback) {
    const need = [];
    urls.forEach((u, k) => {
      if (engine === "chrome" || !out[k] || !out[k].ok) need.push(k);
    });
    if (need.length) {
      const res = await chromeRead(need.map((k) => urls[k]), wait, Math.min(jobs, 3));
      need.forEach((k, j) => {
        const prev = out[k];
        const r = { ...res[j], url: urls[k] };
        r.trail = prev ? `lp:${prev.note} → chrome` : "";
        r.ms += prev ? prev.ms : 0;
        out[k] = r;
      });
    }
  }

  return {
    results: out.map((r) => ({
      url: r.url,
      engine: r.engine,
      ok: !!r.ok,
      note: r.note,
      chars: r.chars,
      ms: r.ms,
      trail: r.trail || "",
      text: r.text,
    })),
  };
}

let renderPageFn = null;
async function handleRender(body) {
  const url = body.url;
  if (!url) return { ok: false, err: "no_url" };
  if (!renderPageFn) {
    if (!existsSync(RENDER_MJS)) return { ok: false, err: `找不到 ${RENDER_MJS}` };
    const mod = await import(pathToFileURL(RENDER_MJS).href);
    renderPageFn = mod.renderPage;
  }
  const chromium = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  try {
    return await renderPageFn(browser, url, {
      allowPrivate: !!body.allowPrivate,
      settleMs: Number(body.settleMs) || 1200,
    });
  } finally {
    await browser.close().catch(() => {});
  }
}

async function handleShot(body) {
  const { url, out, full } = body;
  if (!url || !out) return { ok: false, err: "需要 url 和 out" };
  const t0 = Date.now();
  const chromium = await loadPlaywright();
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const ctx = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 25_000 });
    // 自适应：正文过判据就拍（静态页 ~30ms），否则等到 1200ms 截止（JS 延迟回填的页能拍到）
    const { note } = await pollText(page, Number(body.wait) > 0 ? Number(body.wait) : 1200);
    await page.screenshot({ path: out, fullPage: !!full });
    return { ok: true, ms: Date.now() - t0, note, bytes: (await import("node:fs")).statSync(out).size };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, err: String(e?.message ?? e).slice(0, 200) };
  } finally {
    await browser.close().catch(() => {});
  }
}

// ── HTTP 壳 + 空闲退出 ──
let lastActivity = Date.now();
const touch = () => (lastActivity = Date.now());

const server = http.createServer(async (req, res) => {
  touch();
  const send = (code, obj) => {
    const s = JSON.stringify(obj);
    res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
    res.end(s);
  };
  try {
    if (req.method === "GET" && req.url === "/health") {
      return send(200, {
        ok: true,
        lp: await lpReady(),
        pw: !!pw,
        uptime: Math.round(process.uptime()),
        idleMs: IDLE_MS,
      });
    }
    if (req.method !== "POST") return send(404, { ok: false, err: "not found" });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === "/read") return send(200, await handleRead(body));
    if (req.url === "/render") return send(200, await handleRender(body));
    if (req.url === "/shot") return send(200, await handleShot(body));
    return send(404, { ok: false, err: "not found" });
  } catch (e) {
    send(500, { ok: false, err: String(e?.message ?? e).slice(0, 300) });
  }
});

server.listen(PORT, HOST, () => {
  // 启动就把 playwright import 进来，第一条请求不用付 500ms
  loadPlaywright().catch(() => {});
});

setInterval(() => {
  if (Date.now() - lastActivity > IDLE_MS) {
    server.close();
    process.exit(0);
  }
}, 10_000).unref?.();
