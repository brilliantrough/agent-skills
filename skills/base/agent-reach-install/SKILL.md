---
name: agent-reach-install
description: "安装与配置上游 Agent Reach CLI，以及无桌面环境下经本地 CDP 预置 X/小红书只读 Cookie。Use when 安装/升级 agent-reach、无头服务器注入 Cookie 或排查上游渠道回退。"
---

# Agent Reach 官方安装与无头凭据配置

**严守零补丁薄封装（Zero-Patch Thin Wrapper）**：通过 `uv tool install` 直接安装上游官方 `agent-reach` 发行包，绝不在本仓复制其源码或打猴子补丁，确保 `agent-reach update` 随时无冲突升级。由于 `agent-reach setup` 会在 `~/.agents/skills/agent-reach/` 生成官方查询 Skill，本安装与凭据向导独立命名为 `agent-reach-install`。

## 1. 幂等安装与升级

`pi-setup.sh` / `opencode-setup.sh` 可选调用 `scripts/install.sh`（默认不装，已装跳过、保留既有 `~/.agent-reach/` 登录态）；手工安装与升级：

```bash
uv tool install --python 3.12 https://github.com/Panniantong/Agent-Reach/releases/latest/download/agent-reach.zip
agent-reach setup       # 初始化默认渠道、官方查询 skill 与专用无头浏览器
agent-reach doctor      # 渠道健康度诊断
agent-reach update      # 原地升级程序、渠道依赖与官方 skill
```

日常只读检索入口（优先用宿主自带 Web MCP，正文受限或特定社交平台再调 Reach）：

```bash
agent-reach read "<url>"
agent-reach <twitter|bilibili|xiaohongshu|reddit|github> search "关键词" --limit 5
```

## 2. 上游已知渠道限制与规避路线

| 故障现象 | 上游根因 | 标准规避动作 |
| --- | --- | --- |
| `reddit read` 返回 `You've been blocked by network security` | 默认 Jina 出口被 Reddit 封禁，且上游未将该拦截页判为失败 | 显式切 Exa 后端：`agent-reach web read "<url>" --backend exa` |
| `reddit subreddit` 恒报 `UPSTREAM_BROKEN` / 403 | 匿名 `.json` 接口被拒且无 `public_web` 回退；执行 `add reddit` 反而会把 `search` 锁死在失败的 opencli 上 | **保持 `reddit` 未 `add` 状态**，用 `agent-reach reddit search "关键词"` |
| 无图形界面的远程服务器无法弹窗扫码登录小红书 / X | `agent-reach login` 依赖本地 GUI 窗口 | 按下节用 `scripts/install.sh` / `scripts/inject-cookies.sh` 经本地 CDP 注入私密 Cookie |

## 3. 无桌面环境私密凭据预置（不入版本库）

所有账号 Cookie 均保存在用户本机 `0600` 私密文件中，**不得写入任何 Git 仓库**；已有配置默认保留不覆盖：

- **X / Twitter（同时写入 `config.yaml` 与无头浏览器 Cookie）**：
  ```bash
  mkdir -p ~/.config/agent-reach && chmod 700 ~/.config/agent-reach
  printf 'X_AUTH_TOKEN=%s\nX_CT0=%s\n' '<你的auth_token>' '<你的ct0>' > ~/.config/agent-reach/x-cookies.env
  chmod 600 ~/.config/agent-reach/x-cookies.env
  bash ~/.agents/skills/agent-reach-install/scripts/install.sh
  ```
- **小红书（经 CDP 注入无头浏览器 Profile）**：将 Cookie JSON（数组或 `{"cookies":[...]}`）存为 `~/.config/agent-reach/xhs-cookies.json`（`chmod 600`），运行 `scripts/inject-cookies.sh`（可通过 `AGENT_REACH_CDP_PORT` 指定非默认调试端口）。

- [ ] `agent-reach doctor` 目标渠道显示就绪，且所有本机凭据文件权限均为 `0600`、位于仓库工作树之外。
