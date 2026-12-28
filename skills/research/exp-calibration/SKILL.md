---
name: exp-calibration
description: "实验多保真度代理校准与实现等价检验：用 TOST、非劣效检验、共同随机数（CRN）与学习曲线秩翻转审计标定加速核、子集代理（如 FID 2k/5k/10k）与早停步数的统计边界。Use when verifying whether a speedup or reduced-budget surrogate preserves scientific conclusions."
---

# Experimental Surrogate & Equivalence Calibration

加速实现与低成本评估代理（**Multi-Fidelity Surrogate**）本质上是带偏置与抽样方差的测量仪：它们不需要与金标准 $G$ 逐位一致，但必须在预设**等效裕量（Equivalence Margin $\Delta$）**内保持科学裁决不变。常规显著性检验 $p > 0.05$ 只代表样本功效不足，证明“替换不改结论”必须靠双单侧等效检验（**TOST**）、单侧非劣效下界或受控的最小可检测效应（**MDE**）。

[`trust-pyramid`](../../base/trust-pyramid/SKILL.md) 守护工程代码契约，本 Skill 守护科研测量与替换契约。详细公式、公开文献反例与 CSV 规范见 [scenarios-and-methods.md](references/scenarios-and-methods.md)。

## 五层实证校准体系（Five-Layer Calibration Hierarchy）

| 层级 | 校准目标 | 核验手段与推断上界 |
| --- | --- | --- |
| **1. 协议与混杂锁定** | 固定比较分母与竞争区间 | 锁定目标效应 $\Delta_{\text{target}}$、batch、随机种子流与全类别覆盖；机制合理性仅作先验假设 |
| **2. 局部不变量与短程 A/AA/B** | 单步数学契约与接入语义正确 | 核 `atol/rtol`、有符号均值零偏与代数不变量；`A/AA` 测原生波动，`B` 验反向与参数更新 |
| **3. 方差分解与尺度换算** | 剥离异方差噪声并标定分辨力 | 分解跨设备与跨 seed 方差，按质量档 `--tier` 估计 $\sigma(N)$、效应缩放比 $\Delta S/\Delta G$ 与 $\mathrm{MDE}_{95}$ |
| **4. 统计等价与早停保真** | 证明等效／非劣效或无目标秩翻转 | 用 `scripts/calibrate.py` 执行 TOST、非劣效、$2\times 2$ 交互、噪声注入压测与学习曲线交叉审计 |
| **5. 入口断言与持续回查** | 拦截跨口径误比与迭代漂移 | 将协议一致性断言与“筛选 $S$ vs 金标准 $G$ 对照列”写入项目既有评测／报告脚本 |

## Phase 1: 锁定金标准、等效裕量与竞争区间

收到用加速核、低精度路径、跨机型并跑、小样本子集或短训步数替代全量实验的提议时，先明确四项边界：

- **金标准 $G$、候选代理 $S$ 与方向**：记录各自源码版本、采样预算 $N$ 或训练步数 $s$，以及指标更优方向（`higher` / `lower`）。
- **统计主张形态与裕量 $\Delta$**：区分**双侧等效（TOST Equivalence，$[L, U] \subset [-\Delta, +\Delta]$）**、**单侧非劣效（Non-Inferiority，$L \ge -\Delta$）**、**竞争区排序保真（Rank Preservation）**与**非对称早筛淘汰（Asymmetric Futility Pruning）**。
- **与单核开发的解耦边界**：配对行为校准不是局部算子开发的前置阻塞关卡。局部写核先由 [`pytorch-perf-tuning`](../pytorch-perf-tuning/SKILL.md) 验证单步数值、短程 `A/AA/B` 与整步墙钟净收益；仅在引入新评估代理、首次上线带舍入差异的替换实现或跨框架／跨设备分流实验时启动本流程。
- **剔除量程膨胀锚点（Range Inflation Artifact）**：校准锚点必须全部取自真实竞争质量区间，排除未收敛高损模型人为拉高秩相关系数。

