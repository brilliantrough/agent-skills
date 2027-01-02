#!/usr/bin/env bash
# skills-sync.sh — 本仓分组同步 + 外部依赖(pi/opencode/codex 三个 setup 共用,也可单跑)
#
# 分组 = 仓库 skills/ 下的目录(base/research/accel/kb/ppt):新增 skill 只需放入对应组目录。
# 策略:base/research/accel/ppt 每次刷新且漂移先备份;kb 每次刷新、不备份。
# 安装:整目录复制到 ~/.agents/skills/<名>;Claude Code(~/.claude/skills/<名>)与 Antigravity
#       (~/.gemini/config/skills/<名>,原生 CLI/App 与 T3 Code 隔离目录共用)建逐个 skill 的符号链接
#       (Git Bash 无真链接时退回复制),Claude 另按选择部署审查代理。
# 备份:~/.local/share/agent-skills/.backups/<组>/<名>.bak-<时间戳>(回流仓库后自行删除)。
#
# 用法:skills-sync.sh [--antigravity] [all|base|research|accel|kb|ppt ...]
# --antigravity 维护 ~/.gemini/config/skills/<名> 链接并清理旧 skills.json 重复项；公共规则仍由 AGENTS_TAIL 控制。
#       无参数/all = 全部组;可传多个组(例如 base research);setup 默认至少传 base。
# 统一入口公共模式：AGENT_SKILLS_COMMON=1 AGENTS_TAIL=0 bash skills-sync.sh …
#       无论是否装/选 Claude、Antigravity，都给 Claude(自定义 CLAUDE_CONFIG_DIR 尽力遵循)与
#       Antigravity(~/.gemini/config/skills)建逐 Skill 链接；只做轻量发现，不装客户端、不写其他宿主专用配置。
#       公共规则改为按宿主显式 `scripts/migrate-agents-tail.py --sync-host HOST`。
#       AGENT_SKILLS_CLAUDE_ROLES=1 才在公共模式安装三个 Claude 审查代理。
# 源:与四个 setup 共用一棵本地源码树(默认受管 clone,见 acquire_source);
#     AGENT_SKILLS_SOURCE 指向已有工作树时只读使用;分支/Fork 验收仍用 AGENT_SKILLS_REF / AGENT_SKILLS_REPO。
set -euo pipefail

antigravity=0
if [ "${1:-}" = --antigravity ]; then antigravity=1; shift; fi

SCOPE_ARGS=("$@")
[ "${#SCOPE_ARGS[@]}" -gt 0 ] || SCOPE_ARGS=(all)
SYNC_GROUPS=""
add_group() {
  case " $SYNC_GROUPS " in *" $1 "*) return ;; esac
  SYNC_GROUPS="${SYNC_GROUPS:+$SYNC_GROUPS }$1"
}
if [ "${#SCOPE_ARGS[@]}" = 1 ] && [ "${SCOPE_ARGS[0]}" = all ]; then
  SYNC_GROUPS="base research accel kb ppt"
else
  for scope in "${SCOPE_ARGS[@]}"; do
    case "$scope" in
      base|research|accel|kb|ppt) add_group "$scope" ;;
      all) echo "用法: $0 [all|base|research|accel|kb|ppt ...](all 不能与其他组混用)" >&2; exit 2 ;;
      *) echo "用法: $0 [all|base|research|accel|kb|ppt ...]" >&2; exit 2 ;;
    esac
  done
fi

COMMON="${AGENT_SKILLS_COMMON:-0}"
CLAUDE_ROLES="${AGENT_SKILLS_CLAUDE_ROLES:-0}"

