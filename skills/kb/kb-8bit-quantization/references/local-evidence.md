# 本地实测台账：配置与精度退化（$\Delta\text{Acc}$）配对记录

证据采集期：2026-10-17 至 2026-10-20。基座模型：`GLM-4.7-Flash`；硬件与运行时：`Ascend 910B2`、`CANN 9.0.0`、PyTorch 研究路径。`W / A / KV` 均采用伪量化模拟（`FakeQuant QDQ`），底层矩阵乘与缓存存储仍为 `BF16`，所得分数衡量数值舍入契约而非原生 8-bit 部署吞吐。

## 1. 共用评测协议

- 数据集：HellaSwag `validation`、ARC-Easy `test`、ARC-Challenge `test` 各抽样 512 题，`seed=42` 固定同题；zero-shot、无 chat template、`max_length=1024`。
- 核心指标：三任务 `acc_norm` 等权均值（单位 `%`）；精度退化 $\Delta\text{Acc} = \text{Acc}_{\text{BF16}} - \text{Acc}_{\text{candidate}}$（单位 `pp`）。
- 唯一 `BF16` 基线：正确题数 `417 / 419 / 292`，准确率 `81.4453% / 81.8359% / 57.0313%`，三任务均值 `73.4375%`（通过题目内容三元组哈希严格对齐，避免旧 `doc_id` 顺序漂移）。
- 样本性质：512 题为研发期重复使用的选参验证集（128 题为其子集，`n=4` 仅用于冒烟校验），未在独立留出集上做正式统计非劣效检验。
- 负载规模：每组 512 配置含 1536 道题、6141 次候选打分请求；去重后为 5680 条实际输入、279,579 个有效 token、763 次无 padding 前向（`batch <= 8`）。

## 2. 早期 `W/A per-tensor` 六组候选对照

条件：权重按每 `Linear`/专家矩阵做对称 `Amax` RTN；激活 `A` 为动态 `per-tensor`（专家/投影独立）；`KV` 为逐 `token/head` 写入与读出 `QDQ`（历史不重定标），`Q/P` 保持 `BF16`；`batch=1`，旧版 `torch` grouped 后端。

注：表中 `σ` 配方令 `A` 取均值中心、`Δ = √2·σ`，`KV` 取均值中心、`Δ = 0.625·σ`；`Amax` 配方为零中心。**切换 `σ` 同时改变了中心点定义，属于联合变更而非纯统计量单因素消融。**

| 方法 | `A/KV` 定标规则 | 三任务均值 (%) | $\Delta\text{Acc}$ (`BF16 - 候选`, pp) |
| --- | --- | ---: | ---: |
| RTN | `Amax` | 69.0755 | 4.3620 |
| RTN | `σ`（含均值中心） | 72.3958 | 1.0417 |
| 融合 SmoothQuant（`α=0.5`） | `Amax` | 70.1823 | 3.2552 |
| 融合 SmoothQuant（`α=0.5`） | `σ`（含均值中心） | 70.7031 | 2.7344 |
| 配对 QuaRot（`seed=42`） | `Amax` | 69.6615 | 3.7760 |
| 配对 QuaRot（`seed=42`） | `σ`（含均值中心） | 71.4844 | 1.9531 |

- RTN `σ` 相比 `Amax` 净增 `+3.3203 pp`（93 得 42 失，描述性 95% 区间 `[1.8229, 4.8177]`）；QuaRot `σ` 相比自身 `Amax` 净增 `+1.8229 pp`（67 得 39 失，区间 `[0.5859, 3.1250]`）。
- 在 `W/A per-tensor` 粗粒度下，融合 SQ `σ` 反而比 RTN `σ` 低 `1.6927 pp`（校准集 `64×256`，覆盖 188 个共享 Norm 组并补偿含 router 在内的全部下游消费者）；该负结果受限于 `per-tensor` 粒度，不可外推否定细粒度分组下的 SQ（对比第 5 节）。
- QuaRot 适配 GLM 特殊注意力与低秩结构：覆盖 95 个 Norm、3179 个消费者与 2991 个 down 投影，`V/o` 采用 `H20 ⊗ H256` 配对并在 RoPE 后对完整 256 维 `QK` 配对旋转。
- 溯源：`deployable-w8a8kv8.final.report.md`（commit `33a267d`），对应 `assets/local-results.csv` 中的 `legacy_tensor_methods` 比较组。

