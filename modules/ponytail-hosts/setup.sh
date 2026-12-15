#!/usr/bin/env bash
# module: ponytail-hosts
# desc: 将 Ponytail 官方插件接入所选 Claude Code 与 agy
# default: N
# hosts: any
set -euo pipefail

[ "${AGENT_SKILLS_NO_CONFIG_WRITE:-0}" != 1 ] || exit 0
selected="${AGENT_SKILLS_SELECTED_HOSTS:-${2:-}}"
# 列表读取失败不等于未安装，只有明确缺失才调用安装器。
has_entry() {
  local kind="$1"; shift
  "$@" --json | node -e '
    const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const kind = process.argv[1];
    const entries = Array.isArray(data) ? data : kind === "marketplaces" ? data.marketplaces : data.plugins ?? data.installed;
    if (!Array.isArray(entries)) throw new Error("无法读取插件清单");
    const found = entries.some(row => kind === "claude" ? row.id === "ponytail@ponytail" :
      (row.name ?? row.id ?? "").toLowerCase() === "ponytail");
    console.log(found ? "yes" : "no");
  ' "$kind"
}
case ",$selected," in
  *,claude,*)
    installed="$(has_entry claude claude plugin list)"
    if [ "$installed" = yes ]; then
      echo 'unchanged: Claude Code Ponytail'
    else
      market="$(has_entry marketplaces claude plugin marketplace list)"
      [ "$market" = yes ] || claude plugin marketplace add DietrichGebert/ponytail --scope user
      claude plugin install ponytail@ponytail --scope user -y
    fi ;;
esac
case ",$selected," in
  *,antigravity,*)
    installed="$(has_entry plugins agy plugin list)"
    if [ "$installed" = yes ]; then
      echo 'unchanged: agy Ponytail'
    else
      agy plugin install https://github.com/DietrichGebert/ponytail
    fi ;;
esac
