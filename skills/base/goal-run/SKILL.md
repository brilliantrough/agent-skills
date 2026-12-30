---
name: goal-run
description: "前置高密度对齐（3-5 路只读发散勘察 + 统一访谈）后校准 M0 评测基座并写入计划，获授权后无人值守全速跑通全部里程碑。Use when 显式调用 goal-run，或要求前置规约对齐并配合 /goal、Orca、T3 一次做到完整验收。未知瓶颈迭代调优用 goal-explore。"
---

# Goal Run：前置规约对齐、评测基座先行、无人值守全速交付

把人类介入压缩在**一次高信噪比的前置决策窗口**：Agent 先并发勘察全部可查事实，通过一轮统一访谈锁死**可判定出口谓词（Exit Predicates）**与自治边界，在 `M0` 先校准评测标尺并跑通最小垂直切片，随后无人值守推进直至全量验收通过。

仅在用户显式调用 `goal-run` 或要求“前置对齐＋高并发无人值守一次跑完”时启用。已知目标但瓶颈须靠多轮实验逐步揭示的任务改走 [`goal-explore`](../goal-explore/SKILL.md)。

## 阶段 0：问题解构与只读发散探索（自动执行）

不把可自行查证的事实抛给用户。读取项目 `AGENTS.md`（含 `user-discipline`）与架构画像，用 [`problem-framing`](../problem-framing/SKILL.md) 和 [`goal-first`](../goal-first/SKILL.md) 提炼目标不变量与伪通过反例，再按 [`multi-agent`](../multi-agent/SKILL.md) 并发派出 **3-5 路只读发散探索**（按真实信息轴裁剪，不凑数）：

1. **代码与运行现场**：核心调用链、真实解释器与依赖版本、既有测试/评测入口与复用接缝（Seam）。
2. **历史决策与记忆**：检索 `claude-mem`、Magic Context 与项目 `docs/` / ADR 中的既有约束与历史失败。
3. **外部先例（[`prior-art`](../prior-art/SKILL.md)）**：检索成熟第三方库、标准协议与上游实现，准备 `Adopt / Wrap / Build` 对比。
4. **失败面与反例**：隐藏状态耦合、安全/并发风险，以及“退出码为 0 却未真解决”的空洞通过（Vacuous Pass）场景。

- [ ] 主会话核实并收敛出简明候选快照，仅保留会改变架构或验收决策的事实与反例。

## 阶段 1：限时前置规约对齐（Front-Loaded Specification）

将 [`grilling`](../grilling/SKILL.md) 的设计树前沿追问与 [`verification-setup`](../verification-setup/SKILL.md) 的评测基座校准合并为**一次统一访谈**（每题附 `➡️` 推荐默认项与一句话取舍），一次性闭合 5 类决策：

1. **目标边界与技术选型**：敲定交付范围、非目标与 `Adopt / Wrap / Build` 方案。
2. **评测基座先行（[`verification-setup`](../verification-setup/SKILL.md)）**：锁定最终**可判定出口谓词**（确定性正反例＋定量阈值）、静态快拦截及真机验收边界，确立 `M0` 先建标尺。
3. **里程碑拓扑与并发分片**：锁死共享接口契约；独立写分片按 [`multi-agent`](../multi-agent/SKILL.md) 可开 **3-5 路**（互斥写集或获授权 worktree，端口/GPU/DB 独立隔离）；写集可分但决策互赖的模块配对为 **2-Peer Reciprocal Coordination**（2 人后台同伴直连协同）。
4. **自治授权与熔断边界**：
   - *Pre-authorized*：授权写集内的代码/文档修改、静态检查与测试、局部项目依赖安装，以及经消费者追踪确认无控制流/防损语义的热路径纯诊断断言剥离或降频（交付时附**守卫改动与风险清单**）。
   - *Escalate-only*：`git push`、创建/合并 PR、生产/外部环境变更、不可逆删除、全局系统包、密钥配置。
   - *质量与止损*：保持默认标准质量档（[`unslop-changes`](../unslop-changes/SKILL.md) + 独立复核）；同一阻塞连续 **3 轮** 无进展为局部重试上限（非配额），区分局部支线阻塞与全局暂停条件。
5. **交付终点**：本地验收完结 / 开具 PR / 归档证据层级。

## 阶段 2：写入计划与启动门禁（Hard Gate）

