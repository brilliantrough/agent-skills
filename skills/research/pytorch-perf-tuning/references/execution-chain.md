# 执行链剖析：Host 发射、同步停顿与设备 Roofline 归因

当清理完明显同步浪费后系统仍然缓慢，或引入量化、归一化、稀疏路由、Adapter 后墙钟显著膨胀时，进入本诊断环定位真实物理瓶颈。

## 1. 展开调用放大与固定对比口径

沿热调用栈画出完整算子链：`输入/Hook → 统计归约 → 定标参数/掩码 → 尺度变换/Cast → 核心矩阵乘/注意力 → 缓存写回/输出`。逐节点记录形状、dtype、stride、归约轴、临时张量体积与单步调用频次。

- **调用放大效应（Call Amplification）**：单次仅数十微秒的碎算子链会被 `层数 × 专家/头数 × 自回归步数` 放大数万倍；先核算单步总派发次数，再用短窗口 Trace 核实。
- **整组快路径与边界隔离**：整除分组可跳过尾块计数掩码，非整除尾块与 padding 保持精确归约，不篡改方差分母或舍入定义。
- **探针与正式入口区分**：固定 Teacher Token 的短步 Decode 探针仅用于隔离生成步算子开销；候选晋升必须接回含动态停止、变长 KV Cache 与真实后处理的正式评测或训练入口。

## 2. 成熟 Trace 工具栈与三层时间线对齐

仅看 `self_cuda_time_total` 热点排序表只能看到“哪些算子累计耗时长”，看不到“为什么算子之间设备处于空闲”。优先用成熟程序化工具对齐 **Host Thread → Runtime Launch/Sync → Device Streams**：

- **`Perfetto Trace Processor` Python SQL API（`perfetto.trace_processor`）**：直接用 SQL 查询 `slice`、`flow` 与 `sched` 表，精确统计指定窗口内的设备流任务区间并集、微空窗分位数及 Host 发射关联，无需手写 JSON 扫描脚本。
- **Meta `Holistic Trace Analysis (HTA)`**：面向 PyTorch 分布式与单机 Trace，自动计算 Temporal Breakdown（计算／通信／空闲占比）、Kernel Launch Queue 深度与跨卡慢 rank 比较。
- **厂商原生统计器**：NVIDIA 平台使用 **`nsys stats`** 汇总 CUDA API 与 GPU Kernel 时间轴；昇腾平台使用华为 **`msprof_analyze`（`mstt`）** 分析通信与计算空窗，课题组针对昇腾 `ascend_pytorch_profiler*.db` 的 SQLite 区间并集报表脚本与历史案例统一维护在 `kb-accel-sdk`。

在同一稳态观测窗口 $T_{\text{window}}$ 内，设所有相关设备流上实际计算／传输任务区间的并集为 $U$，设备无记录任务时间为 $G = T_{\text{window}} - |U|$：
- 并发流上的 Kernel Duration 直接相加会重复计算重叠区间，绝不能当作 $|U|$ 或墙钟耗时。
- $G$ 是设备空闲上限，不自动等于“纯 Python CPU 耗时”或“100% 可回收时间”（其中可能包含跨流真实数据依赖或硬件队列延迟）。
- 低层融合核或驱动内部派发可能存在设备硬件记录但缺少上层框架 Host Flow 起点；需分别声明设备流覆盖率与 Host 关联覆盖率。

## 3. Roofline 算术强度与瓶颈指纹对照

结合空窗分布（密集微秒级间隙 vs 少数毫秒级长停顿）与 **Roofline Model（Arithmetic Intensity，$I = \text{FLOPs} / \text{Bytes}$）** 判定物理受限类型：

- **局部算术强度估算**：以权重读取占主导的小批量 BF16 线性层（输入 $[B, K]$，权重 $[K, N]$，$B \ll K, N$）为例，算术强度近似为 $I \approx \frac{2BKN}{2KN} = B\;\text{FLOP/Byte}$。当 $B$ 很小时单核天然偏 **Memory-Bandwidth-Bound**，但若核间夹杂大量 $20\text{–}100\,\mu\text{s}$ 发射空窗，整段墙钟仍可能由 **Host-Bound** 主导——局部访存受限与全局发射受限可以同时并存。