## 3. 注意力 `QKVP` 节点诊断与 `A per-channel` 对照

### 早期六组节点诊断（`W per-output-channel`、`batch=1`）

| 配方 | 三任务均值 (%) | 实验条件与结论边界 |
| --- | ---: | --- |
| Linear `Amax` | 70.7031 | 仅量化 Linear `W/A`，Attention 内部不插入 `QDQ` |
| Linear `σ` | 72.3958 | `A per-tensor` 均值中心 `σ` |
| Linear `minmax` 浮点中心 | 27.2135 | 早期浮点中心偏移实现的严重退化实例（不代表标准非对称 `INT8`） |
| Linear `σ` + `QKVP` `σ` | 72.1354 | 跨 token 整 head `Q/K/V` 及逐 query 行 `P`（非部署态 `token/head KV8`） |
| Linear `σ` + `QKVP` `Amax` | 69.0755 | 同上，`QKVP` 改用 `Amax` 定标 |

### `A per-channel` 下额外开启 `Q/P` 量化的影响（`W per-tensor`、`batch=8` 无 padding）

激活 `A` 按每序列 × 输入通道（MoE 按专家 × 序列 × 通道）独立定标，`KV` 固定逐 `token/head` `0.625·σ`：

| `Q/P` 精度 | 正确题数（HS / AE / AC） | 三任务均值 (%) | $\Delta\text{Acc}$ (pp) |
| --- | --- | ---: | ---: |
| `BF16` | 405 / 411 / 296 | 72.3958 | 1.0417 |
| `HiFloat8 QDQ`（仍 `BF16` 乘法） | 403 / 408 / 287 | 71.4844 | 1.9531 |

额外对 `Q/P` 做 `HiFloat8 QDQ` 净失 14 题（21 得 35 失，降低 `0.9115 pp`），支持在 `W8A8KV8` 主线中令 `Q/P` 保持 `BF16`。注意台账中三次出现的 `72.3958%` 分别对应不同粒度与节点组合，总均值巧合相等不代表逐题预测一致。溯源：`hif8-std-e2e.stage2.report.md`、`perchannel-qp.stage1.report.md`（commit `c1f1eb6`）。

## 4. 粒度与离线权重搜索目标对照（128 筛选 → 512 验证）

在每任务 128 题子集上（`W` 对称 `Amax`、`A` 均值 `√2·σ`、`KV` `0.625·σ`、`Q/P BF16`、`batch=8`）：

| `W` 粒度 | `A` 粒度 | 正确总题数 / 384 | 三任务均值 (%) |
| --- | --- | ---: | ---: |
| `per-tensor` | `per-channel` | 275 | 71.6146 |
| `per-tensor` | `per-token` | 274 | 71.3542 |
| `per-output-channel` | `per-channel` | 273 | 71.0938 |
| `per-output-channel` | `per-token` | 275 | 71.6146 |

固定 `W per-output-channel`、`A per-token` 后，比较权重离线选参目标（`L_W` 为权重重建 MSE，`L_Y` 为校准激活下的线性层输出 MSE）与激活在线规则（`A0` 为全局 `mean + √2·σ`；`A1` 为按量化后 `W` 逐投影拟合的校准规则）：

