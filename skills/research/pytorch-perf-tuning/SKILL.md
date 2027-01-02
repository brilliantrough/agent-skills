---
name: pytorch-perf-tuning
description: "PyTorch 训练、推理与评测性能剖析调优：范式级 L0/L1/L2 分流、真假饱和判别、批前实测 perf-reviewer 与代码低效线索清单、统一卡时 ROI 门禁、Trace/Roofline 归因及分级无 Profiler 验收。Use before long training/sweeps or when optimizing PyTorch latency, throughput, or memory."
---

# PyTorch Performance Tuning

PyTorch 性能优化是**沿动态转移的关键路径（Shifting Critical Path）迭代消除瓶颈的闭环**。依据 **Amdahl's Law** 与 **Roofline Model（Arithmetic Intensity）**，消除第一处热点只会将系统推向下一段约束（例如算子融合后暴露 **Host-Bound** 发射空窗，或 Decode 提速后暴露 Prefill 与数据供给）；只有在无 Profiler 真实入口下缩短了“输入就绪到下游可消费结果”的端到端墙钟，且剩余可优化项的净收益低于改造成本时，整轮调优才算收敛。

遵循 [`goal-first`](../../base/goal-first/SKILL.md)：开跑前与交付前均对照 [六维瓶颈诊断与准出证据](references/checklist.md#1-六维瓶颈诊断与准出证据) 逐轴核验。瓶颈需靠多轮无人值守实测逐步揭示时接入 [`goal-explore`](../../base/goal-explore/SKILL.md)；选定可靠路径后的全量耗时分层外推交 [`eval-time-estimate`](../eval-time-estimate/SKILL.md)；各平台 SDK 与昇腾 SQLite 批分析脚本查 `kb-accel-sdk`。

## Phase 1: 锁定工作负载契约与分阶段基线

在长训练、大批量评测或超参扫描启动前，先明确收益账本与不变语义：

- **核算投入产出比与范式三档分流（ROI & Triage Gate）**：纯速度优化须满足统一卡时 $\text{ROI}_{\text{card-h}} > 3$（解 OOM 不受此限）；与已签发范式指纹一致的同构批跑走 **L0 复用直通**，不重复跑剖析矩阵（公式、Fail-Safe 与阈值见 [training.md §0](references/training.md#0-训练前置三档分流l0--l1--l2四象限真假饱和与-roi-门禁)）；首次启动新范式或结构性变更后拟展开同构批跑，交由会话级常驻 [`perf-reviewer`](references/perf-reviewer.md) 做线索扫描、有界真机短跑与 80/20 弹性把关（放行后签发范式指纹）。
- **锁定执行契约与场景口径**：保持算法定义、dtype、归约统计组与评分协议不变；将“执行组织优化”与“近似算法改动（如伪量化改真低比特算术）”严格分账。
  - **训练负载**（`Data → Forward → Loss → Backward → Comm → Optimizer`）：先按 [training.md §0](references/training.md#0-训练前置三档分流l0--l1--l2四象限真假饱和与-roi-门禁) 执行 **L0 / L1 / L2 分流**，以四象限指纹区分**真饱和**与**自插算法制造的假饱和／空窗击穿／显存挤压**；L1a 优先拿完原生五项免写核底座。
  - **推理、评测与多轮仿真（Rollout）负载**：先读 [inference.md](references/inference.md)，区分单请求串行延迟、闭环并发吞吐、开环时限内有效完成率（**Goodput** / TTFT / TPOT）及批量推理／Rollout 四类高频陷阱（断图 `enforce_eager`、逐层小算子派发风暴、KV 占位错觉与轮次同步栅栏）。
- **采集无 Profiler 分阶段基线**：在代表性真实输入上分列模型加载、离线准备、冷编译／预热与稳态执行（生成任务拆开 Prefill 与 Decode），同时记录按底层 `untyped_storage().data_ptr()` 去重后的显存 `allocated`、`reserved` 与峰值。

- [ ] 目标负载的数学不变量、比较基线与投入回本条件已明确。
- [ ] 已获取无 Profiler 干扰的分阶段端到端墙钟、有效吞吐（剔除 padding）与显存峰值基线。

## Phase 2: 剥离热路径同步停顿与确定性浪费

在深入底层算子前，对照 [checklist.md](references/checklist.md) 与 [日常实验低效线索清单](references/code-hotspot-cues.md) 清除低改造成本的框架层与脚本层阻塞：

- **消除主机—设备同步停顿（Host-Device Sync Stalls）**：
  - 检索热循环内的 `.item()`、`.cpu()`、单参数动态索引 `torch.where(mask)`、`nonzero()`、标量主机张量重复上卡，以及每步 `isnan`/`isinf` 等 **Hot-Path Synchronous Assertions**。
  - 先顺着结果消费者查明控制流：保留承担异步数值保护语义的 **AMP `GradScaler` 溢出跳步**；确认属于只报错不恢复的非语义诊断断言后，在授权范围内移除、降频为每 $N$ 步日志边界抽检或迁入 debug 开关，并在交付中单列《守卫改动与风险清单》交用户裁决。
- **外提静态准备与回收冗余驻留**：评测开启 `eval()` 与推理上下文（跨上下文原位更新的持久缓冲区在 `inference_mode(False)` 下冷建），将静态掩码、分词与离线权重量化移出热路径；动态分桶减少无效 padding。
- **接入目标硬件原生 Fast-Path**：实测核对 `SDPA` / FlashAttention、`torch._grouped_mm` / 厂商分组矩阵乘、`foreach` / fused 优化器在目标设备上的真实派发（不凭函数名假定已融合）。

- [ ] 热路径非语义同步回读与重复主机张量构造已清理，异步语义控制（如 `GradScaler`）完好保留。
- [ ] 静态预计算外提、存储去重与框架原生高效算子已在目标设备核实派发。

## Phase 3: 时间线剖析与瓶颈物理归因

本轮新调优必须采集或复用暖机后的代表性短窗口 Trace，使用成熟剖析工具链做定量归因，拒绝手搓脆弱的原始 JSON 解析器（详见 [execution-chain.md](references/execution-chain.md) 与旁路监控指南 [device-observation.md](references/device-observation.md)）：

- **标准剖析工具栈**：
  - 通用 Chrome/Perfetto Trace 使用 **`Perfetto Trace Processor` Python SQL API（`perfetto.trace_processor`）** 或 Meta **`Holistic Trace Analysis (HTA)`** 查询流重叠与发射空窗；
  - NVIDIA 平台用 **`nsys stats`**，昇腾平台用华为官方 **`msprof_analyze`（`mstt`）**（课题组昇腾 SQLite 辅助报表与历史案例见 `kb-accel-sdk`）；用户要求亲自查看可视化时间线时按 [timeline-viewing.md](references/timeline-viewing.md) 交付兼容文件。
- **四类瓶颈指纹与保计算消融（Iso-Compute Ablation）**：
  1. **Host-Bound（Kernel Launch Overhead）**：密集微秒级短算子间夹杂持续微空窗，设备流任务并集耗时不变而端到端墙钟远高于设备繁忙时间。
  2. **Host-Device Sync / Data-Supply Stall**：少量长段空白对齐在主机同步等待、DataLoader 取批断供或未掩盖的 H2D/D2D 拷贝。
  3. **Memory-Bandwidth-Bound vs. Compute-Bound**：设备计算流连续满排；结合 **Roofline Model & Arithmetic Intensity**（算术强度 $I = \text{FLOPs}/\text{Bytes}$，例如权重主导的小批量 BF16 GEMM 满足 $I \approx B\;\text{FLOP/Byte}$）与中间读写流量区分访存带宽受限与计算单元饱和。
  4. **Cross-Device Serialization / Comm Tail**：跨卡校时后出现单卡轮流等待（`device_map` 分层放置并非流水线并行；跨批重叠改造见 [multi-device-pipeline.md](references/multi-device-pipeline.md)）或反向末尾暴露未重叠集合通信。
  当主机关联缺失或因果混杂时，设计 **Iso-Compute Ablation**（保持完全相同的浮点运算量，仅压缩逐算子下发或隔离外围定标链）定量拆分开销。

- [ ] 已通过成熟 Trace 工具定位主导阶段，并按流任务并集与 Roofline/发射特征归入明确瓶颈类别。
- [ ] 已按 **Amdahl's Law** 估算目标瓶颈的可回收上限，选定下一项单变量有界改进动作。

## Phase 4: 按瓶颈选型：图重放、编译融合与算子委派

- **Host-Bound → CUDA / NPU Graph 或 `torch.compile`**（详见 [graph-replay.md](references/graph-replay.md)）：对连贯稳定的高频子图（可涵盖 Norm、QDQ、投影 GEMM 及固定形状的值动态 MoE 路由）优先做保计算 Graph 捕获或 `torch.compile` 对照；动态增长缓存与主机停止判定留于图外。必须经真实调用入口（如完整 `generate`）暖机，并用变化输入核验静态输出别名寿命与梯度累积安全。
- **Memory-Bandwidth / Compute-Bound → 编译器融合与独立算子委派**（详见 [kernel-decision.md](references/kernel-decision.md)）：
  - 当长算子或高流量碎算子链实占设备关键路径且原生算子／`torch.compile` 不足时，先按慢 rank 命中频次 $n$ 与目标节省 $\Delta$ 反推单次调用预算 $\Delta / n$；
  - 确有净收益空间时交接 `kernel-knowledge`，需要隔离工作树与独占卡预算时通过 [`kernel-worker`](../kernel-worker/SKILL.md) 委派（剖析与集成需高频互动时可启用 [`multi-agent`](../../base/multi-agent/SKILL.md) 双人小队模式）。

- [ ] 选用的加速手段与 Phase 3 物理瓶颈直接对应（未在 Host-Bound 场景盲目手写底层 DSL 核）。
- [ ] 图捕获或算子接入已计入输入拷贝、输出克隆、绑定包装与冷构建的真实全链路成本。

## Phase 5: 端到端验收与迭代重判

修改源码前加载 [`trust-pyramid`](../../base/trust-pyramid/SKILL.md) 锁定参考实现、形状边界与可失败校验：

1. **数值与反向梯度门禁**：在目标设备核对真实形状（含尾批）的逐元素误差、有符号零偏与算子实际命中覆盖；训练路径按 [training.md](references/training.md#6-数值契约与无-profiler-整步验收) 执行同入口短程 `A/AA/B`：
   - 训练前向一致但反向梯度错误，即使单核更快也必须回退；梯度正确但整步无净收益，同样回退。
   - 涉及长程训练非劣效或 TOST 等效裁决时交接 [`exp-calibration`](../exp-calibration/SKILL.md)。
2. **无 Profiler 分级交错测速**：
   - 算子微基准统一采用带 L2 清刷的 `triton.testing.do_bench` 或 `torch.utils.benchmark.Timer`（见 [checklist.md](references/checklist.md)）；
   - 晋升裁决以关闭 Profiler 后的真实入口墙钟为准，按 [training.md §6](references/training.md#6-数值契约与无-profiler-整步验收) 分级测速：**量级提速（`>1.5×`）**采用不对称短窗避免慢基线耗尽预算，**中小幅提速（`1.05×–1.5×`）**跑完整 `ABBA` 交错对照，**微幅（`<5%`）**默认不立项。分报冷编译／捕获开销与暖态吞吐，组合改动在共同入口实测，保留代码执行 [`verification`](../../base/verification/SKILL.md)。
3. **关键路径重判与止损准出**：每次实质提速后重测阶段耗时并复查 [六维瓶颈诊断与准出证据](references/checklist.md#1-六维瓶颈诊断与准出证据)，逐轴给出“保留实测值／无收益排除依据／阻塞与重开条件”。命中任一出口即止损结束：**已达标／进入真饱和（如自插算法相对原生步时比 $r \le 1.25\times$ 且无低成本浪费）**、**满足 [`perf-reviewer`](references/perf-reviewer.md#第-3-步弹性裁决与防自行车棚效应8020-satisficing-gate) 80/20 弹性止损（非标准科研算法不设绝对利用率及格线，收割完低垂果实即止）**、**单项可省低于 $\max(3\%, 2\times \text{A/A 波动})$ 或 ROI 不回本**、**预算耗尽／硬阻塞**或**用户明确停止**。

- [ ] 数值／反向梯度契约与无 Profiler 真实入口分级净收益验证均已通过（无净收益候选已干净回退）。
- [ ] 已在最新关键路径上完成重判并逐项核销 [checklist.md](references/checklist.md#1-六维瓶颈诊断与准出证据) 六个维度，清晰交代冷暖成本与停止依据。

## Rejected framings

- **拿到首个局部提速，或以“已启用 Graph / 已写自定义核”为由提前结束**：局部加速会触发瓶颈漂移；不重测全链阶段墙钟就无法确认整体等待是否真正缩短。
- **把开启 Profiler 时的总墙钟、跨流 Kernel Duration 累加和或高 GPU 利用率当作加速证据**：Profiler 注入同步开销，并发流时长相加会重复计时，高利用率与高功耗也可能消耗在无效 padding 或重复重算上。
- **将热路径每步 `.item()` / `isnan` 纯诊断断言视为不可动铁律，或一刀切误删 `GradScaler`**：只报错不自愈的同步检查应移除／降频并披露风险，而驱动动态缩放跳步的异步语义机制必须保留。
- **把流覆盖率 `>90%` 或 SMI 利用率 `99%` 当作真饱和免检，或对慢基线无条件跑 `2×25` 步 ABBA**：自插低效访存核可制造高覆盖、低矩阵算力的假饱和；而高耗时慢基线硬凑长窗 ABBA 会引发预算倒挂，须按 L0/L1/L2 与分级测速裁决。
- **手写脆弱的 `Event` 裸循环测带宽核，或把各模块的独立加速倍数直接相乘**：无 L2 Cache 清刷的短循环会因缓存命中虚报带宽收益；局部加速存在重叠，只能在共同真实入口测组合墙钟。
