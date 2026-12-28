---
name: unslop-changes
description: 对本次授权改动做语义保持的增量去冗余：先跑确定性死代码/注释 Linter，再委派会话级常驻只读角色 unslop-reviewer 审查增量 diff 并由主 Agent 原位应用删改清单；清除投机防御、热路径纯诊断断言、多余透传层与模板套话，保留真实信任与防损边界。标准档开发在实现后自动调用。
---

# Unslop Changes：授权增量的上下文隔离去冗余

实现者在刚写完代码的同一上下文里极易替自己的防御性补丁辩护。**先用零 token 静态工具清扫机械废代码，再把增量 `git diff` 交给整个会话常驻复用的只读 `unslop-reviewer` 做独立挑刺，由主 Agent 核实后原位清理。**

标准质量档在实现完成后、最终实跑验证前自动执行一次；仅作用于本次授权改动（不顺手扩大到全仓或触碰用户原有未完成改动）。阶段性全仓架构审计用 [`codebase-taste`](../codebase-taste/SKILL.md)，显式存量重整用 [`consolidator`](../consolidator/SKILL.md)。

## 1. 先跑确定性静态清扫（Zero-Token Pass）

在唤起 LLM Reviewer 前，若项目已配置成熟静态工具，先用确定性规则清掉机械噪音：
- Python：**`ruff check`**（如 `F401`/`F841` 未用导入与变量、`ERA001` 注释掉的代码、`SIM` 可简化分支）、**`vulture`**；
- JS/TS：**`Biome` / `ESLint`**（未用符号、恒真条件、不可达分支）、**`knip`**（新增孤儿导出）。

## 2. 委派会话级常驻 `unslop-reviewer`

调用原生只读角色 `unslop-reviewer`（审查细则见 [references/reviewer.md](references/reviewer.md)），**在同一主会话的多次任务间固定续聊复用同一个子会话句柄**：

- **首次启动**：传入仓库路径、一句话任务目标、基线与 `git diff` 命令（含本次新增未跟踪文件）、授权边界，以及仓库已有的 `.agents/unslop.md`（若存在）；保存返回的子会话 ID。
- **后续增量复用**：向同一句柄续发新 diff，免去重复冷启动并让其跨轮捕捉重复坏模式（第 2 次出现同类冗余时触发 [`trust-pyramid`](../trust-pyramid/SKILL.md) 升格建议）：
  - **OpenCode V2**：原生 `subagent` 选 `unslop-reviewer`，记下并续传 `sessionID`；
  - **Pi**：`subagent({ agent: "unslop-reviewer", task, async: false })`（仅见 `subagents_enable` 时先调它），后续 `action: "resume", id: "<runId>"`；
  - **Claude Code / Codex / Antigravity**：分别通过 `resume`、`send_input` 或 `send_message` 复用首次创建的只读子会话；**DSH** 调 `unslop_review` 按次传入 diff。
- **降级披露**：宿主未注册该角色或用户禁用子代理时，如实披露并由主会话对照 [references/reviewer.md](references/reviewer.md) 单独做一轮最终 diff 清理（不伪装成独立角色已审）。

## 3. 原位清理、保护底线与复验（Done when）

- **精准应用与边界核实**：对照保留判据唯一事实源 [`trust-pyramid/references/quality-recipes.md`](../trust-pyramid/references/quality-recipes.md#1-注释与临时补丁)，原位删除确认无职责的投机判空、透传包装、废注释与 AI 套话；对存疑守卫在同一子会话内澄清真实消费者，**绝不误删外部信任边界、数据防损、故障恢复、异步 `GradScaler` 等正常控制流语义及有效 `shortcut:`**。
- **风险披露与规则升格**：凡在授权内移除或降频了原有热路径纯诊断断言，单列《守卫改动与风险清单》交用户裁决；收到第 2 次同类冗余提示时，按 [`trust-pyramid`](../trust-pyramid/SKILL.md) 评估收紧类型或补 `ast-grep`/Linter 规则。
- **清理后必重跑真实验证**：清理前的测试结果不能替代清理后的验证——冻结修改后重跑静态检查与最小真实执行路径，再移交 [`verification`](../verification/SKILL.md) `verification-reviewer`。

- [ ] 授权 diff 内的冗余分支、废注释与自证杂物已清净，真实边界完好，且清理后的最终代码已重新跑过真实行为路径。
