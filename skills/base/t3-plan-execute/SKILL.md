---
name: t3-plan-execute
description: "在 T3 Code 的 Antigravity 主会话启用“Gemini 架构规划与品味反审 + OpenCode (GPT) 落地与功能复核”双核开发。用户调用 t3-plan-execute，或要求在当前会话敲定方案后交给 OpenCode 实施时使用。非 T3 会话或子代理不启用。"
---

# T3 Code 跨模型双核开发

仅用于 **T3 Code 的 Antigravity（Gemini）主会话**：利用 Gemini 的全局结构感完成需求对齐与终审去防御，委派 OpenCode（GPT）执行细节实现、常驻增量去冗余与实跑功能复核。

低风险局部修改、纯样式微调或强回归保护下的小修，直接留在当前会话 `SOLO` 走 [`steady-do`](../steady-do/SKILL.md) Fast-Path；用户显式指定**轻量档**时，两端均可省去独立审查子代理（安全边界与高风险改动除外）。

## 1. 对齐规约与执行门禁（Antigravity 主会话）

- 只读查清现有调用链、`claude-mem` 与 [`trust-pyramid`](../trust-pyramid/SKILL.md) 约束；仅就影响行为、兼容性或验收的未决决策用 [`grilling`](../grilling/SKILL.md) 追问并附推荐项。
- 按规模选规约载体：跨模块/多阶段写 [`plan-brief`](../plan-brief/SKILL.md)；中等边界任务在对话中锁定执行契约（写集、禁区、接口约定、验收入口）；从零重型无人值守任务组合 [`goal-run`](../goal-run/SKILL.md)（先在主会话跑 **3-5** 路只读发散勘察与统一访谈）。
- **门禁**：取得用户明确执行指令（若处于只读 Plan 模式，等待用户切回可执行模式再委派）。

## 2. 异步委派 OpenCode (GPT) 实施与功能复核

1. **核实实例与模型**：首次派单调 `orchestrator_capabilities` 取 `opencode` 的 `providerInstanceId`；用户未指定时采用本仓模板默认路由 `model: "codex-newapi/gpt-6.3-astra"`、`options: { "variant": "high" }`（高复杂状态边界用 `"xhigh"`）；实例或模型缺失时直报阻塞，不静默换模型家族。
2. **调用 `delegate_task`**：设 `role: "implementation"`、`mode: "async"`、`interactionMode: "default"`，默认 `isolation: "shared"`（获授权隔离时用 `"worktree"`），发完等待唤醒通知，不轮询。
3. **自包含 Brief 要点**（禁传密钥）：
   - 计划路径或对话契约、`HEAD` 基线与用户既有未提交改动禁碰声明、允许写集与 Git 授权边界；
   - 若含多轴调研或两个以上独立写分片，可授权 OpenCode 按 [`multi-agent`](../multi-agent/SKILL.md) 调用末级原生子代理（`explore`／`general`，只读或互斥分片最多 **3-5** 路，末级不再委派）；
   - **执行端标准档流水**：实现 → [`unslop-changes`](../unslop-changes/SKILL.md)（常驻 `unslop-reviewer`）→ 静态检查与最小真实路径（新功能接入最小回归）→ OpenCode 原生 [`verification`](../verification/SKILL.md) `verification-reviewer` 独立复核。

## 3. 原生只读子代理反审结构与观感

收到回传后冻结写入。标准档通过 Antigravity 原生只读子代理（`define_subagent` 设 `EnableWriteTools: false` 后调 `invoke_subagent`，或直调内置只读 `research` 子代理）对 `git diff` 做三轴异构反审（与执行端同族 Unslop 互补，不替代全仓 [`codebase-taste`](../codebase-taste/SKILL.md)）：
1. **模块深度与边界**：职责高内聚（Locality）、无透传浅层或跨层硬塞参数；
2. **反过度工程与守卫核查**：无投机防御或热路径非语义断言，且真实信任/防损边界完好；
3. **交互与文本观感**：UI 遵循 [`personal-ui-taste`](../personal-ui-taste/SKILL.md)，面向人的文档符合 [`readable-docs`](../readable-docs/SKILL.md)。

## 4. 定点返工归属与交付（Done when）

- **纯注释/说明微调**：不改代码逻辑与配置键时，由 Antigravity 主会话原位修完并过文档检查。
- **代码/UI/测试返工**：整理最小返工单，发起**新一次 `delegate_task`** 交回 OpenCode 修改并补跑受影响检查与 `verification-reviewer`（不向已结束旧子线程发 `t3_thread_send`）。
  - 首轮若启用了 `isolation: "worktree"`，返工前先按授权合入当前工作区，或在返工单以 `isolation: "shared"` 指明原 worktree 路径／分支。**结构与品味返工封顶 1 轮**；功能缺陷须修通或报明确阻塞。

- [ ] OpenCode 实跑证据与 `verification-reviewer` 结论齐全，异构结构反审已收敛，未验项已集中披露。