# ---- 开始即收集本脚本的全部选择；根 setup 可用环境变量预答，后续不再提问 ----
if [ -z "${AGENTS_TAIL+x}" ]; then
  AGENTS_TAIL=1
  # 统一入口公共模式按宿主显式 --sync-host 写规则，不默认改写已装宿主
  if [ "$COMMON" = 1 ]; then
    AGENTS_TAIL=0
  elif [ "${ASSUME_YES:-0}" != 1 ] && { : </dev/tty; } 2>/dev/null; then
    printf '同步公共规则到本账号已安装宿主的用户级指令文件？[Y/n] '
    read -r sync_answer </dev/tty || sync_answer=""
    case "${sync_answer:-Y}" in [Nn]*) AGENTS_TAIL=0 ;; esac
  fi
fi
if [ -z "${SKILLS_EXTERNAL+x}" ]; then
  SKILLS_EXTERNAL=core
  if [ "${ASSUME_YES:-0}" != 1 ] && { : </dev/tty; } 2>/dev/null; then
    printf '外部设计依赖档位：core（核心 6 个）/ full（含营销与专项扩展 10 个）/ skip（跳过）[core]: '
    read -r sync_answer </dev/tty || sync_answer=""
    case "${sync_answer:-core}" in
      ''|[Yy]|core|CORE) SKILLS_EXTERNAL=core ;;
      full|FULL) SKILLS_EXTERNAL=full ;;
      [Nn]|skip|SKIP) SKILLS_EXTERNAL=skip ;;
      *) echo "ERROR: 无效档位 ${sync_answer}（可选 core / full / skip）" >&2; exit 2 ;;
    esac
  fi
fi
export AGENTS_TAIL SKILLS_EXTERNAL

ref="${AGENT_SKILLS_REF:-main}"
repo="${AGENT_SKILLS_REPO:-brilliantrough/agent-skills}"
# ---- 源码基准:模板、skills 与模块都从一棵本地源码树取,不再逐个下载 GitHub raw ----
# 默认复用/更新受管 clone($XDG_DATA_HOME/agent-skills/source),与开发副本分开;
# AGENT_SKILLS_SOURCE 显式指向已有工作树时只读使用(不 pull、不修改),便于候选安装。
# 更新失败但已有克隆时 WARN 后继续并报出所用 commit,不把陈旧克隆静默当成最新。
SELF_RAW=""; RAW=""
file_url() { # 绝对路径 → file:// URL:空格/#/?/%/[/] 必须转义,其余(含 UTF-8)原样保留
  local p="$1" prefix="file://" out="" c i
  if [ "${IS_WIN:-0}" = 1 ] && command -v cygpath >/dev/null 2>&1; then
    p="$(cygpath -m "$p")"; prefix="file:///"
  fi
  for ((i = 0; i < ${#p}; i++)); do
    c="${p:i:1}"
    case "$c" in
      ' ') out="$out%20" ;;
      '#'|'?'|'%'|'['|']') out="$out$(printf '%%%02X' "'$c")" ;;
      *) out="$out$c" ;;
    esac
  done
  printf '%s%s' "$prefix" "$out"
}

