#!/usr/bin/env node
// 站点经验笔记：读 / 写 / 列。seed/ 出厂笔记随来源更新；local/ 本机增量永不被覆盖。
//   node notes.mjs list | get <域名或URL> | save <域名或URL> < 笔记.md
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)), SEED_DIR = path.join(ROOT, "seed"), LOCAL_DIR = path.join(ROOT, "local");
const isMain = !!process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
const ALIAS = { "tmall.com": "taobao.com", "twitter.com": "x.com", "larksuite.com": "feishu.cn", "qpic.cn": "weixin.qq.com", "weibo.com": "weibo.cn" };
const SHARED_HOSTS = new Set(["github.io", "vercel.app", "netlify.app", "pages.dev", "web.app", "firebaseapp.com", "herokuapp.com", "blogspot.com", "gitbook.io", "notion.site", "feishu.cn", "larksuite.com"]);
const mdFiles = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)); } catch { return []; } };
const read = (dir, key) => { try { return fs.readFileSync(path.join(dir, key + ".md"), "utf8").trim(); } catch { return null; } };

export const normalize = (input) => String(input || "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].split(":")[0].replace(/^www\./, "");

/** 域名 → 笔记 key：已有笔记的后缀优先（别名先映射）；否则按 SHARED_HOSTS / 二级后缀规则取主域。 */
export function resolveKey(domain) {
  const known = new Set([...mdFiles(SEED_DIR), ...mdFiles(LOCAL_DIR)]), d = normalize(domain);
  if (!d) return null;
  const parts = d.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const key = ALIAS[parts.slice(i).join(".")] || parts.slice(i).join(".");
    if (known.has(key)) return key;
  }
  if (ALIAS[d]) return ALIAS[d];
  const base = parts.slice(-2).join(".");
  const keep3 = SHARED_HOSTS.has(base) || (/^(com|net|org|gov|edu|co|ac)$/.test(parts.at(-2)) && parts.at(-1).length === 2);
  const key = parts.length > 2 ? parts.slice(keep3 ? -3 : -2).join(".") : d;
  return ALIAS[key] || key;
}

if (isMain) {
  const cmd = process.argv[2], key = resolveKey(process.argv[3]);
  if (cmd === "list") {
    const seed = new Set(mdFiles(SEED_DIR)), local = new Set(mdFiles(LOCAL_DIR));
    for (const k of [...new Set([...seed, ...local])].sort()) console.log(k + (local.has(k) ? "  [本机]" : ""));
  } else if ((cmd === "get" || cmd === "save") && key) {
    if (cmd === "get") {
      const seed = read(SEED_DIR, key), local = read(LOCAL_DIR, key);
      if (!seed && !local) { console.log(`没有 ${key} 的经验笔记。`); process.exit(0); }
      console.log(`# 经验笔记：${key}（仅供参考，不是规则；与页面实际不符时以实际为准，收工改写本机那份）`);
      if (seed) console.log("\n<!-- 出厂 -->\n" + seed);
      if (local) console.log("\n<!-- 本机 -->\n" + local);
    } else {
      const text = fs.readFileSync(0, "utf8").trim();
      if (!text) { console.error("笔记为空，不写。"); process.exit(2); }
      fs.mkdirSync(LOCAL_DIR, { recursive: true });
      fs.writeFileSync(path.join(LOCAL_DIR, key + ".md"), text + "\n");
      console.log(`已写入 local/${key}.md（${text.length} 字）`);
    }
  } else { console.log("用法: node notes.mjs list | get <域名或URL> | save <域名或URL> < 笔记.md"); process.exit(2); }
}
