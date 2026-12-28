# 场景校准细则、统计公式与契约模板

本参考配合 `SKILL.md` 使用，提供实现替换（`impl`）、多保真度评估代理（`proxy`）与训练早停步数代理（`horizon`）的诊断树、公开文献警示案例、统计公式与校准契约模板。

---

## 1. 分支 A：实现替换、框架迁移与跨设备解耦

### 三因鉴别诊断树

当加速实现 $I_{\text{fast}}$ 与参考实现 $I_{\text{ref}}$ 的端到端指标出现偏差时，按顺序隔离三类根因：

```text
[1] 单步局部契约：同输入 + 同上游梯度 G，核对输出与各路输入梯度 |B - A| <= atol + rtol * |A|（含非对齐尾块）
 ├── 超出容差、代数不变量破缺（如 Softmax 反向逐行 sum(dlogits) != 0）或有符号均值 mean(fast - ref) 显著偏零
 │     => 【根因 1：算子实现缺陷 / 语义漂移】修复归约轴、mask、FP32 累加提升、缓存别名或 RNG 推进顺序
 └── 单步通过，进同一训练入口跑短程 A/AA/B（A/AA 标定原生非确定性波动，B 核对梯度范数与实际参数更新）
       │
       ▼
[2] 配对种子行为检验：多组独立配对 seed 同起点训练，固定共同推理后端评估（训练修改与推理修改分开检验）
 ├── (1-2α) TOST 区间落入 [-Δ, +Δ]（或单侧非劣效下界 >= -Δ），且 2x2 交互无胜负翻转
 │     => 【根因 2：混沌动力学下的良性轨迹分叉】替换放行（同一比较表内仍统一单一实现）
 └── 均值发生系统性偏移，或 2x2 方法×实现交互项显著 / 胜负翻转
       │
       ▼
[3] 参考路径扰动压测：向 I_ref 注入同量级微小数值噪声（如 1e-5）或改变合法浮点归约分块顺序
 ├── I_ref 自身同样崩溃或胜负翻转 => 【根因 3：算法自身数值脆弱】停止底层优化，先从数值稳定性加固算法
 └── I_ref 在同量级扰动下保持稳健 => 回到 [1] 排查跨步状态累积泄漏（KV Cache、EMA、梯度累积/跨卡规约）
```

### 单侧非劣效（Non-Inferiority）vs 双侧等效（TOST Equivalence）

- **Non-Inferiority Test（`--claim non-inferiority`）**：检验“替换路径没有让目标指标劣化超过裕量 $\Delta$”。设改进方向符号 $s \in \{+1, -1\}$，单侧 $1-\alpha$ 置信下界满足 $L = s\bar{\delta} - t_{1-\alpha,\nu}\cdot\mathrm{SE} \ge -\Delta$ 即成立，适用于上线加速核或低精度推理／训练方案。
- **Two One-Sided Tests Equivalence（`--claim equivalence`，默认）**：检验“两套实现双向偏差均不超过 $\Delta$，可在声明精度内互换”。要求双侧 $(1-2\alpha)$ 置信区间 $[\bar{\delta} - t_{1-\alpha,\nu}\cdot\mathrm{SE},\; \bar{\delta} + t_{1-\alpha,\nu}\cdot\mathrm{SE}] \subset [-\Delta, +\Delta]$。若置信区间落在 `[-0.4Δ, +1.4Δ]`，`calibrate.py impl` 会精确报告 `NON_INFERIOR_ONLY`（满足非劣效，但正向无偏移未获证实）。
- **离散决策翻转边界**：BF16 在 `1.0` 附近的单位末位精度（ULP）约为 `0.0078125`；当分类或贪心解码的 Top-1 与 Top-2 logit 分差不足 $2 \times \max|\Delta \text{logit}|$ 时，单个 ULP 舍入即可翻转 `argmax`，因此必须结合任务级配对指标裁决。

### 四个公开文献与工程反例

