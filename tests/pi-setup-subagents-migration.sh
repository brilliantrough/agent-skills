#!/usr/bin/env bash
# pi-setup.sh 子代理迁移段的离线回归（不跑整个 setup、不碰 live ~/.pi）：
# 从脚本抽取 deploy_staged_file 与 migrate_legacy_agent_frontmatter，在临时目录验证
#   1) 旧插件模板(effort、无 advertise) 与旧模型变体 → 整文件迁移为 pi-subagents frontmatter，留 .bak
#   2) 本机定制的 explore/general → 保留正文，只把 frontmatter 的 effort 改为 thinking 并留 .bak；再跑一遍无改动
#   3) 已是新模板 → unchanged
#   4) 包迁移函数：正常迁移、安装被跳过、卸载失败（撤回本轮新增 / 保留迁移前已装）、remove 假成功
#   5) 收尾顺序：迁移失败的退出检查排在「== done.」之前
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0
check() { if [ "$2" = 0 ]; then echo "   ok $1"; else echo "   FAIL $1"; fail=1; fi; }

eval "$(awk '/^deploy_staged_file\(\)/,/^}/' pi-setup.sh)"
eval "$(awk '/^migrate_legacy_agent_frontmatter\(\)/,/^}/' pi-setup.sh)"
eval "$(awk '/^migrate_subagents_package\(\)/,/^}/' pi-setup.sh)"
npath() { printf '%s' "$1"; }
rpath() { printf '%s' "$1"; }
legacy_sed='/^advertise: true$/d; s/^thinking: /effort: /'
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/agents"
reviewer="$tmp/agents/verification-reviewer.md"
# deploy_staged_file 会把暂存文件 mv 到目标位，每次都从模板新拷一份
stage() { cp "templates/pi/agents/$1.md" "$tmp/stage.md"; }

# 1) 旧插件模板与旧模型变体
stage verification-reviewer
sed "$legacy_sed" "$tmp/stage.md" > "$reviewer"
stage verification-reviewer
out="$(deploy_staged_file "$tmp/stage.md" "$reviewer" test "" "$legacy_sed")"
[ "$out" = "wrote: $reviewer" ] && cmp -s templates/pi/agents/verification-reviewer.md "$reviewer"; check "旧插件模板整文件迁移" $?
stage explore
sed "$legacy_sed" "$tmp/stage.md" | sed 's#^model: .*#model: codex-newapi/gpt-6-astra#' > "$tmp/agents/explore.md"
stage explore
out="$(deploy_staged_file "$tmp/stage.md" "$tmp/agents/explore.md" test codex-newapi/gpt-6-astra "$legacy_sed")"
[ "$out" = "wrote: $tmp/agents/explore.md" ] && cmp -s templates/pi/agents/explore.md "$tmp/agents/explore.md"; check "旧插件模板 + 旧模型变体整文件迁移" $?
[ -n "$(ls "$tmp"/agents/*.bak-* 2>/dev/null)" ]; check "整文件迁移前留下 .bak" $?

