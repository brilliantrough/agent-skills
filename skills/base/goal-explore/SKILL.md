---
name: goal-explore
description: "经验假设驱动的无人值守探索循环：先校准紧致 M0 观测基座与方法论决策树、写入《探索策略蓝图》（科研课题衔接 paper-exp-strategy 路线图与 exp-reviewer），获授权后迭代 Observe—Diagnose—Act—Verify—Keep/Revert 直至收敛。Use for goal-explore、未知瓶颈探索调优、科研波次探索、无人值守性能/根因探索。"
---

# Goal Explore：经验假设驱动的无人值守探索循环

当终极指标与领域方法论已知、但主导瓶颈必须靠真实实验逐轮剥离时，预先拆固定里程碑只会盲猜。**先锻造一把快而准的 `M0` 观测标尺（Tight Observation Harness），再沿预授权的《方法论决策树》每轮只测一个可证伪假设，严格按最小可检测效应（`MDE`）执行 `Keep / Revert / Prune`。**

固定里程碑已清晰的工程交付改走 [`goal-run`](../goal-run/SKILL.md)；已知自变量网格的常规参数扫描与消融实验改走 `exp-workflow`；单一确定性报错复现直接走 [`diagnosing-bugs`](../diagnosing-bugs/SKILL.md)。

## 阶段 0：只读基线勘察与领域方法论挂载

读取项目 `AGENTS.md`（含 `user-discipline`）、架构画像与目标入口代码，查清硬件拓扑与独占条件；用 [`problem-framing`](../problem-framing/SKILL.md) 与 [`goal-first`](../goal-first/SKILL.md) 锁定目标不变量，并按领域挂载诊断原语（不硬编码跨组依赖）：

- **论文科研探索**：面向论文实验或仓库存在 `docs/EXPERIMENT_ROADMAP.md` 时，挂载 `paper-exp-strategy`，先读既有宏观路线图、功能角色（`Tier 0 / 1 / 2 / 3*`）与已证伪归档，不另建孤立探索体系。
- **PyTorch 训练／推理性能**：挂载 `pytorch-perf-tuning` 与 `eval-time-estimate`（Amdahl 热点归因、trace 时间线、分层试跑耗时外推）；独立算子委派用 `kernel-worker`；硬件 SDK 查 `kb-accel-sdk` 或 `accel-*`。
- **代理指标／数值等价／量化误差**：挂载 `exp-calibration`（TOST 等效检验、MDE 与多保真筛选校准）、`exp-workflow` 与 `kb-8bit-quantization`。
- **并发勘察**：跨多子系统时按 [`multi-agent`](../multi-agent/SKILL.md) 开 2–4 路只读子代理（或 **2-Peer Reciprocal Coordination** 分析↔探针配对）摸清基线命令与候选瓶颈。

## 阶段 1：Grilling 决策树与自治边界

调用 [`grilling`](../grilling/SKILL.md) 分 2–3 轮前沿追问（每题附 `➡️` 推荐默认项），只锁规则与边界，不预言实验数值：

1. **成功谓词与双层止损**：可机检成功谓词（主指标达标且精度/正确性零违规）；资源/时间总预算；**单枝剪枝**（同一分支连续 **3 轮** 无超过噪声带的净收益即 `Prune`）与**全局熔断**（共享正确性基准失效或安全越界）分开定义。
2. **`M0` 观测基座（[`verification-setup`](../verification-setup/SKILL.md) & [`trust-pyramid`](../trust-pyramid/SKILL.md)）**：选定代表性负载、预热稳态计量口径、正确性断言；涉及短测代理或快慢实现等价时，规定 `M0` 先跑 `exp-calibration` 标定 `MDE` 与等效界值 $\Delta$。
3. **方法论决策树**：按预期瓶颈主次建立 `观测信号 → 最小鉴别探针（Experimentum Crucis） → 预授权候选改动 → 放弃判据`；已知结论直接剪枝。
4. **自治边界（Pre-authorized vs. Escalate-only）**：
   - *Pre-authorized*：允许无人值守改写的模块、配置与编译/运行时开关；经追踪消费者确认不承载正常控制流（如异步 `GradScaler` 跳步）与防损边界的热路径纯诊断同步断言（`.item()`/`isnan`），默认允许实测剥离、每 $N$ 步降频或开关隔离。
   - *Escalate-only*：改变算法数学语义、放松评测口径、升级系统驱动、触碰非授权共享目录或高成本新卡型。
