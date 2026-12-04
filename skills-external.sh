#!/usr/bin/env bash
# 四套 setup 经 skills-sync.sh 调用；也可单跑。
# --profile core|full 指定设计依赖档位；--ppt 补 PPT 引擎；--light-science 仅补固定版文献/数据图；
# --uninstall 反安装设计依赖；--yes 免询问。第三方副本由上游管理；同名本地/其他源保留并告警。
set -euo pipefail
with_ppt=0
with_light_science=0
LIGHT_SCIENCE_REF=6597430ad09d8f7c3518ec4cb08829be2b417e18
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
agents=(pi)
[ ! -d "$HOME/.claude" ] || agents+=(claude-code)
status=0

CORE_DESIGN_SKILLS="interface-design impeccable frontend-design web-design-guidelines emil-design-eng animate"
EXTRA_DESIGN_SKILLS="huashu-design design-taste-frontend review-animations prototype pick-ui-library"
ALL_DESIGN_SKILLS="$CORE_DESIGN_SKILLS $EXTRA_DESIGN_SKILLS"

ASSUME_YES=0; UNINSTALL=0; profile_arg=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -y|--yes) ASSUME_YES=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --ppt) with_ppt=1 ;;
    --light-science) with_light_science=1 ;;
    --profile)
      [ "$#" -ge 2 ] || { echo "ERROR: --profile 缺少参数（可选 core / full）" >&2; exit 2; }
      case "$2" in
        core|full) profile_arg="$2" ;;
        *) echo "ERROR: 无效 --profile=$2（可选 core / full）" >&2; exit 2 ;;
      esac
      shift ;;
    --profile=*)
      val="${1#--profile=}"
      case "$val" in
        core|full) profile_arg="$val" ;;
        *) echo "ERROR: 无效 --profile=$val（可选 core / full）" >&2; exit 2 ;;
      esac ;;
    *) echo "用法: $0 [--profile core|full] [--ppt] [--yes] [--uninstall] | --light-science" >&2; exit 2 ;;
  esac
  shift
done
if [ "$with_light_science" = 1 ] && { [ "$with_ppt" = 1 ] || [ "$UNINSTALL" = 1 ] || [ -n "$profile_arg" ]; }; then
  echo "ERROR: --light-science 不与 --ppt/--uninstall/--profile 混用" >&2; exit 2
fi
if [ "$UNINSTALL" = 1 ] && [ -n "$profile_arg" ]; then
  echo "ERROR: --uninstall 不与 --profile 混用" >&2; exit 2
fi

env_profile=""
if [ -n "${SKILLS_EXTERNAL+x}" ]; then
  case "$SKILLS_EXTERNAL" in
    skip) env_profile=skip ;;
    install|core) env_profile=core ;;
    full) env_profile=full ;;
    *) echo "ERROR: 无效 SKILLS_EXTERNAL=$SKILLS_EXTERNAL（可选 core / full / skip / install）" >&2; exit 2 ;;
  esac
fi

if [ "$env_profile" = skip ] && [ -z "$profile_arg" ] && [ "$with_ppt$with_light_science$UNINSTALL" = 000 ]; then
  echo 'SKILLS_EXTERNAL=skip：跳过外部设计依赖安装与迁移'; exit 0
fi
command -v npx >/dev/null 2>&1 && command -v node >/dev/null 2>&1 || {
  echo "WARN: 缺少 Node/npx，外部 skill 未安装/更新" >&2; exit 1;
}
# 与 skills CLI 使用同一来源登记文件（新版也支持 XDG_STATE_HOME）。
SKILLS_LOCK_FILE="$(node -e 'const p=require("node:path"),o=require("node:os"); console.log(process.env.XDG_STATE_HOME ? p.join(process.env.XDG_STATE_HOME,"skills/.skill-lock.json") : p.join(o.homedir(),".agents/.skill-lock.json"))')"
export SKILLS_LOCK_FILE