- [ ] $G$、$S$、优化方向、统计主张形态（等效／非劣效／排序／早筛）与目标效应 $\Delta_{\text{target}}$ 已锁定。
- [ ] 已排查 batch 改变随机流、类别截断与统计分母差异等协议混淆变量。
- [ ] 校准锚点均位于真实竞争质量档内，无极端劣质锚点混入。

## Phase 2: 分分支采集配对校准证据

进入对应分支前读取 [scenarios-and-methods.md](references/scenarios-and-methods.md) 对照公开反例与输入长表规范：

- **分支 A：实现替换与跨设备解耦（Implementation & Cross-Device Equivalence）**
  1. 在真实形状（含非对齐尾块）核验逐元素容差、**有符号均值误差**（防单向偏置随 $T$ 步线性累积）与代数不变量（如 Softmax 反向行和为零），并在同一入口完成短程 `A/AA/B` 梯度与优化器状态核对。
  2. 以**独立配对训练 seed**（或真机分层试次）为随机化单位采集终局表现，分列子任务明细防均分掩盖单科退步；训练核替换固定共同推理后端，推理核替换固定同一 checkpoint。
  3. 至少在基线与候选方法上做 $2\times 2$ 交叉检验排查交互翻转；若单步无偏但端到端退化，向参考实现注入同量级数值扰动以区分“实现缺陷”与“算法自身混沌脆弱”。
  4. 跨机型分流前，须验证同配置跨机均值差落在同机重跑 seed 标准差内（同一论文比较表内仍统一单一实现）。
- **分支 B：多保真度评估代理校准（Multi-Fidelity Evaluation Surrogate）**
  1. 合格预算 $N$ 须同时满足：偏置近似加性且效应缩放比 $\Delta S/\Delta G$ 稳定、$\mathrm{MDE}_{95} < \Delta_{\text{target}}$ 且历史真实效应检出率达标、竞争区 Kendall $\tau$ / Spearman $\rho$ 保真、同口径配对。
  2. 按质量档（`--tier`）分层估计标准差避免低噪基线稀释筛选档阈值，并用少量**真实独立新 seed** 复核离线切块方差；从全量池切互不重叠块时不加有限总体修正（仅重叠无放回抽样加 `--pool-size`）。
  3. 优先启用**共同随机数（Common Random Numbers, CRN，`--paired-replicates`）**对齐初始噪声或抽样题序压低差值方差，定期轮换独立 holdout 种子防过拟合。
- **分支 C：训练步数与规模代理（Horizon & Scale Surrogate）**
  1. 采集跨配置早、中、晚直至金标准步数 $s_{\text{gold}}$ 的完整轨迹，显式标注优化器／学习率日程／架构 `family`。
  2. 审计**学习曲线秩翻转（Learning-Curve Rank Reversal）**，定位后续不再发生 $\ge \Delta_{\text{target}}$ 胜负翻转的最早稳定步数 $s^*$（仅限已测 `family` 内插）。

- [ ] 所选分支的配对锚点数据已按规范采集，独立重复单位与推断目标严格匹配。
- [ ] 分支 A 已包含 $2\times 2$ 交互核验，分支 B 已完成质量档异方差分层与真 seed 抽检，分支 C 已标注机制族 `family`。

## Phase 3: `scipy.stats` 定量裁决与多级漏斗固化

运行本 Skill 内置的 `scripts/calibrate.py`（带 PEP 723 `scipy>=1.11` 元数据，由 `scipy.stats` 计算精确 $t$ 分位数与含结秩相关，自动拒绝 `NaN`/`Inf` 或缺列）：