# 2) 本机定制：正文多一行、frontmatter 仍是旧插件的 effort 字段
stage general
{ sed "$legacy_sed" "$tmp/stage.md" | sed 's#^model: .*$#effort: high\nmodel: &#'; echo "本机补充的一行规则。"; } > "$tmp/agents/general.md"
stage general
out="$(deploy_staged_file "$tmp/stage.md" "$tmp/agents/general.md" test codex-newapi/gpt-6-astra "$legacy_sed")"
[ "$out" = "保留本机自定义: $tmp/agents/general.md" ]; check "本机定制角色不被模板覆盖" $?
rm -f "$tmp"/agents/*.bak-*
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
general="$tmp/agents/general.md"
front="$(sed -n '2,/^---$/p' "$general" | head -n -1)"
grep -q '^thinking: high$' "$general" && ! grep -q '^effort: ' "$general" && grep -q '^advertise: true$' <<< "$front" && [ "$(grep -c '^advertise:' <<< "$front")" = 1 ] && tail -n 1 "$general" | grep -q '本机补充的一行规则'; check "本机定制角色改写 effort→thinking、补 advertise，正文保留" $?
[ -n "$(ls "$tmp"/agents/general.md.bak-* 2>/dev/null)" ] && grep -q '^effort: high$' "$(ls "$tmp"/agents/general.md.bak-* | head -n 1)"; check "改写前的原件留 .bak" $?
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
[ -z "$out" ] && [ "$(ls "$tmp"/agents/general.md.bak-* | wc -l)" = 1 ]; check "再次运行无改动（幂等）" $?

# 2b) 暂存模板与已装模板都是 CRLF：仍要识别成旧模板整文件迁移
stage explore
sed 's/$/\r/' "$tmp/stage.md" > "$tmp/stage.md.crlf"
tr -d '\r' < "$tmp/stage.md.crlf" | sed "$legacy_sed" | sed 's#^model: .*$#model: codex-newapi/gpt-6-astra#' | sed 's/$/\r/' > "$tmp/agents/explore.md"
out="$(deploy_staged_file "$tmp/stage.md.crlf" "$tmp/agents/explore.md" test codex-newapi/gpt-6-astra "$legacy_sed")"
[ "$out" = "wrote: $tmp/agents/explore.md" ]; check "CRLF 旧模板(含旧模型)整文件迁移" $?

# 2c) 定制角色正文里以 effort: 开头的行不改写
stage general
{ sed "$legacy_sed" "$tmp/stage.md" | sed 's#^model: .*$#effort: high\nmodel: &#'; echo "effort: keep this example"; } > "$tmp/agents/general.md"
rm -f "$tmp"/agents/*.bak-*
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
general="$tmp/agents/general.md"
grep -q '^thinking: high$' "$general" && grep -q '^effort: keep this example$' "$general"; check "只改 frontmatter 字段，正文 effort: 行原样保留" $?
rm -f "$tmp"/agents/*.bak-*

# 2d) 没有有效 frontmatter、或 frontmatter 里没有 effort 字段：不动文件、不备份、不输出
cp templates/pi/agents/general.md "$general"
printf '正文里的示例\neffort: keep this example' > "$tmp/agents/explore.md"
cp "$tmp/agents/explore.md" "$tmp/explore.before"
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
cmp -s "$tmp/explore.before" "$tmp/agents/explore.md" && cmp -s templates/pi/agents/general.md "$general" && [ -z "$out" ] && [ -z "$(ls "$tmp"/agents/*.bak-* 2>/dev/null)" ]; check "无 frontmatter / 无 effort 字段：原样保留、不备份" $?
{ printf -- '---\nname: explore\n'; cat "$tmp/explore.before"; } > "$tmp/agents/explore.md"
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
cmp -s "$tmp/explore.before" <(tail -n +3 "$tmp/agents/explore.md") && [ -z "$out" ]; check "frontmatter 未闭合：不改写" $?
rm -f "$tmp"/agents/*.bak-*

# 2e) 本机定制但已有 advertise、没有 effort：不动文件、不备份
stage general
{ sed 's/^model: .*/model: codex-newapi\/gpt-6.1-terra/' "$tmp/stage.md"; echo "本机补充的一行规则。"; } > "$tmp/agents/general.md"
cp "$tmp/agents/general.md" "$tmp/general.before"
out="$(migrate_legacy_agent_frontmatter "$tmp/agents")"
cmp -s "$tmp/general.before" "$tmp/agents/general.md" && [ -z "$out" ]; check "已有 advertise 且无 effort 的定制角色：原样保留" $?

# 3) 已是新模板
cp templates/pi/agents/verification-reviewer.md "$reviewer"
stage verification-reviewer
out="$(deploy_staged_file "$tmp/stage.md" "$reviewer" test "" "$legacy_sed")"
[ "$out" = "unchanged: $reviewer" ]; check "新模板 unchanged" $?