acquire_source() {
  local root repo repo_url ref commit updated=0 created=0
  repo="${AGENT_SKILLS_REPO:-brilliantrough/agent-skills}"
  ref="${AGENT_SKILLS_REF:-main}"
  root="${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills/source"
  if [ -n "${AGENT_SKILLS_SOURCE:-}" ]; then
    root="$AGENT_SKILLS_SOURCE"
    [ -d "$root/skills" ] && [ -d "$root/templates" ] || {
      echo "ERROR: AGENT_SKILLS_SOURCE=$root 不是本仓工作树(缺 skills/ 或 templates/)" >&2; return 1; }
    root="$(cd "$root" && pwd)"
    echo "源: $root(显式 AGENT_SKILLS_SOURCE,只读)"
  else
    command -v git >/dev/null 2>&1 || {
      echo "ERROR: 需要 git 维护源码基准 $root;或设 AGENT_SKILLS_SOURCE 指向已有本仓工作树" >&2; return 1; }
    if [ ! -d "$root/.git" ]; then
      echo "首次克隆 $repo@$ref -> $root"
      [ -d "$root" ] || created=1
      mkdir -p "$root" && git -C "$root" init -q || return 1
    fi
    # AGENT_SKILLS_REPO 既可是 owner/name,也可是可克隆 URL(file:///path、https://…)
    case "$repo" in
      *://*|/*|.*) repo_url="$repo" ;;
      *) repo_url="https://github.com/$repo.git" ;;
    esac
    if ! git -C "$root" remote set-url origin "$repo_url" 2>/dev/null; then
      git -C "$root" remote add origin "$repo_url" || return 1
    fi
    if git -C "$root" fetch --depth 1 -q origin "$ref" 2>/dev/null \
      && git -C "$root" checkout -q --force --detach FETCH_HEAD 2>/dev/null; then
      updated=1
    fi
    commit="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || true)"
    if [ "$updated" != 1 ]; then
      [ -n "$commit" ] || {
        [ "$created" != 1 ] || rm -rf "$root"
        echo "ERROR: 取不到源码 $repo@$ref,且 $root 没有可用副本;检查代理/git,或设 AGENT_SKILLS_SOURCE" >&2; return 1; }
      echo "WARN: 更新 $repo@$ref 失败,继续用已有克隆 $commit(可能不是最新)" >&2
    fi
    echo "源: $root($repo@$ref,$commit)"
  fi
  [ -d "$root/skills" ] && [ -d "$root/templates" ] || {
    echo "ERROR: 源码基准 $root 缺 skills/ 或 templates/" >&2; return 1; }
  SOURCE_ROOT="$root"
  SELF_RAW="$(file_url "$root")"
  RAW="$SELF_RAW/templates"
  # 子脚本(modules/run.sh、skills-sync.sh)复用同一棵树,不二次克隆
  export SOURCE_ROOT SELF_RAW RAW AGENT_SKILLS_SOURCE="$root"
}

acquire_source || exit 1
source_root="$SOURCE_ROOT"
SRC="$source_root/skills"
[ -d "$SRC" ] || { echo "ERROR: 源目录不完整 $SRC" >&2; exit 1; }
with_ppt=0
case " $SYNC_GROUPS " in
  *" ppt "*)
    [ -f "$SRC/ppt/nju-ppt/scripts/prepare.py" ] && [ -f "$SRC/ppt/nju-ppt/scripts/prepare_html.mjs" ] || {
      echo "ERROR: $ref 源码树尚不包含完整 ppt 组；不要用旧版或仅有 SKILL.md 的副本冒充安装成功" >&2; exit 1;
    }
    with_ppt=1 ;;
esac

LIVE="$HOME/.agents/skills"
BACKUPS="$HOME/.local/share/agent-skills/.backups"
TS="$(date +%Y%m%d%H%M%S)"
N_INST=0; N_UPD=0; N_SAME=0

# 漂移比对忽略行尾差异(历史 CRLF 安装 vs tarball 的 LF;BSD diff 不支持时退回逐字节)
DIFF_RQ=(diff -rq)
# Git Bash 的 ln -s 默认是拷贝,不当作链接用
CAN_LINK=1
case "$(uname -s 2>/dev/null || true)" in MINGW*|MSYS*|CYGWIN*) CAN_LINK=0 ;; esac
if diff --strip-trailing-cr /dev/null /dev/null >/dev/null 2>&1; then DIFF_RQ=(diff -rq --strip-trailing-cr); fi

copy_sync() {  # 整目录替换(先建临时再换名,避免半拷状态)
  local src="$1" dest="$2" tmp
  mkdir -p "$(dirname "$dest")"
  tmp="$dest.new-$$"; rm -rf "$tmp"
  cp -a "$src" "$tmp"
  rm -rf "$dest"
  mv "$tmp" "$dest"
}

