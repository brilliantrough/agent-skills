---
name: kb-8bit-quantization
description: "8-bit 与微缩放低比特量化知识库：涵盖 INT8/FP8/HiFloat8/W8A8KV8/MXFP8/NVFP4 数值契约、工业级量化框架选型及配对掉点（ΔAcc/SQNR）逐层诊断。Use when choosing quantization recipes or debugging quantization accuracy loss."
---

# Low-Bit Quantization Knowledge Base (`kb-8bit-quantization`)

低比特量化的核心是两条正交契约：**先按“采用优先于手搓（Adopt Before Build）”区分工业级真低精度部署与新码本算法研究，再把数值契约（`Numerical Contract = 码本 × 保留/归约轴 × 定标粒度 × 实际计算算子`）锁死到源码张量维度**，通过同题配对的精度退化（$\Delta\text{Acc}$）与信号量化噪声比（SQNR）分离截断误差和粒度舍入误差。

整包独立可迁移（安装说明见 [INSTALL.md](INSTALL.md)），跨平台性能剖析交 `pytorch-perf-tuning`，硬件 SDK 与容器环境交 `accel-*` 与 [`kb-accel-sdk`](../kb-accel-sdk/SKILL.md)。

## Glossary

- **Numerical Contract（数值契约）**：明确声明 `W / A / K / V / Q / P` 各张量的目标码本、保留维度、统计归约轴、零点/中心定义及底层执行算子。
- **Simulated Quantization（`FakeQuant QDQ`，伪量化模拟）**：在浮点域执行量化舍入与反量化还原后仍调用 `BF16`/`FP16` 矩阵乘；仅隔离舍入误差，不提供原生低比特加速或显存压缩证明。
- **Accuracy Degradation（$\Delta\text{Acc}$，精度退化）**：固定题目、提示词、批处理与计算后端下的配对差值 $\text{Acc}_{\text{BF16}} - \text{Acc}_{\text{candidate}}$（单位为绝对百分点 `pp`，同时报告任务均值、最差单项与逐题翻转）。
- **SQNR / Clipping vs. Granular Rounding Error（截断误差与粒度舍入误差）**：尺度 $\Delta$ 过小时尾部饱和产生 **Clipping Error**，被离群峰值撑大时主体落入粗间距或非规格化区产生 **Granular Rounding Error**。

## 1. 生产框架选型路由表（Adopt / Wrap Before Build）

标准 `INT8`、`FP8`（`E4M3FN`/`E5M2`）、`MXFP8` 与 `NVFP4` 部署直接采用成熟框架导出硬件原生权重，**仅在研究上游未支持的非标码本（如可变尾数 `HiFloat8`）或新定标目标时，才编写向量化 PyTorch `FakeQuant QDQ`**。

| 目标生态与硬件 | 裁决与首选成熟框架 | 覆盖配方与产物契约 |
| --- | --- | --- |
| **vLLM / SGLang 通用生产部署** | **Adopt `llm-compressor`（`compressed-tensors`）** | 原生支持 `W8A8 INT8/FP8`、`FP8 Block`、`NVFP4`、SmoothQuant、GPTQ、AWQ，直接产出 vLLM/SGLang 标准检查点。 |
| **PyTorch 原生训练与 `torch.compile`** | **Adopt `torchao`** | 原生支持动态/延迟定标 `float8`、`int8` 动态激活+权重、`MXFP8`/`MXFP4` 及 PyTorch 2 编译融合。 |
| **NVIDIA Hopper / Blackwell（TRT-LLM）** | **Adopt `NVIDIA ModelOpt` + `TransformerEngine`** | 官方 `FP8`、`MXFP8`、`NVFP4`（16 值 `E4M3` 微块尺度 + 全局 `FP32` 尺度）PTQ/QAT 与融合内核。 |
| **AMD ROCm（MI300X）** | **Adopt `AMD Quark`** | 面向 ROCm/vLLM/ONNX 的 `FP8`、`OCP MX` 与 `INT8` 校准、旋转平滑及导出流水线。 |
| **华为昇腾 Ascend CANN / MindIE** | **Adopt `msmodelslim`** | 官方昇腾 `W8A8`（对接 `npu_quant_matmul`）、`W8A16`、离群值抑制与 `KV8` 导出工具链。 |
| **仅权重量化或单机显存受限加载** | **Adopt `GPTQModel` / `bitsandbytes`** | `W4A16`/`W8A16` 离线二阶补偿导出用 `GPTQModel`；零校准即插即用加载用 `bitsandbytes`。 |
| **非标码本（`HiFloat8`）或新定标算法研究** | **Build 向量化 PyTorch `FakeQuant QDQ`** | 按 `[N, K, G]` 批量广播张量搜索尺度，严格与原生算子吞吐解耦（实证见 [local-evidence.md](references/local-evidence.md)）。 |

## 2. 锁定数值契约（格式与归约轴）

对线性层 `Y[M, O] = X[M, I] @ W[O, I].T`（展平有效 token `M = B * T`），**保留维度与统计归约轴严格正交**：

