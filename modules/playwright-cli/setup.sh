#!/usr/bin/env bash
# module: playwright-cli
# desc: Microsoft Playwright CLI 与官方 skill（交互式网页调试与视觉核验；需 Node 20+，复用系统浏览器）
# default: N
# hosts: any
#
# 只装 @playwright/cli 与包内自带的官方 playwright-cli skill，并建 Claude Code / Antigravity 公共链接。
# 不装 Playwright MCP，不写 AGENTS.block.md，也不自动下载几百 MB Chromium。
# 升级 CLI：npm install -g @playwright/cli@latest（之后重跑本脚本同步 skill）
# 卸载：npm uninstall -g @playwright/cli，并按需删除 ~/.agents/skills/playwright-cli 及镜像链接。
set -euo pipefail

while [ "$#" -gt 0 ]; do
  case "$1" in
    --host)
      [ "$#" -ge 2 ] || { echo "用法: $0 [--host pi|opencode|codex|dsh|common] [-y|--yes]" >&2; exit 2; }
      shift 2 ;;
    --yes|-y) shift ;;
    *)
      echo "用法: $0 [--host pi|opencode|codex|dsh|common] [-y|--yes]" >&2
      exit 2 ;;
  esac
done

IS_WIN=0; CAN_LINK=1
case "$(uname -s 2>/dev/null || true)" in
  MINGW*|MSYS*|CYGWIN*) IS_WIN=1; CAN_LINK=0 ;;
esac

npath() {
  if [ "$IS_WIN" = 1 ] && command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

upath() {
  if [ "$IS_WIN" = 1 ] && command -v cygpath >/dev/null 2>&1; then
    cygpath -u "$1"
  else
    printf '%s' "$1"
  fi
}

command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || {
  echo "ERROR: playwright-cli 需要 Node.js 20+ 与 npm（请先安装或经 setup.sh 准备 Node 24 后重跑）" >&2
  exit 1
}

node_ver="$(node -v 2>/dev/null | tr -d '\r' || true)"
node_major="${node_ver#v}"
node_major="${node_major%%.*}"
case "$node_major" in
  ''|*[!0-9]*)
    echo "ERROR: 无法识别 Node.js 版本（得到 '${node_ver:-空}'），需要 Node.js 20+ 与 npm" >&2
    exit 1 ;;
esac
if [ "$node_major" -lt 20 ]; then
  echo "ERROR: playwright-cli 需要 Node.js 20+（当前 ${node_ver}），请升级 Node 后重跑" >&2
  exit 1
fi

cli_bin="$(command -v playwright-cli 2>/dev/null || true)"
if [ -n "$cli_bin" ]; then
  echo "playwright-cli 已存在（$cli_bin），跳过全局安装（升级：npm install -g @playwright/cli@latest）"
else
  echo "== 安装 @playwright/cli =="
  if ! npm install -g @playwright/cli@latest; then
    echo "ERROR: 全局安装 @playwright/cli 失败；可手工执行：npm install -g @playwright/cli@latest" >&2
    exit 1
  fi
  cli_bin="$(command -v playwright-cli 2>/dev/null || true)"
  if [ -z "$cli_bin" ]; then
    npm_prefix="$(upath "$(npm prefix -g 2>/dev/null | tr -d '\r' || true)")"
    for cand in "$npm_prefix/bin/playwright-cli" "$npm_prefix/playwright-cli"; do
      if [ -x "$cand" ]; then
        cli_bin="$cand"
        break
      fi
    done
  fi
  [ -n "$cli_bin" ] || {
    echo "ERROR: npm install -g @playwright/cli@latest 已完成，但未找到可执行的 playwright-cli" >&2
    exit 1
  }
fi

pkg_info="$(node - "$(npath "$cli_bin")" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const cliBin = process.argv[2];
const cands = [];
try {
  const real = fs.realpathSync(cliBin);
  cands.push(path.dirname(real), path.resolve(path.dirname(real), '..'));
} catch {}
const binDir = path.dirname(cliBin);
cands.push(
  path.join(binDir, 'node_modules', '@playwright', 'cli'),
  path.resolve(binDir, '..', 'lib', 'node_modules', '@playwright', 'cli'),
);

function findInPkg(pkgDir) {
  if (!pkgDir) return null;
  for (const sub of [
    path.join(pkgDir, 'skills', 'playwright-cli'),
    path.join(pkgDir, 'node_modules', 'playwright-core', 'lib', 'tools', 'skills', 'playwright-cli'),
  ]) {
    if (fs.existsSync(path.join(sub, 'SKILL.md'))) {
      let ver = 'unknown';
      const pj = path.join(pkgDir, 'package.json');
      if (fs.existsSync(pj)) {
        try { ver = JSON.parse(fs.readFileSync(pj, 'utf8')).version || 'unknown'; } catch {}
      }
      return { skillDir: sub, ver };
    }
  }
  return null;
}