SYNCED_SKILLS=" "
sync_one() {  # $1=组 $2=备份(1|0) $3=名
  local grp="$1" dobak="$2" s="$3"
  local src="$SRC/$grp/$s" live="$LIVE/$s"
  SYNCED_SKILLS="$SYNCED_SKILLS$s "
  # 复制回退平台上,上轮由本脚本拷进宿主目录的副本内容等于更新前的共享目录;
  # 先比对再覆盖,之后才认它受管并继续跟随升级。真实独立内容不会被误判。
  local managed_claude=0 managed_agy=0
  if [ -n "$claude_skills" ] && [ -d "$claude_skills/$s" ] && [ ! -L "$claude_skills/$s" ] \
    && "${DIFF_RQ[@]}" "$live" "$claude_skills/$s" >/dev/null 2>&1; then managed_claude=1; fi
  if [ -n "$agy_skills" ] && [ -d "$agy_skills/$s" ] && [ ! -L "$agy_skills/$s" ] \
    && "${DIFF_RQ[@]}" "$live" "$agy_skills/$s" >/dev/null 2>&1; then managed_agy=1; fi
  if [ ! -d "$live" ]; then
    copy_sync "$src" "$live"; echo "installed: $grp/$s"; N_INST=$((N_INST+1))
  elif "${DIFF_RQ[@]}" "$src" "$live" >/dev/null 2>&1; then
    echo "unchanged: $grp/$s"; N_SAME=$((N_SAME+1))
  else
    if [ "$dobak" = 1 ]; then
      mkdir -p "$BACKUPS/$grp"; cp -a "$live" "$BACKUPS/$grp/$s.bak-$TS"
      echo "updated: $grp/$s(本地有未回流改动,已备份到 $BACKUPS/$grp/$s.bak-$TS;记得回流仓库)"
    else
      echo "updated: $grp/$s"
    fi
    copy_sync "$src" "$live"; N_UPD=$((N_UPD+1))
  fi
  link_mirror "$claude_skills" "$s" "$live" "$managed_claude" "../../.agents/skills/$s"
  link_mirror "$agy_skills" "$s" "$live" "$managed_agy" "../../../.agents/skills/$s"
}

# 宿主发现入口:公共模式总是提供 Claude 与 Antigravity 链接目录;
# 单宿主模式按已装特征维护(裸 ~/.gemini 可能是 Gemini CLI,不当成 Antigravity)。
claude_home="$HOME/.claude"; claude_skills=""; agy_skills=""
if [ "$COMMON" = 1 ]; then
  claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  case "$claude_home" in "~/"*) claude_home="$HOME/${claude_home#\~/}" ;; esac
  claude_skills="$claude_home/skills"
  agy_skills="$HOME/.gemini/config/skills"
else
  if [ "$antigravity" != 1 ] && [ -d "$HOME/.claude" ]; then claude_skills="$HOME/.claude/skills"; fi
  if [ "$antigravity" = 1 ] || [ -d "$HOME/.gemini/antigravity" ] \
    || [ -d "$HOME/.gemini/antigravity-cli" ] || [ -d "$HOME/.gemini/config/skills" ]; then
    agy_skills="$HOME/.gemini/config/skills"
  fi
fi

keep_foreign() {  # 本机同名 Skill 来自其他来源或有改动:保留并说明
  echo "kept: $1 来自其他来源或有本机改动,不覆盖;要由本仓维护请先手动删除它" >&2
}

