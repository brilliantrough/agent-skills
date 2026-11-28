# 场景实战参考、统计公式与《信任契约》模板

本参考配合 `SKILL.md` 使用：汇总实现替换、多级评估代理与训练步数代理的可迁移实操方法、脱敏案例数据、高频自欺反例与 `scripts/calibrate.py` 判读细则。

---

## 1. 场景 A 实战：实现替换、框架迁移与跨设备解耦

### 三因鉴别与四层证据链

当加速实现 $I_{\text{fast}}$ 与参考实现 $I_{\text{ref}}$ 下游结果不同时，按顺序排除前因，不把局部容差当成整模安全线，也不把配对行为验证卡成写核前置关卡：

```text
[1] 局部契约：同输入 + 同上游梯度 G，验 Y/dQ/dK/dV 逐元素 |B-A| <= atol + rtol*|A|（含非对齐 shape）
 ├── 误差超界、方向性不变量异常（如 softmax 反向 sum(dlogits) 非零），或 signed mean(fast-ref) 有偏
 │     => 【根因 1：实现 Bug / 语义漂移】修归约轴、mask、dtype 提升、cache 或 RNG 顺序
 └── 局部通过，先做同入口短程 A/AA/B（A/AA 识别基线波动，B 验更新语义；首分叉固定该处输入重放）
       │
       ▼
[2] 配对行为 Preflight：多个配对 seed 同起点训练，共同推理后端评估（训练/推理修改分开验）
 ├── 90% CI 落入约定界，且 2x2 交互无翻盘 => 【根因 2：良性轨迹分叉】实现可用（同表禁混用）
 └── 均值发生系统偏移，或 2x2 交互显著 / 胜负翻转
       │
       ▼
[3] 扰动压力测试：直接给 ref 注入同量级数值噪声（如 1e-5 扰动）或改浮点归约顺序
 ├── ref 自身也崩溃或翻盘 => 【根因 3：方法本身脆弱】立刻停下优化，先加固方法
 └── ref 在同量级扰动下稳健   => 回到 [1] 排查跨步累积状态（KV cache、EMA、梯度累积/规约）
```

### 不劣 vs 等效：别把两件事混成一个开关

- **单侧不劣（`--claim non-inferiority`）**：回答“快实现没有把质量做坏超过 $\delta$”。只要改进方向单侧 $1-\alpha$ 下界满足 $L \ge -\delta$ 即成立。适用场景：确认加速核／低精度方案能否上线替换，允许它轻微持平或略优。
- **双侧等效（`--claim equivalence`，默认 TOST）**：回答“快实现几乎和参考一样，可以无差别互换或解释机制”。要求 $[L, U] \subset [-\delta, +\delta]$。例如区间为 `[-0.4δ, +1.4δ]` 时，**支持不劣，但等效未证**（`calibrate.py impl` 会准确标出 `NON_INFERIOR_ONLY`）。
- **为什么仅看百分比不够（决策裕量原理）**：在 BF16 中 `1.0` 右侧一个 ULP 约 `0.0078125`；若临界样本上两个竞争 logit 为 `[1, 1.0078125]`，1 个 ULP 就足以让 `argmax` 翻转；只有当第一、二名分差 $> 2 \times \max|\Delta \text{logit}|$ 时，单次扰动才不会翻转胜者。

### 来自真实文献与工程的四个警示锚

1. **前 25B tokens 正常不代表 50B 安全**：*Broken Symmetry in BF16 Attention* 报告 450M 模型训练前 25B tokens 与参考一致，50B 结束时 loss 仍偏高 **0.2 nats** 且全程无 NaN，原因是特定反向通道存在方向性舍入偏差——单边偏置 $\epsilon$ 在无衰减方向上随 $T$ 步按 $T\epsilon$ 线性累积。
2. **首步 loss 一样不代表梯度更新一样**：DeepSpeed ZeRO-2 #7718 出现过升级前后首步 loss 同为 `1.4401`、梯度范数却从 `4.7373` 掉到 `1.6262` 的缓冲语义回归——短程 A/AA/B 必须同时查梯度范数、实际参数更新与 optimizer 状态。
3. **均分掩盖单科崩塌**：*FP8-LM* 报告 13B 模型九项零样本均分仅 `61.0 → 60.4`，但单项 OpenBookQA 掉了 `40.6 → 36.8`——行为 preflight 必须保留分任务与关键难例明细，禁用容易满分的指标。
4. **总体准确率相等与轨迹分开并存**：Summers & Dinneen（ICML 2021）在 CIFAR-10 上证明仅放开 cuDNN 非确定性，跨运行准确率 SD 仅 `0.22` 个百分点，但任意两模型平均 `10.5%` 样本预测不同——因此多 seed 下单样本／权重轨迹分叉属正常混沌，必须用**配对训练 seed 为独立单位**在终局任务成绩上判定。

