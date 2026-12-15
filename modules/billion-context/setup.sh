#!/usr/bin/env bash
# module: billion-context
# desc: Billion Context CLI 与所选 Claude Code 原生集成；Pi/OpenCode/DSH 保留 Magic Context，其他宿主使用 bili 启动器
# default: N
# hosts: any
set -euo pipefail

HOST=common
while [ "$#" -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --yes|-y) shift ;;
    *) echo "用法: $0 [--host <宿主>] [-y|--yes]" >&2; exit 2 ;;
  esac
done

IS_WIN=0
case "$(uname -s 2>/dev/null || true)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac

selected_hosts="${AGENT_SKILLS_SELECTED_HOSTS:-$HOST}"
has_host() {
  case ",${selected_hosts// /,}," in *,"$1",*) return 0 ;; esac
  return 1
}

bili_bin="$(command -v bili 2>/dev/null || true)"
if [ -z "$bili_bin" ] && [ -x "$HOME/.local/bin/bili" ]; then
  bili_bin="$HOME/.local/bin/bili"
fi
prefix=""
if [ -z "$bili_bin" ] && command -v npm >/dev/null 2>&1; then
  prefix="$(npm prefix -g 2>/dev/null | tr -d '\r' || true)"
  if [ -n "$prefix" ]; then
    if [ "$IS_WIN" = 1 ] && command -v cygpath >/dev/null 2>&1; then prefix="$(cygpath -u "$prefix")"; fi
    if [ "$IS_WIN" = 1 ]; then export PATH="$prefix:$PATH"; else export PATH="$prefix/bin:$PATH"; fi
    bili_bin="$(command -v bili 2>/dev/null || true)"
  fi
fi
if [ -z "$bili_bin" ]; then
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "ERROR: Billion Context 需要 Node.js 与 npm；请由 setup.sh 准备 Node 后重跑" >&2
    exit 1
  fi
  [ -n "$prefix" ] || {
    echo "ERROR: 无法读取 npm 全局 prefix；请修复 npm 配置后重跑" >&2
    exit 1
  }
  echo "== 安装 Billion Context CLI（npm 当前用户前缀）=="
  npm install -g billion-context@latest || {
    echo "ERROR: Billion Context 安装失败；不要使用 sudo。请修复 npm 用户级 prefix 后重跑" >&2
    exit 1
  }
  bili_bin="$(command -v bili 2>/dev/null || true)"
  [ -n "$bili_bin" ] || {
    echo "ERROR: npm 安装完成，但未找到 bili；检查 npm prefix（$prefix）后重跑" >&2
    exit 1
  }
else
  echo "Billion Context CLI 已存在（$bili_bin），跳过 npm 安装/更新"
fi

"$bili_bin" --version

ensure_plugin() {
  local client="$1" status
  status="$("$bili_bin" plugin list)" || {
    echo "ERROR: 无法读取 Billion Context 插件状态；保留 $client 配置未变" >&2
    return 1
  }
  if printf '%s\n' "$status" | awk -v name="$client" '$1 == name && $2 == "installed" { found=1 } END { exit !found }'; then
    echo "unchanged: $client Billion Context integration"
  else
    "$bili_bin" plugin install "$client"
  fi
}

if has_host claude; then
  if command -v claude >/dev/null 2>&1; then
    echo "提示: Claude 原生集成会改写 Anthropic 请求路由；Remote Control 等账号绑定功能可能不可用，需时运行 bili plugin remove claude"
    ensure_plugin claude
  else
    echo "跳过 Claude Code 原生集成：未找到 claude CLI"
  fi
fi
if has_host codex; then
  if command -v codex >/dev/null 2>&1; then
    echo "Codex 压缩会话请使用：bili codex（setup 不登记仅提供 MCP 工具的插件）"
  else
    echo "Codex 可用启动入口：bili codex（需先安装 codex CLI）"
  fi
fi
for host in pi opencode dsh; do
  if has_host "$host"; then
    echo "保留 $host 当前 Magic Context；不安装 Billion Context 插件"
  fi
done
if has_host antigravity; then
  if [ "$IS_WIN" = 0 ] && [ "${AGENT_SKILLS_NO_CONFIG_WRITE:-0}" != 1 ]; then
    src="$(dirname "$0")/bili-agy.sh"
    dest="$HOME/.local/bin/bili-agy"
    mkdir -p "$(dirname "$dest")"
    if [ -L "$dest" ] || { [ -e "$dest" ] && ! grep -qx '# agent-skills: bili-agy' "$dest"; }; then
      echo "ERROR: 保留已有 $dest，请核对同名入口" >&2
      exit 1
    fi
    if ! cmp -s "$src" "$dest" || [ ! -x "$dest" ]; then install -m 755 "$src" "$dest"; fi
    echo "Antigravity 压缩会话：$dest（bili antigravity，沿用当前终端的 HTTP 代理，需安装 agy）"
  elif command -v agy >/dev/null 2>&1; then
    echo "Antigravity 压缩会话请使用：bili antigravity"
  else
    echo "Antigravity 可用启动入口：bili antigravity（需先安装 agy CLI）"
  fi
fi
for pair in 'gemini:gemini' 'copilot:copilot' 'zed:zed' 'hermes:hermes'; do
  app="${pair%%:*}"; client="${pair#*:}"
  if command -v "$app" >/dev/null 2>&1; then
    printf '检测到 %s；Billion Context 启动入口：bili %s\n' "$app" "$client"
  fi
done
