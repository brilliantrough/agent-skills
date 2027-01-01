# PyTorch 性能排查清单与标准微基准

## 1. 六维瓶颈诊断与准出证据

新调优在建立基线与最终交付前各核对一遍下表：**六个维度逐项排查，实测对照只跑证据命中的假设**。训练任务同步结合 [training.md](training.md)，推理服务按 [inference.md](inference.md) 的实际交付边界计时。

| 诊断维度 | 基线排查问题与命中动作 | 该维度准出证据 |
| --- | --- | --- |
| **批量与显存容量** | 当前 `microbatch` 是实测选型还是历史默认值？训练在固定全局有效 batch 下测试翻倍 `microbatch`；推理在延迟／并发契约内调批。显存偏高先查重复权重存储、无效 padding 与未释放中间量 | 报告候选档位的有效吞吐／交付延迟，以及代表性大形状下的 `allocated` / `reserved` / `max_allocated` 与显存余量，指明容量上限或收益拐点 |
| **数据供给与搬运** | 设备是否在等待 DataLoader 取批、CPU 解码或 H2D 拷贝？仅在暴露取数空窗时调整 `num_workers`、`pin_memory`、缓存分词或异步预取 | 给出取批／H2D 与设备计算流的同窗重叠证据，以及含真实取数的整步墙钟对比；无暴露等待即可核销 |
| **Host 发射与同步** | 发核线程是否存在 `.item()` / 日志回读同步、发射滞后或流间等待？高频稳定短核链夹持续微空窗时，用保计算 Graph / `torch.compile` 检验 **Host-Bound** 假设 | 报告观测窗口内相关设备流的计算并集占比与空窗长短分布；Graph 候选须展示重放命中与无 Profiler 端到端净收益 |
| **算子效率与融合** | 耗时集中在长算子还是高流量碎算子链？结合实际形状、**Roofline** 算术强度与 [training.md §0](training.md#0-训练前置三档分流l0--l1--l2四象限真假饱和与-roi-门禁) 区分真饱和与自插碎核假饱和；先测试原生高效接口、布局修复或编译融合，不足再按单次预算委派自定义核 | 列出关键路径实跑算子、总核数、有效矩阵单元占比与阶段墙钟；声称融合须核实实际派发改变与数值一致，声称逼近硬件上限须给带宽／算力 Roofline 锚点 |
| **多卡通信与调度** | 是否存在慢 rank 拖尾、未与反向重叠的集合通信或跨卡串行放置等待？对齐同步边界或调度不同完整批次重叠 | 给出最慢 rank 整步墙钟与暴露通信尾部；声称跨卡重叠须提供时钟校准后的同窗任务交叠证据（单卡任务直接标不适用） |
| **阶段构成与冷成本** | 哪一阶段主导真实等待（Prefill vs Decode、前反向 vs Optimizer、冷编译 vs 稳态）？训练先核原生五项免写核底座并按统一卡时 $\text{ROI}_{\text{card-h}} > 3$ 判定 L0/L1/L2 分流与冷构建摊销 | 分列加载、离线准备、冷编译／图捕获与暖态阶段墙钟；L0 复用直通与不回本项给出明确剪枝或止损依据 |

单一维度核销不代表整轮调优结束；须回到 [SKILL.md Phase 5](../SKILL.md#phase-5-端到端验收与迭代重判) 重判转移后的新关键路径。

## 2. 同步停顿、重复构造与调用放大检索

```bash
rg -n '\.item\(\)|\.cpu\(\)|\.tolist\(\)|\.numpy\(\)|nonzero\(\)|synchronize\(\)|empty_cache\(\)' src
rg -n 'as_tensor\(|torch\.tensor\(|\.to\(|\.contiguous\(|new_tensor\(|torch\.(ones|zeros|full)\(' src
rg -n 'for .* in .*expert|for .* in .*head|for .* in .*layer|for .* in .*segment' src
```

- **隐式同步识别**：单参数 `torch.where(mask)` 与 `mask.nonzero()` 因输出形状依赖设备数据会触发 **Host-Device Sync Stall**；三参数 `torch.where(cond, a, b)` 形状固定不触发同步。
- **热路径断言分流**：日志、`assert`、`tqdm` 内的张量取值及每步 `isnan`/`isinf` 均会击穿异步流水线；仅处理热循环内命中项，保留异步 `GradScaler` 语义控制并移除或降频纯诊断回读。
- **调用放大核算**：热路径内用 `torch.tensor(python_scalar, device=...)` 会触发同步拷贝；静态定标常数按 `(device, dtype)` 预建复用，动态激活统计保留在线计算。按 `层数 × 专家/头数 × 生成步数` 核算真实发射次数。

## 3. 标准微基准模板（`triton.testing.do_bench` 与 `torch.utils.benchmark.Timer`）

算子与片段微基准优先调用成熟计时原语，避免手写未清刷 L2 Cache 的裸 `Event` 循环（小张量反复命中片上 L2 会严重高估 **Memory-Bandwidth-Bound** 算子的真实 HBM 吞吐）：

```python
import torch
from torch.utils.benchmark import Timer

def bench_fragment_ms(fn, *, use_gpu_do_bench: bool = True) -> dict[str, float]:
    """GPU/加速器优先用带 L2 Cache 清刷的 triton.testing.do_bench；CPU 或通用路径用 Timer。"""
    if use_gpu_do_bench and torch.cuda.is_available():
        from triton.testing import do_bench
        p50, p20, p80 = do_bench(fn, warmup=25, rep=100, quantiles=[0.5, 0.2, 0.8])
        return {"p50_ms": float(p50), "p20_ms": float(p20), "p80_ms": float(p80)}

    measurement = Timer(
        stmt="fn()",
        globals={"fn": fn},
        num_threads=torch.get_num_threads(),
    ).blocked_autorange(min_run_time=0.2)
    return {"p50_ms": 1000.0 * float(measurement.median), "iqr_ms": 1000.0 * float(measurement.iqr)}
```

- **计量边界**：一次性编译、图捕获与正确性断言放在计时闭包外，但每次真实调用必经的输入拷贝、布局转换与输出消费必须保留在闭包内；多流并发工作须在主流汇合依赖后再打结束边界。
- **发射空窗剥离**：极短算子在 Eager 微基准中测得的耗时常包含 Python 队列发射间隙；需单独测量纯设备核耗时时，将连续调用捕获进 Graph 后测单次 Replay 摊销耗时，并与 Eager 墙钟分列报告，不混算加速比。
- **状态重置**：包含原地参数更新或 KV Cache 增长的片段，需在计时器 setup 或预分配环形缓冲区中隔离状态副作用。

## 4. 显存驻留审计与原生 Fast-Path 核查

```python
torch.cuda.reset_peak_memory_stats()  # 昇腾 NPU 对应 torch.npu.reset_peak_memory_stats()
run_step()
print(f"allocated={torch.cuda.memory_allocated() / 2**30:.2f} GiB | "
      f"peak={torch.cuda.max_memory_allocated() / 2**30:.2f} GiB | "
      f"reserved={torch.cuda.memory_reserved() / 2**30:.2f} GiB")
```

- **存储指针去重**：审计权重与打包副本时按 `(device, t.untyped_storage().data_ptr())` 统计唯一 `storage.nbytes()`，视图切片不重复计入分配量；`reserved - allocated` 为分配器缓存池与碎片，不等于活张量泄漏。
- **张量生命周期优先级**：不创建（如纯似然评测关 KV Cache 与全词表中间 logits、关 `requires_grad`）> 预分配复用 > 原地覆盖 > 共享底层 Storage > 阶段边界显式释放引用。训练需省显存扩 `microbatch` 时评估选择性 Activation Checkpointing（计入重算耗时看整步净吞吐）。
- **原生高效路径核查单**：
  - `torch.nn.functional.scaled_dot_product_attention` / FlashAttention / Varlen Packing（保留样本隔离掩码与位置索引）；
  - `torch._grouped_mm` 及厂商分组矩阵乘（实测目标版本是否真正批量派发而非内部 Python 循环展开）；
  - Fused RMSNorm / LayerNorm / RoPE 及 `foreach=True` / `fused=True` 优化器；
  - 算子支持下的 `channels_last` 或连续内存布局，消除热路径反复 `transpose().contiguous()`。

## 5. 紧凑交付摘要字段

在现有实验报告或任务记录中交付以下核心证据，不另建平行台账：
- **环境与负载**：物理卡型号／数量、框架与驱动版本、真实输入形状／`batch_size`／`dtype`、协议不变性核验结果。
- **分阶段墙钟与吞吐**：加载、离线准备、冷编译／捕获预热、稳态循环（Prefill / Decode 或训练整步 `ABBA` 中位数）及剔除 padding 后的有效 `tokens/s` 或 `samples/s`。
- **显存与剖析归因**：峰值 `allocated` / `reserved`（含存储去重结论）、Trace 窗口内的流繁忙并集占比、空窗模式及按第 1 节六维表格核销的保留／排除／停止依据。