- **`A per-token` 与 `W per-output-channel`**：两者均沿内积维 `I` 统计归约，分别保留外侧维度 `scale_A[M, 1]` 与 `scale_W[O, 1]`（`A per-channel` 保留 `I` 沿序列有效 token 归约，属不同配方）。
- **分组定标（`token-group G` / `row-group G`）**：重塑为 `[..., ceil(I/G), G]` 后仅归约末维 `G`；不整除尾部、序列 padding 与 MoE 空专家严禁混入均值/方差/分位数统计。
- **`KV8` 与注意力边界**：`W8A8KV8` 默认令 `Q/P` 保持 `BF16`；`KV token/head`（`scale[B, H, T, 1]`）在写入缓存时量化一次，后续 decode 历史读出不重算尺度，且须确认 prefill 未旁路消费未量化原 `KV`。
- 各码本范围（`INT8`、`E4M3FN`、`E5M2`、`HiFloat8`、`MXFP8`、`NVFP4`）与二维 `block 128×128` 差异查 [formats-and-axes.md](references/formats-and-axes.md)。

## 3. 预期锚点、渐进配方与误差诊断

1. **经验精度预期**：学术与工业联合 8-bit 方案在通用基准上常将平均 $\Delta\text{Acc}$ 控制在 `< 1.0 pp`（部分达 `0.1–0.5 pp`），但必须单独核查最差单任务与长上下文推理（配对数据见 [external-evidence.md](references/external-evidence.md) 与 [local-evidence.md](references/local-evidence.md)）。
2. **最短配方路线**：从目标引擎支持的 `W per-output-channel + A per-token + KV token/head` 配 `Amax` 基线起步；不足时再引入向量化离线尺度搜索、分组（`group128`）或 `SmoothQuant`/`QuaRot`（变换后按新权重摘要重算缓存，严禁在评测集调参）。详见 [recipes-and-search.md](references/recipes-and-search.md) 与 [scale-proxy-protocol.md](references/scale-proxy-protocol.md)。
3. **证据驱动诊断**：先排除样本错位、padding 污染、旧缓存误命中、Norm/router 漏补偿与后端漂移，再查真实定标组的尾部平方能量、截断/归零率及连续层组 `BF16` 恢复下的得失题。详见 [diagnostics.md](references/diagnostics.md)。

## 4. 知识库索引与验收判据（Done when）

| 查阅主题 | 对应文件 |
| --- | --- |
| 码本动态范围、归约轴与 `group/block/MX/NVFP4` 辨析 | [formats-and-axes.md](references/formats-and-axes.md) |
| `Amax`/`σ`/MSE 向量化尺度搜索、`SmoothQuant` 与 `QuaRot` 契约 | [recipes-and-search.md](references/recipes-and-search.md) |
| 局部尺度代理预研的抽样、网格与外推边界 | [scale-proxy-protocol.md](references/scale-proxy-protocol.md) |
| 精度退化因果定位、统计口径细节与直方图反例 | [diagnostics.md](references/diagnostics.md) |
| 课题组 `HiFloat8` 实测台账、提速边界与待复核 `INT8` 线索 | [local-evidence.md](references/local-evidence.md)、`assets/local-results.csv`、`assets/glm-hif8-sq-group128.yaml` |
| 学术／工业界 schema、GPTQ 8-bit 边际收益与固定原文归档 | [external-evidence.md](references/external-evidence.md)、[external-reference-2026-10-17.md](references/external-reference-2026-10-17.md)、[external-supplement-2026-10-19.md](references/external-supplement-2026-10-19.md) |
| 独立迁移说明、实验记录模板与来源哈希校验 | [INSTALL.md](INSTALL.md)、`assets/recipe-record.yaml`、`assets/provenance.json` |

- [ ] 源码中 `W / A / KV / Q / P` 的归约轴、padding 屏蔽及变换后缓存摘要绑定已逐项核对无误。
- [ ] 方法对比在同题目、同批处理与同算子后端下报告配对 $\Delta\text{Acc}$（`BF16 - 候选`，含单项与逐题得失），且校准集与最终评测集严格隔离。
- [ ] 报告明确区分 `FakeQuant QDQ` 数值模拟与目标引擎原生低比特内核（如 `npu_quant_matmul` / FP8 Tensor Core）的真实吞吐与算子维度限制。

## Rejected framings

- **放着成熟部署工具不用而从零手搓标准 `FP8`/`INT8` 导出脚本**：vLLM、TRT-LLM 与 MindIE 对权重打包和尺度内存布局有严格约定，标准格式应直接走 `llm-compressor`、`torchao`、`ModelOpt` 或 `msmodelslim`。
- **把浮点格式的 $\sigma$ 缩放系数直接照搬到对称 `INT8`（`±127`）**：`scale = α·σ/127` 会把可表示上界硬截断在 `±α·σ`，必须用真实激活核查截断能量并与 `Amax` 基线对照。
- **用局部权重重建 MSE（`L_W`）下降或实现自洽代替整模任务验收**：局部 `L_W` 更低不保证整模 $\Delta\text{Acc}$ 更优，与参考代码共用同一截断公式也只证明公式对齐而非精度达标。
