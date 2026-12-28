# 多卡跨阶段批次重叠（Pipeline Overlap）

仅当模型按层跨多卡放置（如 `device_map="balanced"`）且时间线证实**各卡轮流串行等待**构成主导开销时启用本方案。训练场景的 DDP / FSDP / 1F1B 流水线边界先读 [training.md](training.md)；流并集与 D2D 依赖归因见 [execution-chain.md](execution-chain.md)。

## 1. 区分层分片放置与流水线并行

- **静态层放置（Naive Layer Placement）**：单批数据依次流经卡 A 前半段与卡 B 后半段，任一时刻仅一张卡处于计算态，本质仍是串行执行。
- **跨批次流水重叠（Inter-Batch Pipeline Overlap）**：同一批次内部层间有严格数据依赖，但**不同独立完整批次**可在卡 B 计算 `batch k` 后半段的同时，由卡 A 并发计算 `batch k+1` 前半段：

```text
Device A: Stage0(batch 0) ──► Stage0(batch 1) ──► Stage0(batch 2)
Device B:                     Stage1(batch 0) ──► Stage1(batch 1) ──► ...
```

## 2. 有界重叠的工程契约

- **保持原完整 `batch_size`**：优先以完整评测 batch 为调度粒度，避免无故切碎 microbatch 导致稀疏专家矩阵算术强度退化或改变动态定标统计口径。
- **显式绑定线程／流上下文**：采用双工作线程有界队列调度时，各 worker 入口必须显式绑定本卡 `device`、独立执行 `stream`、`inference_mode` / `autocast` 上下文及 `ContextVar` 动态形状状态（Python `ContextVar` 不会跨线程池自动同步变化）；在途批次上限控制在 `2–3` 批以内以防激活显存暴涨。
- **跨设备流同步与张量寿命**：阶段交接通过设备 `Event` 建立精确流依赖（`non_blocking=True` 本身不提供读后写保护）：源张量必须存活至异步 D2D 拷贝读源完成，目标缓冲区必须存活至下游阶段消费完毕。若阶段内启用了 Graph（见 [graph-replay.md](graph-replay.md)），各阶段须在各自专属流与静态缓冲区上独立预热与重放。
- **尾卡就地打分**：将词表线性头与对数似然评分留在末段所在设备完成，仅回传标量或轻量 token 结果，避免跨总线搬运巨型全词表 `logits`（该项传输削减收益须与流水线重叠收益分开计量）。

## 3. 两步等价对齐与重叠真实验证

1. **原模型 → 多阶段串行对齐**：先在单线串行调用下核对切分前后的张量掩码、旋转位置编码、共享专家补偿与逐样本输出完全一致。
2. **多阶段串行 → 有界并发重叠**：在同一切分点与相同算子后端下开启跨批并发，用短窗口 Trace 核实两张物理卡的计算流确实发生同窗时间交叠（队列非空或双线程存在不等于硬件重叠），再用无 Profiler 端到端评测墙钟（含流水线首尾填充／排空气泡成本）裁决净收益。
