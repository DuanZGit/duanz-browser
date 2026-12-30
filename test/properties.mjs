#!/usr/bin/env node
// 属性测试：把历史上修过的每个 bug 和不变量钉成可重跑断言（纯函数 + 静态扫描 + 假环境行为）。
// 运行：node test/properties.mjs   （不需要真浏览器；真浏览器见 test/e2e.mjs）
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RENDER_MJS = process.env.DREACH_RENDER_MJS || "/home/duanz/projects/d-reach/plugin/scripts/render.mjs";
const GUARD_TS = process.env.PI_CMD_GUARD_TS || path.join(os.homedir(), ".pi/agent/npm/node_modules/@duanz/pi-pi-cmd-guard/index.ts");
const { verdict } = await import(pathToFileURL(path.join(ROOT, "bin/browser-worker.mjs")).href);
const { resolveKey, normalize } = await import(pathToFileURL(path.join(ROOT, "notes/notes.mjs")).href);
const render = await import(pathToFileURL(RENDER_MJS).href);

let pass = 0, fail = 0;
const test = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); } };
const atest = async (name, fn) => { try { await fn(); pass++; } catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); } };
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ── I5 判据：风控页 / 内容不足 / ok ──
test("I5 verdict 空文本=内容不足", () => assert.equal(verdict(""), "内容不足"));
test("I5 verdict 风控标记=风控页", () => assert.equal(verdict("请完成验证"), "风控页"));
test("I5 verdict 云盾/环境异常标记=风控页", () => {
  assert.equal(verdict("环境异常\n当前环境异常，完成验证后即可继续访问。"), "风控页");
  assert.equal(verdict("Performing security verification"), "风控页");
  assert.equal(verdict("Additional Verification Required"), "风控页");
});
test("I5 verdict 风控标记只在正文开头 3000 字内判", () => {
  assert.equal(verdict("正".repeat(3000) + "请完成验证"), "ok");
});
test("I5 verdict 有效字符 199=内容不足 / 200=ok", () => {
  assert.equal(verdict("字".repeat(199)), "内容不足");
  assert.equal(verdict("字".repeat(200)), "ok");
  assert.equal(verdict("字".repeat(200) + "，。！？123"), "ok");
});
test("I5 verdict 标点数字不算有效字符", () => {
  assert.equal(verdict("abc123".repeat(30) + "。".repeat(50)), "内容不足");
});

// ── I7 笔记 key 解析 ──
test("I7 normalize 去协议/www/端口/路径", () => {
  assert.equal(normalize("HTTPS://www.Taobao.com:443/item?id=1"), "taobao.com");
  assert.equal(normalize("  bilibili.com "), "bilibili.com");
});
test("I7 resolveKey 子域回退主域", () => {
  assert.equal(resolveKey("www.taobao.com"), "taobao.com");
  assert.equal(resolveKey("item.taobao.com"), "taobao.com");
  assert.equal(resolveKey("www.zhihu.com"), "zhihu.com");
});
test("I7 resolveKey 别名映射", () => {
  assert.equal(resolveKey("tmall.com"), "taobao.com");
  assert.equal(resolveKey("shop.tmall.com"), "taobao.com");
  assert.equal(resolveKey("twitter.com"), "x.com");
  assert.equal(resolveKey("www.twitter.com"), "x.com");
});
test("I7 resolveKey 共享主机与公共后缀", () => {
  assert.equal(resolveKey("foo.github.io"), "foo.github.io");
  assert.equal(resolveKey("example.co.uk"), "example.co.uk");
  assert.equal(resolveKey("a.b.example.com"), "example.com");
});
test("I7 resolveKey 幂等", () => {
  for (const d of ["www.taobao.com", "shop.tmall.com", "foo.github.io", "a.b.example.com", "x.com"]) {
    assert.equal(resolveKey(resolveKey(d)), resolveKey(d));
  }
});

