# Playwright CLI 可选模块

为需要网页交互调试与视觉核验的机器提供 Microsoft 官方 `@playwright/cli` 及同版本 `playwright-cli` skill。默认 **`N`**、`hosts: any`，算力机和非前端机器零负担；本模块不装 Playwright MCP，不写 `AGENTS.block.md`，也不自动下载浏览器。

## 安装

在统一 `setup.sh` 交互中勾选 `playwright-cli`（记住本机偏好），或在已有仓库直接运行：

```bash
bash modules/run.sh --host common --only playwright-cli
bash modules/playwright-cli/setup.sh --host common
```

前置依赖：Node.js 20+ 与 npm（经 `setup.sh` 勾选时会自动检查并准备 Node 24）。

## 安装产物与边界

- **CLI 本体**：全局安装 `@playwright/cli@latest`（已存在 `playwright-cli` 时跳过，保留现有版本）。
- **官方 Skill**：直接从已安装 npm 包内复制 `skills/playwright-cli` 到 `~/.agents/skills/playwright-cli`（跳过 `playwright-cli install --skills`，避免额外下载浏览器），并同步建立 Claude Code 与 Antigravity 公共发现链接。
- **副本保护**：非本模块安装或经过本地定制的 `~/.agents/skills/playwright-cli`、镜像目录或 `.skill-lock.json` 第三方登记均保留并告警（退出非零），不强制覆盖；本模块受管升级会先备份到 `~/.local/share/agent-skills/.backups/modules/`。
- **浏览器探测**：只读检测本机 Chrome / Chromium / Edge 或已有 Playwright 浏览器缓存，有则直接复用，无则提示按需运行 `playwright-cli install-browser`。

## 常用视觉核验流程

请在临时目录或独立工作区运行（`playwright-cli` 会在当前工作目录生成 `.playwright-cli/` 会话产物）：

```bash
playwright-cli -s=ui open http://127.0.0.1:3000
playwright-cli -s=ui resize 1920 1080
playwright-cli -s=ui snapshot
playwright-cli -s=ui click e12
playwright-cli -s=ui screenshot --filename=after-click.png
playwright-cli -s=ui set-color-scheme dark
playwright-cli -s=ui screenshot --filename=dark-1920.png
playwright-cli -s=ui eval "document.documentElement.scrollWidth <= window.innerWidth"
playwright-cli -s=ui close
```

- 与 [personal-ui-taste](../../skills/base/personal-ui-taste/references/checklist.md) 一致，桌面端默认按 `1920×1080` 逐屏截原尺寸图并用读图工具目检，不以 `snapshot` 文本树替代视觉验收；`set-color-scheme dark` 模拟系统配色媒体查询，页内手动主题开关需直接 `click` 对应引用。
- 若本机只有系统 Chrome/Edge、无 Playwright 缓存浏览器，启动时传 `--browser=chrome` 或 `--browser=msedge`（已实测 `--browser=chrome` 可直驱本机 Google Chrome；无头服务器缺浏览器或系统共享库时，按提示运行 `playwright-cli install-browser` 或补齐对应依赖）。

## 升级与卸载

- **升级**：`npm install -g @playwright/cli@latest` 后重跑 `bash modules/playwright-cli/setup.sh --host common` 同步受管 skill。
- **卸载**：`npm uninstall -g @playwright/cli`，并按需移除 `~/.agents/skills/playwright-cli`、对应发现链接及 `~/.local/share/agent-skills/playwright-cli.managed`。
