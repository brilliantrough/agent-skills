#!/usr/bin/env bash
# setup.sh 已固定本次源码版本；借用现有前置选择，不启动 DSH。
set -euo pipefail
root="${SOURCE_ROOT:?请通过 setup.sh 启动}"
IS_WIN=0
case "$(uname -s 2>/dev/null || true)" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
BIN_EXT=""; [ "$IS_WIN" = 1 ] && BIN_EXT=".exe"
source "$root/dsh-setup.sh"
source "$root/scripts/runtime-deps.sh"
YES=0; CHOOSE=0; hosts_arg=''; explicit=0; flags=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --hosts) [ "$#" -ge 2 ] || { echo '缺少 --hosts 名单' >&2; exit 2; }; explicit=1; hosts_arg="$2"; shift ;;
    -y|--yes) YES=1; flags+=(-y) ;;
    --choose) CHOOSE=1; flags+=(--choose) ;;
    *) echo "未知参数: $1；见 setup.sh --help" >&2; exit 2 ;;
  esac
  shift
done
if [ "$CHOOSE" = 1 ] && [ "$YES" = 1 ]; then echo '请分别使用 --choose（重选）或 -y（沿用）。' >&2; exit 2; fi
if [ "$CHOOSE" = 1 ] && ! have_tty; then echo '--choose 需要交互终端' >&2; exit 2; fi
# 统一入口显示自己的摘要，旧偏好文件仍按同一白名单和锁读写。
YES=1 preferences_init
saved="$(preference_get SHARED_HOSTS || true)"
if [ "$explicit" = 0 ]; then
  hosts_arg="$saved"
  if [ -z "$saved" ] || [ "$CHOOSE" = 1 ]; then
    if ! have_tty || [ "$YES" = 1 ]; then
      echo '首次无人值守更新请指定 --hosts opencode,pi 等，或 --hosts none 只同步公共项。' >&2; exit 2
    fi
    read -r -p "本机要配置哪些宿主？all 全部，或 opencode,pi,dsh,codex,claude,antigravity；none 仅公共项 [${saved:-opencode}]: " hosts_arg </dev/tty || exit 1
    hosts_arg="${hosts_arg:-${saved:-opencode}}"
  fi
fi
preference_put SHARED_HOSTS "$hosts_arg" || { echo '宿主名单无效，请用逗号分隔，或单填 all / none。' >&2; exit 2; }
hosts=()
if [ "$hosts_arg" = all ]; then
  case "$(uname -s 2>/dev/null || true)" in
    MINGW*|MSYS*|CYGWIN*)
      echo '提示: DSH 仅支持 Linux / macOS，Windows 下 all 跳过 dsh。'
      hosts=(opencode pi codex claude antigravity) ;;
    *) hosts=(opencode pi dsh codex claude antigravity) ;;
  esac
else
  for host in opencode pi dsh codex claude antigravity; do
    case ",$hosts_arg," in *,"$host",*) hosts+=("$host") ;; esac
  done
fi
selected_hosts=""
for host in ${hosts[@]+"${hosts[@]}"}; do
  selected_hosts="${selected_hosts:+$selected_hosts,}$host"
done
if [ "$hosts_arg" != none ] && [ "$YES" != 1 ] && ! have_tty; then
  echo '无交互终端：请显式加 -y 以使用宿主安装偏好（可能升级客户端、更新共享 worker）。' >&2; exit 2
fi
groups=(base)
for group in research accel kb ppt; do
  key="SHARED_$(printf '%s' "$group" | tr 'a-z' 'A-Z')"
  if ask "同步可选 Skill 组 $group？" N "$key"; then groups+=("$group"); fi
done
case "${SKILLS_EXTERNAL:-}" in
  '')
    saved_ext="$(preference_get SHARED_EXTERNAL || true)"
    case "$saved_ext" in
      1) saved_ext=core ;;
      0) saved_ext=skip ;;
      core|full|skip) ;;
      *) saved_ext='' ;;
    esac
    if [ "${PREF_REUSE:-0}" = 1 ] && [ "${CHOOSE:-0}" != 1 ]; then
      SKILLS_EXTERNAL="${saved_ext:-core}"
    elif [ "${YES:-0}" = 1 ] || ! have_tty; then
      SKILLS_EXTERNAL="${saved_ext:-core}"
    else
      read -r -p "外部设计 Skill 档位？core 核心 6 个 / full 含营销与专项扩展 10 个 / skip 跳过 [${saved_ext:-core}]: " ext_ans </dev/tty || exit 1
      case "${ext_ans:-${saved_ext:-core}}" in
        core|CORE|[Yy]) SKILLS_EXTERNAL=core ;;
        full|FULL) SKILLS_EXTERNAL=full ;;
        skip|SKIP|[Nn]) SKILLS_EXTERNAL=skip ;;
        *) echo "ERROR: 无效档位 ${ext_ans}（可选 core / full / skip）" >&2; exit 2 ;;
      esac
    fi
    preference_put SHARED_EXTERNAL "$SKILLS_EXTERNAL" ;;
  install|core) SKILLS_EXTERNAL=core ;;
  full|skip) ;;
  *) echo "ERROR: 无效 SKILLS_EXTERNAL=${SKILLS_EXTERNAL}（可选 core / full / skip / install）" >&2; exit 2 ;;
