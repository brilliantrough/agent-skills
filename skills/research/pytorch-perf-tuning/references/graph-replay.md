# 图捕获重放（CUDA / NPU Graph）与 `torch.compile` 接入

当时间线呈现密集短算子伴随持续微秒级流空窗（**Host-Bound**）时，图捕获重放与编译器子图融合能在保持数学语义的前提下压缩 Python / 框架 / Runtime 的逐算子发射开销，应优先于手写底层 DSL 核进行验证。训练反向图的状态安全另见 [training.md](training.md)。

## 1. 三类加速机制的收益边界

| 机制 | 核心物理作用 | 不自动提供的收益 |
| --- | --- | --- |
| **CUDA / NPU Graph** | 录制静态设备任务依赖图，单次 Replay 提交整段工作，消除逐算子主机发射 | 不自动减少设备 Kernel 数量、不缩短单核设备执行时长、不自动形成跨卡流水线 |
| **`torch.compile`（Inductor 等）** | Dynamo 捕获计算图并由后端做算子融合（削减 HBM 中间读写），可选配 CUDAGraphs | 遇到数据依赖 Python 分支会断图（Graph Break），动态形状不当配置会触发反复重编译 |
| **厂商库 / 自定义融合核** | 合并多次发射并在片上 SRAM 完成中间归约／变换，同时降低发射与 HBM 流量 | 开发与跨形状维护成本最高；若外围发射链仍碎，单核极快也换不回整模墙钟收益 |

Graph 捕获保留图内多流并发拓扑，并非把算子强制串行化；静态绑定的是张量虚拟地址与形状元数据，缓冲区内的数值每次重放前均可原位刷新。

## 2. 连贯子图捕获六步法

1. **划定最大连贯稳定边界**：优先捕获跨算子大片段（如整层或半层的 `Norm → 动态统计/QDQ → 投影 GEMM → RoPE → MLP`），避免只把末端小算子做成碎片图导致图间拷贝与包装吃掉收益。将动态增长的 KV Cache 拼接、主机侧 EOS 停止判断与 I/O 留在图外；**值动态但张量形状固定的路由**（如固定容量或设备端排序的 MoE Top-$k$ 路由与分组矩阵乘）仍可整段捕获，历史昇腾 MoE 大图扩展实测可查 `kb-accel-sdk`。
2. **按真实形状分桶预建状态**：按调用方、设备、执行流及真实高频形状（含必要尾批）预分配输入／输出静态槽位，不为假想形状全集预先建图。
3. **经真实生产入口暖机捕获**：先完成一次性算子 JIT，再通过实际生产调用链（例如完整的 `model.generate` Decode 路径，而非手造的简化 Teacher 张量，以免漏掉真实的 `position_ids` 广播或 `attention_mask` 步长）完成暖机与录制。
4. **变值输入与上下文复写校验**：喂入多组不同真实样本，校验输出数值、动态统计量随新输入实时更新而非误读静态槽位旧值。多段图串接或复用固定 KV 槽位时，做 `样本 A → 样本 B → 样本 A` 交叉重放，确认掩码与缓存完整刷新。
5. **跨推理上下文写权限管理**：在 `torch.inference_mode()` 下创建的张量即使退出到 `torch.no_grad()` 仍禁止原位写入（`copy_` 会抛运行时错误）；需跨模式复用的持久 Graph 缓冲区统一在 `with torch.inference_mode(False), torch.no_grad():` 下冷建为普通张量。
6. **冻结后三臂归因测速**：若为通过图捕获移除了热路径诊断断言，须按 `原 Eager`、`同诊断剥离后的 Eager`、`同诊断剥离后的 Graph` 三臂交错测速（计入输入 `copy_` 与必要的输出 `clone()`），把诊断剥离收益与图重放收益分清，并分报冷捕获耗时 $T_{\text{build}}$ 与稳态回本门槛 $N \cdot (T_{\text{eager}} - T_{\text{replay}}) > T_{\text{build}}$。

## 3. `torch.compile` 四层命中核验与离线探针

声称编译加速有效时，分清实际到达了哪一层证据：① Dynamo 前向无意外断图（`TORCH_LOGS=graph_breaks,recompiles`）；② AOTAutograd 正确生成前反向联合图；③ 目标硬件后端实际生成融合核并在设备 Trace 中命中；④ 无 Profiler 正常入口取得端到端净收益。

在具备 PyTorch 的环境中，可用随包探针 [`pytorch_compile_probe.py`](../assets/pytorch_compile_probe.py)（内部采用 `triton.testing.do_bench` / `torch.utils.benchmark.Timer` 计时）快速核验前反向数值一致性与数据依赖断图拦截：

```bash
TORCH_DEVICE_BACKEND_AUTOLOAD=0 TORCH_LOGS=aot_graphs,graph_breaks,recompiles python3 assets/pytorch_compile_probe.py aot_eager
TORCH_DEVICE_BACKEND_AUTOLOAD=0 TORCH_LOGS=output_code,recompiles python3 assets/pytorch_compile_probe.py inductor
```

注意不要盲目将外层手工 Graph Capture 嵌套在内部已自动启用 Graph 的 `torch.compile` 之上；出现跨流或嵌套捕获冲突时，保留单层图控制并实测对比手工子图与编译后端的端到端净收益。

## 4. 常见失效与资源生命周期陷阱

- **静态输出别名覆盖（Output Aliasing）**：Graph 重放返回的是同一静态输出张量引用，下一次 Replay 会原地覆写其内容；下游消费者若需跨步保留结果，必须在消费前显式 `clone()` 并计入耗时。
- **图外引用悬空与设备销毁**：被录制进图内的定标系数或路由表张量必须在整个图生命周期内保持存活引用；多卡环境下销毁图对象前须先同步对应流并切回图所属的 `device` 上下文。
- **Python Hook 静默失效**：Graph 重放直接提交底层硬件任务，录制期间走过的 Python `forward_hook` 或 Python 计数器在重放时不会再次触发；算子覆盖率须通过静态绑定记录、输出数值与设备侧 Trace 硬件任务数互证。
