---
name: exp-workflow
description: "PyTorch 与机器学习实验全周期：从可证伪假设、单点探针（Spot Probe）、局部代理到因子消融矩阵、设备预检与证据判读。Use when framing a research idea, running probes/ablations, or scheduling experiment matrices. 未知瓶颈无人值守调优用 goal-explore，代理标定用 exp-calibration。"
---

# Research Experiment Workflow

科学实验是**以最小可证伪代价驱动假设空间坍缩的反馈环（Information Gain per Compute Unit）**。无论单点探针、局部张量回放还是多阶段因子矩阵，每组运行都必须绑定一个待区分的竞争解释与明确的证伪边界；实验规模由问题可识别性决定，执行路径在批跑前清零可避免的系统浪费。

遵循 [`goal-first`](../../base/goal-first/SKILL.md)：先核对既有项目画像、实验记录与领域知识库（如量化基线查 `kb-8bit-quantization`），从当前证据缺口切入。面向论文全局选题、先例移植、宏观路线图维护与常驻立项评议，先衔接 [`paper-exp-strategy`](../paper-exp-strategy/SKILL.md)；若终极指标与方法论已定、但具体性能或收敛瓶颈需经多轮无人值守“观察—诊断—Keep/Revert”逐步揭示，转交 [`goal-explore`](../../base/goal-explore/SKILL.md)。

## Phase 1: 问题锐化与实验尺度选型（Problem & Hypothesis Sharpening）

动手排实验前，先自行查清代码入口、现有基线、数据形态与单次运行成本，再把模糊想法收敛为可检验命题：

1. **定义可证伪命题**：写清待验证主张（**Falsifiable Claim**）、至少一个合理竞争解释（**Competing Explanation**）、不可破坏的数学不变量，以及最廉价的决定性反证实验（**Experimentum Crucis**）。
2. **按可识别性选实验尺度**（不把局部代理设为强制前置关卡）：
   - **Spot Probe（单点探针）**：单次低成本运行，用于补齐缺失数据锚点、最小故障复现、验证 `OOM`／崩溃修复，或测量实验矩阵所需的成本常数。
   - **Local Surrogate（局部代理预研）**：从真实校准流采集激活与配对权重做离线回放、短层组传播、短序列 Prefill+Decode 或固定小样本同题评测；适用主体与盲区见 [proxy-study.md](references/proxy-study.md)。
   - **Exploratory / Confirmatory Matrix（探索与确认矩阵）**：当全局反馈强、参数交互未知、需做组件消融或描绘 **Pareto Frontier** 时，直接设计有界整模矩阵；因子与分阶段规则见 [campaign-and-execution.md](references/campaign-and-execution.md)。
3. **前沿问题对齐**：仅当待证科学主张、主评估协议或算力预算上限存在实质取舍时，按 [`grilling`](../../base/grilling/SKILL.md) 逐轮给出推荐方案与理由请用户拍板；同预算与同协议下的选样或探针切换自主推进。

- [ ] 待证伪主张、竞争解释与主评估指标已明确，继续追问不再改变观测目标。
- [ ] 已选定实验尺度（Spot Probe / Local Surrogate / Experiment Matrix）并列出其未覆盖的依赖盲区。
- [ ] 涉及科学主张、评估协议或预算上限的取舍已确认（不消耗正式算力的秒级代码检查可直接执行）。

## Phase 2: 实验设计与成熟实验栈（Study Design & Mature Experiment Stack）

拒绝为每个超参组合复制代码目录或手搓脆弱的循环脚手架，优先接入成熟实验基础设施并明确因子结构（详见 [campaign-and-execution.md](references/campaign-and-execution.md)）：