link_mirror() {  # $1=目标目录 $2=名 $3=共享实体目录 $4=镜像是否为受管副本(1|0) $5=旧版相对链接;只留一份实体
  local target_dir="$1" s="$2" live="$3" managed="$4" old_rel="${5:-}" mirror rel target_link
  [ -n "$target_dir" ] || return 0
  mirror="$target_dir/$s"
  rel="$live"                        # 绝对目标:宿主目录或其父级是符号链接时仍然正确
  mkdir -p "$target_dir"
  if [ -e "$mirror" ] && [ "$mirror" -ef "$live" ]; then return 0; fi
  if [ -L "$mirror" ]; then
    if [ -e "$mirror" ]; then keep_foreign "$mirror"; return 0; fi
    target_link="$(readlink "$mirror" 2>/dev/null || true)"
    if [ "$target_link" = "$rel" ] || { [ -n "$old_rel" ] && [ "$target_link" = "$old_rel" ]; }; then
      rm -f "$mirror"
    else
      keep_foreign "$mirror"; return 0
    fi
  elif [ -e "$mirror" ]; then  # 真实目录:内容已一致就不再改写
    if "${DIFF_RQ[@]}" "$live" "$mirror" >/dev/null 2>&1; then return 0; fi
    # 只有内容等于更新前共享目录(受管副本)才继续跟随升级
    if [ "$managed" != 1 ]; then keep_foreign "$mirror"; return 0; fi
    rm -rf "$mirror"
  fi
  if [ "$CAN_LINK" = 1 ]; then
    ln -s "$rel" "$mirror"; echo "linked: $mirror"
  else
    copy_sync "$live" "$mirror"; echo "copied: $mirror"
  fi
}

for g in $SYNC_GROUPS; do
  case "$g" in
    base|research|accel|ppt) bak=1 ;;
    kb)                      bak=0 ;;
  esac
  [ -d "$SRC/$g" ] || continue
  echo "== $g 组(refresh$([ "$bak" = 1 ] && echo ',漂移先备份')) =="
  for d in "$SRC/$g"/*/; do
    [ -f "$d/SKILL.md" ] && sync_one "$g" "$bak" "$(basename "$d")"
  done
done

# deprecated: 已并入深模块或退役的旧受管 Skill 目录；
# 仅在同步对应组且本仓不再包含该目录时退役旧受管副本与镜像（备份后移除，保留他源副本）。
retire_managed_skill() { # $1=组 $2=旧目录名
  local _grp="$1" _name="$2" _retire_live="$LIVE/$2" _mroot _mpath _mlink
  [ ! -d "$SRC/$_grp/$_name" ] || return 0
  for _mroot in "$claude_skills" "$agy_skills"; do
    [ -n "$_mroot" ] || continue
    _mpath="$_mroot/$_name"
    if [ -L "$_mpath" ]; then
      _mlink="$(readlink "$_mpath" 2>/dev/null || true)"
      if { [ -e "$_retire_live" ] && [ "$_mpath" -ef "$_retire_live" ]; } \
        || [ "$_mlink" = "$_retire_live" ] \
        || [ "$_mlink" = "../../.agents/skills/$_name" ] \
        || [ "$_mlink" = "../../../.agents/skills/$_name" ]; then
        rm -f "$_mpath"; echo "retired link: $_mpath"
      fi
    elif [ -d "$_mpath" ] && [ -d "$_retire_live" ] && "${DIFF_RQ[@]}" "$_retire_live" "$_mpath" >/dev/null 2>&1; then
      rm -rf "$_mpath"; echo "retired copy: $_mpath"
    fi
  done
  if [ -d "$_retire_live" ] && [ ! -L "$_retire_live" ]; then
    mkdir -p "$BACKUPS"
    mv "$_retire_live" "$BACKUPS/retired-$_name-$TS"
    echo "retired: $_retire_live -> $BACKUPS/retired-$_name-$TS"
  fi
}

case " $SYNC_GROUPS " in
  *" base "*)
    for _old_base in project-rules-setup deepseek-efficiency quick-do orca-plan-execute t3-plan-execute; do
      retire_managed_skill base "$_old_base"
    done
    ;;
esac
case " $SYNC_GROUPS " in
  *" research "*)
    for _old_res in exp-discuss exp-probe exp-batch exp-campaign; do
      retire_managed_skill research "$_old_res"
    done
    ;;
esac

echo "== 本仓 skills 同步完成:装 $N_INST,更新 $N_UPD,未变 $N_SAME =="

MANAGED_CLAUDE_EXT=" "; MANAGED_AGY_EXT=" "
if [ "$CAN_LINK" != 1 ]; then
  for d in "$LIVE"/*/; do
    [ -f "$d/SKILL.md" ] || continue
    name="$(basename "$d")"
    case "$SYNCED_SKILLS" in *" $name "*) continue ;; esac
    if [ -n "$claude_skills" ] && [ -d "$claude_skills/$name" ] && [ ! -L "$claude_skills/$name" ] \
      && "${DIFF_RQ[@]}" "${d%/}" "$claude_skills/$name" >/dev/null 2>&1; then
      MANAGED_CLAUDE_EXT="$MANAGED_CLAUDE_EXT$name "
    fi
    if [ -n "$agy_skills" ] && [ -d "$agy_skills/$name" ] && [ ! -L "$agy_skills/$name" ] \
      && "${DIFF_RQ[@]}" "${d%/}" "$agy_skills/$name" >/dev/null 2>&1; then
      MANAGED_AGY_EXT="$MANAGED_AGY_EXT$name "
    fi
  done
