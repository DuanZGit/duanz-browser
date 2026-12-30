#!/usr/bin/env bash
# 把仓库里的文件装到本机各位置（覆盖前先备份成 .bak-<时间>）。
# 需要：node >= 20、python3、curl、jq、uv（或 python3-venv）、lightpanda（~/.local/bin/lightpanda）、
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
install_one bin/browser-httpd.py "$HOME/.pi/agent/bin/browser-httpd.py"
for w in browser-cap chromium browser-use browser-use-idle-reaper; do install_one "bin/$w" "$HOME/.local/bin/$w"; done
# 旧包装已删（写死 chromium-1259，I2 反例）
rm -f "$HOME/.local/bin/chrome-headless-nosandbox"

# 轻量 HTTP 档依赖：curl_cffi + trafilatura 装进独立 venv（不碰系统 Python）
HTTP_VENV="$HOME/.local/share/browser-http/venv"
if ! "$HTTP_VENV/bin/python" -c 'import curl_cffi, trafilatura' 2>/dev/null; then
  mkdir -p "$(dirname "$HTTP_VENV")"
  if command -v uv >/dev/null 2>&1; then
    uv venv --python python3 "$HTTP_VENV"
    uv pip install --python "$HTTP_VENV/bin/python" -r requirements-http.txt
  else
    python3 -m venv "$HTTP_VENV"
    "$HTTP_VENV/bin/pip" install -r requirements-http.txt
  fi
fi

mkdir -p "$HOME/.config/systemd/user"
cp -p systemd/lightpanda-serve.service systemd/browser-worker.service systemd/browser-http.service systemd/browser-use-idle-reaper.service systemd/browser-use-idle-reaper.timer "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now browser-use-idle-reaper.timer

mkdir -p "$HOME/.pi/agent/browser-learnings"
cp -p notes/notes.mjs notes/README.md "$HOME/.pi/agent/browser-learnings/"
cp -rn notes/seed/. "$HOME/.pi/agent/browser-learnings/seed/" 2>/dev/null || true
mkdir -p "$HOME/.pi/agent/browser-learnings/local"

echo "装好了。browser-worker / lightpanda-serve / browser-http 按需拉起（disabled），第一次 browser read 会自己起："
echo "  browser info"
echo "注意：render 子命令需要 d-reach 的 plugin/scripts/render.mjs，或用 BROWSER_RENDER_MJS 指路径。"