| 时间线与硬件联合指纹 | 主导物理瓶颈 | 优先验证动作 |
| --- | --- | --- |
| 阶段墙钟远大于 $|U|$，短核密集且夹杂持续微秒级间隙，前核结束时后核尚未 `enqueue` | **Host-Bound（Kernel Launch Overhead）** | 对连贯稳定大片段做保计算 CUDA/NPU Graph 捕获或 `torch.compile`，暂不手抠单核微秒耗时 |
| 已引入小粒度 Graph 或局部融合核，但相邻子图之间仍布满微空窗与拷贝 | **子图边界过碎 / 包装开销主导** | 沿生产者—消费者合并相邻 Norm、QDQ、投影 GEMM 与 RoPE 为更大稳定子图，消除图间胶水 |
| 少量长段空窗精确对齐在主机标量回读、内存分配或 DataLoader 等待处 | **Host-Device Sync / Data-Supply Stall** | 剥离热循环同步取值／纯诊断断言，或优化数据预取与异步拷贝流隔离 |
| 设备流连续满排（$G \approx 0$），有效带宽逼近实测 HBM 锚点而算力利用率低 | **Memory-Bandwidth-Bound** | 融合连续逐元素／归约算子以削减中间张量 HBM 往返流量，优化内存连续布局或在契约内扩批 |
| 设备流连续满排，大形状矩阵乘／注意力逼近对应精度 Tensor Core / Cube 算力上限 | **Compute-Bound** | 核查是否混入无效 padding 计算或冗余重算；算法允许时才在独立实验分支评估更低比特算术 |

## 4. Amdahl 定律与保计算消融

设目标可优化段在非重叠关键路径中的真实墙钟占比为 $f$（不可用累计 Kernel Duration 占比替代），将该段加速 $r$ 倍后的端到端理论加速上限由 **Amdahl's Law** 给出：

$$S_{\max} = \frac{1}{(1 - f) + f / r}.$$

当下一算子尚未由主机提交进设备队列时，继续压缩当前短算子的设备耗时不会缩短下游等待。因果归属存在歧义时，用最小 **Iso-Compute Ablation（保计算消融）** 定量拆分：

| 对照设计 | 控制不变量 | 归因用途与边界 |
| --- | --- | --- |
| **逐模块旁路探针** | 固定输入与预热状态，临时旁路在线附加支路 | 仅用于测量附加链的边际墙钟增量，改变数学语义故不作为候选 |
| **外围定标链 vs 核心算子拆分** | 分别固定静态尺度仅跑核心变换，或仅跑统计定标链 | 区分耗时在“动态统计归约碎链”还是“最终变换核”；两段耗时不硬凑线性可加 |
| **保计算 Graph 重放对照** | 保持完全相同的算子序列与浮点运算，仅消除逐算子 Python/Runtime 发射 | 直接检验 **Host-Bound** 假设；若重放显著提速即可坐实发射受限，无需纠结细分 Python 与驱动占比 |

### 多卡完整训练步与因果空窗分段

剖析分布式或多卡训练步时，在每个 rank 选取完整参数更新窗口 $W_r$（覆盖取数、前向、反向／重算、梯度通信与优化器），跨卡共同空闲必须在**经独立校时对齐后的公共时间交集** $W_{\text{common}}$ 上计算 $W_{\text{common}} \setminus \bigcup_r A[r]$，绝不把各卡首个事件强行平移到零点对齐：
- **入队前 vs 入队后分段**：将相邻设备任务空窗与下一任务的 Host `enqueue` 时间戳求交——尚未 `enqueue` 的区间归属主机准备／发射滞后或线程抢占（可配合 Linux `schedstat` 与无 Profiler 对照核实）；已 `enqueue` 仍未执行的区间排查跨流事件依赖或队列积压。
- **异步语义控制与纯诊断体检分离**：在发核线程定位同步回读时，严格区分驱动正常训练逻辑的异步状态机（如 AMP `GradScaler` 检测 `found_inf` 决定跳过 `optimizer.step()`）与每步只抛异常不自愈的热路径 `isnan`/`isinf`/`.item()` 体检；后者默认实测剥离、降频至日志步抽检或隔离进 debug 开关，并向用户交付风险清单。