fi

# Claude Code 独立审查与评议代理;有差异先备份再写,链接写入目标。
# 公共模式只在明确选择(AGENT_SKILLS_CLAUDE_ROLES=1)时写,不因发现目录触发。
if [ "$COMMON" = 1 ]; then
  [ "$CLAUDE_ROLES" = 1 ] && claude_agents="$claude_home/agents" || claude_agents=""
elif [ -z "${AGENTS_TAIL_HOST:-}" ] && [ "$antigravity" != 1 ] && { [ -d "$HOME/.claude/agents" ] || [ -f "$HOME/.claude/settings.json" ] || [ -f "$HOME/.claude/CLAUDE.md" ] || command -v claude >/dev/null 2>&1; }; then
  claude_agents="$HOME/.claude/agents"
else
  claude_agents=""
fi
for claude_role in consolidation-reviewer verification-reviewer unslop-reviewer exp-reviewer perf-reviewer; do
  [ -n "$claude_agents" ] || break
  case "$claude_role" in
    consolidation-reviewer) claude_skill=consolidator ;;
    verification-reviewer) claude_skill=verification ;;
    unslop-reviewer) claude_skill=unslop-changes ;;
    exp-reviewer) claude_skill=paper-exp-strategy ;;
    perf-reviewer) claude_skill=pytorch-perf-tuning ;;
  esac
  claude_agent_src="$source_root/templates/claude/agents/$claude_role.md"
  claude_agent="$claude_agents/$claude_role.md"
  if [ -d "$LIVE/$claude_skill" ] && [ -f "$claude_agent_src" ]; then
    if [ -f "$claude_agent" ] && cmp -s "$claude_agent_src" "$claude_agent"; then
      echo "unchanged: $claude_agent"
    else
      mkdir -p "$claude_agents"
      [ ! -f "$claude_agent" ] || cp -p "$claude_agent" "$claude_agent.bak-$TS"
      cat "$claude_agent_src" > "$claude_agent"; echo "wrote: $claude_agent"
    fi
  fi
done
echo "== 外部 skills:设计依赖(core/full/skip)、PPT引擎(按组) + 更新已登记第三方(不含本仓) =="
status=0
if [ "$with_ppt" = 1 ]; then
  bash "$source_root/skills-external.sh" --ppt || status=1
else
  bash "$source_root/skills-external.sh" || status=1
fi

