# 单宿主原生 Subagent 传输适配参考

当不在 Orca 或 T3 Code 受管环境中，或用户希望在单一 Agent 客户端内完成“只读规划者 + 常驻可写执行体”隔离时，直接使用宿主原生可恢复子代理实现同构闭环，无需额外外部编排器。

## 1. 六宿主常驻执行体句柄映射

主会话在首轮获得执行授权后，启动 **1 个可写执行子代理**并记录其会话句柄；后续迭代直接向同一句柄续发增量指令，直到命中主文档的四条轮换条件：

| 宿主 | 首轮启动可写执行体 | 后续轮次原地续聊复用 | 只读方案/结构反审子代理 |
| --- | --- | --- | --- |
| **Antigravity** | `define_subagent`（`EnableWriteTools: true`，独立角色如 `Standing Executor`）后 `invoke_subagent`，或 `invoke_subagent(TypeName="self")`；保存 `conversationId` | `send_message(Recipient=conversationId, Message=...)` 后结束当前回合，等待唤醒接管 | `define_subagent`（`EnableWriteTools: false`）或内置只读 `research` |
| **OpenCode V2** | 原生 `subagent` 选可写执行角色（如 `general`）；保存返回的 `sessionID` | 再次调用 `subagent` 并传入同一 `sessionID` 续发增量任务 | 原生只读 `explore` 或独立只读审查角色 |
| **Pi** | `subagent({ agent: "<可写角色>", task, async: false })`（若仅见 `subagents_enable` 则先启用）；保存 `runId` | `subagent({ action: "resume", id: "<runId>", task: "<增量指令>" })` | 只读子代理角色（如 `unslop-reviewer` / `verification-reviewer`） |
| **Claude Code** | `Agent` 工具启动通用可写子代理；保存 `agentId` | `SendMessage({ to: agentId, ... })` 自动恢复其完整会话上下文 | 只读 `Plan` / `Explore` 子代理 |
| **Codex** | 启动可写子代理并记录会话句柄 | 通过 `send_input` 向同一子代理续发增量任务 | 只读子代理或独立审查角色 |
| **DSH / 不支持持久续聊的宿主** | 每轮启动单次执行子代理，显式传入 `HEAD` 基线与紧凑增量契约 | 不伪造持久复用；如实说明本次为冷启动执行 | 使用内置只读审查工具 |

## 2. 单宿主形态下的三项专用约束

1. **单写者、静默等待与双通道通信**：执行体拥有当前工作区写入权期间，主会话不修改文件，也不轮询子代理状态。命中主文档三类例外事件时按调用形态上报，绝不发常规进度消息频繁唤醒父会话：
   - **同步调用**（如 Pi `async: false`、OpenCode 同步 `subagent`）：直接提前返回阻塞与决策项交回主会话，待规划者裁决后再经 `resume` / 同一 `sessionID` 续接（不调用未连接 broker 的实时总线）。
   - **异步/后台子代理**（Antigravity `send_message`、Claude Code `SendMessage`、Pi `async: true` 或 OpenCode `background: true` 经 `agent_send` 设 `to: ".."`，仅回复父级来信时附 `reply_to`）：在途中通过实时通道上报并等待规划者回复。
   - **完工回传**：一律在最终返回中按主文档 5 槽位输出轨迹与治理信号简报。
2. **嵌套深度受限时的标准档接力**：若宿主禁止或限制执行子代理二次嵌套调用审查角色，**不要让执行体自审代替独立复核**——执行体完成实现与真实路径检查后直接返回改动与命令证据，由**主会话**立即接力完成常驻 `unslop-reviewer` 清理（改动交回同一执行体或由主会话应用并重跑检查）与独立 `verification-reviewer` 复核。
3. **跨模型局限的诚实预期**：单宿主原生 Subagent 默认共享宿主配置的模型家族，核心收益是**上下文隔离与常驻状态复用**；若希望同时获得“Gemini 规划反审 + GPT 细节落地”的异构模型互补，优先切至 Orca（[orca.md](orca.md)）或 T3 Code（[t3.md](t3.md)），或在支持分角色配模型的宿主（如 OpenCode / Pi）中为执行角色单独绑定工程模型。