### 跨设备方差分解怎么验

想让 Baseline 跑在机器 X（如 A800）、候选方法跑在机器 Y（如 H800），必须先做一次**同配置跨设备配对校准**：在 X 与 Y 上跑完全相同的配置、batch、seed 规则与样本（例如各 3–5 个 seed），将“跨设备差 $\bar{M}_Y - \bar{M}_X$”对比“同机多次重跑 SD”（实证中成熟硬件在同算子语义下跨设备差异可完全落在同机独立生成波动内，典型 `0.03` FID）。只有验证设备差不显著大于同机噪声且无交互偏移，才允许跨机分流跑实验。

### 输入示例与 `calibrate.py impl` 判读

准备长表 `impl_runs.csv`（至少含 `config,impl,seed,value` 四列）：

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

运行：
- 等效检验：`python3 scripts/calibrate.py impl impl_runs.csv --ref eager --fast triton --tol 0.25 --claim equivalence --direction higher`
- 不劣检验：`python3 scripts/calibrate.py impl impl_runs.csv --ref eager --fast fp8 --tol 0.50 --claim non-inferiority --direction higher`

判读重点：
- `EQUIVALENT_IN_TOL` / `NON_INFERIOR_IN_TOL`：在各自声明下放行（仍禁同表混用实现）。
- `NON_INFERIOR_ONLY`：满足不劣但上限超 `+tol`（等效未证）；按需换用 `--claim non-inferiority` 或补配对 seed。
- `UNDERPOWERED_NEED_SEEDS`：95% 区间包含 0 但界外超标，**功效不足**，禁止当成“无差异”放行。

---

## 2. 场景 B 实战：评估代理校准与多级预算漏斗（FID-50k vs 2k/5k/10k 及子集评测）

### 四条准入标准（缺一不可）

某个快速样本预算 $N$（如 5000 张）只有在校准中同时满足四条，才能用来指导日常实验：

1. **偏差加性且缩放稳定**：虽然 $\mathbb{E}[\mathrm{FID}_N] \approx \mathrm{FID}_\infty + a/N$ 使小样本绝对值系统偏高，但只要在目标质量档内各模型偏置近似加性、`diff_bias_max` 可控且效应缩放比 $\Delta S_N / \Delta G$ 稳定（例如在 5k 上 $\Delta\mathrm{FID}_{5000} \approx 1.05 \times \Delta\mathrm{FID}_{50\text{k}}$），就能把金标准门槛直接换算成代理门槛（如 `-0.50` 换算为 `-0.53`）。
2. **MDE 压得过目标效应且实测检出率达标**：单次差值 95% 最小可检测效应 $\mathrm{MDE}_{95} = 1.96 \cdot \sigma_{\text{diff}}$ 必须明显小于要分辨的真实效果；并用若干真实历史效应（如 `0.5–0.75` FID 的配置对）实测 95% 检出率。
3. **竞争区排序保真**：在竞争区间内（排除远端垃圾模型），Kendall $\tau$、Spearman $\rho$ 与 Top-$k$ 召回达标。
4. **严格同口径配对**：相同模型尺寸、全量类别覆盖（FID 少类可虚高 10 倍以上）、相同 batch 与采样 seed 流。仅改变 batch size 就会改变逐图随机数分配，曾导致同一模型 2k 评测偏出 `1.8` FID；跨预算绝对值（如 2k `21.x` vs 50k `4.4`）绝不直比。

### 多级预算漏斗与质量档分层实测范例（脱敏参考）

在图像生成量化探索（目标在 W4A4 筛选区把 50k FID 压低 $\ge 0.5$）中，拿数十个真实 50k 池按质量档分层切块，再用 5 个真实独立 seed 复核方差后，得到如下可复制的四级漏斗结构：

| 漏斗级别 | 预算 $N$ | 目标筛选档 SD | $\mathrm{MDE}_{95}$（折合 50k） | 真实 `0.5–0.75` 效应检出率 | 决策权限（严禁越权） |
| --- | --- | --- | --- | --- | --- |
| 淘汰级 | `2k`（2/类） | `~0.24` | `~0.60` | `2/5`（漏检大） | **只淘汰明显无效方案**，绝对不下“有效”结论 |
| 筛选级 | `5k`（5/类） | `~0.14` | `~0.35` | `4/5`（$\tau \approx 0.97$） | 日常迭代第一道门；过换算门槛才做消融或升格 |
| 定胜负级 | `10k`（10/类） | `~0.084` | `~0.21` | `5/5`（$\tau \approx 0.98$） | 筛出 2–3 个候选之间定胜负、防多重比较误报 |
| 报告级 | `50k`（50/类） | `~0.03` | `~0.08` | 金标准 | 论文数字与最终裁决；同时外推 $\mathrm{FID}_\infty$ |