1. **有偏舍入的跨步线性累积**：*Broken Symmetry in BF16 Attention* 记录 450M 模型在前 25B tokens 训练曲线与参考重合，至 50B tokens 时 loss 系统性偏高 **0.2 nats** 且全程无 `NaN`，根因是反向特定通道存在单边舍入偏置 $\epsilon$，沿无阻尼方向随步数 $T$ 按 $T\epsilon$ 累积。
2. **首步 Loss 相等掩盖梯度规约回归**：DeepSpeed ZeRO-2 #7718 中，版本升级前后首步前向 loss 同为 `1.4401`，但缓冲区复用缺陷导致全局梯度范数从 `4.7373` 跌至 `1.6262`；短程 `A/AA/B` 必须同时校验梯度范数、参数更新量与优化器动量状态。
3. **聚合均分掩盖子任务退化**：*FP8-LM* 报告 13B 模型九项零样本均分仅从 `61.0` 变为 `60.4`，但单项 OpenBookQA 从 `40.6` 跌至 `36.8`；配对校准须保留分任务明细并剔除已饱和的易满分指标。
4. **单样本预测分叉与总体分布等价并存**：Summers & Dinneen（ICML 2021）在 CIFAR-10 上证实，仅放开 cuDNN 原子归约非确定性，跨运行测试准确率标准差仅 `0.22` 个百分点，但任意两次训练出的模型平均在 `10.5%` 测试样本上预测不同；训练替换检验必须以**独立配对训练 seed** 为统计单位，而非强求单样本预测逐题一致。

### 跨设备方差分解与 `calibrate.py impl` 输入示例

跨机型分流实验（如机型 X 跑基线、机型 Y 跑新方法）前，须在同一配置、相同 batch 与种子规则下各跑 $3\text{–}5$ 个配对 seed，确认跨设备均值差 $|\bar{M}_Y - \bar{M}_X|$ 落在同机跨 seed 波动包络内且无方法交互。

`impl_runs.csv`（必填列：`config,impl,seed,value`）：

```csv
config,impl,seed,value
baseline,eager,1,72.10
baseline,eager,2,72.40
baseline,eager,3,72.25
baseline,triton,1,72.12
baseline,triton,2,72.38
baseline,triton,3,72.26
method,eager,1,75.50
method,eager,2,75.80
method,eager,3,75.65
method,triton,1,75.51
method,triton,2,75.79
method,triton,3,75.66
```

关键裁决码：`EQUIVALENT_IN_TOL`（TOST 等效通过）、`NON_INFERIOR_IN_TOL`（单侧非劣效通过）、`NON_INFERIOR_ONLY`（仅下界达标而上界超限）、`UNDERPOWERED_NEED_SEEDS`（功效不足需补 seed）、`INTERACTION_OR_FLIP`（$2\times 2$ 胜负翻转或交互超界）、`SYSTEMATIC_SHIFT`（置信区间排除 0 且越界）。

---

## 2. 分支 B：多保真度评估代理与分级漏斗（FID 子集与 LLM 抽样评测）

### 合格代理预算 $N$ 的四项准入判据

1. **加性偏置与稳定效应缩放**：有限样本统计量常带系统偏置（如 $\mathbb{E}[\mathrm{FID}_N] \approx \mathrm{FID}_\infty + a/N$），要求目标质量档内各模型的偏置极差 `diff_bias_max` 受控，且效应缩放比 $\Delta S_N / \Delta G$ 稳定（据此将金标准目标差距换算为代理阈值 `translated_target`）。
2. **最小可检测效应受控**：单次比较 95% 最小可检测效应 $\mathrm{MDE}_{95} = t_{0.975,\nu} \cdot \sigma_{\text{diff}}$（大自由度下渐近为 $1.96\,\sigma_{\text{diff}}$）小于目标差距，且在已知真实改进锚点对上的实测 95% 检出率（`detect95`）满足筛选要求。
3. **竞争区间排序一致**：在竞争质量档内（剔除极端差模型），Kendall $\tau_b$、Spearman $\rho$ 与 Top-$k$ 召回率达标，竞争带宽内翻转率受控。
4. **同协议配对锁定**：统一模型尺寸、完整类别覆盖（类别截断可令 FID 虚高数倍）、固定 `batch_size`（改变 batch 会重排样本随机数分配）与共同随机种子流；不同采样预算 $N$ 的绝对值不跨档混比。