5. **硬件互斥与运行拓扑**：**独占算力卡评测严格串行**，禁止多路可写实验并发争抢同一设备导致计时失真；不占卡的代码分析↔复现剖析可用 [`multi-agent`](../multi-agent/SKILL.md) 双同伴直连协同。

## 阶段 2：写入《探索策略蓝图》与一键启动门禁（Hard Gate）

将上述共识写入单一精悍文档 `docs/plans/YYYY-MM-DD-<slug>-explore.md`（《探索策略蓝图》），含：① 目标、预算与单枝/全局停止准则（科研课题须标明对应的 `docs/EXPERIMENT_ROADMAP.md` 槽位，区分底座取证轮与假设试探轮）；② `M0` 观测与校准命令；③ **方法论决策树**四列表；④ Pre-authorized / Escalate-only 边界与硬件串行纪律；⑤ **前沿态势（动态更新区）**；同时初始化实验记录 `decisions.tsv`（或沿用仓库既有实验台账，列含 `round | hypothesis | change | metric_before | metric_after | correctness | status(Record/Keep/Revert/Prune) | ref | next_branch`）。

- **科研立项评议（存在宏观路线图时）**：在 Hard Gate 前，将本波蓝图交会话级常驻 `exp-reviewer`（规范见 `paper-exp-strategy` 的 `references/exp-reviewer.md`）按算力分档评议，获 `APPROVE` / `APPROVE WITH NOTES` 后再交用户授权；重算力分支若被判 `REVISE` / `REJECT`，调整尺度或解耦设计后复审。
- **范式效率预审声明（`perf-reviewer`，新范式或结构变更后批跑前触发）**：若本波拟在同一代码结构下批量运行多组参数或对照臂，在蓝图中标明该训练／推理／仿真范式是首次运行／结构变更（须在阶段 3 批跑前经 `pytorch-perf-tuning` 的常驻实测审查者 **`perf-reviewer`** 在授权空闲设备上实跑短窗、观测 GPU/NPU 利用率并整改通过）还是复用已放行范式（免重复审查），并明确短跑授权设备范围。
- **跨模型蓝图互审**：处于 Orca 受管环境时，按 [`plan-execute`](../plan-execute/SKILL.md)（见 [references/orca.md](../plan-execute/references/orca.md)）向本机 `opencode`／`pi` 发起 **1 轮只读**跨模型蓝图互审（查 `M0` 信噪比、决策树盲区与边界漏洞，无阻塞即放行；只读互审不争抢独占硬件，也不授权改动代码），唤醒收敛后再交用户拍板。
- **Hard Gate（启动确认）**：认可方案不等于启动。展示蓝图路径与启动命令后等待：
  - Pi 用 `/goal goal-explore 按 docs/plans/...-explore.md 从 M0 执行`，OpenCode V2 等原生宿主用 `/goal 按 docs/plans/...-explore.md 从 M0 执行`。收到指向已确认蓝图的启动指令后，重读蓝图直接从 `M0` 或最近检查点启动。

- [ ] 《探索策略蓝图》与 `decisions.tsv` 已就绪，单枝剪枝与全局熔断边界明确，正停在 Hard Gate 等待执行授权。

## 阶段 3：无人值守多轮探索循环

进入阶段 3 后，已授权且就绪的工作**禁止中途停下请示**；可逆不等于获准，触及 Escalate-only 或禁区立即停止该动作，不换入口绕行。

### 迭代前先过 `M0` 与范式效率门禁
运行未改码的 `M0` 基线测量与 `exp-calibration` 标定，记录基线方差/`MDE` 与首个瓶颈信号；若本波将对新执行范式（或结构变更后的脚本）展开同构批量运行且尚未过审，先经 **`perf-reviewer`** 执行有界真机短跑与设备利用率审查，整改通过后再铺开后续分片与对照臂（同结构后续调参组直接复用已放行范式，不重复审查；若当前宿主尚未安装该角色，显式披露并由主会话执行同等有界短跑与设备利用率观测）。若 `M0` 报错或噪声带过大无法分辨候选，允许在预授权内修紧一次观测基座；仍不可信则立即停机上报证据，绝不盲跑后续改动。

### 核心迭代环（单轮单假设、独占硬件串行）