let found = null;
for (const c of cands) { found = findInPkg(c); if (found) break; }
if (!found) {
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
    if (root) found = findInPkg(path.join(root, '@playwright', 'cli'));
  } catch {}
}
if (!found) process.exit(1);
console.log(found.ver);
console.log(found.skillDir);
JS
)" || {
  echo "ERROR: 已找到 playwright-cli（$cli_bin），但未能定位包内官方 skill（skills/playwright-cli/SKILL.md）" >&2
  exit 1
}

pkg_info="$(printf '%s\n' "$pkg_info" | tr -d '\r')"
pkg_ver="$(printf '%s\n' "$pkg_info" | sed -n '1p')"
skill_src="$(upath "$(printf '%s\n' "$pkg_info" | sed -n '2p')")"
[ -f "$skill_src/SKILL.md" ] || {
  echo "ERROR: 缺少 $skill_src/SKILL.md" >&2
  exit 1
}

LIVE_DIR="$HOME/.agents/skills/playwright-cli"
MARKER="$HOME/.local/share/agent-skills/playwright-cli.managed"
BACKUPS="$HOME/.local/share/agent-skills/.backups/modules"
TS="$(date +%Y%m%d%H%M%S)"
status=0

DIFF_RQ=(diff -rq)
if diff --strip-trailing-cr /dev/null /dev/null >/dev/null 2>&1; then
  DIFF_RQ=(diff -rq --strip-trailing-cr)
fi

copy_sync() {
  local src="$1" dest="$2" tmp
  mkdir -p "$(dirname "$dest")"
  tmp="$dest.new-$$"; rm -rf "$tmp"
  cp -a "$src" "$tmp"
  rm -rf "$dest"
  mv "$tmp" "$dest"
}

write_marker() {
  mkdir -p "$(dirname "$MARKER")"
  printf 'version=%s\nsource=@playwright/cli\n' "$pkg_ver" > "$MARKER"
}

link_mirror() {
  local target_dir="$1" managed="${2:-0}" rel="$LIVE_DIR" mirror="" target_link=""
  mirror="$target_dir/playwright-cli"
  mkdir -p "$target_dir"
  if [ -e "$mirror" ] && [ "$mirror" -ef "$LIVE_DIR" ]; then return 0; fi
  if [ -L "$mirror" ]; then
    if [ -e "$mirror" ]; then
      echo "WARN: $mirror 指向其他来源，保留不覆盖；如要接入请先手动删除" >&2
      status=1; return 0
    fi
    target_link="$(readlink "$mirror" 2>/dev/null || true)"
    if [ "$target_link" = "$rel" ]; then
      rm -f "$mirror"
    else
      echo "WARN: $mirror 为指向他处的悬空软链，保留不覆盖" >&2
      status=1; return 0
    fi
  elif [ -e "$mirror" ]; then
    if "${DIFF_RQ[@]}" "$LIVE_DIR" "$mirror" >/dev/null 2>&1; then return 0; fi
    if [ "$managed" != 1 ]; then
      echo "WARN: $mirror 与共享目录存在差异，保留不覆盖；请先比较合并" >&2
      status=1; return 0
    fi
    rm -rf "$mirror"
  fi
  if [ "$CAN_LINK" = 1 ]; then
    ln -s "$rel" "$mirror"; echo "linked: $mirror"
  else
    copy_sync "$LIVE_DIR" "$mirror"; echo "copied: $mirror"
  fi
}

claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
case "$claude_home" in "~/"*) claude_home="$HOME/${claude_home#\~/}" ;; esac
claude_skills="$claude_home/skills"
agy_skills="$HOME/.gemini/config/skills"

lock_source=""
xdg_state="${XDG_STATE_HOME:-}"
lock_file="${xdg_state:+$xdg_state/skills/.skill-lock.json}"
[ -n "$lock_file" ] || lock_file="$HOME/.agents/.skill-lock.json"
if [ -f "$lock_file" ]; then
  lock_source="$(node - "$(npath "$lock_file")" <<'JS' | tr -d '\r'
const fs = require('node:fs');
try {
  const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const entry = data && data.skills && data.skills['playwright-cli'];
  if (entry) console.log(entry.source || entry.sourceUrl || 'skill-lock');
} catch {}
JS
)"
fi

