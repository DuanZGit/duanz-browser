# duanz-browser

本机自建的浏览器栈：一个入口 `browser`，先走 curl_cffi + Trafilatura 的 HTTP 轻量档，再走常驻 Lightpanda 与复用 Playwright 的常驻 worker，所有进程都有内存上限，固定等待改成了「正文就绪即返回」。

```bash
browser read https://example.com        # 正文（HTTP 轻量档 → Lightpanda → Chromium 自动回落）
browser render https://example.com      # JS 渲染取正文（单行 JSON）
browser shot https://example.com out.png [--full] [--wait MS]
browser use                             # 交互式 / 登录态（browser-use，持久 profile）
browser notes get|list|save <域名|URL>  # 站点经验笔记
browser info                            # 内核 / 版本 / 常驻状态 / 上限 / profile / 笔记数
browser cap <CMD...>                    # 给任意命令套 2G 上限
```

## 为什么

| 操作 | 改前 | 改后 p50 | 目标 |
|---|---:|---:|---:|
| `browser read` 单页（静态） | 2.0s | **48ms** | < 0.8s |
| `browser read` 单页（JS 200ms 回填） | 2.0s | **279ms** | < 0.8s |
| `browser read` 4 页批量 | 2.3s | **322ms** | < 0.8s |
| `browser render` | 2.8s | **591ms** | < 1.0s |
| `browser shot` | 3.6s | **360ms** | < 1.5s |
| 热调用 | 0.82s | **48ms** | < 0.2s |

改前慢的原因：Lightpanda `--wait-ms` 是**加载等待预算**（静态页 200ms 有内容也等满 2000ms）；每个 URL 起一个进程，引擎初始化地板 ~620ms；`render` 固定 `SETTLE_MS=1200`；`shot` 固定等 2000ms；playwright import ~520ms/进程。

改后：HTTP 轻量档 + 两个浏览器常驻进程 + 内容判据轮询。详见 [docs/性能线-去固定等待-20261225.md](docs/性能线-去固定等待-20261225.md)、[docs/基线-20261225.md](docs/基线-20261225.md)、[docs/HTTP轻量档-20261230.md](docs/HTTP轻量档-20261230.md)。

## 组件

| 文件 | 装到 | 作用 |
|---|---|---|
| `bin/browser` | `~/.pi/agent/bin/` | 统一门面（bash + curl + jq） |
| `bin/browser-worker.mjs` | `~/.pi/agent/bin/` | 常驻 node worker（127.0.0.1:8797）：`/read` `/render` `/shot` `/health`，默认链 http→lp→chrome，空闲 120s 自退 |
| `bin/browser-httpd.py` | `~/.pi/agent/bin/` | HTTP 轻量档（127.0.0.1:8798）：curl_cffi 抓取 + Trafilatura 抽正文，空闲 120s 自退 |
| `requirements-http.txt` | — | HTTP 档依赖（`curl_cffi==0.18.0`、`trafilatura==2.4.0`），装进 `~/.local/share/browser-http/venv` |
| `systemd/browser-http.service` | `~/.config/systemd/user/` | HTTP 档守护，MemoryMax=512M，Restart=no，按需拉起 |
| `systemd/lightpanda-serve.service` | `~/.config/systemd/user/` | Lightpanda serve（CDP 9223），MemoryMax=2G，按需拉起 |
| `systemd/browser-worker.service` | `~/.config/systemd/user/` | node worker，MemoryMax=2G，Restart=no，按需拉起 |
| `bin/browser-cap` | `~/.local/bin/` | `systemd-run --user --scope -p MemoryMax=2G env -u DBUS_SESSION_BUS_ADDRESS "$@"` |
| `bin/chromium` | `~/.local/bin/` | Playwright Chrome 包装，动态取缓存里最新的 `chromium-*` |
| `bin/browser-use` | `~/.local/bin/` | browser-use CLI 包装（套 2G + 指定 Chromium，写 last-use 时间戳） |
| `bin/browser-use-idle-reaper` + `systemd/*.timer` | `~/.local/bin/`、`~/.config/systemd/user/` | browser-use 空闲 15 分钟回收 scope（每分钟扫一次） |
| `notes/notes.mjs` + `notes/seed/` | `~/.pi/agent/browser-learnings/` | 站点经验笔记（两层：seed 出厂 + local 本机增量） |
| `bench/bench.py` + `bench/fixtures.py` | — | 性能基准（走真实入口量墙钟，夹具站自己起停） |

