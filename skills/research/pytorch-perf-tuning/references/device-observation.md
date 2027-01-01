# 加速器旁路硬件观测与指标辨析

旁路硬件遥测用于辅助判断功率限频、显存容量与带宽压力，始终服务于目标任务的有效吞吐与端到端等待缩短。训练阶段划分另见 [training.md](training.md)。

## 1. 旁路采样规范与指标物理含义

采样前先核实目标进程 `PID`、物理卡号／硬件 UUID、`*_VISIBLE_DEVICES` 逻辑映射及同卡混部进程。在旁路进程以 `1–2 s` 周期对稳态窗口采样，严禁在模型热循环内同步调用设备管理接口。

| 观测维度 | 记录口径与易混辨析 |
| --- | --- |
| **有效业务吞吐** | 剔除 padding 后的有效 `tokens/s`、`samples/s` 与阶段墙钟；Prefill 与 Decode 分列，不混入单均值 |
| **计算单元繁忙度** | NVIDIA `utilization.gpu`（指采样周期内任意 SM 有核在跑的时间占比，**不等于算力峰值利用率 MFU**）或昇腾 `AICore` / `AIVector` / `AICPU`（伪量化归约常呈现低 AICore、高 AIVector） |
| **功耗、温度与限频** | 实时功耗（W）、功率上限、温度与时钟频率；仅做同卡同阶段前后对比，不跨硬件型号按瓦数排名 |
| **显存容量 vs 带宽活动** | 区分显存占用（HBM Capacity Usage / PyTorch `allocated` & `reserved`）与 **HBM 带宽利用率**；注意 `nvidia-smi` 的 `utilization.memory` 表示显存控制器繁忙时间占比，不等于容量占比 |
| **单位有效样本能耗** | 在无 Profiler 干扰的完整更新窗口对参与物理卡积分：`J / 有效样本 = (Σ_card ∫ P(t) dt) / N_eff`（注明采样间隔与插值边界） |

高利用率或高功耗本身不是免检金牌（大量无效 padding、冗余数据搬运或低效重算同样能拉满利用率）；短于旁路采样周期的片段直接转入短窗口 Trace（[execution-chain.md](execution-chain.md)）或标准微基准剖析。

## 2. 程序化 Trace 引擎与平台采样命令

硬件采样读数只给宏观线索；排查发射空窗与流间依赖时，优先使用 **`Perfetto Trace Processor`（`perfetto.trace_processor`）**、**Meta `HTA`**、**`nsys stats`** 或华为 **`msprof_analyze`（`mstt`）** 分析短窗口时间线（需向用户交付可视化文件时走 [timeline-viewing.md](timeline-viewing.md)，昇腾下发／图重放对照走 [graph-replay.md](graph-replay.md)）。

### NVIDIA 旁路持续采样

将 `GPU_ID` 替换为目标物理卡序号或 UUID（多租户／MIG 环境同步核对 `compute-apps` 进程归属）：

```bash
nvidia-smi --query-gpu=timestamp,index,uuid,utilization.gpu,utilization.memory,power.draw,power.limit,memory.used,memory.total,temperature.gpu --format=csv -i "$GPU_ID" -l 1
```

### 昇腾 NPU 只读状态查询

将 `CARD`、`CHIP` 替换为 `npu-smi info -m` 查得的实际物理映射（`usages` 输出中严格区分 `HBM Usage Rate` 容量占比与 `HBM Bandwidth Usage Rate` 带宽占比）：

```bash
npu-smi info
npu-smi info -m
npu-smi info -t usages -i "$CARD" -c "$CHIP"
npu-smi info -t power -i "$CARD" -c "$CHIP"
npu-smi info -t memory -i "$CARD" -c "$CHIP"
```

## 3. 硬件遥测信号的快速分流

| 联合观测现象 | 首要排查方向 | 最小鉴别实验 |
| --- | --- | --- |
| 墙钟长、设备繁忙度间歇跌零、Host 线程高占用 | `.item()` / 动态索引同步停顿，或逐层／逐专家串行 Python 发射 | 采短窗口 Trace 定位同步 API 或微空窗；剥离单个同步点或做局部 Graph 对照 |
| 算力单元利用率低、HBM 带宽利用率逼近硬件上限 | **Memory-Bandwidth-Bound**（低算术强度逐元素链或小批量权重读取） | 用 `triton.testing.do_bench` 结合形状字节数核算有效带宽；融合中间读写或在契约内扩批 |
| AICore 低而 AIVector 持续高企（如在线伪量化） | 动态统计归约、舍入与反量化向量算子链主导（后续 GEMM 仍跑原浮点精度） | 拆分“统计定标链”与“矩阵乘”耗时；融合逐投影统计与舍入核 |
| 多卡仅单卡交替繁忙，其余卡显存已占但计算空闲 | `device_map` 顺序分层放置（无跨批流水线）或慢 rank 数据断供 | 对齐多卡时间轴核查阶段顺序；有独立批次时评估有界流水重叠 |
| 利用率与功耗双高，但有效 `tokens/s` 偏低 | 假饱和（自插大量访存型碎核填满流致 GPU SMI `>99%` 但矩阵算力塌陷）、长尾无效 padding、重复重算或未走原生 FlashAttention/SDPA | 旁路 SMI 无法区分真饱和与假饱和；采 2–3 步极短 Trace 核对有效矩阵单元占比、总核数与实际派发列表（详见 [training.md §0](training.md#0-训练前置三档分流l0--l1--l2四象限真假饱和与-roi-门禁)） |