**关键经验：为什么必须按 `--tier` 分层**？实测表明 FP16／W6A6 级的 SD 只有 W4A4 筛选档的一半（`0.064` vs `0.14`），而坏模型（FID > 10）噪声则是筛选档的 2–3 倍。若混在一起算一个全局 $\sigma$，要么被低噪模型拉低导致阈值过松，要么被差模型吓退。应固定 `--tier` 取目标筛选档的保守 SD。

### 零额外 GPU 成本标定与第 5 层工具固化

1. **零成本切块与真 seed 抽检**：把已有 50k 池缓存的特征向量打乱一次后切成互不重叠块（如 $5\times 10\text{k}$、$10\times 5\text{k}$、$25\times 2\text{k}$），Real 侧始终固定完整 50k $(\mu_r, \Sigma_r)$；此时**不要加 `--pool-size`**。仅当做有重叠无放回随机子抽样时才加 `--pool-size 50000`。标定完后，挑 1 个代表配置用**真实新 seed** 跑 5 次小预算对照，确认真实 seed SD 与切块 SD 处于同一量级。
2. **优先 CRN 配对与 holdout 护栏**：同预算比较固定相同的初始潜变量噪声／题序，用 `--paired-replicates` 压低差值方差；每隔若干轮切换一组 holdout 噪声／子集防过拟合，并按需伴随算 KID 与 $\text{FID}_\infty$。
3. **第 5 层工具固化（防止人类或 Agent 犯错）**：把校准结果写进项目现有报告工具（如 `report.py`）：
   - 遇到 batch、seed 规则、类别数不一致的比较直接**报错拒绝**，不输出伪 ΔFID；
   - 按目标筛选档保守 SD 自动计算当前差值的 z 值和判定；
   - 新增**“筛选 run vs 50k run”自动对照列**，随着实验积累持续审计早筛结论与终局结论是否一致。

### LLM / 多模态子集评测的同构映射

- 把样本量 $N$ 替换为抽样题数 $n$，按任务类型和长度分层固定抽样题序与 few-shot 顺序（启用 `--paired-replicates` 做同题配对）；不要只在单一简单子集或易满分指标上测相关性。

### 输入示例与 `calibrate.py proxy` 判读

准备 `fid_tiers.csv`（推荐列 `model,tier,N,replicate,gold,proxy`）：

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

先混跑检测异方差警告，再锁定目标筛选档：
`python3 scripts/calibrate.py proxy fid_tiers.csv --direction lower --tier w4a4 --target-delta 0.5 --paired-replicates`

重点看四项输出：
- `effect_scale(dS/dG)` 与 `translated_target`：看代理差值相对金标准的放大／缩小倍数及换算后门槛；
- `diff_bias_max`：各模型偏置极差，过大会吞掉分辨力；
- `mde95(proxy/gold)` 与 `detect95(mean/draw)`：看该 $N$ 在目标差距上的 95% 检出能力是否足够；
- `Trust Envelope`：`delta_resolve_explore` 与 `delta_resolve_prune` 直接定下绿／灰区边界。

---

## 3. 场景 C 实战：短训步数与小规模代理

### 为什么短训容易翻车：曲线交叉

高学习率、弱正则或无 warmup 配置常在前 10% 步数下降更快，中期被 cosine decay 或强正则化反超；不同优化器／架构族早期收敛斜率不同，不可把旧族早停步数直接用来淘汰新机制族。

### 输入示例与 `calibrate.py horizon` 判读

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

运行：`python3 scripts/calibrate.py horizon train_curves.csv --direction lower --target-delta 0.2`

- `earliest_stable_stage` 返回从该阶段起到 `gold_stage` 再未发生目标翻盘、且 Top-$k$ 全命中的最早阶段（上例在 `1000` 触发跨族交叉，稳定在 `10000`）。见 `[CROSS-FAMILY]` 标记时禁跨族外推。

---

## 4. 统计公式速查与八个高频自欺反例

### 公式速查

