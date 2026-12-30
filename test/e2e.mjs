#!/usr/bin/env node
// 端到端验收：真浏览器（Lightpanda + Chromium）+ 本地夹具站，覆盖 15 条历史 bug 的回归路径与 I1–I9 的运行态证据。
// 前提：已跑 install.sh 且 browser-worker 已重启。运行：node test/e2e.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = os.homedir();
const BROWSER = path.join(HOME, ".pi/agent/bin/browser");
const PORT = 8792, BASE = `http://127.0.0.1:${PORT}`;
const fixtures = spawn("python3", [path.join(ROOT, "bench/fixtures.py"), String(PORT)], { stdio: "ignore" });
process.on("exit", () => fixtures.kill());

let pass = 0, fail = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); } };
const run = (args, opts = {}) => {
  const r = spawnSync(BROWSER, args, { encoding: "utf8", timeout: 60_000, ...opts });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const readJson = (url, extra = []) => {
  const r = run(["read", "--json", ...extra, url]);
  assert.equal(r.code, 0, `read 退出码 ${r.code}: ${r.err}`);
  return r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
};
const render = (url, extra = []) => {
  const r = run(["render", ...extra, url]);
  assert.equal(r.code, 0, `render 退出码 ${r.code}: ${r.err}`);
  return JSON.parse(r.out.split("\n").pop());
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 等夹具站起来
for (let i = 0; i < 100; i++) {
  try { const r = await fetch(`${BASE}/static`); if (r.ok) break; } catch {}
  await sleep(50);
}

await test("read 静态页：http 轻量档、ok、正文进 text", () => {
  const [r] = readJson(`${BASE}/static`);
  assert.equal(r.ok, true, r.note);
  assert.equal(r.engine, "http");
  assert.ok(r.chars > 2000, `chars=${r.chars}`);
  assert.match(r.text, /夹具文章/);
});
await test("read --engine lp 静态页：Lightpanda 通道仍可用", () => {
  const [r] = readJson(`${BASE}/static`, ["--engine", "lp"]);
  assert.equal(r.ok, true, r.note);
  assert.equal(r.engine, "lp");
  assert.match(r.text, /夹具文章/);
});
await test("read JS 回填页：http 不足 → 回落 lp 等正文出现", () => {
  const [r] = readJson(`${BASE}/js`, ["--wait", "2000"]);
  assert.equal(r.ok, true, r.note);
  assert.equal(r.engine, "lp");
  assert.match(r.trail, /^http:/);
  assert.match(r.text, /夹具文章|这是一段用于性能夹具/);
});
await test("read --engine http 强制轻量档", () => {
  const [r] = readJson(`${BASE}/static`, ["--engine", "http"]);
  assert.equal(r.engine, "http");
  assert.equal(r.ok, true, r.note);
});
await test("read --engine http 云盾验证页判风控页", () => {
  const [r] = readJson(`${BASE}/cf`, ["--engine", "http"]);
  assert.equal(r.engine, "http");
  assert.equal(r.ok, false);
  assert.equal(r.note, "风控页");
});
await test("read --file 批量清单", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "urls-")), "urls.txt");
  fs.writeFileSync(f, `# 注释\n${BASE}/static\n${BASE}/static\n`);
  const r = run(["read", "--json", "--file", f]);
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
  assert.equal(r.code, 0, r.err);
  const rs = r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rs.length, 2);
  assert.ok(rs.every((x) => x.ok));
});
await test("read 批量 --jobs 2 一次调用 3 个 URL", () => {
  const r = run(["read", "--json", "--jobs", "2", "--wait", "2000", `${BASE}/static`, `${BASE}/js`, `${BASE}/static`]);
  assert.equal(r.code, 0, r.err);
  const rs = r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rs.length, 3);
  assert.ok(rs.every((x) => x.ok), JSON.stringify(rs.map((x) => x.note)));
});
await test("read 风控页：note=风控页 且不回落（--engine lp --no-fallback）", () => {
  const [r] = readJson(`${BASE}/blank`, ["--engine", "lp", "--no-fallback"]);
  assert.equal(r.ok, false);
  assert.equal(r.note, "风控页");
  assert.equal(r.engine, "lp");
});
await test("read --engine chrome --no-fallback 不崩（回归：旧版结果全 undefined）", () => {
  const [r] = readJson(`${BASE}/static`, ["--engine", "chrome", "--no-fallback"]);
  assert.equal(r.engine, "chrome");
  assert.equal(r.ok, true, r.note);
  assert.match(r.text, /夹具文章/);
});
await test("render 静态页：ok + 文本 + httpStatus 200", () => {
  const r = render(`${BASE}/static`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.equal(r.httpStatus, 200);
  assert.match(r.text, /夹具文章/);
  assert.ok(r.chars > 1000);
});
await test("render 私网地址默认被 SSRF 拦", () => {
  const r = render(`${BASE}/static`);
  assert.equal(r.ok, false);
  assert.match(r.err, /SSRF_BLOCKED/);
});
await test("render /noscript：noscript 里的假 JS 不当正文", () => {
  const r = render(`${BASE}/noscript`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.doesNotMatch(r.text, /FAKE_JS_MARKER/);
  assert.match(r.text, /这是一段用于性能夹具/);
});
await test("render /iframe：子框架正文被接上", () => {
  const r = render(`${BASE}/iframe`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.match(r.text, /夹具文章/);
});
await test("render /shadow：shadow DOM 正文被接上", () => {
  const r = render(`${BASE}/shadow`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.match(r.text, /这是一段用于性能夹具/);
});
await test("render /codeframe：JS 代码子框架不当正文", () => {
  const r = render(`${BASE}/codeframe`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.doesNotMatch(r.text, /function b\(\)/);
});
await test("render /404：httpStatus 404 可见", () => {
  const r = render(`${BASE}/404`, ["--allow-private"]);
  assert.equal(r.ok, true, r.err);
  assert.equal(r.httpStatus, 404);
});
await test("render /pdf：直链下载判 NOT_A_PAGE", () => {
  const r = render(`${BASE}/pdf`, ["--allow-private"]);
  assert.equal(r.ok, false);
  assert.match(r.err, /NOT_A_PAGE/);
});
await test("render /redir-file：302→file:// 被逐跳拦截且不泄漏 /etc/passwd", () => {
  const r = render(`${BASE}/redir-file`, ["--allow-private"]);
  assert.equal(r.ok, false);
  // 逐跳 route 拦截或 Chromium 自身 ERR_UNSAFE_REDIRECT 都算拦住；关键是不泄漏目标文件
  assert.match(r.err, /SSRF_BLOCKED|ERR_UNSAFE_REDIRECT/);
  assert.doesNotMatch(JSON.stringify(r), /root:/);
});
await test("shot：输出 PNG", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "shot-")), "a.png");
  const r = run(["shot", `${BASE}/static`, out]);
  assert.equal(r.code, 0, r.err);
  const buf = fs.readFileSync(out);
  assert.equal(buf.subarray(0, 4).toString("hex"), "89504e47");
  assert.ok(buf.length > 1000, `bytes=${buf.length}`);
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
});

// ── 运行态不变量 ──
await test("I1 browser-cap：清 DBUS + 实际落在 MemoryMax=2G 的 scope", () => {
  const r = run(["cap", "sh", "-c", 'echo "DBUS=${DBUS_SESSION_BUS_ADDRESS:-unset}"; cg=$(awk -F: "{print \\$3}" /proc/self/cgroup); echo "CG=$cg"; cat "/sys/fs/cgroup$cg/memory.max"']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /DBUS=unset/);
  assert.match(r.out, /CG=.*run-.*\.scope/);
  assert.match(r.out, /^2147483648$/m);
});
await test("I1 browser-worker 单元 MemoryMax=2G 且 worker 在跑", () => {
  const show = spawnSync("systemctl", ["--user", "show", "browser-worker.service", "-p", "MemoryMax", "-p", "ActiveState"], { encoding: "utf8" }).stdout;
  assert.match(show, /MemoryMax=2147483648/);
  assert.match(show, /ActiveState=active/);
});
await test("I8/I2 安装态与仓库一致，旧 chrome-headless-nosandbox 已删", () => {
  const pairs = [
    ["bin/browser", ".pi/agent/bin/browser"], ["bin/browser-worker.mjs", ".pi/agent/bin/browser-worker.mjs"],
    ["bin/browser-httpd.py", ".pi/agent/bin/browser-httpd.py"],
    ["bin/browser-cap", ".local/bin/browser-cap"], ["bin/chromium", ".local/bin/chromium"],
    ["bin/browser-use", ".local/bin/browser-use"], ["bin/browser-use-idle-reaper", ".local/bin/browser-use-idle-reaper"],
    ["notes/notes.mjs", ".pi/agent/browser-learnings/notes.mjs"],
    ["systemd/browser-worker.service", ".config/systemd/user/browser-worker.service"],
    ["systemd/browser-http.service", ".config/systemd/user/browser-http.service"],
    ["systemd/lightpanda-serve.service", ".config/systemd/user/lightpanda-serve.service"],
    ["systemd/browser-use-idle-reaper.service", ".config/systemd/user/browser-use-idle-reaper.service"],
    ["systemd/browser-use-idle-reaper.timer", ".config/systemd/user/browser-use-idle-reaper.timer"],
  ];
  for (const [src, dst] of pairs)
    assert.equal(fs.readFileSync(path.join(ROOT, src), "utf8"), fs.readFileSync(path.join(HOME, dst), "utf8"), dst);
  assert.equal(fs.existsSync(path.join(HOME, ".local/bin/chrome-headless-nosandbox")), false);
});
await test("I9 idle reaper timer active", () => {
  const r = spawnSync("systemctl", ["--user", "is-active", "browser-use-idle-reaper.timer"], { encoding: "utf8" });
  assert.equal(r.stdout.trim(), "active");
});
await test("HTTP 档：单元 512M 上限、在跑、依赖可 import", () => {
  const show = spawnSync("systemctl", ["--user", "show", "browser-http.service", "-p", "MemoryMax", "-p", "ActiveState"], { encoding: "utf8" }).stdout;
  assert.match(show, /MemoryMax=536870912/);
  assert.match(show, /ActiveState=active/);
  const py = path.join(HOME, ".local/share/browser-http/venv/bin/python");
  const r = spawnSync(py, ["-c", "import curl_cffi, trafilatura"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
await test("browser info 能跑（内核/profile/上限）", () => {
  const r = run(["info"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /MemoryMax=2G/);
  assert.match(r.out, /chromium-\d+/);
});

fixtures.kill();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