按 [`plan-brief`](../plan-brief/SKILL.md) 写入 `docs/plans/YYYY-MM-DD-<slug>.md`，固定四项核心契约：① 绑定可执行命令的**可判定出口谓词**；② **自治授权与三轮止损表**；③ **里程碑 DAG**（**`M0` 固定为最小垂直切片＋评测基座红灯/基线校准**，`M1…Mn` 契约驱动实现，`M_final` 为 Unslop＋全量谓词复验＋独立复核）；④ **并发写集与协调表**。

- **跨模型方案互审（处于 Orca 受管环境 `ORCA_CLI_COMMAND` 非空且具会话/终端句柄时默认执行）**：提交 Hard Gate 前，按 [`plan-execute`](../plan-execute/SKILL.md)（见 [references/orca.md](../plan-execute/references/orca.md)）向本机 `opencode`／`pi` 派发 **1 轮只读**跨模型方案互审（spec 写明“无阻塞性缺陷即放行；本步只读，不授权写代码或建 worktree”），等唤醒后吸收阻塞项原位定稿。
- **两阶段启动门禁**：认可方案不等于启动。输出计划路径与填好路径的启动命令后停下等待：
  - **规划与执行分离（`plan-execute`）**：获授权后按 [`plan-execute`](../plan-execute/SKILL.md) 委派执行——Orca 环境派 `opencode`／`pi`（多阶段经授权可用 `--worktree new-child` 全过再合并），T3 Code 可经 `delegate_task` 委派 OpenCode (GPT)，单宿主环境亦可用原生可恢复 Subagent；回传后主会话完成结构与观感终审。
  - **Pi（本仓扩展）**：附 `/goal goal-run 按 <计划路径> 启动阶段 3`；**原生 `/goal` 宿主**（OpenCode V2 / Codex / Claude / Antigravity）附原生 `/goal` 启动词；无 `/goal` 宿主在用户回复“启动”后本会话直跑。
  - 收到指向已确认计划的启动指令后，重读计划直接从 `M0` 或首个未验里程碑推进，不重做访谈。

## 阶段 3：全速无人值守执行与收口门禁

1. **先过 `M0` 基座校准**：跑通真实输入的**最小垂直切片**与评测入口，完成红灯证明或基线校准；`M0` 未过前不搭通用抽象层、不进 `M1`。
2. **持续推进，严守禁区**：已授权且就绪的工作禁止中途停下请示——局部方法失败就换获准的方法并记录关键决策；禁止的动作立即停，不换入口绕行。
3. **按依赖处理阻塞**：仅凭新证据或新可证伪假设重试（上限 3 轮）。超限或触及权限/预算时，必做项标为阻塞并记录解除条件（绝不剪掉必做项或放宽谓词），同时继续其他互不依赖的授权分支；若共享基准或隔离前提失效，暂停全部受影响分支。
4. **并发协同与事件唤醒**：
   - 主会话掌控共享契约与串行集成；互惠同伴按 `multi-agent/references/team-brief.md` 握手直连对齐，仅契约变更或阻塞上报主会话。
   - **回合交回准则**：有就绪工作就直接执行，不只列下一步；仅当无独立就绪工作且在等已登记唤醒的任务（后台任务、`later` 或 `gpu_watch`）时结束当前回合等待唤醒（绝不 `sleep` 或轮询）。若用户叫停，立即停业务动作（Pi 提示 `/goal stop`），清理不再需要的 `later` 与 `gpu_watch(action="stop")`。
5. **终验交付门禁（`M_final`）**：
   - 执行 [`unslop-changes`](../unslop-changes/SKILL.md)（常驻 `unslop-reviewer`）清理授权 diff；
   - 复跑全量出口谓词、静态检查与最小真实路径，将新功能最小回归并入既有门禁；
   - 调用原生 [`verification`](../verification/SKILL.md) `verification-reviewer` 独立复核（Orca / T3 双核模式下再回主会话完成异构结构与观感终审，结构返工 ≤1 轮）。
6. **一页硬证据报告**：逐条出口谓词实测结果与验证层级、核心改动摘要、**守卫改动与风险清单（如有）**、未验项/SKIP 与阻塞现场。部分完成绝不标 `done`。

## Rejected framings

- **未建 `M0` 标尺先铺多路并发写代码**：没有经过红灯校准的出口谓词，多路并发只会高并发制造难以集成的废代码。
- **遇到局部支线受阻就全盘停机请示，或悄悄降级出口谓词凑 `DONE`**：独立就绪分支必须跑完，未达标谓词必须诚实挂 `Blocked`。
