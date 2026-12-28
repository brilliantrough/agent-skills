# Moore Threads MUSA 代码移植与排障参考（`torch_musa` / MTT S5000）

本参考补充 [`accel-pytorch-code-porting`](../SKILL.md) 在摩尔线程 MUSA 平台上的运行时语义、自定义扩展接口、`torchada` 迁移垫片边界与数值比对工具。

## 1. 运行时自检与 MUSA 设备语义

改代码或跑实验前，先在不加载大模型的前提下核实当前环境：

```bash
mthreads-gmi && musaInfo && mcc --version
python3 - <<'PY'
import importlib.metadata as meta, torch
print("torch:", torch.__version__, "torch_musa:", meta.version("torch-musa"))
print("accelerator:", torch.accelerator.current_accelerator(), "available:", torch.accelerator.is_available())
print("musa count:", torch.musa.device_count() if hasattr(torch, "musa") else 0)
print("mccl:", torch.distributed.is_backend_available("mccl"))
PY
```

- **自动注册与跨平台安全导入**：官方 MUSA 版 `torch` 在导入时会自动注册 `musa` 后端（支持 `torch.accelerator` 与 `torch.musa`）；共享跨平台代码避免顶层无条件 `import torch_musa`，以免在无该包的纯 CUDA/CPU 环境报错。
- **设备与后端标识**：MUSA 张量的 `tensor.device.type == "musa"`；集合通信后端为 `"mccl"`；底层算子库开关位于 `torch.backends.mudnn`（而非 `torch.backends.cudnn`）。
- **设备可见性与分配器**：宿主机限卡必须用 `MUSA_VISIBLE_DEVICES=0,1`（`CUDA_VISIBLE_DEVICES` 与 `PYTORCH_CUDA_ALLOC_CONF` 对原生 MUSA 进程不生效）。

## 2. 注意力反向数值与 HuggingFace 实证边界

- **SDPA 反向 `NaN` 实证案例**：在 MTT S5000 / MUSA 5.2 / PyTorch 2.9.1 栈上，`Qwen3.5-2B` 二值化量化感知训练（QAT）使用 `transformers` 默认 SDPA 时在注意力反向传播产生 `NaN` 梯度；同配置、同种子在**模型构造前**指定 `attn_implementation="eager"` 后稳定跑通。
- **局部隔离原则**：既不在模型实例化后只改子模块属性，也不将该案例泛化为“所有 MUSA SDPA 均不可用”；切换新模型或新 SDK 时独立验证前反向有限性。
- **生态组件核验**：优先使用 `torch.optim.AdamW`（`adamw_torch`）；`device_map="auto"`、量化加载器、`bitsandbytes`、`flash-attn`、`MATE` 与 Triton 算子必须先确认当前环境已装有匹配的 MUSA 构建版本。

## 3. 自定义算子扩展（`MUSAExtension`）与 `torchada` 垫片

### 原生 `MUSAExtension`

需要将 `.cu` 算子正式移植为 `.mu` 源码（经 `mcc` 编译）时，在 `Kernel Seam` 模块中使用 `torch_musa` 扩展构建器（可用 `torch_musa.utils.simple_porting` 或 `musa-converter` 辅助初转，但必须人工复核架构宏 `sm_XX`、`at::cuda`、`c10::cuda` 与内联汇编）：

```python
from setuptools import setup
from torch_musa.utils.musa_extension import BuildExtension, MUSAExtension

setup(
    ext_modules=[
        MUSAExtension(
            "custom_ops",
            sources=["bindings.cpp", "kernel.mu"],
            extra_compile_args={"cxx": ["-O3"], "mcc": ["-O2"]},
        )
    ],
    cmdclass={"build_ext": BuildExtension},
)
```

### `torchada` 零改码垫片适用边界

维护大型外部 CUDA 代码库时，可在主入口早于所有 CUDA 扩展辅助模块导入 `torchada`：

```python
import torch

if getattr(torch.version, "musa", None) is not None:
    import torchada  # 必须早于下游 CUDA 模块导入
```

使用前核实三项边界：
1. `torch.cuda.is_available()` 在 `torchada` 下仍故意保持 `False`，且经转译的 `torch.device("cuda")` 实际产生的张量 `.type` 为 `"musa"`；
2. `torchada` 编译期自动移植可能会**原地改写**工作树中的 `.cu` 源文件，必须在干净的一次性副本或隔离 worktree 中构建；
3. 垫片跑通不免除算子与反向梯度的参考后端数值对齐。

## 4. `torch_musa` 逐算子数值定位工具

出现前反向发散或精度退化时，在单卡或 `rank 0` 的有界步数内启用 `torch_musa.utils.compare_tool` 定位首个异常算子：

```python
from torch_musa.utils.compare_tool import CompareWithCPU, NanInfTracker, open_module_tracker

open_module_tracker(model)
with NanInfTracker():
    run_one_step(model)

with CompareWithCPU(atol=1e-3, rtol=1e-3, target_op=["torch.ops.aten.addmm"]):
    run_one_step(model)
```

一手参考：
- `torch_musa` 主仓：<https://github.com/MooreThreads/torch_musa>
- 移植与调试工具文档：<https://github.com/MooreThreads/torch_musa/blob/main/torch_musa/utils/README.md>
- `torchada` 仓库：<https://github.com/MooreThreads/torchada>
