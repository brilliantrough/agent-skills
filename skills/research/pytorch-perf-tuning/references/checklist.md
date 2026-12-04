# PyTorch 性能排查清单

## 1. 优化方向与收口证据

新调优在基线和交付前各过一遍下表：**方向逐项判断，实验只跑命中项**。每轮选对目标影响最大的一个假设。已有证据能覆盖当前入口、shape 和阶段就引用；复用已验路径不重跑全表。训练另读[训练分支](training.md)，推理按[实际交付目标](inference.md)计时。

| 方向 | 基线先问什么；命中时做什么 | 怎样证明该分支可以收口 |
| --- | --- | --- |
| 批量与显存容量 | 当前形状是选过的，还是默认值？训练按固定有效 batch 试下一档 microbatch；推理只在延迟／并发契约允许时调批量。峰值高先查冗余驻留、padding、激活或 KV | 报候选档位、有效吞吐或交付延迟、代表性大 shape 的峰值 allocated／reserved 和设备余量。用下一档无净收益、容量实测或明确的内存／任务约束说明为何不再加大。占用 90% 不证明下一档放不下，不为取证制造 OOM |
| 数据供给与搬运 | 设备在等取批、解码、H2D，还是它们已被计算盖住？定位慢 rank；供数断档才对照 worker、缓存或预取 | 给出取批／copy 与计算的同窗重叠，以及改动前后含取数的整步墙钟；无暴露等待即可排除，不要求加 worker |
| CPU 下发与同步 | 在发核线程区分读回／日志同步、未及时提交、已提交但在等依赖。稳定短核链反复出现微空窗，用保计算的 Graph 对照检验下发假设；同步先分清语义依赖和可去的读回 | 报同阶段窗长、各相关流的计算核区间并集占比、空窗总时长与长短分布；用 runtime 关联或保计算 A/B 解释可消除部分。Graph 要看到 replay 和无 profiler 净收益；占比高只能缩小压下发的空间，不证明核本身高效 |
| 核内效率与融合 | 时间在长核还是碎算子链？核对实际 shape、派发、带宽或计算证据；按瓶颈试现成高效接口、批量化或融合，框架方案不足再委派热点 | 列出关键链实跑的 kernel、调用次数与阶段墙钟；声称融合要看到派发改变，并验数值和端到端净收益。Graph 重放不等于融合；若称核接近上限，给同 shape／dtype 的高效实现对照或计算／带宽上界；只有时间占比时不下此结论 |
| 多卡通信与调度 | 慢 rank、未掩盖的规约／拷贝、阶段不均还是算法依赖？对照同步边界或可重叠的完整工作 | 给最慢 rank 整步及未被覆盖的通信尾部；声称跨卡重叠要有校时后的同窗证据。单卡无跨卡通信可直接注明不适用 |
| 阶段与重复工作 | 哪段在决定实际等待？训练核前向、反向／重算与更新；生成分 prefill／decode；评测核预处理、评分与输出。去掉重复工作再看新热点 | 按当前任务分列阶段墙钟、冷启动与稳态；用真实更新、下游收到结果或时限内完成量裁决。一次性编译不回本、有热点但不影响交付都可据此剪枝 |

