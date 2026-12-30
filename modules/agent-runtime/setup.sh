#!/usr/bin/env bash
# module: agent-runtime
# desc: 本机 later 和 GPU Watch（Linux/macOS/Windows Git Bash；Pi/OpenCode/DSH 原生，选中 Codex/Claude/Antigravity 时注册 MCP）
# default: N
# hosts: any
set -euo pipefail

windows=0
case "$(uname -s)" in
  Linux|Darwin) ;;
  MINGW*|MSYS*) windows=1 ;;
  *) echo 'ERROR: agent-runtime 支持 Linux、macOS 和 Windows Git Bash' >&2; exit 1 ;;
esac
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
base="${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills"
if [ "$windows" = 1 ]; then
  base="$(node -p 'require("node:path").join(process.env.XDG_DATA_HOME || require("node:os").homedir() + "/.local/share", "agent-skills")' | tr -d '\r')"
  base="$(cygpath -u "$base")"
fi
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

[ "${AGENT_SKILLS_NO_CONFIG_WRITE:-0}" != 1 ] || exit 0
selected="${AGENT_SKILLS_SELECTED_HOSTS:-${2:-}}"
case ",$selected," in *,codex,*|*,claude,*|*,antigravity,*) ;; *) exit 0 ;; esac
node_bin="$(command -v node)"
stdio="$dest/lib/stdio.mjs"
mt="$root/scripts/migrate-agents-tail.py"
if [ "$windows" = 1 ]; then
  node_bin="$(node -p 'require("node:fs").realpathSync.native(process.execPath)' | tr -d '\r')"
  stdio="$(cygpath -m "$stdio")"
  mt="$(cygpath -m "$mt")"
elif [[ "$node_bin" == *fnm_multishells* ]]; then
  node_bin="$(node -p 'process.execPath')"
fi

_py_probe() { "$1" "${@:2}" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 7) else 1)" >/dev/null 2>&1; }
if _py_probe python3; then
  :
elif _py_probe python; then
  python3() { command python "$@"; }
elif _py_probe py -3; then
  python3() { command py -3 "$@"; }
else
  echo 'ERROR: 缺少可用 Python 3，无法写入 agent_runtime MCP 配置' >&2
  exit 1
fi
unset -f _py_probe

find_toml_py() {
  if python3 -c 'import tomllib' 2>/dev/null; then
    printf '%s' "python3"
    return 0
  fi
  local uv_bin="" uv_py="" ext=""
  [ "$windows" = 1 ] && ext=".exe"
  uv_bin="$(command -v uv 2>/dev/null || true)"
  [ -n "$uv_bin" ] || [ ! -x "$HOME/.local/bin/uv$ext" ] || uv_bin="$HOME/.local/bin/uv$ext"
  if [ -n "$uv_bin" ]; then
    uv_py="$("$uv_bin" python find '>=3.11' 2>/dev/null | tr -d '\r' || true)"
    if [ -n "$uv_py" ]; then
      if [ "$windows" = 1 ] && command -v cygpath >/dev/null 2>&1; then uv_py="$(cygpath -u "$uv_py")"; fi
      if "$uv_py" -c 'import tomllib' 2>/dev/null; then
        printf '%s' "$uv_py"
        return 0
      fi
    fi
  fi
  return 1
}

failed=0
for h in codex claude antigravity; do
  case ",$selected," in *,"$h",*) ;; *) continue ;; esac
  py_cmd="python3"
  if [ "$h" = codex ]; then
    if ! py_cmd="$(find_toml_py)"; then
      echo 'ERROR: codex agent_runtime MCP 写入需要 Python 3.11+(tomllib)，请安装后重跑' >&2
      failed=$((failed + 1))
      continue
    fi
  fi
  if ! AGENT_RUNTIME_NODE="$node_bin" AGENT_RUNTIME_STDIO="$stdio" \
       "$py_cmd" "$mt" --runtime-mcp "$h"; then
    failed=$((failed + 1))
  fi
done
[ "$failed" -eq 0 ] || exit 1