esac
mod="$root/modules/run.sh"
known="$(bash "$mod" --host common --list | awk '{print $1}' | paste -sd, -)"
mod_env=(); mod_flags=()
[ "$YES" != 1 ] || mod_flags+=(--yes)
if [ "${PREF_REUSE:-0}" = 1 ]; then
  old_known="$(preference_get SHARED_MODULES_KNOWN || true)"; old_sel="$(preference_get SHARED_MODULES || true)"
  if [ -z "$old_known" ]; then
    # 共用模块属于本机，即使本轮只更新 Skill，也保留原宿主选择过的项。
    for k in OC PI DSH CODEX; do
      old_known+=",$(preference_get "${k}_MODULES_KNOWN" || true)"
      old_sel+=",$(preference_get "${k}_MODULES" || true)"
    done
  fi
  mod_env=("AGENT_SKILLS_MODULE_SELECTION=$old_sel" "AGENT_SKILLS_MODULE_KNOWN=$old_known")
fi
selected="$(env ${mod_env[@]+"${mod_env[@]}"} bash "$mod" --host common ${mod_flags[@]+"${mod_flags[@]}"} --select)"
shared_modules="${selected//$'\n'/,}"
preference_put SHARED_MODULES "$shared_modules"
preference_put SHARED_MODULES_KNOWN "$known"
need_node=0; need_bun=0; need_uv=0
for h in ${hosts[@]+"${hosts[@]}"}; do
  case "$h" in
    opencode|pi|dsh|codex) need_node=1; need_bun=1; need_uv=1 ;;
    claude|antigravity) need_node=1 ;;
  esac
done
[ "$SKILLS_EXTERNAL" = skip ] || need_node=1
case " ${groups[*]} " in *' ppt '*) need_node=1 ;; esac
case ",$shared_modules," in
  *,agent-runtime,*|*,light-science,*|*,playwright-cli,*|*,billion-context,*) need_node=1 ;;
esac
case ",$shared_modules," in
  *,strictdoc,*) need_uv=1 ;;
esac
runtime_plan_collect "$need_node" "$need_bun" "$need_uv"
echo "本机宿主: $hosts_arg；共享 Skill: ${groups[*]}；外部设计: $SKILLS_EXTERNAL；公共模块: ${shared_modules:-无}"
if [ "$YES" != 1 ] && have_tty; then ask_builtin '按以上选择更新？' Y || exit 0; fi
minor=6; case " ${groups[*]} " in *' ppt '*) minor=10 ;; esac
resolve_python3 "$minor" || { echo "共享发现入口需要 Python 3.$minor+（python3 / python / py -3），请安装后重跑。" >&2; exit 1; }
preferences_commit
saved="$(if [ ! -L "$PREF_FILE" ] && [ -f "$PREF_FILE" ]; then
  YES=1 preferences_init
  printf '%s\n' "$PREF_SESSION" | LC_ALL=C sort
fi)"
if [ "$saved" != "$(printf '%s\n' "$PREF_SESSION" | LC_ALL=C sort)" ]; then
  echo 'ERROR: 本轮安装偏好未保存；未执行更新。请处理上述告警后重跑。' >&2
  exit 1
fi
runtime_apply || exit 1
roles=0; case " ${hosts[*]+"${hosts[*]}"} " in *' claude '*) roles=1 ;; esac
AGENT_SKILLS_COMMON=1 AGENT_SKILLS_CLAUDE_ROLES="$roles" AGENTS_TAIL=0 SKILLS_EXTERNAL="$SKILLS_EXTERNAL" \
  bash "$root/skills-sync.sh" "${groups[@]}"