// ── I4 SSRF 拦截 ──
test("I4 isPrivateIp IPv4", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1"])
    assert.equal(render.isPrivateIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "1.1.1.1", "203.0.114.1"])
    assert.equal(render.isPrivateIp(ip), false, ip);
});
test("I4 isPrivateIp IPv6 + 内嵌 IPv4", () => {
  for (const ip of ["::1", "::", "fe80::1", "fd00::1", "100::1", "2001::1", "2001:db8::1", "2002:7f00:1::", "ff02::1", "::ffff:127.0.0.1", "64:ff9b::127.0.0.1"])
    assert.equal(render.isPrivateIp(ip), true, ip);
  for (const ip of ["2400:cb00::1", "2606:4700::1", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8"])
    assert.equal(render.isPrivateIp(ip), false, ip);
});
await atest("I4 checkRequestTarget URL 技巧与协议", async () => {
  for (const u of ["http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://2130706433/", "http://0x7f000001/",
    "http://[::ffff:127.0.0.1]/", "http://ip6-localhost/", "file:///etc/passwd", "javascript:alert(1)", "ftp://example.com/"])
    assert.ok(await render.checkRequestTarget(u), `应拦截 ${u}`);
  for (const u of ["http://example.com/", "https://8.8.8.8/", "http://[2400:cb00::1]/"])
    assert.equal(await render.checkRequestTarget(u), null, `应放行 ${u}`);
});
await atest("I4 allowPrivate 只放宽私网不放宽协议", async () => {
  assert.equal(await render.checkRequestTarget("http://127.0.0.1/", true), null);
  assert.ok(await render.checkRequestTarget("file:///etc/passwd", true));
});

// ── render 纯函数行为 ──
await atest("render settle 正文稳定即停", async () => {
  const seq = [0, 250, 250, 250], waits = [];
  let i = 0;
  const page = { evaluate: async () => seq[Math.min(i++, seq.length - 1)], waitForTimeout: async (ms) => waits.push(ms) };
  await render.settle(page, 1200, 40);
  assert.equal(i, 4);
  assert.equal(waits.length, 3);
});
await atest("snapshot 跳转崩溃重试 3 次内成功", async () => {
  let calls = 0, waits = 0;
  const page = {
    evaluate: async () => { if (++calls < 3) throw new Error("Execution context was destroyed"); return { text: "ok" }; },
    waitForTimeout: async () => waits++,
  };
  const r = await render.snapshot(page);
  assert.equal(r.text, "ok");
  assert.equal(calls, 3);
  assert.equal(waits, 2);
});
await atest("snapshot 非跳转错误立刻抛出", async () => {
  let calls = 0;
  const page = { evaluate: async () => { calls++; throw new Error("boom"); }, waitForTimeout: async () => {} };
  await assert.rejects(() => render.snapshot(page), /boom/);
  assert.equal(calls, 1);
});
test("codey 区分代码与正文", () => {
  assert.equal(render.codey("var a=function(){return {x:1,y:2};};"), true);
  assert.equal(render.codey("这是一段正常的中文正文，讲的是页面渲染之后的内容。"), false);
  assert.equal(render.codey(""), false);
});

// ── 静态不变量 ──
test("I1 browser-cap 清 DBUS 且带 MemoryMax=2G", () => {
  const t = read("bin/browser-cap");
  assert.match(t, /env -u DBUS_SESSION_BUS_ADDRESS/);
  assert.match(t, /MemoryMax=2G/);
});
test("I1 systemd 单元有 2G 上限", () => {
  for (const u of ["systemd/browser-worker.service", "systemd/lightpanda-serve.service"]) assert.match(read(u), /MemoryMax=2G/, u);
  assert.match(read("systemd/browser-http.service"), /MemoryMax=512M/);
});
test("I5 两个 verdict 实现的标记词一致", () => {
  for (const f of ["bin/browser-worker.mjs", "bin/browser-httpd.py"])
    for (const m of ["百度安全验证", "环境异常", "Performing security verification", "Additional Verification Required"])
      assert.ok(read(f).includes(m), `${f} 缺标记 ${m}`);
});
test("install.sh 装 HTTP 档（脚本/单元/依赖）", () => {
  const t = read("install.sh");
  assert.match(t, /browser-httpd\.py/);
  assert.match(t, /browser-http\.service/);
  assert.match(t, /requirements-http\.txt/);
});
test("I2 源码不写死 chromium-<版本>", () => {
  const files = fs.readdirSync(path.join(ROOT, "bin")).map((f) => path.join(ROOT, "bin", f)).filter((f) => fs.statSync(f).isFile()).concat([path.join(ROOT, "notes/notes.mjs"), RENDER_MJS]);
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, "utf8"), /chromium-\d+/, f);
});
test("I2 不再有 chrome-headless-nosandbox", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "bin/chrome-headless-nosandbox")), false);
  assert.doesNotMatch(read("install.sh"), /install_one[^\n]*chrome-headless-nosandbox/);
  assert.match(read("install.sh"), /rm -f "\$HOME\/\.local\/bin\/chrome-headless-nosandbox"/);
  assert.match(read("bin/browser-use"), /BH_CHROME_PATH="\$HOME\/\.local\/bin\/chromium"/);
});
test("I8 不写死 executablePath / 内核唯一", () => {
  for (const f of ["bin/browser-worker.mjs", RENDER_MJS]) assert.doesNotMatch(fs.readFileSync(f, "utf8"), /executablePath/);
  assert.match(read("bin/chromium"), /--no-sandbox/);
});
test("I1/I9 安装脚本含 reaper 与 timer", () => {
  const t = read("install.sh");
  assert.match(t, /browser-use-idle-reaper/);
  assert.match(t, /browser-use-idle-reaper\.timer/);
});