- **128 题筛选关键反例**：对称 `L_W` 搜索将真实权重切片重建 MSE 压低至 `Amax` 的 `5.6%–6.4%`，但配 `A0` 时整模均值反而从 `71.6146%` 跌至 `70.0521%`（`-1.5625 pp`），证实局部权重 MSE 改善不能替代整模任务验收。
- **512 题扩样结果**（旧 `torch` grouped 串行 + Triton QDQ）：
  - `Amax + A0`：`1110/1536`（`72.2656%`，$\Delta\text{Acc} = 1.1719\text{ pp}$）
  - `Amax + A1`：`1116/1536`（`72.6563%`，$\Delta\text{Acc} = 0.7813\text{ pp}$，较 `A0` 为 34 得 28 失，ARC-Challenge 单项净失 8 题）
  - `L_W 对称 + A1`：`1109/1536`（`72.2005%`，$\Delta\text{Acc} = 1.2370\text{ pp}$）
  - `L_Y 对称 + A1`：`1113/1536`（`72.4609%`，$\Delta\text{Acc} = 0.9766\text{ pp}$）

溯源：`hif8-precision-first.parent-stage0.report.md`、`hif8-precision-first.core.report.md`（数值 `39fc4f1`，向量化搜索实现 `682239b`）。

## 5. 原生 `npu_grouped_matmul` 后端 + 联合 `group128` + 融合 SmoothQuant

切换并固定原生 `npu_grouped_matmul` + 双卡双线程完整 batch 流水线（Triton QDQ、无 padding `batch <= 8`、`KV token/head 0.625·σ`、`Q/P BF16`）：

| 配方 | `W` 契约 | `A` 契约 | HS / AE / AC 正确数 | 均值 (%) | $\Delta\text{Acc}$ (pp) | 评测墙钟 (min) |
| --- | --- | --- | --- | ---: | ---: | ---: |
| 新后端基线 | `per-output Amax` | `per-token A1` | 411 / 421 / 289 | 72.9818 | 0.4557 | 15.25 |
| 联合 `group128` | `row-group128`（`L_W` 对称） | `token-group128`（重拟合 `A1`） | 408 / 414 / 298 | 72.9167 | 0.5208 | 16.34 |
| 联合 `group64` | `row-group64`（`L_W` 对称） | `token-group64`（重拟合 `A1`） | 410 / 410 / 294 | 72.5260 | 0.9115 | 17.45 |
| **融合 SQ + `group128`** | **融合后 `W` 重跑 `L_W` 对称** | **SQ 后新激活与新 `W` 重拟合 `A1`** | **414 / 413 / 299** | **73.3073** | **0.1302** | **16.88** |

- **后端切换效应**：同一 `Amax + A1` 配方从旧展开后端切至 `npu_grouped_matmul` 时均值由 `72.6563%` 变为 `72.9818%`（13 得 8 失），属于浮点算子实现差异，此后所有对比均锁定同一新后端。
- **变换后缓存重绑**：融合 SQ 覆盖 188 组 Norm、3226 个 Linear 与 46 个 router，逐一校验全部 6264 个变换后权重摘要，用融合后模型的校准激活（WikiText2 `raw train` 独立 `fit`/`transfer` 各 `64×256`、`seed=42`，稀有专家补采至 `fit >= 32` / `transfer >= 16`）重搜 `W`（130 次对数盆地细化候选）与 `A1`（6264 条投影共享规则：4877 条 `mean-σ`、1377 条 `zero-σ`、10 条 `zero-Amax`）。
- **分项退化不对称性**：融合 SQ + `group128` 相对 `BF16` 为 25 得 27 失（总体 $\Delta\text{Acc} = 0.1302\text{ pp}$，描述性 95% 区间 `[-1.0417, +0.7813]`），但分任务表现为 HellaSwag 退化 `0.5859 pp`、ARC-Easy 退化 `1.1719 pp`、ARC-Challenge 上升 `1.3672 pp`；均值接近零包含跨任务涨跌抵消，且区间跨零不等于统计非劣效已获证明。
- 溯源：`hif8-joint-group-sq.report.md`（commit `16d3719`，源码 `682239b`），完整参数见 `assets/glm-hif8-sq-group128.yaml`。

## 6. 局部尺度代理（Scale Proxy）有效与失效记录