managed_claude=0; managed_agy=0
if [ -d "$LIVE_DIR" ] && [ ! -L "$LIVE_DIR" ]; then
  if [ -d "$claude_skills/playwright-cli" ] && [ ! -L "$claude_skills/playwright-cli" ] \
    && "${DIFF_RQ[@]}" "$LIVE_DIR" "$claude_skills/playwright-cli" >/dev/null 2>&1; then
    managed_claude=1
  fi
  if [ -d "$agy_skills/playwright-cli" ] && [ ! -L "$agy_skills/playwright-cli" ] \
    && "${DIFF_RQ[@]}" "$LIVE_DIR" "$agy_skills/playwright-cli" >/dev/null 2>&1; then
    managed_agy=1
  fi
fi

sync_ok=0
if [ -L "$LIVE_DIR" ]; then
  echo "WARN: $LIVE_DIR 是符号链接（外部或定制副本），保留不覆盖" >&2
  status=1
elif [ ! -e "$LIVE_DIR" ]; then
  copy_sync "$skill_src" "$LIVE_DIR"
  write_marker
  echo "installed: ~/.agents/skills/playwright-cli (@playwright/cli $pkg_ver)"
  sync_ok=1
elif "${DIFF_RQ[@]}" "$skill_src" "$LIVE_DIR" >/dev/null 2>&1; then
  echo "unchanged: ~/.agents/skills/playwright-cli (@playwright/cli $pkg_ver)"
  sync_ok=1
elif [ -n "$lock_source" ]; then
  echo "WARN: $LIVE_DIR 来自第三方登记（$lock_source），保留不覆盖" >&2
  status=1
elif [ -f "$MARKER" ]; then
  mkdir -p "$BACKUPS"
  cp -a "$LIVE_DIR" "$BACKUPS/playwright-cli.bak-$TS"
  copy_sync "$skill_src" "$LIVE_DIR"
  write_marker
  echo "updated: ~/.agents/skills/playwright-cli (旧版已备份到 $BACKUPS/playwright-cli.bak-$TS)"
  sync_ok=1
else
  echo "WARN: $LIVE_DIR 与包内版本不同且非本模块安装，保留现有副本不覆盖" >&2
  status=1
fi

if [ "$sync_ok" = 1 ] && [ -f "$LIVE_DIR/SKILL.md" ]; then
  link_mirror "$claude_skills" "$managed_claude"
  link_mirror "$agy_skills" "$managed_agy"
fi

detect_browser() {
  local cand="" cache_dir="" hit=""
  for cand in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge microsoft-edge-stable msedge; do
    if hit="$(command -v "$cand" 2>/dev/null || true)" && [ -n "$hit" ]; then
      printf '%s\n' "$hit"; return 0
    fi
  done
  case "$(uname -s 2>/dev/null || true)" in
    Darwin)
      for cand in \
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
        "/Applications/Chromium.app/Contents/MacOS/Chromium"; do
        [ -x "$cand" ] && { printf '%s\n' "$cand"; return 0; }
      done
      cache_dir="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/Library/Caches/ms-playwright}" ;;
    MINGW*|MSYS*|CYGWIN*)
      local lad=""
      [ -z "${LOCALAPPDATA:-}" ] || lad="$(upath "$LOCALAPPDATA")"
      for cand in \
        "/c/Program Files/Google/Chrome/Application/chrome.exe" \
        "/c/Program Files (x86)/Google/Chrome/Application/chrome.exe" \
        "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
        "/c/Program Files/Microsoft/Edge/Application/msedge.exe" \
        ${lad:+"$lad/Google/Chrome/Application/chrome.exe"}; do
        [ -n "$cand" ] && [ -x "$cand" ] && { printf '%s\n' "$cand"; return 0; }
      done
      cache_dir="${PLAYWRIGHT_BROWSERS_PATH:-${lad:+$lad/ms-playwright}}" ;;
    *)
      cache_dir="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" ;;
  esac
  if [ -n "$cache_dir" ] && [ -d "$cache_dir" ]; then
    for cand in "$cache_dir"/chromium-* "$cache_dir"/chromium_headless_shell-*; do
      [ -d "$cand" ] && { printf '%s\n' "$cand"; return 0; }
    done
  fi
  return 1
}

if browser_path="$(detect_browser)"; then
  echo "检测到本机可用浏览器（$browser_path），不额外下载 Chromium"
else
  echo "提示: 未检测到本机 Chrome/Chromium/Edge，首次使用前可按需运行 playwright-cli install-browser（无头 Linux 缺系统库时按报错补装）"
fi

exit "$status"