### 四级多保真度预算漏斗（以图像生成量化筛选档为例）

| 漏斗层级 | 采样预算 $N$ | `--tier w4a4` 标准差 | 折合金标准 $\mathrm{MDE}_{95}$ | `0.5–0.75` 效应检出率 | 允许的科学裁决权限 |
| --- | --- | --- | --- | --- | --- |
| **淘汰级（Asymmetric Futility Pruning）** | `2k`（2/类） | `~0.24` | `~0.60` | `2/5` | 仅非对称剪除明显劣化配置，不下正向“有效”结论 |
| **筛选级（Screening）** | `5k`（5/类） | `~0.14` | `~0.35` | `4/5`（$\tau \approx 0.97$） | 日常迭代首道门禁；越过换算阈值晋级消融或下一预算层 |
| **定胜负级（Tie-Breaking）** | `10k`（10/类） | `~0.084` | `~0.21` | `5/5`（$\tau \approx 0.98$） | 2–3 个头部候选间定胜负并抑制多重比较假阳性；若仍处灰区则升回金标准 |
| **报告级（Gold Reporting）** | `50k`（50/类） | `~0.03` | `~0.08` | 金标准 $G$ | 最终路线裁决与论文正式成表（按需同步汇报 KID / $\mathrm{FID}_\infty$） |

**异方差质量档分层（`--tier`）**：实测高精度基线档（如 FP16）的抽样标准差常仅为量化筛选档（W4A4）的一半，而崩溃模型的方差可达筛选档的 2–3 倍。混合池化计算单一 $\sigma_N$ 会扭曲分辨阈值；先混跑识别异方差告警，再用 `--tier` 锁定目标竞争档估计保守阈值。

**零 GPU 成本离线切块与 CRN 配对**：将已有金标准全量池缓存特征随机打乱一次，切成互不重叠子块（如 $10 \times 5\text{k}$，真实参考分布侧始终固定完整 50k 统计量），此时**不乘有限总体修正**（不传 `--pool-size`；仅重叠无放回子抽样 SRSWOR 传 `--pool-size 50000`），随后用 1 个代表配置跑 5 次真实独立新 seed 核对切块方差无低估。日常比较固定相同初始噪声或抽样题序启用 **`--paired-replicates`（Common Random Numbers）**，并每若干轮轮换独立 holdout 种子集防止对固定子集过拟合。LLM／多模态抽样评测同理：按任务与长度分层固定题序与 few-shot 序列做同题 CRN 配对。

`fid_tiers.csv`（列：`model,tier,N,replicate,gold,proxy`）：

```csv
model,tier,N,replicate,gold,proxy
fp16_a,fp16,5000,r1,1.95,2.78
fp16_a,fp16,5000,r2,1.95,2.82
fp16_b,fp16,5000,r1,2.45,3.30
fp16_b,fp16,5000,r2,2.45,3.26
w4_a,w4a4,5000,r1,4.00,4.70
w4_a,w4a4,5000,r2,4.00,5.00
w4_b,w4a4,5000,r1,4.60,5.48
w4_b,w4a4,5000,r2,4.60,5.20
```

---

## 3. 分支 C：训练步数与规模早停的秩翻转审计

大初始学习率、弱正则化或短 warmup 配置常在前 10% 训练步数快速下降，中后期被余弦退火或强正则化配置反超（**Learning-Curve Rank Reversal**）。不同优化器、调度器或架构族（`family`）的收敛曲率不同，旧族标定的早停步数 $s^*$ 不可跨族外推淘汰新机制。

`train_curves.csv`（列：`config,family,stage,value`）：

