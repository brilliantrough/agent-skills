---
name: accel-pytorch-code-porting
description: "跨加速平台 PyTorch 代码移植与数值验收：面向 PyTorch 2.6+ torch.accelerator HAL 与统一 AMP/DDP 编程，将专用算子收敛于单一 Seam。Use when porting CUDA code to Ascend/MUSA/ROCm or debugging cross-backend numerical divergence."
---

# Accelerator PyTorch Code Porting

跨加速平台移植的核心不是到处堆砌 `if device == "musa": ... elif "npu":` 分支或复制整棵模型目录树，而是**主干代码面向 PyTorch 2.6+ 原生硬件抽象层（`torch.accelerator` HAL）编程（2.4–2.5 旧后端用窄 `getattr(torch, dev_type)` 兼容），并将无法通用的厂商融合算子隔离在单一窄接缝（Kernel Seam）之后**。

跨平台生态支持矩阵见 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)；摩尔线程 MUSA（`torch_musa` / `torchada` / `MUSAExtension`）移植与数值排障细则见 [musa.md](references/musa.md)。Python 依赖安装归 [`accel-pytorch-python`](../accel-pytorch-python/SKILL.md)，系统动态库归 [`accel-platform-install`](../accel-platform-install/SKILL.md)。

## Glossary

- **Hardware Abstraction Layer（`torch.accelerator` HAL）**：PyTorch 2.6+ 内置的厂商中立运行时接口（显存统计接口为 2.7+），统一管理设备探测、流同步与设备切换，并配合 PyTorch 2.4+ 统一的 `torch.amp` 与 `torch.distributed.get_default_backend_for_device()` 消除平台硬编码。
- **Zero-Code Transfer Shim（零改码迁移垫片）**：厂商官方提供的运行时 API 映射层（如昇腾 `torch_npu.contrib.transfer_to_npu`、摩尔线程 `torchada`），仅在入口处导入一次即可拦截常见 `torch.cuda`/`nccl` 调用。
- **Kernel Seam（算子接缝）**：封装自定义 C++/DSL 算子（Triton、TileLang、`CUDAExtension`、`MUSAExtension`、AscendC）的唯一模块接口，同时保留纯 PyTorch eager 参考路径用于逐层数值对齐。

## 1. 四级迁移选型阶梯（Adopt Before Hand-Rolling）

动代码前先用 `rg 'torch\.cuda|\.cuda\(|nccl|CUDA_VISIBLE_DEVICES|PYTORCH_CUDA_ALLOC_CONF|CUDAExtension|flash_attn|bitsandbytes|xformers|triton'` 盘点耦合点，按以下优先级选型：

1. **PyTorch 2.6+ 原生 `torch.accelerator` + 统一 `torch.amp`（2.4+）/ `torch.distributed`（首选）**：适用于所有长期维护的自有训练、推理与评测代码，一套主干同时兼容 CUDA、Ascend NPU、MUSA、ROCm、XPU 与 CPU（若国产卡分支仍基于 PyTorch 2.4–2.5，仅在初始化处对设备模块做一次 `getattr(torch, dev_type)` 回退）。
2. **框架原生多后端层（HuggingFace `accelerate` / `vLLM` / `SGLang` 插件）**：项目已构建在 `Accelerator()` 或成熟推理引擎上时直接复用，仅需核查 `device_map="auto"`、量化加载器与自定义 hook 是否含硬编码 CUDA 分支。
3. **官方零改码迁移垫片（`transfer_to_npu` / `torchada`）**：适用于改动成本高昂的大型遗留第三方 CUDA 仓库；仅在 CLI 主入口顶部按条件导入，仍须执行完整的反向与数值验收。
4. **单一 Kernel Seam + 纯 PyTorch Eager 对照**：遇到无跨平台实现的 CUDA 专属扩展（`flash_attn`、`bitsandbytes`、`.cu` 算子）时，在一个独立算子模块内接入厂商算子（如 `torch_npu.npu_grouped_matmul`、MUSA `MATE`、平台 Triton/TileLang），并保留 eager 回退路径。

## 2. CUDA → PyTorch 2.6+ 原生 HAL 标准映射表

| 旧版 CUDA 硬编码写法 | PyTorch 2.6+ 原生跨平台写法 | 契约说明 |
| --- | --- | --- |
| `torch.cuda.is_available()` | `torch.accelerator.is_available()` | 2.6+ 统一探测当前激活的硬件后端（CUDA/NPU/MUSA/ROCm/XPU）。 |
| `torch.device("cuda", rank)` / `x.cuda()` | `acc = torch.accelerator.current_accelerator()`；`dev = torch.device(acc.type, rank)`；`x.to(dev)` | 无加速器时回退 `torch.device("cpu")`。 |
| `torch.cuda.device_count()` / `set_device(i)` | `torch.accelerator.device_count()` / `torch.accelerator.set_device_index(i)` | 进程内一律按 `LOCAL_RANK` 使用逻辑序号 `0..N-1`。 |
| `torch.cuda.synchronize()` | `torch.accelerator.synchronize()` | 异步计时与显存采样前后必调（2.4–2.5 用 `getattr(torch, dev.type).synchronize()`）。 |
| `torch.cuda.max_memory_allocated()` | `torch.accelerator.max_memory_allocated()` | PyTorch 2.7+ 原生支持；2.4–2.6 经 `getattr(torch, dev.type).max_memory_allocated()` 读取。 |
| `torch.cuda.amp.autocast(...)` / `GradScaler()` | `torch.amp.autocast(device_type=dev.type, dtype=...)` / `torch.amp.GradScaler(device=dev.type)` | PyTorch 2.4+ 已统一；移植初期保持原科学精度配方（如 `bfloat16`）不变。 |
| `dist.init_process_group("nccl")` | `dist.init_process_group(dist.get_default_backend_for_device(dev))` | 自动解析 `nccl`、`hccl`、`mccl`、`rccl`。 |

