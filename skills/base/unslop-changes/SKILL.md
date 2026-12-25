---
name: unslop-changes
description: 对本次授权改动做语义保持的去冗余：默认委派会话级常驻只读角色 unslop-reviewer 审查增量 diff 并输出精准删改清单，由主 Agent 落盘；清除投机防御、多余抽象、废注释和模板化文字，保留真实边界、数据保护、错误处理、许可证与有效 shortcut。Use when 用户说 Unslop／去冗余／清理本次改动，或标准档开发任务在实现后自动调用；与 quick-do／steady-do 的复杂度选择独立。阶段架构优雅度审计用 codebase-taste，全仓整理用 consolidator，功能复核用 verification。
---

# Unslop：本次改动的常驻去冗余

实现完成后、验证与功能复核前执行一次：把本次改动里没有真实职责的 AI 产物删掉，其余事实与行为原样保留。标准档开发任务自动调用；轻量档默认不跑，用户显式要求时照跑。它与 `quick-do`／`steady-do`／`plan-brief` 的复杂度分工正交。

不做整仓整理，不判断功能是否做对，也不替代架构重构审计或用户验收。

| 情况 | 走哪里 |
| --- | --- |
| 本次改动的代码、注释、文字去冗余 | 本 skill（委派常驻 `unslop-reviewer` 审查，主 Agent 落盘） |
| 阶段性仓库／模块架构优雅度审计与重构提案 | 用户手动触发 [`codebase-taste`](../codebase-taste/SKILL.md) |
| 授权范围内的项目结构、记忆或历史报告整理 | 显式调用 [`consolidator`](../consolidator/SKILL.md)，由其委派 `consolidation-reviewer` |
| 标准档或强制的独立功能复核 | [`verification`](../verification/SKILL.md) 与 `verification-reviewer` |
| 按基点／PR 做纯只读双轴审阅 | [`code-review`](../code-review/SKILL.md)（不替代标准档 `unslop-changes` + `verification` 实跑复核） |
| 只读讨论、纯调研、纯文字成稿 | 不启动本步骤；文字仍按 `readable-docs` |

## 1. 先定基线与范围

- 记录起点：当前 `HEAD`、已暂存与未暂存改动、用户原有未完成工作。差异不等于本次工作，基线外的东西不顺手清理。
- 范围默认是本次授权改动；用户可显式限定到文件、目录或模块。没有授权就不扩到全仓。
- 完成判据：能说出本次改动的文件清单、哪些是本次产出、哪些是必须原样保留的他人工作。

## 2. 委派会话级常驻 `unslop-reviewer`（主 Agent 落盘）

**默认不靠实现者在同一上下文里自审**。实现完成后，由主 Agent 委派原生只读角色 `unslop-reviewer`（规范见 [references/reviewer.md](references/reviewer.md)）审查本次授权 diff，**并在整个主会话生命周期内固定复用同一个 `unslop-reviewer` 子会话**：

- **首次调用**：传入项目路径、本次任务一句话目标、改动基线与 diff 命令（及未跟踪新文件清单）、授权边界与禁区，以及仓库内已有的本地 unslop 补充说明路径（如 `.agents/unslop.md`，存在时传入，不强制新建）。记住返回的子会话句柄。
- **同会话后续任务**：向**同一个** `unslop-reviewer` 子会话发送本次增量 diff 与任务目标，不重复冷启动；它自带专属去冗余规范并跨轮记住前几次改动，发现同类冗余第 2 次出现时会主动给出 `trust-pyramid` 升格建议。
- **各宿主复用入口**（实际参数以宿主工具 schema 为准）：
  - **OpenCode V2**：首次调原生 `subagent` 选 `unslop-reviewer` 记下 `sessionID`；后续传入同一 `sessionID` 续聊。
  - **Pi**：首次调 `subagent({ agent: "unslop-reviewer", task, async: false })`（会话里只有 `subagents_enable` 时先调它）记下 retained `runId`；后续用 `subagent({ action: "resume", id: "<runId>", message: "..." })` 续跑。超链式上限、切换仓库或无法 resume 时自然新起一个。
  - **Antigravity**：不预装固定角色；首次用原生只读 subagent（`EnableWriteTools: false`）按 [references/reviewer.md](references/reviewer.md) 启动并记下 `conversationId`，后续用 `send_message` 续发。
  - **Claude Code**：调 Agent（Task）工具，`subagent_type="unslop-reviewer"`，后续传 `resume` 复用。
  - **Codex**：调 `spawn_agent(agent_type="unslop-reviewer")`，后续用 `send_input` 续发。
  - **DSH**：调 `unslop_review`（无原生 resume，按次传入本次增量 diff）。
- **角色缺失或禁止子代理时的降级**：若当前宿主未注册 `unslop-reviewer` 或用户禁止子代理，主 Agent 如实披露角色缺失，退化为主会话按 [references/reviewer.md](references/reviewer.md) 独立复查本次最终 diff（写代码时顺手清理不能代替独立复查），不冒充独立常驻审查。

## 3. 主 Agent 核实、沟通与落盘

收到 `unslop-reviewer` 的删改清单后，写入责任仍在主 Agent：

- **直接落盘**：逐项核对清单，把确认无误的投机防御、热路径纯诊断守卫、多余包装、废注释与模板文字直接删改到位。
- **多轮澄清**：对“需确认边界”项或主 Agent 认为涉及真实保护的分歧点，直接在同一 `unslop-reviewer` 子会话里回复业务依据与调用链，达成一致后再落盘，不硬删真实边界也不敷衍跳过。
- **不得误删真实保护**：真实信任边界、数据防损、故障恢复、决定正常控制流的算法语义判定（如异步 `GradScaler` 跳步）、许可证、用户资产及有效 `shortcut:` 不得删除（完整判据见唯一源头 [`trust-pyramid/references/quality-recipes.md`](../trust-pyramid/references/quality-recipes.md#1-注释与临时补丁)）；高代价关键纪律在不同决策点的刻意重复不判为冗余。
- **语义保持与纠错边界**：纯清理不改变行为、输出、接口和错误语义。清理中发现必须修的行为问题，在授权内到根因处修一次并在交付里单列行为变化；已获授权移除或降频热路径诊断守卫的，单列《守卫改动与风险清单》（改动位置、实测影响、可能延迟或漏检的异常）交用户裁决；范围外 bug 只报告不顺手修。
- **处理升格建议**：若 `unslop-reviewer` 报告同类冗余在本会话第 2 次出现，按 [`trust-pyramid`](../trust-pyramid/SKILL.md) 评估在授权内直接收紧 API／补静态检查，或带给用户确认。

## 4. 交接验证

清理落盘后，验证责任仍在主 Agent：重跑受影响的静态检查、最小真实路径和相关回归（清理前的测试不代替清理后的真实验证）；改到行为的，按 [`verification`](../verification/SKILL.md) 重验受影响部分。

- 与功能复核同时进行时，先完成本步骤落盘并冻结范围，再把清理后的最终版本交给 `verification-reviewer`；复核后又有改动，只补验受影响部分。
- 跨模型双核流程（`orca-plan-execute`／`t3-plan-execute`）下，本步骤作为执行端的常驻增量去冗余关口，不替代异构端的结构与观感反审。

## 停止条件

本次授权范围内的冗余已按清单清完并核对行为未破损，必要时已单列行为变化、升格建议与范围外发现，即结束。没有冗余就直接说明无需删改，不把删行数或文件数当成果。