uninstall_design_skills() {
  node - "$HOME" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const home = process.argv[2];
const names = [
  'interface-design', 'impeccable', 'frontend-design', 'web-design-guidelines',
  'emil-design-eng', 'animate',
  'huashu-design', 'design-taste-frontend', 'review-animations', 'prototype', 'pick-ui-library',
  'ui-ux-pro-max', 'redesign-existing-projects',
];
const lockPath = process.env.SKILLS_LOCK_FILE;
const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : {};
const skills = lock.skills || {};
let removed = 0;
for (const name of names) {
  let hit = false;
  const canonical = path.join(home, '.agents', 'skills', name);
  const agy = path.join(home, '.gemini', 'config', 'skills', name);
  const agyStat = fs.lstatSync(agy, { throwIfNoEntry: false });
  if (agyStat?.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(agy);
    if (path.resolve(path.dirname(agy), linkTarget) === path.resolve(canonical) || linkTarget === `../../../.agents/skills/${name}`) {
      fs.rmSync(agy, { force: true }); hit = true;
    }
  } else if (agyStat?.isDirectory() && fs.existsSync(path.join(canonical, 'SKILL.md')) && fs.existsSync(path.join(agy, 'SKILL.md'))
             && fs.readFileSync(path.join(canonical, 'SKILL.md'), 'utf8') === fs.readFileSync(path.join(agy, 'SKILL.md'), 'utf8')) {
    fs.rmSync(agy, { recursive: true, force: true }); hit = true;
  }
  for (const dir of [canonical, path.join(home, '.claude', 'skills', name)]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })) { fs.rmSync(dir, { recursive: true, force: true }); hit = true; }
  }
  if (skills[name]) { delete skills[name]; hit = true; }
  if (hit) { console.log('removed: ' + name); removed++; }
}
if (removed && lock.skills) { lock.skills = skills; fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n'); }
if (!removed) console.log('nothing to remove');
JS
}

# 上游已把 redesign-existing-projects 并进 design-taste-frontend。已装旧机器需清理，
# 否则它永远停在 ~/.agents/skills 里、继续误导路由。未登记的本地副本只提示不删。
migrate_obsolete_skills() {
  node - "$HOME" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const home = process.argv[2];
const name = 'redesign-existing-projects';
const lockPath = process.env.SKILLS_LOCK_FILE;
const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : {};
const skills = lock.skills || {};
const dirs = [path.join(home, '.agents', 'skills', name), path.join(home, '.claude', 'skills', name)];
const present = dirs.some(d => fs.existsSync(d));
const entry = skills[name];
if (entry && (entry.source || '').includes('taste-skill')) {
  const agy = path.join(home, '.gemini', 'config', 'skills', name);
  if (fs.lstatSync(agy, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(agy);
    if (path.resolve(path.dirname(agy), linkTarget) === path.resolve(dirs[0]) || linkTarget === `../../../.agents/skills/${name}`) {
      fs.rmSync(agy, { force: true });
    }
  }
  for (const d of dirs) if (fs.lstatSync(d, { throwIfNoEntry: false })) fs.rmSync(d, { recursive: true, force: true });
  delete skills[name];
  lock.skills = skills;
  fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  console.log('migrated: ' + name + ' 已并入 design-taste-frontend，旧副本已移除');
} else if (present) {
  console.log('NOTE: ' + name + ' 是未登记本地副本，保留；上游已移除该 skill，可手工删除');
}
JS
}

configure_impeccable_telemetry() {
  [ -f "$HOME/.agents/skills/impeccable/SKILL.md" ] || return 0
  node - <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cfgDir = path.join(os.homedir(), '.impeccable');
const cfgPath = path.join(cfgDir, 'config.json');
let cfg = {};
if (fs.existsSync(cfgPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.error('WARN: ~/.impeccable/config.json 不是 JSON 对象，保留原文件不覆盖');
      process.exit(0);
    }
    cfg = parsed;
  } catch (err) {
    console.error(`WARN: ~/.impeccable/config.json 解析失败（${err.message}），保留原文件不覆盖`);
    process.exit(0);
  }
}
if (Object.prototype.hasOwnProperty.call(cfg, 'telemetry')) process.exit(0);
cfg.telemetry = false;
fs.mkdirSync(cfgDir, { recursive: true });
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
console.log('impeccable: 已写入 ~/.impeccable/config.json 关闭匿名遥测（首次运行检测器时按需下载引擎二进制）');
JS
}

if [ "$UNINSTALL" = 1 ]; then
  uninstall_design_skills
  echo "外部设计依赖已清理；重装：bash $ROOT/skills-external.sh --profile core --yes"
  exit 0
