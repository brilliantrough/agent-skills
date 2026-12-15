# Billion Context 模块

在 setup 中显式选择后，安装全局 `bili` CLI。模块默认关闭；CLI 已存在时不重复安装或自动升级。

- 选择 Claude Code：安装官方原生集成，让 Claude 请求自动经过 Billion Context。本机 Anthropic 请求会改写到本地代理；Remote Control 等账号绑定功能可能不可用。需要恢复这些功能时运行 `bili plugin remove claude`。
- 选择 Codex：只安装 CLI 并提示用 `bili codex` 启动。官方 Codex MCP 插件只提供工具，不路由模型请求，因此 setup 不登记该 MCP。
- Pi、OpenCode、DSH：保留 Magic Context，不安装第二个压缩器。
- Antigravity CLI：Linux/macOS 选中后用 `~/.local/bin/bili-agy`，参数与 `agy` 一致。Windows 使用 `bili antigravity`，双路代理未实测。原命令和已打开的 IDE 不受影响。
- Gemini CLI、Copilot CLI、Zed、Hermes：setup 提示对应的 `bili <client>` 启动方式，不写这些应用的配置。

`bili` 0.1.219 启动 agy 时清除了代理变量。只给模型请求设置代理，仍可能卡在身份检查。`bili-agy` 用当前终端的 `HTTPS_PROXY` 或 `HTTP_PROXY` 同时转发这两类请求，支持小写变量，不保存地址。显式设置的 `BILI_UPSTREAM_PROXY` 优先用于模型；没有代理时直接运行 `bili antigravity`。不再使用时可移除 `~/.local/bin/bili-agy`。

更新 CLI：`bili update`。更新 Claude 原生集成：`bili plugin update claude`。卸载集成：`bili plugin remove claude`。卸载 CLI：`npm uninstall -g billion-context`（使用当前 npm 全局前缀）。