- **参数组合（Config Composition）**：优先使用 **`Hydra`（`--multirun`）** 或 **`tyro`** 通过命令行覆盖管理单入口配置；确需暴露子集索引或随机种子等非破坏性、可逆辅助开关时，可在授权范围内自主补齐最小参数透传。
- **多保真度早筛（Multi-Fidelity Screening）**：超参搜索与多预算淘汰优先采用 **`Optuna`（`SuccessiveHalvingPruner` / `HyperbandPruner`）** 或 **ASHA** 异步连续减半算法，避免手写硬编码早停阈值。
- **谱系与指标追踪（Experiment Tracking）**：复用项目既有的 **`MLflow` / `W&B` / `SwanLab` / `Trackio` / `DVC`** 绑定代码版本、配置摘要、指标轨迹与输出工件。
- **实验设计（DOE）与格子角色**：
  - 区分 **Full / Fractional Factorial**（分离主效应 **Main Effects** 与交互效应 **Interaction Effects**）、**OFAT**（仅限弱交互单调参数扫描）、控制参数量／算力混淆的同预算消融（**Iso-Budget Ablation**）与多目标 **Pareto Frontier**。
  - 将实验格标为 `must-run`（同协议基线与核心对照）、`probe-decidable`（由前置探针决定是否展开）或 `prunable`（可按校准阈值淘汰）；被剪枝格与执行失败格严格分列。
  - 严格隔离调参选型用的 **Selection Set** 与最终定论用的 **Confirmation Set**；样本抽样条件必须独立于候选算法的胜负，并保留普通样本护栏防止极端案例改善掩盖常规退步。

- [ ] 实验分支共用单一受控代码入口与成熟配置／追踪工具，无目录克隆分叉。
- [ ] 因子设计、同协议基线、随机化单位及 `must-run` / `probe-decidable` / `prunable` 角色已锁定。
- [ ] 选择集与确认集已隔离，多阶段矩阵仅固化当前阶段及紧邻下一阶段的启动边界。

## Phase 3: 执行路径就绪与设备预检（Execution Path Readiness & Device Preflight）

单次廉价局部探针允许简陋实现；凡进入真实模型批量预研（含小数据集参数矩阵）或高成本整模运行，先调用 [`pytorch-perf-tuning`](../pytorch-perf-tuning/SKILL.md) 在真实代表样本上完成就绪核验：

1. **新范式批前效率实测（`perf-reviewer`）**：同一代码结构拟批量运行多组参数或对照臂，且当前训练／推理／仿真范式首次运行或发生结构变更时，批跑前先交常驻 **`perf-reviewer`**（规范见 [`pytorch-perf-tuning/references/perf-reviewer.md`](../pytorch-perf-tuning/references/perf-reviewer.md)）在授权空闲设备上实跑短窗、观测 GPU/NPU 利用率并按建议整改至放行；同结构后续调参直接复用，不重复过审（宿主尚未安装该角色时显式披露并由主会话执行同等有界短跑与设备利用率观测）。
2. **剥离已确认的纯诊断同步阻塞**：排查重复模型加载、逐样本 Python 循环及热路径每步 `.item()` / `isnan` / `isinf` 等 **Hot-Path Synchronous Assertions**：
   - 先顺着结果消费者核实用途，保留承担正常控制流语义的异步机制（如 AMP `GradScaler` 溢出跳步）；
   - 确认属只报错不修复的非语义诊断守卫后，在授权范围内移除、降频抽检或迁入 debug 开关，并在放行记录中单列《守卫改动与风险清单》交用户裁决。
3. **锁定同算法数值参考**：将执行加速对照与算法消融解耦，核对 mask、padding 独立性、统计归约轴、KV 状态读写与梯度；涉及带舍入差异的加速核或跨设备并跑时，衔接 [`exp-calibration`](../exp-calibration/SKILL.md) 验证非劣效或 TOST 等效。
4. **实时设备预检（Device Preflight）**：
   - 启动前实查 `nvidia-smi` / `npu-smi` / `mthreads-smi` 的显存与计算进程占用，显式绑定 `CUDA_VISIBLE_DEVICES` / `ASCEND_RT_VISIBLE_DEVICES` 等物理隔离变量。
   - 高成本长跑在现有任务记录记明模型与源码版本、数值校验结论、短测墙钟、整批耗时预估（复杂多任务外推用 [`eval-time-estimate`](../eval-time-estimate/SKILL.md)）及日志路径。