// ── I9 reaper 行为（假 cgroup / 假 /proc / 假 systemctl） ──
test("I9 reaper 只停「有 daemon、无客户端、空闲超时」的 scope", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-test-"));
  const cg = path.join(tmp, "cg"), proc = path.join(tmp, "proc"), home = path.join(tmp, "home"), fakebin = path.join(tmp, "bin");
  const log = path.join(tmp, "stops.log");
  for (const d of [cg, proc, path.join(home, ".config/browser-harness"), fakebin]) fs.mkdirSync(d, { recursive: true });
  const scope = (name, pids) => {
    fs.mkdirSync(path.join(cg, name), { recursive: true });
    fs.writeFileSync(path.join(cg, name, "cgroup.procs"), pids.join("\n") + "\n");
  };
  const procCmd = (pid, cmd) => {
    fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
    fs.writeFileSync(path.join(proc, String(pid), "cmdline"), cmd.split(" ").join("\0") + "\0");
  };
  // aaa：daemon + chrome，无客户端 → 该停
  scope("run-aaa.scope", [101, 102]);
  procCmd(101, "python3 -m browser_harness.daemon");
  procCmd(102, "/cache/chromium-1259/chrome-linux64/chrome --headless");
  // bbb：daemon + 客户端 → busy，不停且刷新时间戳
  scope("run-bbb.scope", [201, 202]);
  procCmd(201, "python3 -m browser_harness.daemon");
  procCmd(202, "node /home/duanz/.local/share/uv/tools/browser-use/bin/browser-use run task");
  // ccc：没有 daemon → 忽略
  scope("run-ccc.scope", [301]);
  procCmd(301, "bash -c sleep 100");
  fs.writeFileSync(path.join(fakebin, "systemctl"), `#!/bin/sh\necho "$@" >> ${log}\n`);
  fs.chmodSync(path.join(fakebin, "systemctl"), 0o755);
  const stamp = path.join(home, ".config/browser-harness/last-use");
  fs.writeFileSync(stamp, "");
  const old = new Date(Date.now() - 3600_000);
  fs.utimesSync(stamp, old, old);
  const run = () => spawnSync("bash", [path.join(ROOT, "bin/browser-use-idle-reaper")], {
    env: { ...process.env, HOME: home, PATH: `${fakebin}:${process.env.PATH}`, BROWSER_USE_CGROOT: cg, BROWSER_USE_PROC: proc, BROWSER_USE_IDLE_SECS: "900" },
    encoding: "utf8",
  });
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  const stops = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  assert.deepEqual(stops, ["--user stop run-aaa.scope"]);
  assert.ok(Date.now() - fs.statSync(stamp).mtimeMs < 60_000, "busy 应刷新 last-use");
  // 时间戳刚更新过 → 再跑不该停任何 scope
  fs.writeFileSync(log, "");
  fs.utimesSync(stamp, new Date(), new Date());
  run();
  assert.equal(fs.readFileSync(log, "utf8").trim(), "");
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── I3 cmd-guard（把 TS 拷出 node_modules 才能被 node 原生 strip-types 加载） ──
await atest("I3 裸浏览器命令拦 / browser-cap 放 / 引号内不误拦", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmdguard-"));
  fs.copyFileSync(GUARD_TS, path.join(tmp, "index.ts"));
  fs.symlinkSync(path.dirname(path.dirname(path.dirname(GUARD_TS))), path.join(tmp, "node_modules"));
  const { piCmdGuardCheck } = await import(pathToFileURL(path.join(tmp, "index.ts")).href);
  assert.ok(piCmdGuardCheck("chromium --version"), "裸 chromium 应拦");
  assert.ok(piCmdGuardCheck("/usr/bin/chromium --version"), "带路径应拦");
  assert.ok(piCmdGuardCheck("npx playwright test"), "npx playwright 应拦");
  assert.ok(piCmdGuardCheck("sudo chromium"), "sudo chromium 应拦");
  assert.equal(piCmdGuardCheck("browser-cap chromium --version"), "", "browser-cap 应放");
  assert.equal(piCmdGuardCheck('echo "chromium --version"'), "", "引号内不误拦");
  fs.rmSync(tmp, { recursive: true, force: true });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
