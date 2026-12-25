# 浏览器任务：站点经验笔记 + 操作约定

从 huashu-chrome 1.4.2 搬过来的好东西（2026-12-24），配套本机自己的浏览器栈（browser-use / d-reach / browser-cap），不依赖它的 Chrome 扩展。

## 站点经验笔记（两层）

- `seed/<域名>.md` —— 出厂笔记（28 个站），从 huashu-chrome `docs/经验` 复制，别手改。
- `local/<域名>.md` —— 本机增量，干活学到的，永不被覆盖。

```bash
node ~/.pi/agent/browser-learnings/notes.mjs get <域名或URL>   # 按子域→主域自动归属，读两层
node ~/.pi/agent/browser-learnings/notes.mjs save <域名或URL> < 笔记.md   # 整篇替换本机那份
node ~/.pi/agent/browser-learnings/notes.mjs list
```

**约定**

- 浏览器任务开工前先 `get` 一次；笔记是提示不是规则，跟页面实际不符时以实际为准，收工用 `save` 改写本机那份。
- 收工把非显然的发现写进去：实测日期、适用条件、字段顺序、失败怎么核验。不写 cookie / 账号 / 本机路径 / 真实文档 ID / 截图。
- 笔记里的 ```` ```act ```` 代码块是 huashu-chrome 的剧本格式（steps JSON），只当步骤参考，我们这边用 browser-use 的 python 写。

## 浏览器手：统一入口 `browser`

一个命令，内部已经选好内核、套好 2G 上限、找对 profile（实现在 `~/.pi/agent/bin/browser`，`browser info` 看状态）：

```bash
browser read <URL...>          # 正文抓取（Lightpanda 优先，自动回落 Chrome 无头）
browser render <URL>           # JS 渲染取正文（d-reach render.mjs，单行 JSON）
browser shot <URL> <OUT.png> [--full]   # 截图
browser use                    # 交互式：点击 / 填表 / 登录态（browser-use，Python stdin；持久 profile，登录一次长期有效）
browser notes get|list|save    # 站点经验笔记
browser cap <CMD...>           # 给任意命令套 2G 上限
```

- 内核只有一份 Playwright Chromium（Chrome for Testing，动态取最新版本目录）；profile 只有一份 `~/.config/browser-harness/runtime/bu-default-chromium.chromium`。
- 公开页批量抓取也可直接 `d_reach_fetch`（Lightpanda / Playwright 档，自带 2G 上限）。
- 裸跑 `playwright` / `chromium` 会被 pi-cmd-guard 拦，必须套 `browser-cap`（或走 `browser`）。

## 遇验证码 / 扫码 / OTP：停手交人

- 不重试、不换路绕。把截图（或二维码图）和要用户做的动作发出去，等回复。
- 用户说不要 / 取消 → 这个任务就停，不找别的办法做同一件事。
- 需要登录态时：在 `DISPLAY=:99`（Xvfb，已常驻，无 VNC）开 headful 浏览器 → 截二维码给用户扫；或者用户直接给 cookie 文件（`~/.config/xhs-cli/cookies.json` 是现成的例子）。

## 页内取数要点（来自 huashu-chrome 能力模型，Playwright 通用）

- 先看网络响应再解析 DOM；翻页按顺序试：改参数 fetch → UI 驱动 + 读 network → 换数据入口。
- CSP 挡 `eval` 时走参数化；懒加载图真地址在 `data-src`；文件上传走 `DataTransfer`。
- 定位元素：页面结构没变用快照编号，变了用名字（role + name），别猜坐标。
