#!/usr/bin/env python3
"""浏览器栈性能基准：走真实入口 `browser`（墙钟，含进程启动与客户端开销），每项 N 次取 p50。

  python3 bench.py [--reps 5] [--real]

指标（用户 2026-12-25 决策台定的目标）：
  read 单页 p50 < 0.8s · render < 1.0s · shot < 1.5s · 4 页批量 < 0.8s · 热调用 < 0.2s
基线（改动前，见 ../基线-20261225.md）：read 2.0s / render 2.8s / shot 3.6s / 批量 2.3s
"""
import argparse
import json
import os
import socket
import statistics
import subprocess
import sys
import tempfile
import time

FIX_PORT = 8791
FIX = f"http://127.0.0.1:{FIX_PORT}"
FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures.py")
BROWSER = "browser"
SHOT_OUT = os.path.join(tempfile.mkdtemp(prefix="browser-bench-"), "shot.png")


def ensure_fixtures():
    """夹具站不在就后台拉起，返回自己起的进程（用完关）；已在跑则返回 None。"""
    with socket.socket() as s:
        s.settimeout(0.3)
        if s.connect_ex(("127.0.0.1", FIX_PORT)) == 0:
            return None
    p = subprocess.Popen([sys.executable, FIXTURES, str(FIX_PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        time.sleep(0.1)
        with socket.socket() as s:
            s.settimeout(0.3)
            if s.connect_ex(("127.0.0.1", FIX_PORT)) == 0:
                return p
    p.terminate()
    sys.exit(f"夹具站起不来（{FIX_PORT}）")


def run(args, check=None):
    """跑一条 browser 命令，返回 (墙钟 ms, stdout)。check 可断言输出合法性。"""
    t0 = time.perf_counter()
    p = subprocess.run([BROWSER, *args], capture_output=True, text=True)
    ms = (time.perf_counter() - t0) * 1000
    out = p.stdout
    if p.returncode != 0:
        print(f"  ! 失败 rc={p.returncode}: {' '.join(args)}: {p.stderr.strip()[:200]}")
    elif check:
        why = check(out)
        if why:
            print(f"  ! 输出不对: {' '.join(args)}: {why}")
    return ms, out


def ok_text(out):
    # 人读格式: ===== url / [lp] N chars / Nms / ok / 正文
    if " / ok" not in out:
        return "没有 ok"
    return None


def ok_render(out):
    try:
        d = json.loads(out)
    except Exception as e:
        return f"不是 JSON: {e}"
    if not d.get("ok") or d.get("chars", 0) < 200:
        return f"render 结果不对: {d.get('err') or d.get('chars')}"
    return None


def ok_shot(out):
    return None if out.startswith("saved ") else f"shot 输出: {out[:60]}"


CASES = [
    ("read 单页（静态夹具）", ["read", f"{FIX}/static"], ok_text, 800, 2000),
    ("read 单页（JS 200ms 回填）", ["read", f"{FIX}/js"], ok_text, 800, 2000),
    # 4 页批量：静态 + JS 回填（基线口径）；含 800ms 慢页的那组只作参考，耗时由慢页本身决定
    ("read 4 页批量", ["read", f"{FIX}/static", f"{FIX}/js", f"{FIX}/static", f"{FIX}/js"], ok_text, 800, 2300),
    ("read 4 页（含 800ms 慢页）", ["read", f"{FIX}/static", f"{FIX}/js", f"{FIX}/slow", f"{FIX}/static"], ok_text, 0, None),
    ("render（JS 夹具）", ["render", f"{FIX}/js", "--allow-private"], ok_render, 1000, 2800),
    ("shot（静态夹具）", ["shot", f"{FIX}/static", SHOT_OUT], ok_shot, 1500, 3600),
]

REAL_CASES = [
    ("read example.com", ["read", "https://example.com"], ok_text, 800, None),
    ("read sina.com.cn", ["read", "https://www.sina.com.cn"], ok_text, 800, None),
    ("read github.com", ["read", "https://github.com"], ok_text, 800, None),
    ("render example.com", ["render", "https://example.com"], ok_render, 1000, None),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reps", type=int, default=5)
    ap.add_argument("--real", action="store_true", help="也测真实站点（网络主导，只作参考）")
    a = ap.parse_args()

    # 预热：worker 冷起 0.7s，不算进指标
    fixtures = ensure_fixtures()
    run(["read", f"{FIX}/static"])

    cases = CASES + (REAL_CASES if a.real else [])
    print(f"{'场景':<28} {'p50':>8} {'min':>8} {'max':>8} {'目标':>7} {'基线':>7}  达标")
    print("-" * 78)
    for name, args, check, target, base in cases:
        samples = []
        for _ in range(a.reps):
            ms, _ = run(args, check)
            samples.append(ms)
        p50 = statistics.median(samples)
        hit = "—" if not target else ("✓" if p50 < target else "✗")
        base_s = f"{base / 1000:.1f}s" if base else "—"
        tgt = f"{target}ms" if target else "—"
        print(
            f"{name:<28} {p50:>7.0f}ms {min(samples):>7.0f}ms {max(samples):>7.0f}ms "
            f"{tgt:>7} {base_s:>7}  {hit}"
        )
    if fixtures:
        fixtures.terminate()


if __name__ == "__main__":
    sys.exit(main())
