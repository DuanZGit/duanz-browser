#!/usr/bin/env node
// 站点经验笔记：读 / 写 / 列。两层目录，规则抄自 huashu-chrome 的 learnings（resolveKey 逻辑一致）。
//   seed/   出厂笔记，随来源更新，别手改
//   local/  本机增量，agent 干活时学到的，永不被覆盖
// 用法：
//   node notes.mjs list
//   node notes.mjs get <域名或URL>
//   node notes.mjs save <域名或URL> < 笔记.md     （整篇替换 local/<key>.md）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SEED_DIR = path.join(ROOT, 'seed');
const LOCAL_DIR = path.join(ROOT, 'local');

const ALIAS = { 'tmall.com': 'taobao.com', 'twitter.com': 'x.com', 'larksuite.com': 'feishu.cn', 'qpic.cn': 'weixin.qq.com', 'weibo.com': 'weibo.cn' };
const SHARED_HOSTS = new Set(['github.io', 'vercel.app', 'netlify.app', 'pages.dev', 'web.app', 'firebaseapp.com',
  'herokuapp.com', 'blogspot.com', 'gitbook.io', 'notion.site', 'feishu.cn', 'larksuite.com']);

const mdFiles = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)); } catch { return []; } };

function normalize(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].split(':')[0];
  return d.replace(/^www\./, '');
}

function resolveKey(domain) {
  const known = new Set([...mdFiles(SEED_DIR), ...mdFiles(LOCAL_DIR)]);
  const d = normalize(domain);
  if (!d) return null;
  const parts = d.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const cand = parts.slice(i).join('.');
    const key = ALIAS[cand] || cand;
    if (known.has(key)) return key;
  }
  if (ALIAS[d]) return ALIAS[d];
  const base = parts.slice(-2).join('.');
  const keep3 = SHARED_HOSTS.has(base) || (/^(com|net|org|gov|edu|co|ac)$/.test(parts[parts.length - 2]) && parts.at(-1).length === 2);
  return parts.length > 2 ? parts.slice(keep3 ? -3 : -2).join('.') : d;
}

const read = (dir, key) => { try { return fs.readFileSync(path.join(dir, key + '.md'), 'utf8').trim(); } catch { return null; } };
const cmd = process.argv[2];

if (cmd === 'list') {
  const seed = new Set(mdFiles(SEED_DIR));
  const local = new Set(mdFiles(LOCAL_DIR));
  const all = [...new Set([...seed, ...local])].sort();
  for (const k of all) console.log(k + (seed.has(k) ? '' : '') + (local.has(k) ? '  [本机]' : ''));
} else if (cmd === 'get') {
  const key = resolveKey(process.argv[3]);
  if (!key) { console.error('用法: node notes.mjs get <域名或URL>'); process.exit(2); }
  const seed = read(SEED_DIR, key), local = read(LOCAL_DIR, key);
  if (!seed && !local) { console.log(`没有 ${key} 的经验笔记。`); process.exit(0); }
  console.log(`# 经验笔记：${key}（仅供参考，不是规则；与页面实际不符时以实际为准，收工改写本机那份）`);
  if (seed) console.log('\n<!-- 出厂 -->\n' + seed);
  if (local) console.log('\n<!-- 本机 -->\n' + local);
} else if (cmd === 'save') {
  const key = resolveKey(process.argv[3]);
  if (!key) { console.error('用法: node notes.mjs save <域名或URL> < 笔记.md'); process.exit(2); }
  const text = fs.readFileSync(0, 'utf8').trim();
  if (!text) { console.error('笔记为空，不写。'); process.exit(2); }
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  fs.writeFileSync(path.join(LOCAL_DIR, key + '.md'), text + '\n');
  console.log(`已写入 local/${key}.md（${text.length} 字）`);
} else {
  console.log('用法: node notes.mjs list | get <域名或URL> | save <域名或URL> < 笔记.md');
  process.exit(2);
}