- [ ] 新范式或结构变更后的同构批跑已过 `perf-reviewer` 真机短跑审查（或已明确复用既有放行范式）。
- [ ] 在线执行路径保持原算法数学语义，热路径纯诊断同步阻塞已清理并附《守卫改动与风险清单》。
- [ ] 已核实目标设备实时空闲并显式绑定 `*_VISIBLE_DEVICES`，无隐式抢占共享卡风险。
- [ ] 批跑前已完成真实入口冒烟计时与整批耗时/成本估算。

## Phase 4: 无人值守调度与证据判读（Execution, Unattended Scheduling & Evidence Interpretation）

按任务交互需求选定调度器，并在数据回传后分层解耦执行质量与科学推断（详见 [campaign-and-execution.md](references/campaign-and-execution.md) 与 [evidence-interpretation.md](references/evidence-interpretation.md)）：

- **批作业队列与异步唤醒**：
  - 确定性批作业优先提交 **`Slurm`（`sbatch`）**、**`pueue`** 或 **`Task Spooler (ts)`** 顺序排队；
  - 阶段间需 Agent 检视指标并动态裁剪分支时，使用宿主原生后台运行配 `later`（按预估时长加约 `10%` 余量）或调用 [`gpu-idle-watch`](../gpu-idle-watch/SKILL.md)（`gpu_watch`）在设备空闲时自动唤醒。
- **严守无差别灰区（Sub-MDE Indifference Zone）**：
  - 代理评估与多级早筛先经 [`exp-calibration`](../exp-calibration/SKILL.md) 标定最小可检测效应；
  - 落入分辨率噪声带（$|\Delta S| < \Delta_{\text{resolve}}$）的候选保持“待定”并按阶梯升格复核，不凭微弱噪声差裁定胜负或剪枝（逐组事后挑优 Oracle 仅作理论上限报告）。
- **三层证据解耦与故障归档**：
  - 依次分列核验 **Execution Status**（真实进程结束与产物完整）、**Protocol & Numerical QC**（数值有限、算子覆盖与评分口径一致）和 **Scientific Inference**（效应量、不确定性与竞争解释排除）。
  - `OOM`、`NaN` 发散与抢占驱逐均作为独立实验证据原样保留；文献查证与出版级数据作图交接 [`research-evidence`](../research-evidence/SKILL.md)，路线结论变更用 [`save-mem`](../../base/save-mem/SKILL.md) 同步项目记录。

- [ ] 本轮真实进程、新鲜日志与完整评分工件互证有效，失败、驱逐、阴性结果与剪枝格均完整留档。
- [ ] 代理趋势与灰区候选已完成必要的整模／金标准确认，无未标定短测越级支撑终局主张。
- [ ] 已交付效应量、证据适用边界与明确的下一步决策（继续扩展、修协议重跑、换假设或结题）。

## Rejected framings

- **把局部张量代理设成一切研究的必经关卡**：全局反馈强、多层误差耦合或探索参数交互时，局部回放无法识别真实效应；直接跑通过就绪检查的有界整模矩阵更直接。
- **在代理噪声带（Sub-MDE Indifference Zone）内排名定胜负**：差值未超过代理最小可分辨阈值时，正负号受随机种子或抽样波动支配；应补配对重复或升格高保真预算，而非强挑赢家。
- **靠复制代码目录做消融，或写 `sleep` 循环盯进程**：目录分叉极易混入未同步代码差异，轮询消耗上下文；用 `Hydra`/`tyro` 组合配置，用 `Slurm`/`pueue` 或后台唤醒调度。
- **把进程退出码 `0` 当作实验支持主张，或给崩溃格填 `0` 分**：进程结束不等于数值与协议 QC 合格，失败格填零会严重扭曲均值与回归曲线；三层结论必须分列。