1. **Observe（定量剖析）**：对照上一轮前沿态势与 profiler/错误剖面定位当前主导瓶颈。
2. **Diagnose（鉴别分叉）**：匹配《方法论决策树》；需区分竞争解释时先跑最小鉴别探针。遇到树外异常时，先做只读诊断分诊：若不影响共享基准与安全边界，记录解除条件、挂起该支并继续不受影响的授权分支；若污染全局前提且无法隔离，立即熔断上报。
3. **Act（单变量最小改动与核实既有检查的真实用途）**：只做一个可归因的 Pre-authorized 改动。调整既有校验前先追踪消费者（Chesterton's Fence）；剥离或降频纯诊断守卫须记录到风险清单；独立算子热点按预授权交 `kernel-worker`。
4. **Verify（正确性＋主指标同口径双验）**：按 `M0` 契约实跑正确性断言与主指标；长作业用后台事件或 `later` 唤醒（不 `sleep`/轮询）。
5. **Record / Keep / Revert / Prune + Re-anchor**：
   - **`Tier 0/1` 取证轮**（基座校准、官方对照基线与诊断遥测）：结果与遥测完整归档记为 **`Record`**，不按 `Keep/Revert` 丢弃对照数据。
   - **优化／假设试探轮（`Tier 2-D/2-S` 及性能调优）**：正确性全过、达到蓝图的保留条件，且净改善超过误差带或达到 MDE → 标记 **Keep** 并固化提交/快照；否则标记 **Revert** 撤回本轮代码试探（保留 `decisions.tsv` 阴性证伪记录，避免重复试错）。
   - 同一分支连续 `3 轮` 无净收益或命中放弃判据即 **Prune**，不凑轮数；主线进入边际收益平台期或出现高潜灵感且预算充裕时，可开 1 条独立反直觉 **Moonshot / `Tier 2-S`** 轻量假设支线经同一 `M0` 验真。若循环中拟动态开启蓝图外的新重算力分支或升格至 `Tier 3*` 全量验证，须先经同一常驻 `exp-reviewer` 复审（超出预授权预算时交用户确认）。
   - 原位刷新蓝图《前沿态势》；目标未达且仍有预算内授权候选时，**直接执行下一次探针**。

### 四类收口出口与交付标准

**回合交回准则**：未命中以下整项出口前，有就绪工作就直接执行，不只列下一步；仅在等待已登记唤醒（后台任务、`later`、`gpu_watch`）时报等待。用户叫停时立即停业务动作（Pi 提示 `/goal stop`），清理残留 `later` 与 `gpu_watch(action="stop")`。

1. **目标达成**：成功谓词与正确性同时满足。
2. **收敛触顶（Diminishing Returns）**：授权分支均已验证或剪枝，实测给出无净收益或硬件 Roofline 上界依据（未达原定目标须明说）。
3. **预算耗尽**：达到最大轮数或算力/时间上限。
4. **触发熔断或越界上报**：共享参考失效、全局异常不可隔离或剩余可行解均需 Escalate-only 授权；单枝三次回退不是全局熔断。

退出迭代环后，先检查是否还能验收：若因用户叫停、预算耗尽、参考失效或缺授权退出，即使已有 `Keep` 也不启动清理、全量验证或复核，保留现场如实报待验项。若授权、预算与参考均有效且含 `Keep` 改动，依次执行 [`unslop-changes`](../unslop-changes/SKILL.md) → 全量验证与 lint → [`verification`](../verification/SKILL.md) `verification-reviewer` 独立复核，最后经 [`readable-docs`](../readable-docs/SKILL.md) 交付一页**《前沿态势报告》**：① 相对 `M0` 的实测净收益与复现命令；② **证伪与剪枝清单**（阴性结果及证据）；③ 命中出口与剩余边界；④ 下一步最高价值突破口；⑤ **守卫／校验改动与风险清单**（如有改动必填，交人类最终裁决）。若本波关联 `docs/EXPERIMENT_ROADMAP.md`，无论哪类出口结束，均须同步将各槽位最新状态（`Verified / Partial / Falsified-Archived`）、1–2 句高层结论与详报链接回写宏观路线图（`decisions.tsv` 留存过程细节，路线图只维护宏观定位）。

- [ ] 每轮 `Keep` 改动均越过 `M0` 标定的 `MDE`/误差带且正确性全过，阴性证伪记录与《守卫／校验改动与风险清单》完整可查。

## Rejected framings

- **在噪声带（`< MDE`）里硬挑赢家叠加复杂补丁**：未超过观测基座分辨阈值的微弱波动必须 `Revert`，否则只会把代码越改越脏。
- **多路实验并发挤占同一块 GPU 比快慢**：资源争抢会彻底摧毁计时有效性与实验归因。