# claude-mem 是共享 worker：各宿主的官方安装器都会停掉它，逐个重启会互相打断。
# 这里记下运行前状态，各宿主只装自己的 IDE 集成，收尾（含中途失败）只恢复一次。
mem_settings="${CLAUDE_MEM_DATA_DIR:-$HOME/.claude-mem}/settings.json"
mem_was_alive=0; mem_worker_alive "$mem_settings" && mem_was_alive=1
restore_mem_worker() {
  [ "${mem_was_alive:-0}" = 1 ] || return 0
  mem_worker_alive "$mem_settings" && return 0
  mem_worker_restore "$mem_settings" 1 || true
}
trap restore_mem_worker EXIT
run_host() {
  local host="$1" prefix=""
  case "$host" in claude|antigravity) python3 "$root/scripts/migrate-agents-tail.py" --retire-context-mode "$host" ;; esac
  case "$host" in
    claude|antigravity)
      if [ "${AGENTS_TAIL:-1}" = 1 ]; then python3 "$root/scripts/migrate-agents-tail.py" --sync-host "$host"; fi
      if [ "${AGENT_SKILLS_NO_CONFIG_WRITE:-0}" != 1 ] && ! command -v codegraph >/dev/null && [ ! -x "$HOME/.local/bin/codegraph$BIN_EXT" ]; then
        bash "$root/modules/codegraph/setup.sh" --host cli
      fi
      if [ "$host" = claude ]; then
        python3 "$root/scripts/migrate-agents-tail.py" --base-mcp claude
        return 0
      fi
      # 本机已有 claude-mem runtime 与 bun 时，接入官方 Antigravity 原生插件（含 hooks 与 MCP，不重启共享 worker）。
      local claude_dir mem_cli mem_worker mem_mcp bun_dir node_exec mem_claude_dir
      local -a mem_env=()
      claude_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
      case "$claude_dir" in "~/"*) claude_dir="$HOME/${claude_dir#\~/}" ;; esac
      mem_cli="$claude_dir/plugins/marketplaces/thedotmack/dist/npx-cli/index.js"
      mem_worker="$claude_dir/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs"
      mem_mcp="$claude_dir/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs"
      bun_dir="${BUN_INSTALL:-$HOME/.bun}"
      case "$bun_dir" in "~/"*) bun_dir="$HOME/${bun_dir#\~/}" ;; esac
      if [ "${AGENT_SKILLS_NO_CONFIG_WRITE:-0}" != 1 ] && [ -f "$mem_cli" ] && [ -f "$mem_worker" ] && [ -f "$mem_mcp" ] \
        && grep -q 'antigravity-cli' "$mem_cli" 2>/dev/null \
        && command -v node >/dev/null 2>&1 && { command -v bun >/dev/null 2>&1 || [ -x "$bun_dir/bin/bun$BIN_EXT" ]; }; then
        node_exec="$(node -p 'process.execPath' 2>/dev/null | tr -d '\r' || true)"
        if [ -n "$node_exec" ]; then
          python3 "$root/scripts/migrate-agents-tail.py" --antigravity-claude-mem-prep "$node_exec"
        fi
        if [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then
          mem_claude_dir="$claude_dir"
          if [ "$IS_WIN" = 1 ] && command -v cygpath >/dev/null 2>&1; then mem_claude_dir="$(cygpath -m "$mem_claude_dir")"; fi
          mem_env=("CLAUDE_CONFIG_DIR=$mem_claude_dir")
        fi
        env ${mem_env[@]+"${mem_env[@]}"} node "$mem_cli" antigravity-cli install
      fi
      python3 "$root/scripts/migrate-agents-tail.py" --antigravity-mcp ;;
    *) case "$host" in opencode) prefix=OC ;; pi) prefix=PI ;; dsh) prefix=DSH ;; codex) prefix=CODEX ;; esac
       AGENT_SKILLS_HOST_ONLY=1 AGENT_SKILLS_HOST_PREFIX="$prefix" AGENT_SKILLS_SHARED_MODULES="$shared_modules" \
         AGENT_SKILLS_MEM_RESTART=0 \
         bash "$root/$host-setup.sh" ${flags[@]+"${flags[@]}"} ;;
  esac
}
fail_rc=0; failed_items=()
for host in ${hosts[@]+"${hosts[@]}"}; do
  echo "== $host 专用配置 =="
  set +e
  ( set -euo pipefail; run_host "$host" )
  rc=$?
  set -e
  if [ "$rc" != 0 ]; then
    echo "ERROR: $host 专用配置失败（退出码 $rc；已记录，继续处理其余宿主）" >&2
    failed_items+=("$host")
    [ "$fail_rc" != 0 ] || fail_rc="$rc"
  fi
done
set +e
AGENT_SKILLS_SELECTED_HOSTS="$selected_hosts" bash "$mod" --host common --selected "$selected"
mod_rc=$?
set -e
if [ "$mod_rc" != 0 ]; then
  failed_items+=("common-modules")
  [ "$fail_rc" != 0 ] || fail_rc="$mod_rc"
fi
if [ "$fail_rc" != 0 ]; then
  echo "ERROR: 本次更新有未完成项：${failed_items[*]}（请核对上方输出）" >&2
  exit "$fail_rc"
fi
echo '本次更新完成。'