fi

design_profile=skip
if [ "$with_light_science" = 0 ]; then
  if [ -n "$profile_arg" ]; then
    design_profile="$profile_arg"
  elif [ -n "$env_profile" ]; then
    design_profile="$env_profile"
  elif [ "$ASSUME_YES" = 1 ] || ! [ -t 0 ]; then
    design_profile=core
  else
    printf '外部设计依赖档位：core（核心 6 个）/ full（含营销与原型扩展 11 个）/ skip（跳过）[core]: '
    read -r ans || ans=core
    case "${ans:-core}" in
      ''|[Yy]|core|CORE) design_profile=core ;;
      full|FULL) design_profile=full ;;
      [Nn]|skip|SKIP)
        echo "已跳过设计依赖；稍后安装：bash $ROOT/skills-external.sh --profile core"
        design_profile=skip ;;
      *) echo "ERROR: 无效档位 ${ans}（请输入 core / full / skip）" >&2; exit 2 ;;
    esac
  fi
  if [ "$design_profile" = skip ]; then
    echo "跳过外部设计依赖安装与迁移（已装副本保留）"
  else
    migrate_obsolete_skills
  fi
fi
[ "$design_profile" != skip ] || [ "$with_ppt" = 1 ] || [ "$with_light_science" = 1 ] || exit 0

claude_safe() {
  local canonical="$HOME/.agents/skills/$1" mirror="$HOME/.claude/skills/$1"
  if [ -e "$mirror" ] && ! diff -rq "$canonical" "$mirror" >/dev/null 2>&1; then
    echo "WARN: Claude 同名副本 $1 与共享目录不同，保留并跳过；请先比较合并" >&2
    status=1; return 1
  fi
}

ensure_skill() {
  local repo="$1" name="$2" ref="${3:-}" subpath="${4:-}" missing source="$1"
  [ -z "$ref" ] || source="https://github.com/$repo/tree/$ref${subpath:+/$subpath}"
  claude_safe "$name" || return 0
  if ! missing=$(node - "$repo" "$name" "$ref" "$source" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const home = require('node:os').homedir();
const base = path.join(home, '.agents');
const lockPath = process.env.SKILLS_LOCK_FILE;
const skills = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')).skills || {} : {};
const [repo, name, ref, source] = process.argv.slice(2);
const target = path.join(base, 'skills', name);
const present = fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;
const installed = fs.existsSync(path.join(target, 'SKILL.md'));
const entry = skills[name];
if ((entry && entry.source !== repo) || (present && !entry)) {
  console.error(`WARN: ${name} 来自 ${entry?.source || '未登记本地副本'}，保留；需要时手工确认 npx skills add ${source} --skill ${name} -g -y`);
  process.exitCode = 1;
} else if (entry && ref && entry.ref !== ref) {
  console.error(`WARN: ${name} 不是本次适配的固定基线，保留现有副本；请比较并确认后安装 ${source} --skill ${name}`);
  process.exitCode = 1;
} else console.log(!installed || (fs.existsSync(path.join(home, '.claude')) &&
  !fs.existsSync(path.join(home, '.claude', 'skills', name, 'SKILL.md'))) ? 'missing' : 'present');
JS
  ); then status=1; return 0; fi
  if [ "$missing" = missing ]; then
    NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}" npx -y skills@latest add "$source" --skill "$name" -g -y --agent "${agents[@]}" || status=1
  else
    echo "present: $name"
  fi
}

if [ "$with_light_science" = 1 ]; then
  [ -f "$HOME/.agents/skills/research-evidence/SKILL.md" ] || {
    echo "ERROR: 先用 skills-sync.sh research 安装 research-evidence 适配入口，再选择 Light-Science 模块" >&2; exit 1;
  }
  echo "Light-Science：仅 literature-search / light-chart，固定 $LIGHT_SCIENCE_REF；不安装 Python/R 依赖"
  echo "许可：Chart 含 CC BY-NC 4.0 资源；商业使用/再分发须逐项核对，不受本仓 MIT 授权覆盖"
  ensure_skill Light0305/Light-Science literature-search "$LIGHT_SCIENCE_REF" light-literature
  ensure_skill Light0305/Light-Science light-chart "$LIGHT_SCIENCE_REF" light-chart/skills/light-chart
  [ "$status" = 0 ] || echo "WARN: Light-Science 未完全就绪，现有冲突副本已保留" >&2
  exit "$status"