prepare_ppt() {
  local candidate home_native script_native
  local py=()
  if [ -n "${NJU_PPT_PYTHON:-}" ]; then
    py=("$NJU_PPT_PYTHON")
  else
    for candidate in python3 python py; do
      command -v "$candidate" >/dev/null 2>&1 || continue
      py=("$candidate"); [ "$candidate" != py ] || py+=(-3)
      if "${py[@]}" -c 'import sys; sys.exit(sys.version_info < (3,10))' >/dev/null 2>&1; then break; fi
      py=()
    done
  fi
  if [ "${#py[@]}" = 0 ] || ! "${py[@]}" -c 'import sys; sys.exit(sys.version_info < (3,10))' >/dev/null 2>&1; then
    echo "ERROR: ppt 文件已同步，但缺 Python 3.10+；安装后可设 NJU_PPT_PYTHON 再重跑" >&2; return 1
  fi
  home_native="$HOME"; script_native="$LIVE/nju-ppt/scripts/prepare.py"
  if command -v cygpath >/dev/null 2>&1; then
    home_native="$(cygpath -w "$home_native")"; script_native="$(cygpath -w "$script_native")"
  fi
  echo "== ppt: 准备独立 Python 环境与核心依赖(不修改系统 Python) =="
  "${py[@]}" "$script_native" --home "$home_native" --install
}

if [ "$with_ppt" = 1 ]; then prepare_ppt || status=1; fi

if [ "$with_ppt" = 1 ]; then
  echo "== ppt: 准备独立 HTML 环境与 Node 依赖（不修改共享 Dashi） =="
  home_native="$HOME"; html_script="$LIVE/nju-ppt/scripts/prepare_html.mjs"
  if command -v cygpath >/dev/null 2>&1; then
    home_native="$(cygpath -w "$home_native")"; html_script="$(cygpath -w "$html_script")"
  fi
  node "$html_script" --home "$home_native" --install || status=1
fi

# 单跑 skills-sync.sh 时（不经 setup/update-hosts 的 resolve_python3），兼容 Windows 无可用 python3 别名
if python3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 6) else 1)" >/dev/null 2>&1; then
  :
elif command -v python >/dev/null 2>&1 && python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 6) else 1)" >/dev/null 2>&1; then
  python3() { command python "$@"; }
elif command -v py >/dev/null 2>&1 && py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 6) else 1)" >/dev/null 2>&1; then
  python3() { command py -3 "$@"; }
fi

inject_agents_md() {
  [ "$AGENTS_TAIL" = 1 ] || return 0
  if [ -n "${AGENTS_TAIL_HOST:-}" ]; then
    python3 "$source_root/scripts/migrate-agents-tail.py" --sync-host "$AGENTS_TAIL_HOST"
  else
    python3 "$source_root/scripts/migrate-agents-tail.py" --sync-global
  fi
}
backfill_mirrors() {  # $1=目标目录 $2=旧相对前缀 $3=受管副本名单
  local target_dir="$1" old_prefix="$2" managed_list="$3" d name managed
  [ -n "$target_dir" ] || return 0
  for d in "$LIVE"/*/; do
    [ -f "$d/SKILL.md" ] || continue
    name="$(basename "$d")"
    case "$SYNCED_SKILLS" in *" $name "*) continue ;; esac
    managed=0
    case "$managed_list" in *" $name "*) managed=1 ;; esac
    link_mirror "$target_dir" "$name" "${d%/}" "$managed" "$old_prefix/$name"
  done
}
# 发现目录还可能有以前选过的组和刚装/更新的第三方 Skill，统一经 link_mirror 补齐或修复旧链接。
if [ -n "$claude_skills" ]; then
  backfill_mirrors "$claude_skills" "../../.agents/skills" "$MANAGED_CLAUDE_EXT"
fi
if [ -n "$agy_skills" ]; then
  backfill_mirrors "$agy_skills" "../../../.agents/skills" "$MANAGED_AGY_EXT"
  if [ "$antigravity" = 1 ]; then
    python3 "$source_root/scripts/migrate-agents-tail.py" --antigravity-skills || exit 1
  else
    python3 "$source_root/scripts/migrate-agents-tail.py" --antigravity-skills || status=1
  fi
fi
if [ "$antigravity" = 1 ]; then
  export AGENTS_TAIL_HOST=antigravity
  python3 "$source_root/scripts/migrate-agents-tail.py" --antigravity-mcp || status=1
fi
inject_agents_md || status=1

exit "$status"
