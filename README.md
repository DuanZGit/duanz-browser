# duanz-browser

本机自建的浏览器栈：一个入口 `browser`，常驻 Lightpanda + 复用 Playwright 的常驻 worker，所有浏览器进程都在 2G 内存上限里，固定等待改成了「正文就绪即返回」。

```bash
browser read https://example.com        # 正文（Lightpanda 优先，风控/空输出回落 Chrome 无头）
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
| `browser read` 单页（静态） | 2.0s | **53ms** | < 0.8s |
| `browser read` 单页（JS 200ms 回填） | 2.0s | **291ms** | < 0.8s |
| `browser read` 4 页批量 | 2.3s | **317ms** | < 0.8s |
| `browser render` | 2.8s | **588ms** | < 1.0s |
| `browser shot` | 3.6s | **311ms** | < 1.5s |
| 热调用 | 0.82s | **53ms** | < 0.2s |

改前慢的原因：Lightpanda `--wait-ms` 是**加载等待预算**（静态页 200ms 有内容也等满 2000ms）；每个 URL 起一个进程，引擎初始化地板 ~620ms；`render` 固定 `SETTLE_MS=1200`；`shot` 固定等 2000ms；playwright import ~520ms/进程。

改后：两个常驻进程 + 内容判据轮询。详见 [docs/性能线-去固定等待-20261225.md](docs/性能线-去固定等待-20261225.md)、[docs/基线-20261225.md](docs/基线-20261225.md)。

## 组件

| 文件 | 装到 | 作用 |
|---|---|---|
| `bin/browser` | `~/.pi/agent/bin/` | 统一门面（bash + curl + jq） |
| `bin/browser-worker.mjs` | `~/.pi/agent/bin/` | 常驻 node worker（127.0.0.1:8797）：`/read` `/render` `/shot` `/health`，空闲 120s 自退 |
| `systemd/lightpanda-serve.service` | `~/.config/systemd/user/` | Lightpanda serve（CDP 9223），MemoryMax=2G，按需拉起 |
| `systemd/browser-worker.service` | `~/.config/systemd/user/` | node worker，MemoryMax=2G，Restart=no，按需拉起 |
| `bin/browser-cap` | `~/.local/bin/` | `systemd-run --user --scope -p MemoryMax=2G env -u DBUS_SESSION_BUS_ADDRESS "$@"` |
| `bin/chromium` | `~/.local/bin/` | Playwright Chrome 包装，动态取缓存里最新的 `chromium-*` |
| `bin/chrome-headless-nosandbox` | `~/.local/bin/` | 给 browser-use 用的 `--no-sandbox` 入口 |
| `bin/browser-use` | `~/.local/bin/` | browser-use CLI 包装（套 2G + 指定 Chromium） |
| `notes/notes.mjs` + `notes/seed/` | `~/.pi/agent/browser-learnings/` | 站点经验笔记（两层：seed 出厂 + local 本机增量） |
| `bench/bench.py` + `bench/fixtures.py` | — | 性能基准（走真实入口量墙钟，夹具站自己起停） |

- 内核只有一份 Playwright Chromium（Chrome for Testing，动态取最新版本目录）；profile 只有一份 `~/.config/browser-harness/runtime/bu-default-chromium.chromium`。
- read / render / shot 都走 worker；worker 不在时 `browser` 会 `systemctl --user start browser-worker.service`。
- 所有浏览器进程都在 `MemoryMax=2G` 的 cgroup 里（两个 unit + `browser-cap`）。

## 安装

```bash
./install.sh          # 复制 bin/、systemd/、notes/ 到本机各位置（覆盖前备份成 .bak-<时间>）
browser info
python3 bench/bench.py --reps 5     # 可选：自测
```

依赖：node >= 20（实测 26）、python3、curl、jq、`lightpanda` 1.0.8（`~/.local/bin/lightpanda`）、全局装的 `playwright`（`~/.npm-global/lib/node_modules/playwright`）、Playwright 的 chromium（`~/.cache/ms-playwright/chromium-*`）、`systemd --user`。
`browser render` 额外依赖 [d-reach](https://github.com/DuanZGit/D-reach) 的 `plugin/scripts/render.mjs`（用 `BROWSER_RENDER_MJS` 可改路径）。`browser use` 需要 [browser-use](https://github.com/browser-use/browser-use)（uv tool 安装）。

## 设计约束（踩过的坑）

- Lightpanda CDP **同一时刻只允许一个 browser context** → worker 共用默认 context、每 URL 一个 page。
- WebDriver 通道走不通：`pageLoadStrategy:none` 对慢站无效（导航阻塞到 load），且 Lightpanda 串行处理同 session 命令，并发轮询拿不到内容 → 用 CDP `waitUntil:"commit"` + 轮询 `innerText`。
- 「实质字符」判据要用 Unicode 类（`\p{N}\p{P}\p{S}_`），`\W` 不认 CJK。
- `browser-cap` 必须清 `DBUS_SESSION_BUS_ADDRESS`：Chromium 会经 D-Bus 把自己移进 `app-org.chromium.Chromium-*.scope`，逃出 2G 上限。
- `pkill -f "lightpanda serve"` 会匹配到自己的 shell，用 `ser[v]e`。
- `browser` 门面只会 `start` worker，不会 `restart`；改了 worker 代码要手动 `systemctl --user restart browser-worker.service`。
- 基准数字受同机负载影响（load 7–10 时 read JS 回填会超 800ms），复测前先看 `uptime`。

## 站点经验笔记

`notes/seed/` 的 28 篇来自 [huashu-chrome](https://github.com/alchaincyf/huashu-chrome) 1.4.2 的 `docs/经验/`，按站点域名组织；`notes/local/` 放本机增量。`notes.mjs` 的域名归属逻辑（子域逐级归属主域、别名、共享托管域）与 huashu-chrome 的 learnings 一致。

## License

MIT