- **单侧不劣 vs 双侧 TOST 等效**：设提高方向符号 $s \in \{+1, -1\}$，改进量 $s\delta = s(\bar{M}_{\text{fast}} - \bar{M}_{\text{ref}})$。不劣检验看单侧下界 $L = s\delta - t_{1-\alpha,\nu}\cdot\mathrm{SE} \ge -\Delta_{\text{tol}}$；TOST 等效要求双侧 $(1-2\alpha)$ 区间 $\delta \pm t_{1-\alpha,\nu}\cdot\mathrm{SE}$ 完整落入 $[-\Delta_{\text{tol}}, +\Delta_{\text{tol}}]$。
- **MDE 与 CRN 方差缩减**：两次独立或配对差值在 95% 置信下的最小可检测效应 $\mathrm{MDE}_{95} \approx 1.96 \cdot \sigma_{\text{diff}}$（无配对时 $\sigma_{\text{diff}} = \sqrt{2}\,\sigma_N$；CRN 配对时 $\sigma_{\text{diff}} = \sqrt{\mathrm{pooled\_Var}_r(S_r(A)-S_r(B))}$）。
- **有限总体修正（FPC）**：仅用于**有重叠无放回**子抽样：$\sigma_{\text{fresh}} = \sigma_{\text{sub}} / \sqrt{1 - N/M}$；互不重叠切块不乘 FPC。
- **三区分辨阈值**：$\Delta_{\text{resolve}}(N) = k \cdot \sigma_{\text{diff}}(N) + b_{\text{diff,max}}(N)$（探索 $k=2.0$，剪枝 $k=2.5\text{–}3.0$）。

### 八个高频自欺反例

| 常见错误做法 | 为什么站不住脚 | 正确替代 |
| --- | --- | --- |
| 跑 2 个 seed 做 t 检验，$p=0.35 > 0.05$ 就宣称实现等价 | 只能说明样本少或方差大导致测不清，不是等价证据 | 用 TOST 或单侧不劣界；落不出就标 `UNDERPOWERED` 补 seed |
| 混淆不劣与等效，用 `[-0.4δ, +1.4δ]` 宣布“完全等价” | 下界支持不劣，但上界超 `+δ`，不能证明没有正向偏移 | 明确选择 `--claim non-inferiority` 或补样本再验等效 |
| 把同一模型的 256 个评测样本或 8×256 当作独立训练重复 | 评测样本共享同一次训练轨迹与权重，不是独立 seed 重复 | 训练行为对照以配对 seed 为独立单位，真机闭环以分层试次为单位 |
| 在易满分指标或单一均分上验替代，忽略局部单科崩塌 | 均分稳定时个别任务或难点仍可能显著退步 | 选区分度够的主指标、禁易满分项，保留分任务与难例明细 |
| 混算 FP16 低噪点、筛选档与差模型得出单个代理 SD | 低噪模型会严重拉低 SD，差模型又会虚高；尺度全错 | 用 `tier` 分层并以目标筛选档的保守 SD 定 $\Delta_{\text{resolve}}$ 与 MDE |
| 锚点混入未收敛模型（FID=80）算出 $\rho = 0.99$ | 全靠极差拉高秩相关，贴身竞争区可能毫无分辨力 | 锚点只落竞争区间，检查 `detect95`、`flip_rate(band)` 与 `diff_bias_max` |
| 跨 $N$ 直接比绝对值、改 batch 混比或把淘汰级当有效证明 | 小 $N$ 有 $+a/N$ 偏置，改 batch 改随机流，淘汰级假阳性极高 | 严格同协议配对、用 $\Delta S/\Delta G$ 换算门槛，淘汰级只杀不立 |
| 互不重叠切块后多乘 FPC，或未做真实 seed 抽检 | 前者虚高方差，后者无法验证子抽样是否准确模拟真实生成 | 互不重叠切块不加 `--pool-size`，并用少数真独立 seed 复核方差 |

---

## 5. 可复制的《信任契约》记录模板

校准完成后，把下面模板精简填入项目现有实验计划或实验记录（不另建台账）：

```markdown
### 科研替身信任契约（<任务名 / 日期>）
- **金标准 $G$ vs 替身 $S$**：<如 FID-50k vs 2k/5k/10k，或 eager vs triton>；方向：<lower/higher>；结论要求：<不劣/等效/排序/粗筛>；$\Delta_{\text{target}}$：<数值>
- **标定与分层证据**：锚点 <K 个，质量档 --tier xxx>；实测缩放比 $\Delta S/\Delta G$ = <值>（换算门槛 <值>），`sigma_diff` = <值>，`diff_bias_max` = <值>，`mde95` = <值>，目标效应检出率 = <值>；真独立 seed 抽检 <通过/未做>
- **多级漏斗与三区阈值**：淘汰级 <N1: 只杀不立>；筛选级 <N2: explore=Δ1 / prune=Δ2>；定胜负级 <N3>；灰区内禁止硬挑赢家
- **适用边界与降方差**：仅限 <模型族/质量档/设备/同实现执行>；锁定 <同 batch / CRN seed 流 / 全类别>；每 <M> 轮 holdout 抽检
- **第 5 层固化与升格门禁**：已在 `<报告/评测脚本>` 固化同口径拒绝与“代理 vs $G$ 自动对照列”；里程碑晋级、淘汰级待定胜负、引入新机制或进入区段收缩期时，全部升回 $G$ 复核并重校
```
