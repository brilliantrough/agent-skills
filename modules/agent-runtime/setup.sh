#!/usr/bin/env bash
# module: agent-runtime
# desc: 本机 later 和 GPU Watch（Linux/macOS；Pi/OpenCode/DSH 原生，选中 Codex/Claude/Antigravity 时注册 MCP）
# default: N
# hosts: any
set -euo pipefail

case "$(uname -s)" in
  Linux|Darwin) ;;
  *) echo 'ERROR: agent-runtime 需要 POSIX 私有文件权限与进程信号，当前仅支持 Linux/macOS' >&2; exit 1 ;;
esac
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
base="${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills"
dest="$base/agent-runtime"
node -e 'require("node:sqlite")' || { echo 'ERROR: 请通过 setup.sh 准备支持 node:sqlite 的 Node.js' >&2; exit 1; }
if [ -L "$dest" ] || { [ -e "$dest" ] && ! grep -q '"@agent-skills/runtime"' "$dest/lib/package.json"; }; then
  echo "ERROR: $dest 不是受管的 agent-runtime 目录，未替换" >&2; exit 1
fi
mkdir -p "$base"
stage="$(mktemp -d "$base/.runtime.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/lib" "$stage/gpu-watch" "$stage/image-gen"
cp "$root"/agent-runtime/*.mjs "$root"/agent-runtime/package{,-lock}.json "$stage/lib/"
cp "$root/gpu-watch/core.mjs" "$stage/gpu-watch/"
cp "$root/image-gen/core.mjs" "$stage/image-gen/"
verify() { (cd "$1/lib" && node stdio.mjs codex </dev/null); }
if [ -d "$dest" ] && diff -qr -x node_modules "$dest" "$stage" >/dev/null && verify "$dest"; then
  echo 'unchanged: agent-runtime'
else
  (cd "$stage/lib" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
  verify "$stage"
  backup="$dest.bak-$(date +%Y%m%d%H%M%S)-$$"
  if [ -d "$dest" ]; then mv "$dest" "$backup"; fi
  if ! mv "$stage" "$dest"; then
    if [ -d "$backup" ]; then mv "$backup" "$dest"; fi
    echo 'ERROR: agent-runtime 替换失败' >&2; exit 1
  fi
  echo "已部署 $dest/lib/cli.mjs；未重启服务。首次启用前先处理旧排程，再重载宿主。"
fi

selected="${AGENT_SKILLS_SELECTED_HOSTS:-${2:-}}"
node_bin="$(command -v node)"
case "$node_bin" in *fnm_multishells*) node_bin="$(node -p 'process.execPath')" ;; esac
node "$root/modules/agent-runtime/register.mjs" "$dest/lib/stdio.mjs" "$selected" "$node_bin"
case ",$selected," in
  *,antigravity,*) AGENT_RUNTIME_NODE="$node_bin" AGENT_RUNTIME_STDIO="$dest/lib/stdio.mjs" python3 "$root/scripts/migrate-agents-tail.py" --antigravity-mcp ;;
esac