```csv
config,family,stage,value
high_lr,sgd,1000,1.20
high_lr,sgd,10000,1.80
high_lr,sgd,50000,1.90
cosine,adamw,1000,1.80
cosine,adamw,10000,1.10
cosine,adamw,50000,0.90
base,adamw,1000,1.90
base,adamw,10000,1.40
base,adamw,50000,1.30
```

注：同一 `(config, stage)` 保持唯一行（如 `1000, 10000, 50000` 各一行），`calibrate.py horizon` 输出 `earliest_stable_stage`（自该步起至 `gold_stage` 无 $\ge \Delta_{\text{target}}$ 翻转且 Top-$k$ 全召回的最早步数），并对跨族翻转标注 `[CROSS-FAMILY]`。

---

## 4. 核心统计公式与校准契约记录模板

- **单侧非劣效与双侧 TOST**：设方向符号 $s \in \{+1,-1\}$，样本均值差 $\bar{\delta} = \bar{M}_{\text{fast}} - \bar{M}_{\text{ref}}$。非劣效要求 $s\bar{\delta} - t_{1-\alpha,\nu}\mathrm{SE} \ge -\Delta$；TOST 等效要求 $[\bar{\delta} - t_{1-\alpha,\nu}\mathrm{SE},\; \bar{\delta} + t_{1-\alpha,\nu}\mathrm{SE}] \subset [-\Delta, +\Delta]$。
- **MDE 与 CRN 配对方差**：$\mathrm{MDE}_{95} = t_{0.975,\nu} \cdot \sigma_{\text{diff}}$（按自由度 $\nu$ 取精确 Student-$t$ 分位数）。独立抽样 $\sigma_{\text{diff}} = \sqrt{2}\,\sigma_N$；CRN 同题／同噪声配对 $\sigma_{\text{diff}} = \sqrt{\mathrm{pooled\_Var}_r(S_r(A) - S_r(B))}$。
- **重叠 SRSWOR 有限总体修正（FPC）**：$\sigma_{\text{fresh}} = \sigma_{\text{sub}} / \sqrt{1 - N/M}$（互不重叠切块取 $\mathrm{FPC}=1$）。
- **分辨阈值（Resolution Envelope）**：$\Delta_{\text{resolve}}(N) = k \cdot \sigma_{\text{diff}}(N) + b_{\text{diff,max}}(N)$（探索晋级默认 $k=2.0$，淘汰剪枝默认 $k=2.5$）。

校准完成后填入项目现有实验记录的紧凑契约模板：

```markdown
### 多保真度代理 / 实现等价校准契约（<任务名 / 日期>）
- **金标准 $G$ vs 候选 $S$**：<如 FID-50k vs 2k/5k/10k，或 eager vs triton>；方向：<lower/higher>；主张形态：<TOST 等效 / 单侧非劣效 / 排序 / 非对称淘汰>；$\Delta_{\text{target}}$：<数值>
- **分层标定参数**：竞争锚点 <K 个，--tier xxx>；效应缩放比 $\Delta S/\Delta G$ = <值>（换算门槛 <值>），`sigma_diff` = <值>，`diff_bias_max` = <值>，`mde95` = <值>，目标效应检出率 = <值>；真独立 seed 复核：<已通过 / 待补>
- **漏斗阈值与灰区规则**：淘汰级 <N1：仅非对称剪除劣质分支>；筛选级 <N2：explore=Δ1 / prune=Δ2>；定胜负级 <N3：灰区升回 G>；Sub-MDE 灰区内不裁定胜负
- **协议锁与适用边界**：限定 <模型族 / 质量档 / 设备族 / 同表单一实现>；锁定 <batch_size / CRN 种子流 / 全类别覆盖>；每 <M> 轮轮换 holdout 并抽检 G
- **入口断言与升格门禁**：已在 `<评测或报告脚本>` 接入异口径报错拒绝与“$S$ vs $G$ 对照列”；里程碑晋级、定胜负级灰区、引入新机制族或收益进入平台期时一律升回 $G$ 复核
```
