# Ponytail-hosts

这是给 Claude Code 和 Antigravity CLI（agy）安装官方 Ponytail 插件的可选模块，默认不安装。Pi、OpenCode、Codex 和 DSH 已有各自的 Ponytail 接入。

选中后，Claude Code 会登记 `DietrichGebert/ponytail` marketplace，并按 user scope 安装 `ponytail@ponytail`；agy 会从 GitHub 安装同一仓库。模块按准确的插件 ID 检查已有安装，重复执行时跳过，不改其它插件和规则文件。

## 验证与边界

Claude Code 用 `claude plugin list` 检查；agy 用 `agy plugin list --json` 检查。agy 的 `agy plugin validate --json` 对上游多工具仓库会报告预期警告：仓库根目录的 `AGENTS.md` 不作为插件规则加载，`commands/` 由安装器转换为 skills，缺少 `version` 会阻止 Marketplace 列表展示，但不阻止 GitHub 直装。普通校验可以通过，`--strict` 会因这些警告返回失败。

agy 安装提供 Ponytail skills 和转换后的命令；其当前上游接入没有 Claude Code/Codex 的生命周期钩子，因此 mode 不会跨会话自动持久化。模块也不会把上游 `AGENTS.md` 覆盖到用户级规则文件。

Claude Code 插件的 `ledger` 默认开启，会把任务用量记到本机 `~/.config/ponytail/band/`；默认没有 Webhook，任务名也不发送。可用 `claude plugin configure ponytail@ponytail` 调整这些选项。

## 卸载

```bash
claude plugin uninstall ponytail@ponytail --scope user
agy plugin uninstall ponytail
```

Claude Code marketplace 可单独移除：`claude plugin marketplace remove ponytail --scope user`。