# 4) 包迁移：用假的登记表驱动 migrate_subagents_package（PI_BIN 是假 pi，pkg_installed/pi_install 查改同一个文件）
#    registry 每行一个包名；假 pi 的 remove 可按 REMOVE_FAIL 环境变量对指定包失败或假装成功
reg="$tmp/registry"; : > "$reg"
PI_BIN="$tmp/fake-pi"
cat > "$PI_BIN" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[ "$1" = remove ] || { echo "fake pi: 只支持 remove" >&2; exit 2; }
spec="$2"
case " $REMOVE_FAIL " in *" $spec "*) echo "fake pi: remove $spec 失败" >&2; exit 1 ;; esac
case " $REMOVE_KEEPS " in *" $spec "*) exit 0 ;; esac
grep -v -x "$spec" "$REGISTRY" > "$REGISTRY.tmp" && mv "$REGISTRY.tmp" "$REGISTRY"
SH
chmod +x "$PI_BIN"
pkg_installed() { grep -qx "$1" "$reg"; }
pi_install() { [ "${INSTALL_SKIP:-0}" = 1 ] && { echo "跳过: $1"; return 0; }; grep -qx "$1" "$reg" || echo "$1" >> "$reg"; }
registered() { pkg_installed "$1" && echo yes || echo no; }
# set -e 下用条件形式捕获返回码
run_migration() { rc=0; REMOVE_FAIL="${1:-}" REMOVE_KEEPS="${2:-}" INSTALL_SKIP="${3:-0}" REGISTRY="$reg" migrate_subagents_package 2>"$tmp/stderr" || rc=$?; }
reset() { : > "$reg"; for spec in "$@"; do echo "$spec" >> "$reg"; done; }

reset npm:pi-subagents-j0k3r
run_migration
[ "$rc" = 0 ] && [ "$(registered npm:pi-subagents)" = yes ] && [ "$(registered npm:pi-subagents-j0k3r)" = no ]; check "正常迁移：新包登记、旧包退出" $?

reset npm:pi-subagents-j0k3r
run_migration "" "" 1 >/dev/null
[ "$rc" = 1 ] && [ "$(registered npm:pi-subagents-j0k3r)" = yes ] && [ "$(registered npm:pi-subagents)" = no ]; check "安装被跳过：返回 1，旧包保留、新包未登记" $?

reset npm:pi-subagents-j0k3r
run_migration npm:pi-subagents-j0k3r >/dev/null
[ "$rc" = 1 ] && [ "$(registered npm:pi-subagents-j0k3r)" = yes ] && [ "$(registered npm:pi-subagents)" = no ]; check "旧包卸载失败：返回 1，撤回本轮新增的新包，旧包保留" $?

reset npm:pi-subagents-j0k3r npm:pi-subagents
run_migration npm:pi-subagents-j0k3r >/dev/null
[ "$rc" = 1 ] && [ "$(registered npm:pi-subagents-j0k3r)" = yes ] && [ "$(registered npm:pi-subagents)" = yes ]; check "旧包卸载失败且新包迁移前已装：不撤回原有新包" $?

reset npm:pi-subagents-j0k3r
run_migration "" npm:pi-subagents-j0k3r >/dev/null
[ "$rc" = 1 ] && [ "$(registered npm:pi-subagents-j0k3r)" = yes ] && [ "$(registered npm:pi-subagents)" = no ]; check "remove 返回 0 但旧包仍登记：判失败并撤回新包" $?

# 5) 收尾顺序：迁移失败的退出检查必须排在「== done.」之前。从两者之前的收尾摘要行截到提示后的 n=1，
#    这样检查被挪到提示之后、或在检查前多打印一次提示，都会被失败用例抓到
sed -n '/^echo "  扩展\/配置改动后要重启 pi/,/^n=1$/p' pi-setup.sh > "$tmp/tail.sh"
grep -q 'subagents_migration_failed' "$tmp/tail.sh" && grep -q '== done\.' "$tmp/tail.sh"; check "收尾段抽取包含失败检查与完成提示" $?
rc=0; out="$(bash -euo pipefail -c 'subagents_migration_failed=1; source "$0"' "$tmp/tail.sh" 2>"$tmp/tail.err")" || rc=$?
[ "$rc" = 1 ] && grep -q '子代理插件迁移未完成' "$tmp/tail.err" && ! grep -q '== done\.' <<< "$out"; check "迁移失败：先报错退出 1，不打印完成提示" $?
rc=0; out="$(bash -euo pipefail -c 'source "$0"' "$tmp/tail.sh" 2>/dev/null)" || rc=$?
[ "$rc" = 0 ] && grep -q '== done\.' <<< "$out"; check "迁移成功：正常走到完成提示" $?

if [ "$fail" = 0 ]; then echo "PASS: pi-setup 子代理迁移段"; else echo "FAILURES: pi-setup 子代理迁移段"; exit 1; fi