例如：改变 batch 后 GPU 不再等下发，却开始等下一批数据，应保留已验 batch，下一轮转查供数。一个分支收口不等于整轮完成；达到[主入口第 6 节出口](../SKILL.md#6-验收回看与停止)才能停。

## 2. 同步点、重复构造和调用放大

```bash
rg -n '\.item\(\)|\.cpu\(\)|\.tolist\(\)|\.numpy\(\)|nonzero\(\)|synchronize\(\)|empty_cache\(\)' src
rg -n 'as_tensor\(|torch\.tensor\(|\.to\(|\.contiguous\(|new_tensor\(|torch\.(ones|zeros|full)\(' src
rg -n 'for .* in .*expert|for .* in .*head|for .* in .*layer|for .* in .*segment' src
```

- 单参数 `torch.where(mask)` 是动态索引，通常触发同步；三参数 `torch.where(cond, a, b)` 不是。
- `mask.sum(...) > 0` 后接 `.nonzero().tolist()` 是典型逐层/逐专家同步。
- 日志、assert、tqdm 里的 tensor 取值也算。
- 先判断是否在热循环；热路径外的 `.cpu()` 不处理。
- 无命中不证明无同步；常量→设备tensor、复制／分配可在后端等待。区分静态规则与动态统计，前者复用、后者不能缓存。
- 按层／专家／步数核调用放大；完整组的count／mask、重复position／mask搬运都看真实路径，不按行数或FLOP判断便宜。

## 3. 普通Event计时示例：首尾标记包围一批调用

以下是plain微基准起点，默认100次可按任务调整；先复用项目可信计时器。专业dummy覆盖、profiler交叉验证和平台计量按独立领域库处理，不把此示例当唯一验收合同。

```python
import statistics
import torch

def bench(fn, backend, warmup=10, repeat=5, iterations=100):
    for _ in range(warmup):
        fn()
    backend.synchronize()
    times = []
    for _ in range(repeat):
        start = backend.Event(enable_timing=True)
        end = backend.Event(enable_timing=True)
        start.record()
        for _ in range(iterations):
            fn()
        end.record()
        end.synchronize()
        times.append(start.elapsed_time(end) / iterations)
    return statistics.median(times), times  # milliseconds per call
```

- `backend=torch.cuda` 或 `torch.npu`，先选择实际设备；当前流上记录事件。多流工作须显式汇合依赖后记录 end。
- 计时循环内不插 Event、同步、日志或 `.item()`；编译、一次性数据准备和正确性校验在外面。每次真实调用必需的输入copy／输出消费不能删，片段／模型host对照须计入。除以`iterations`得批内摊销均值，不是单次延迟分布。
- 小核的 Event 区间可能含 Python 喂不满队列的空隙；这不是纯 kernel 时长。可把 100 次调用捕获成图，预热后用一对 Event 包围一次 replay，再除以 100。
- 图捕获、编译不计入稳态，但保留冷启动完整成本；核对图输出仍与参考一致。eager/plain与graph分别比较，禁止混算加速比。
- 训练 step 若有权重更新，应准备等价状态再重放，不能直接套固定输入的纯前向模板。

## 4. 显存模板

```python
torch.cuda.reset_peak_memory_stats()   # NPU: torch.npu.reset_peak_memory_stats()
# run
print("allocated", torch.cuda.memory_allocated() / 2**30)
print("peak     ", torch.cuda.max_memory_allocated() / 2**30)
print("reserved ", torch.cuda.memory_reserved() / 2**30)
```

- `allocated` 是活张量；`reserved` 是缓存池；`max_allocated` 是峰值。
- 权重去重：按 `(device, untyped_storage().data_ptr())` 计一次 `storage.nbytes()`；tensor 切片偏移不是新 allocation。
- 会再次原位量化的持久packed张量在`inference_mode(False)`下创建、绑定；共享切片不能意外成为仅限inference上下文写入的tensor。
- 阶段之间按需释放无用引用／`empty_cache()`，再测下一阶段峰值；不把清缓存当每批必做项。
- `reserved - allocated` 不能解释成另一份模型或全部临时张量。

## 5. Profiler

新一轮优化必须取得或复用代表性应用timeline并分析，不因便宜改动已有收益就省掉；已有同口径证据不重采。先暖机、选短真实窗口，另留未采集计时，不默认启用重型shape／memory／stack记录。

```python
from torch.profiler import profile, ProfilerActivity

with profile(activities=[ProfilerActivity.CPU, ProfilerActivity.CUDA]) as prof:
    fn()  # 已暖机的真实代表片段
prof.export_chrome_trace("trace.json")
print(prof.key_averages().table(sort_by="self_cuda_time_total", row_limit=30))
```

- NPU 用厂商 profiler 或 `torch_npu.profiler`；活动名按实际后端。
- 热点表仅作辅助；打开或解析导出的timeline，主动看全窗＋代表性放大，区分长等待、持续微间隔和跨卡轮流忙。按host launch／sync与设备任务关联选择下一动作，不停在`self_*_time_total`排序。
- 多卡用同窗区间并集，不把kernel和当wall／MFU；低层入口可能有设备任务却无host flow起点，分别核覆盖，不把缺记录当零成本。
- `record_shapes`／`profile_memory`／`with_stack`按当前问题启用，尤其stack较重；不要为了诊断下发空窗默认全开。
- profiler 本身会同步/加开销；不要用它产出的总时间当加速结论。

## 6. 少量 Batch 候选

```python
for batch in (1, 2, 4, 8, 16):
    try:
        ms, _ = bench(lambda: step(batch), backend=torch.npu)
        print(batch, batch * 1000 / ms, peak_memory())
    except torch.OutOfMemoryError as e:
        print(batch, "OOM", e)
        break
```

- 示例候选按实际预算缩减，不要求全跑；batch选择完成后回看整链，不以batch吞吐改善宣布整轮完成。`step`、`peak_memory` 为工作负载自己的函数；只捕获明确的 OOM，其他错误原样抛出。
- 指标用有效 tokens/s 或 samples/s，不把 padding token 计入吞吐。
- 变长输入固定同一组样本，按长度排序后再切 batch。
- 先选batch／后端等setting，再同组统一；不以跨setting逐题等价作门槛。原统计分组、实现数值及评分有效性仍验。

## 7. 无用张量审计

按阶段列出活张量，逐项问“下一步还需要吗”：

- 权重：原权重、转换/量化权重、FP32 master、打包副本、转置副本。
- 优化器：eval 时的 optimizer state、梯度。
- 输入：padding 到 max_length、未截断的长样本、重复 tokenize。
- 中间：KV cache、全词表 logits、hidden states、attention 矩阵、mask。
- 输出：持有 cache 的 output 对象、逐样本大张量、profiler trace。
- 缓存：response cache、dataset encoding、编译产物。
- 训练显存：需要时用activation checkpointing以计算换显存；纯eval不默认增加重算。

处置优先级：不创建 > 复用 > 原地覆盖 > 共享 storage > 阶段边界释放。

纯评测优先`eval()`与合适的推理上下文；训练／需梯度校准、后续恢复权重或修改持久buffer时保留所需状态。打包／转置权重尽量共享storage；确认冗余后才释放或原位替换。

## 8. 串行/并行审计

- 画依赖图：哪些计算只依赖输入，不依赖前一步？
- 可合并：同一输入的 QKV、gate_up、多个 head 的投影。
- 可分组：逐 expert/segment 的 GEMM → grouped GEMM。
- 可批处理：独立请求/样本 → 一个 batch。
- 可重叠：数据加载/预处理→计算、独立分支→多stream、不同完整batch→跨卡阶段流水线。
- DataLoader按实际瓶颈选workers、pin_memory、non_blocking和prefetch，保留正确依赖；CPU准备不能饿住设备，异步标志本身不证明重叠。
- 同一batch的层有严格顺序，不代表不同batch不能重叠；小算子并行可能被下发成本抵消，按端到端结果取舍。
- 线程的设备／inference／AMP／样本上下文、跨流依赖、tensor寿命和在途数量须正确；同阶段切分串行对照＋真实trace见`multi-device-pipeline.md`。
- 任务允许模型副本时，eval可按独立样本分片；训练的DDP／FSDP按容量与同步成本选。不在单实例任务中自动扩成多副本，分层驻留也不等于FSDP。

## 9. Batch 语义检查

- 动态量化/定标是否按 batch 统计？padding 是否进入统计？
- BatchNorm 训练态用 batch 统计；eval 态用 running stats。
- 同算法归约改写是否满足事先数值契约？不同setting则不强求逐题输出相同。
- dropout/RNG 是否在 eval 关闭？数据顺序是否影响结果？
- 响应缓存 key 是否包含 batch/协议/源码版本？

## 10. 现成 fast path 清单

- `torch.nn.functional.scaled_dot_product_attention` / flash attention。
- `torch._grouped_mm`（按实际 PyTorch 版本确认）；厂商 grouped matmul。
- 下发受限优先CUDA／NPU Graph、已适配`torch.compile`；图边界可包含库算子／GEMM，不限于自定义小核。
- fused optimizer / fused layernorm / rmsnorm。
- varlen attention / sequence packing。
- 上游模型的 optimized forward（例如 HF 的 grouped MoE 实现）。
- 在既定dtype下核布局：channels-last／连续布局按算子支持实测，避免热路径反复transpose＋contiguous；不为提速静默改计算精度。
- 先查版本、实际设备dispatch与实现，再在目标设备测数值/性能；grouped/fused接口可能仍逐项展开，不能只凭函数名或导入成功。
- 已有最终kernel不代表外围链高效；下发证据支持时主动保计算图对照，不仅列菜单。真实调用暖机、输入copy、输出alias／寿命、stream及冷启动见[graph-replay](graph-replay.md)。

## 11. 报告模板

| 项 | 值 |
|---|---|
| 设备 / 版本 | ... |
| 输入 / batch / dtype | ... |
| 物理卡 / PID / 观测阶段与窗口 | ...；其他作业及缺失字段明确标注 |
| 设备忙碌度 / 功率W / 温度或限制 | 同阶段均值／范围；保留字段定义 |
| 有效 tokens/s 或 samples/s | ...；不计 padding |
| load | ... |
| offline prepare | ... |
| warmup | ... |
| scoring loop | ... |
| prefill / decode | 真实shape、步数；teacher诊断与官方生成分开 |
| total | ... |
| 峰值 allocated / reserved | ... |
| 设备内存 / 必要驻留 / 可确认冗余 | 按 storage 去重；不把缓存池全算死内存 |
| 实现与setting | 本setting数值／分组／覆盖／cache／评分检查，不要求跨setting输出一致 |
| 协议变化 | 无 / batch 定标变化 / ... |
| 分方向结论 | 按第 1 节给实测值或证据位置；区分保留、排除和阻塞，写明新关键路径与继续／停止理由 |
| 新调优的 timeline 结论 | 阶段／窗口、长等待或微间隔、host/runtime/device关系及缺项；为何选graph、调度或设备优化 |

扩大前给已处理的浪费、所选setting和整批预算，并完成主入口第6节的整轮复核；smoke或首个提速不算效率就绪。验收核匹配源码／输入的新鲜日志和本轮实测，不以计时器／退出／残留状态代替。