```bash
CAL_PY="scripts/calibrate.py"  # PEP 723 脚本：推荐 uv run 自动挂载 scipy（当前环境已装 scipy 时也可直跑 python3）

# 分支 A：双侧 TOST 等效检验 vs 单侧非劣效检验
uv run "$CAL_PY" impl impl_runs.csv --ref eager --fast triton --tol 0.25 --claim equivalence --direction higher
uv run "$CAL_PY" impl impl_runs.csv --ref eager --fast fp8 --tol 0.50 --claim non-inferiority --direction higher

# 分支 B：评估代理质量档分层、效应缩放 dS/dG、MDE95 与 CRN 配对方差缩减
uv run "$CAL_PY" proxy fid_anchors.csv --direction lower --tier w4a4 --target-delta 0.5 --paired-replicates

# 分支 C：训练曲线交叉审计与最早稳定步数定位
uv run "$CAL_PY" horizon train_curves.csv --direction lower --target-delta 0.2
```

当输出 `UNDERPOWERED_NEED_SEEDS`、`NON_INFERIOR_ONLY`（要求等效时）、`INTERACTION_OR_FLIP` 或 `delta_resolve_explore > target_delta` 时，补齐样本或退回高保真预算，不放宽阈值强行放行。

通过校准后，在 [`exp-workflow`](../exp-workflow/SKILL.md) 实验记录中写入紧凑校准契约（模板见 [scenarios-and-methods.md](references/scenarios-and-methods.md)），按四级多保真度漏斗执行日常迭代：
- **分级权限与无差别灰区（Sub-MDE Indifference Zone）**：
  - **淘汰级**仅执行非对称劣质淘汰（Asymmetric Futility Pruning），不下正向有效结论；
  - **筛选级**越过 $\Delta_{\text{resolve}}$ 仅晋级下一预算层；
  - 差值落入灰区（$< \Delta_{\text{resolve}}$）一律判为待定，不从噪声中挑赢家。
- **四道金标准升格门禁**（触发任一条件立即升回金标准 $G$ 复核并重校）：
  1. 阶段里程碑晋级、淘汰整条研究路线前，或最高代理决策层（**定胜负级**）仍落入灰区无法裁决时（低层淘汰级／筛选级待定候选按校准阶梯升入下一级代理预算判定）。
  2. 引入未标定的新机制族、新硬件家族，或改变采样／训练语义时。
  3. 单轮收益收窄进入平台期，或每 $M$ 轮例行 $G$ 抽检落出预测区间时。
  4. 正式对外汇报与论文成表时（复用既有报告脚本并列展示“筛选 $S$ vs 正式 $G$”一致性，并在评测入口固化异口径报错断言）。

重大校准结论变更经 [`save-mem`](../../base/save-mem/SKILL.md) 更新项目记录；系统搭建评测基座时可由 [`verification-setup`](../../base/verification-setup/SKILL.md) 挂接本流程。

- [ ] `calibrate.py` 定量裁决通过，无功效不足、交互翻转或分辨率超界告警。
- [ ] 多级漏斗阈值（$\Delta S/\Delta G$、$\mathrm{MDE}_{95}$、$\Delta_{\text{resolve}}$）、适用质量档与金标准升格条件已记入当前实验记录。
- [ ] 协议一致性校验与“$S$ vs $G$ 持续回查”已接入项目评测或报告入口。

## Rejected framings

- **把双样本检验 $p > 0.05$ 当作“实现等价”的证明**：高噪声或少 seed 下的不显著只是统计功效不足（`UNDERPOWERED_NEED_SEEDS`）；证明等价或非劣效必须让置信区间落入预设裕量 $[-\Delta, +\Delta]$。
- **混入未收敛差模型凑出 $\rho = 0.99$（Range Inflation Artifact）**：跨量级极差会掩盖竞争区间内的局部失真与秩翻转；校准锚点必须限制在目标竞争质量档（`--tier`）内。
- **拿非对称淘汰级预算宣布正向突破，或在 Sub-MDE 灰区内排名挑赢家**：粗筛预算假阳性与漏检并存，仅用于剪除明显劣质配置；灰区内微小差值由随机波动主导，必须按漏斗阶梯升格复核。
- **把同一模型的数百条评测题充当独立训练重复**：同一权重下的测试题只能估计评测集抽样方差，无法反映训练随机轨迹分叉；训练实现等价必须以独立配对训练 seed 为统计单位。
