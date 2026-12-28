---
name: verification
description: 项目驱动的独立功能复核与回归累积（Verification）：在实现与 Unslop 清理完成后，依据真实入口、可失败反例与受影响冒烟回归（Impacted Smoke Regression）独立核验行为正确性，并将新功能最小回归并入既有门禁。开启大型任务前搭评测基座用 verification-setup。
---

# Verification：基于真实路径的独立功能复核与回归累积

**退出码为 0、静态 Lint 全绿或自造 Mock 通过（Tautological Mocking），都不等于用户要的功能真的能跑。** 本原语负责把新功能转化为既有门禁里的一条**最小可执行回归**，并在标准质量档与高风险边界改动中通过独立的 `verification-reviewer` 实跑复核，杜绝目标替换与空洞通过（Vacuous Pass）。具体验收条件、命令、fixture、平台和运行环境由项目决定，不预制测试矩阵；开启大型任务前需从零建评测基座时先用 [`verification-setup`](../verification-setup/SKILL.md)。

## 1. 增量回归累积（从真实入口派生，不建平行台账）

新功能（具备 CLI / API / 库 / TUI / Web 等可编程驱动表面）在主 Agent 完成 [`unslop-changes`](../unslop-changes/SKILL.md) 清理后，**必须落盘为既有入口内的可执行回归**（仅物理硬件或纯手工原生 GUI 无可编程驱动时，才用文档化实操步骤＋实测证据替代；用户显式禁改的文件绝不越界修改，缺覆盖直报缺口）：

1. **走真实公开接缝（Public Seam）**：复用项目既有测试框架（`pytest`、Playwright、**`bats-core` / `trycmd`** CLI 测试、**`Hypothesis` / `fast-check`** 性质测试或 **`schemathesis`** API 契约测试），单条回归只锁一个核心行为、真实入口与独立真值预期（未实跑过的条目仅算草稿，不算已登记检查）。
2. **区分就绪探针与存活探针（Readiness vs. Liveness Probe）**：驱动服务或界面前等待真实就绪信号（端口响应、DOM 可交互、提示符出现），禁用硬编码 `sleep` 盲猜时序，跑完清理自启进程。
3. **条目腐化三分诊（Failure Triage）**：维护历史验证条目时严格按实跑分诊——① 行为正确但文档过时 → **Oracle Drift**（更新描述）；② 行为正确但驱动夹具断裂 → **Harness Bug**（修驱动脚本）；③ 生产行为损坏 → **Product Defect**（如实上报修复，**禁止发生断言弱化 Assertion Weakening / Oracle Erosion 掩盖缺陷**）。缺外部凭据/硬件不可达时显式标 `verified-unreachable` 及缺失前置条件。

## 2. 按档位与风险委派独立 `verification-reviewer`

- **触发边界**：标准质量档默认必跑（在 Unslop 清理并由主 Agent 重跑真实路径之后，冻结文件再委派）；用户显式选**轻量档**时仅免除低风险改动的独立 Reviewer，但**不可信路径解析、目录穿越、符号链接越界、权限校验、数据迁移/防损与发布链路即使只改单文件也属高风险边界，必须委派 `verification-reviewer`**。
- **自包含交接与宿主入口**（角色细则见 [references/reviewer.md](references/reviewer.md)）：传入原始需求与验收阈值、`HEAD` 基线与完整 `git diff`、项目门禁命令、主 Agent 实跑输出与 `SKIP` 清单、禁区与可用隔离目录：
  - **Pi / OpenCode V2**：调原生 `subagent` 选 `verification-reviewer`（Pi 设 `async: false`；首次仅见 `subagents_enable` 时先调用它激活角色）；
  - **Claude Code / Codex / DSH**：分别调 `subagent_type="verification-reviewer"`、`spawn_agent(agent_type="verification-reviewer")` 或 `verification_review`；
  - **Orca / T3 双核**：由执行端调原生 `verification-reviewer`；直接在无预装角色的 Antigravity 单端开发时如实披露角色未注册，并用原生只读子代理按 [references/reviewer.md](references/reviewer.md) 辅助复核。

## 3. 多层发布链验收与诚实证据（Done when）

涉及安装器、插件、打包或分发链改动时，严格分离四层证据：**源码提交 → 编译/Release 产物 → 目标路径部署副本 → 真实宿主加载进程**（任一层通过不代表下一层已生效，且高风险修复须复验原始失败夹具或采用 **`mutmut` / `Stryker`** 变异思路确认断言真能变红）。

- [ ] 最终交付明确区分了静态检查、隔离沙箱执行、真实宿主加载与待人工实机确认四个证据层级，所有 `SKIP` 与未验项均原样披露。