- 内核只有一份 Playwright Chromium（Chrome for Testing，动态取最新版本目录）；profile 只有一份 `~/.config/browser-harness/runtime/bu-default-chromium.chromium`。
- `browser read` 默认链 http → lp → chrome，可用 `--engine http|lp|chrome` 强制单档；`--no-fallback` 只停掉最后的 chrome 回落。
- read / render / shot 都走 worker；worker / http 不在时 `browser` 会 `systemctl --user start` 对应单元。
- 所有进程都有内存上限：HTTP 档 512M，两个浏览器 unit + `browser-cap` 2G。

## 安装

```bash
./install.sh          # 复制 bin/、systemd/、notes/ 到本机各位置（覆盖前备份成 .bak-<时间>）
browser info
python3 bench/bench.py --reps 5     # 可选：自测
```

依赖：node >= 20（实测 26）、python3、curl、jq、`uv`（或 python3-venv，装 HTTP 档依赖）、`lightpanda` 1.0.8（`~/.local/bin/lightpanda`）、全局装的 `playwright`（`~/.npm-global/lib/node_modules/playwright`）、Playwright 的 chromium（`~/.cache/ms-playwright/chromium-*`）、`systemd --user`。`install.sh` 会按 `requirements-http.txt` 建 `~/.local/share/browser-http/venv`。
`browser render` 额外依赖 [d-reach](https://github.com/DuanZGit/D-reach) 的 `plugin/scripts/render.mjs`（用 `BROWSER_RENDER_MJS` 可改路径）。`browser use` 需要 [browser-use](https://github.com/browser-use/browser-use)（uv tool 安装）。

## 设计约束（踩过的坑）

- Lightpanda CDP **同一时刻只允许一个 browser context** → worker 共用默认 context、每 URL 一个 page。
- WebDriver 通道走不通：`pageLoadStrategy:none` 对慢站无效（导航阻塞到 load），且 Lightpanda 串行处理同 session 命令，并发轮询拿不到内容 → 用 CDP `waitUntil:"commit"` + 轮询 `innerText`。
- 「实质字符」判据要用 Unicode 类（`\p{N}\p{P}\p{S}_`），`\W` 不认 CJK。
- `browser-cap` 必须清 `DBUS_SESSION_BUS_ADDRESS`：Chromium 会经 D-Bus 把自己移进 `app-org.chromium.Chromium-*.scope`，逃出 2G 上限。
- `pkill -f "lightpanda serve"` 会匹配到自己的 shell，用 `ser[v]e`。
- `browser` 门面只会 `start` worker，不会 `restart`；改了 worker 代码要手动 `systemctl --user restart browser-worker.service`。
- 基准数字受同机负载影响（load 7–10 时 read JS 回填会超 800ms），复测前先看 `uptime`。
- HTTP 档必须用 `curl_cffi` 的 `impersonate="chrome"`：系统 curl 抓微信只拿到「环境异常」验证页（18KB），curl_cffi 拿到全文（9.6MB）。正文抽取用 Trafilatura；`@mozilla/readability` 对微信只提出 1221 字（Trafilatura 7648+），不采用。
- patchright 试过不引入：只改 UA 骗不过 reddit / patreon / g2 这类风控站，公开页正文抓取没有增益。
- 两个 verdict 实现（worker 与 browser-httpd）的 MARKERS 必须一致，属性测试会检查；云盾/微信验证页标记（环境异常、Performing security verification、Additional Verification Required）也算风控页。
- HTTP 档只允许 http(s) 协议；本地夹具 e2e 走 127.0.0.1，所以 HTTP 档不做私网拦截（SSRF 拦截在 `browser render` / d-reach 那侧）。

## 站点经验笔记

`notes/seed/` 的 28 篇来自 [huashu-chrome](https://github.com/alchaincyf/huashu-chrome) 1.4.2 的 `docs/经验/`，按站点域名组织；`notes/local/` 放本机增量。`notes.mjs` 的域名归属逻辑（子域逐级归属主域、别名、共享托管域）与 huashu-chrome 的 learnings 一致。

## License

MIT
