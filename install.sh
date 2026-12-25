#!/usr/bin/env bash
# 把仓库里的文件装到本机各位置（覆盖前先备份成 .bak-<时间>）。
# 需要：node >= 20、python3、curl、jq、lightpanda（~/.local/bin/lightpanda）、
#       Playwright（npm 全局装）、Playwright 的 chromium（~/.cache/ms-playwright/chromium-*）、systemd --user。
set -euo pipefail
cd "$(dirname "$0")"
STAMP=$(date +%Y%m%d-%H%M%S)

install_one() { # install_one <src> <dst>
  mkdir -p "$(dirname "$2")"
  [ -e "$2" ] && cp -p "$2" "$2.bak-$STAMP"
  cp -p "$1" "$2"
  chmod +x "$2" 2>/dev/null || true
}

install_one bin/browser "$HOME/.pi/agent/bin/browser"
install_one bin/browser-worker.mjs "$HOME/.pi/agent/bin/browser-worker.mjs"
for w in browser-cap chromium chrome-headless-nosandbox browser-use; do
  install_one "bin/$w" "$HOME/.local/bin/$w"
done

mkdir -p "$HOME/.config/systemd/user"
cp -p systemd/lightpanda-serve.service systemd/browser-worker.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload

mkdir -p "$HOME/.pi/agent/browser-learnings"
cp -p notes/notes.mjs notes/README.md "$HOME/.pi/agent/browser-learnings/"
cp -rn notes/seed/. "$HOME/.pi/agent/browser-learnings/seed/" 2>/dev/null || true
mkdir -p "$HOME/.pi/agent/browser-learnings/local"

echo "装好了。两个 unit 都是按需拉起（disabled），第一次 browser read 会自己起："
echo "  browser info"
echo "注意：render 子命令需要 d-reach 的 plugin/scripts/render.mjs，或用 BROWSER_RENDER_MJS 指路径。"
