# 外部文献与生产引擎证据锚点：精度退化、Schema 与离线成本

整理日期：2026-10-20。本摘要提炼自随包归档的两份外部调研原文（[external-reference-2026-10-17.md](external-reference-2026-10-17.md) 与 [external-supplement-2026-10-19.md](external-supplement-2026-10-19.md)，字节级 SHA256 锁定于 `assets/provenance.json`）及 NVIDIA 官方技术文档。各表数据仅在原论文或官方评测协议内部成立，不跨文献拼凑“行业平均退化”。

## 1. 联合 8-bit 精度退化（$\Delta\text{Acc}$）公开基线与长尾风险

记 `drop = baseline - quant`（单位为绝对百分点 `pp`）：

| 来源与评测范围 | `mean(drop)` | `mean(max(0, drop))` | 最大单项 `drop` | 配方与边界说明 |
| --- | ---: | ---: | ---: | --- |
| PrefixQuant v1 Table 18：`SmoothQuant`（5 模型 × 5 常识任务） | 0.304 | 0.376 | 2.45 | `INT8 W8A8KV8`（非裸 RTN） |
| 同表：`QuaRot` | 0.079 | 0.180 | 1.66 | 正交 Hadamard 旋转 + 动态细粒度 KV |
| 同表：`PrefixQuant`（无微调） | 0.382 | 0.601 | 3.41 | v2/代码实现保留高精度前缀 KV，非全缓存纯 8-bit |
| *Quantization Hurts Reasoning* v2：`FlatQuant`（8 模型 × 4 推理任务） | -0.247 | 0.381 | 2.00 | `FakeQuant`，`Q16`/无 `P8`；另有 2026 预印本报 AIME 单项退化 `5.6–6.6 pp` |
| TensorRT-LLM v0.13 `FP8 W/A/KV`（Llama-3.1-8B，MMLU） | 0.40 | 0.40 | 0.40 | H100 PCIe 80GB；再开 `FP8 attention` 后退化升至 `0.80 pp` |
| vLLM `FP8`：Qwen3-30B-A3B（3 项推理）/ 加代码任务 | 0.633 / 0.95 | 0.633 / — | 0.80 / 1.90 | 含代码任务后最差单项扩大至 `1.90 pp` |
| vLLM `FP8`：Qwen3.5-27B（4 项基准） | 0.000 | 0.150 | 0.40 | 含 GDN 等豁免状态层，并非全状态一律 `FP8` |

结论边界：英文常识多选题（WinoGrande/HellaSwag/ARC/PIQA）的低平均退化不能外推保证高难数学竞赛（AIME）、代码生成、多语种或超长上下文性能。

## 2. 学术低退化配方与工业 `FP8` 真实 Schema 差异

- **学术 `W8A8KV8` 共性配置**：普遍采用 `W` 对称 `per-output-channel` + `A` 动态 `per-token`（`SmoothQuant` / `QuaRot` / `FlatQuant`），且均保持 `Q` 为 16-bit、不对 `P` 做朴素全局 8-bit 量化；注意张量并行（TP）切分维度会直接改变 `o_proj`/`down_proj` 的实际定标分组大小。
- **工业 `FP8` 多样化内存布局（严禁混为一谈）**：
  - TensorRT-LLM v0.13 标准静态 `FP8`：每逻辑矩阵单个静态标量 `scale`，每层 `K/V` 共用标量 `scale`（类名 `FP8RowLinear` 指张量并行切分方向，而非按行定标）；
  - Qwen3-30B-A3B / Qwen3.5-27B 官方 `FP8` 检查点（revision `60d80c83` / `2e1b2135`）：权重采用二维 **`128×128` 分块**（每 16,384 个元素 1 个尺度），激活采用动态 `token-group128`，注意力缓存与混合状态层单独配置豁免（既非 `MXFP8`，也不代表 `KV` 自动继承 `group128`）。

## 3. 8-bit 下 GPTQ 相比 RTN 的实测边际收益

| 同协议配对实验 | `RTN → GPTQ` 净变化 (pp) | 适用解释 |
| --- | ---: | --- |
| `QuaRot W8`（Phi-3-mini / Llama-2 7B, 13B, 70B） | `+0.16` / `+0.16, +0.03, +0.11` | 固定旋转与 `A/KV` 后的边际增益极小 |
| Qwen3 10 个有效模型 `W8A16` MMLU（对比同系 `W4A16`） | **`+0.03`**（4 胜 4 平 2 负；`W4A16` 为 **`+2.74`**） | GPTQ 核心红利集中在 4-bit，不可外推至 8-bit |
| OpenPangu-7B `W8A16`（MMLU / GSM8K） | `-0.32 / -3.18` | 校准不匹配时二阶补偿在 `W8` 甚至可产生负迁移 |

## 4. `KV` 存储压缩 vs 注意力低精度内核吞吐归因

- **存储与计算解耦**：LMDeploy 等框架可仅用 `KV8` 省显存并在计算时反量化回 16-bit；SageAttention 采用 `INT8 QK + FP16 PV`；FlashAttention-3 / Hopper XQA 则使用带块内指数缩放与高精度分母的 `FP8` 双矩阵乘内核（普通全局 `P FakeQuant` 无法等价模拟）。
- **端到端增益高度依赖负载形态**：H200/B200 微基准上 `FP8` 注意力核可达 `1.43–1.88×`，但在真实 vLLM H100 服务（并发 8、`20k/2k`）上，Llama-3.1-8B 输出吞吐提升为 `+14.9%`，`gpt-oss-20b` 仅 `+2.6%`，TRT-LLM 特定单卡短负载甚至无吞吐增益。汇报时须拆分 TTFT、TPOT、并发吞吐与最大可承载上下文容量。

## 5. 离线校准耗时与 `NVFP4` 4-bit 跨代参照

- **离线准备开销悬殊**：Llama-2-70B 单卡 A100 应用 `QuaRot` 旋转约 `5 min`，叠加离线 GPTQ 则升至约 `2 h`；Llama-3-8B `FlatQuant` 15 轮学习变换约 `0.9–2.2 h`；`PrefixQuant` 无微调初始化 `< 1 min`，开启全模微调在 70B 上达 `17 h`。
- **`NVFP4` 判读边界**（[NVIDIA 官方博客](https://developer.nvidia.com/blog/introducing-nvfp4-for-efficient-and-accurate-low-precision-inference/)，2026-10-20 核对）：采用 `E2M1` 数据 + 每 16 值 `E4M3` 尺度 + 张量级 `FP32` 尺度；官方展示的 DeepSeek-R1-0528 精度对照（MMLU-Pro/GPQA/LiveCodeBench 约 `1 pp` 内波动）起点本身已是 **`FP8` 基线 → `NVFP4`** 的图示近似值，且原生吞吐依赖 Blackwell Tensor Core，不可泛化为“任意模型从 `BF16` 直压全栈 4-bit 退化均 `≤ 1 pp`”。