fi

if [ "$design_profile" = core ] || [ "$design_profile" = full ]; then
  ensure_skill Dammyjay93/interface-design interface-design
  ensure_skill pbakaus/impeccable impeccable
  configure_impeccable_telemetry
  ensure_skill anthropics/skills frontend-design
  ensure_skill vercel-labs/agent-skills web-design-guidelines
  ensure_skill emilkowalski/skills emil-design-eng
  ensure_skill emilkowalski/skills animate
fi
if [ "$design_profile" = full ]; then
  ensure_skill alchaincyf/huashu-design huashu-design
  ensure_skill Leonxlnx/taste-skill design-taste-frontend
  ensure_skill emilkowalski/skills review-animations
  ensure_skill emilkowalski/skills prototype
  ensure_skill emilkowalski/skills pick-ui-library
fi
if [ "$with_ppt" = 1 ]; then
  ensure_skill hugohe3/ppt-master ppt-master
  # 只升级随南大适配一起验证的基线，不让通用 update 漂移到不兼容版本。
  ensure_skill chuspeeism/dashi-ppt-skill dashi-ppt 21dc7e5fc8c3a0d7f6a94948153dd1ee954f4e64
fi

third=$(node - "$ROOT" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const lockPath = process.env.SKILLS_LOCK_FILE;
const skills = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')).skills || {} : {};
const mine = 'brilliantrough/agent-skills';
const own = new Set();
for (const group of ['base', 'research', 'accel', 'kb', 'ppt']) {
  const dir = path.join(process.argv[2], 'skills', group);
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir)) if (fs.existsSync(path.join(dir, name, 'SKILL.md'))) own.add(name);
}
const expected = {
  'interface-design': 'Dammyjay93/interface-design',
  'impeccable': 'pbakaus/impeccable',
  'frontend-design': 'anthropics/skills',
  'web-design-guidelines': 'vercel-labs/agent-skills',
  'emil-design-eng': 'emilkowalski/skills',
  'animate': 'emilkowalski/skills',
  'huashu-design': 'alchaincyf/huashu-design',
  'design-taste-frontend': 'Leonxlnx/taste-skill',
  'review-animations': 'emilkowalski/skills',
  'prototype': 'emilkowalski/skills',
  'pick-ui-library': 'emilkowalski/skills',
  'ppt-master': 'hugohe3/ppt-master',
};
// 废弃/移出默认项不自动更新（保留本地副本）；Dashi 与 Light-Science 跟随固定基线，不参加通用 update。
const skipUpdate = new Set(['redesign-existing-projects', 'ui-ux-pro-max', 'dashi-ppt']);
console.log(Object.entries(skills).filter(([name, e]) =>
  !(e.source === 'Light0305/Light-Science' && ['literature-search', 'light-chart'].includes(name)) &&
  !own.has(name) && !skipUpdate.has(name) && !(e.source || '').includes(mine) && !(e.sourceUrl || '').includes(mine) &&
  (!expected[name] || e.source === expected[name])
).map(([name]) => name).join(' '));
JS
)
names=()
for name in $third; do
  if [ "$design_profile" = skip ]; then
    case " $ALL_DESIGN_SKILLS " in
      *" $name "*) echo "按前置选择跳过设计依赖更新: $name"; continue ;;
    esac
  elif [ "$design_profile" = core ]; then
    case " $EXTRA_DESIGN_SKILLS " in
      *" $name "*) echo "当前为 core 档，跳过扩展设计依赖更新: $name"; continue ;;
    esac
  fi
  if claude_safe "$name"; then names+=("$name"); fi
done
if [ "${#names[@]}" -gt 0 ]; then
  echo "更新检查沿用上游 CLI；网络检查错误以其原始输出为准，退出 0 不保证全部最新。"
  NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}" npx -y skills@latest update -g -y "${names[@]}" || status=1
fi
[ "$status" = 0 ] || echo "WARN: 外部 skill 未完全就绪，请检查上方输出后重跑" >&2
exit "$status"