| 代理实验观察 | 实测指标变化 | 可迁移方法论结论 |
| --- | --- | --- |
| `HiFloat8` 共享 `σ` 规则 | Linear 激活尾部 NMSE `0.02758 → 0.003546`；`W8A8` `0.05448 → 0.02933` | 廉价共享规则可显著优于同码本 `Amax`，但代理改善仍须经整模验证。 |
| `q99` 分位数规则 | 早期 `HiFloat8` A-only `0.009692 → 0.001519`，但劣于同组 `E4M3 Amax` | 严禁按“目标格式是否跑赢”反筛测试样本。 |
| `σ/KL` 共享 `10σ` vs 输出 MSE 选参 | Linear 尾部 NMSE `0.0131`（落后输出误差选参 `0.00345`） | 主体分布 KL 散度对高能量稀疏尾部不敏感，选参损失必须贴近真实输出误差。 |
| 34 目标 × 20,728 细网格 Oracle | `P`/logits 输出 MSE 中位降 `64% / 87.5%`，仍有 5 目标最差行退步 | 逐张量 Oracle 仅代表候选集误差下界，不可冒充在线可部署共享规则。 |
| 固定 `1/8` 直觉锚点 | 34 个目标中仅 2 个接近实测最优尺度 | 经验常数只能作搜索初值，不可替代对数网格扫描。 |

溯源：`activation-scale-proxy.md`、`attention-scale-proxy.md`、`hif8-kl-std-scale.stage1.report.md`、`hif8-scale-refine.probe.report.md`。

## 7. 评测吞吐与向量化搜索加速记录（与量化精度解耦）

| 工程改造项 | 实测墙钟变化 | 数值与协议边界 |
| --- | --- | --- |
| `per-channel` `batch 1 → 8`（1536 题） | 入口 `207.2 → 34.2 min`（`6.065×`），均值 `72.4609% → 72.3958%` | 含 35 得 36 失（71 题翻转），跨样本/padding 定标变化不可视为逐位等价。 |
| Triton `per-channel` / `per-token` 核 | 96 题 `1.29×` / 48 题 `1.196×` | 局部评分核加速比，不可与下游流水线倍数连乘。 |
| 原生 `npu_grouped_matmul` + 双卡流水线 | 512 配置入口 `40.37 → 15.25 min`（`2.65×`） | 原生串行与双线程流水线逐项输出一致；相对旧展开算子存在少量浮点漂移。 |
| `L_W` 130 候选离线搜索批量向量化 | 热态单投影 `2–13 s → 0.16–0.34 s`（首形状编译约 `4 s`） | 130 候选与选中尺度逐位一致，额外峰值显存仅 `+0.32–0.40 GiB`。 |

双卡 `Ascend 910B2` 上去重 `BF16` 参数占 `55.77 GiB`，打包专家切片与原 `Linear` 共享底层 `storage`，不保留第二份权重副本。

## 8. 2026-10-25 `INT8` 补充观察（待复核线索）

以下线索提取自服务器快照 `skills-upgrade-20261025T162521Z.tar.gz`（SHA256 `90e61c65...75e7f`），因缺少配对原始输入与计时契约，**单列作排障线索，不并入已核验 CSV 比较组**：

- **`GLM-4-32B` 对称 `INT8` 窄范围截断线索**：当 `α=1` 时记录到激活截断率 `6%–31%`、单层 NMSE `0.11–0.57`、整模 logits NMSE `1.21`；提示切换到整数 `INT8` 时必须先在真实激活上核查 `±α·σ` 截断比例，但也不存在“`α >= 4` 即普遍安全”的固定常数。
- **算子输出维硬件上限**：`npu_quant_matmul`（`aclnnQuantMatmulV5`）当时版本对右矩阵末维存在 `65535` 上限，词表投影 `N = 151552`（`lm_head`）直接触发越界；接原生 `INT8` GEMM 前须核对当前 CANN API 形状约束，超限层做分块或保持 `BF16` 并独立验证。