- **按需延迟加载后端**：部分旧版厂商包未注册 `autoload` 入口时，仅在主入口用 `importlib.util.find_spec("torch_npu")` 按存在性导入，避免破坏纯 CUDA/CPU 环境。
- **可见卡归调度器所有**：启动脚本设置对应平台的 `<VENDOR>_VISIBLE_DEVICES`，Python 业务进程内部不覆写物理卡映射，也不假定 `PYTORCH_CUDA_ALLOC_CONF` 对非 CUDA 分配器生效。

标准无分支跨平台初始化与移植单步冒烟范式（仅用于 1–3 步移植核验；正式训练热循环勿留每步 `isfinite` / `synchronize` / `float` 同步回读）：

```python
import os
import torch
import torch.distributed as dist


def init_runtime() -> torch.device:
    local_rank = int(os.environ.get("LOCAL_RANK", "0"))
    if not torch.accelerator.is_available():
        return torch.device("cpu")
    acc = torch.accelerator.current_accelerator()
    torch.accelerator.set_device_index(local_rank)
    device = torch.device(acc.type, local_rank)
    if "RANK" in os.environ and not dist.is_initialized():
        dist.init_process_group(backend=dist.get_default_backend_for_device(device))
    return device


def smoke_train_step(model: torch.nn.Module, optimizer: torch.optim.Optimizer, x: torch.Tensor, device: torch.device) -> float:
    optimizer.zero_grad(set_to_none=True)
    with torch.amp.autocast(device_type=device.type, dtype=torch.bfloat16):
        loss = model(x).float().square().mean()
    loss.backward()
    grad_norm = torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
    if not torch.isfinite(grad_norm):
        raise FloatingPointError(f"Non-finite grad_norm before step: {grad_norm}")
    optimizer.step()
    torch.accelerator.synchronize()
    return float(loss)
```

## 3. 分阶段数值定位与分布式验收（Done when）

前向跑通不代表反向梯度或优化器状态正确。遇到跨平台异常时先按故障边界二分缩小最小复现（导入/动态库 → 张量分配 → 不支持算子/dtype/stride → 前向发散 → 反向 `NaN` → 梯度裁剪/AMP 缩放 → 集合通信卡死 → 重载不一致），并逐关放行：

1. **注意力与融合算子显式记录**：若目标平台的 `SDPA`/FlashAttention 在特定模型反向出现 `NaN`，必须在 `from_pretrained(..., attn_implementation="eager")` **构造模型前**显式指定实现并记录实际解析的子模块类型，不在模型实例化后半途篡改属性。
2. **单步五点有限性检查**：固定输入与随机种子，依次校验前向输出/loss 有限 → 反向梯度有限 → `clip_grad_norm_` 裁剪前范数有限（非有限时在 `optimizer.step()` 前直接中止）→ 优化器更新后权重与动量有限 → 保存检查点并在新进程重载一致。
3. **两卡先行再扩规模**：先在空闲双卡跑通 `torchrun` 集合通信与 1–3 步真实微批，再放行 8 卡/多机 FSDP、张量并行或性能剖析（计时必须在 `torch.accelerator.synchronize()` 包裹下同时记录 allocated 与 reserved 峰值显存）。

- [ ] 源码检索确认无新增手搓多平台 `if/elif` 包装器，且原有 CUDA 路径在共享代码中保持完好。
- [ ] 单卡前向、反向、梯度裁剪、优化器步进及检查点新进程重载全部数值有限且可复现。
- [ ] 注意力后端与自定义算子接缝（或 eager 回退）已显式记录，双卡集合通信在扩卡前已实测通过。

## Rejected framings

- **手搓一套 `if device == "musa": ... elif "cuda":` 设备工具类**：PyTorch 2.6+ 的 `torch.accelerator`、2.4+ 的 `torch.amp` 与 `get_default_backend_for_device()` 已原生覆盖通用操作，重复封装只会制造浅模块。
- **全仓全局字符串替换 `"cuda"`**：机械替换会改坏真正的 NVIDIA 专用分支、CUDA 扩展编译脚本与历史检查点元数据。
- **把“程序退出码为 0”当成跨平台数值等价**：低精度算子舍入、SDPA 反向溢出或集合通信规约差异只能通过分阶段有限性与参考后端对齐发现。
