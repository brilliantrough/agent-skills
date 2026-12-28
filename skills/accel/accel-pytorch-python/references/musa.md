# Moore Threads MUSA Python 与 `uv` 依赖绑定参考

本参考给出摩尔线程 MUSA 平台（以 MUSA 5.2 用户态栈为基准）在 [`accel-pytorch-python`](../SKILL.md) 分裂视野模型下的索引配置、包族路由与排障对照。装包前须先按 [`accel-platform-install`](../../accel-platform-install/SKILL.md) 备妥匹配版本的 MUSA Toolkit、`muDNN`、`MCCL` 与 `libmusa.so.1`。

## 1. 包族路由表（厂商源 vs 公共源 vs 源码分支）

摩尔线程索引 `https://dl.mthreads.com/repo/api/pypi/pypi/simple` 同时混有硬件专用 wheel 与普通开源包镜像；**包出现在厂商索引中不代表应从厂商源拉取**，严格按二进制耦合关系路由：

| 包族类别 | 代表包名 | 指定来源与约束 |
| --- | --- | --- |
| **核心硬件栈** | `torch`、`torch-musa`、`torchvision`、`torchaudio` | **摩尔线程索引**（`explicit = true`）；`torch` 与 `torch-musa` 版本须精确一致，带 `+musa5.2.0` 等对应 SDK 标签。 |
| **编译器与算子库** | `triton`（即 Triton-MUSA）、`tilelang_musa`、`mate`、`vllm_musa`、`flash_attn_3`、`flash_mla`、`deep-gemm`、`sageattention`、`liteccl_ops` | **摩尔线程索引或官方 MUSA 构建**；注意 Triton-MUSA 的发行包名即为 `triton`，严防公共源同名包遮蔽。 |
| **设备无关通用库** | `transformers`、`accelerate`、`datasets`、`huggingface-hub`、`safetensors`、`scipy`、`pydantic` | **公共 PyPI 源**；`torch_musa` 上游已对接 `transformers`/`accelerate`，但具体模型融合算子仍须实测。 |
| **厂商维护源码分支** | 特定分支的 `pytorch3d`、`pytorch_sparse`、`pytorch_scatter`、`pytorch_cluster`、部分 Lightning 分支 | **MooreThreads GitHub 对应 fork**；仅在业务确有依赖时按其分支说明构建。 |

## 2. `uv` 分裂视野 `pyproject.toml` 模板

先向厂商源实查当前 SDK 对应的可用 wheel 版本与 Python ABI（如 `cp310`、`cp312`）：

```bash
export MUSA_PIP_INDEX="https://dl.mthreads.com/repo/api/pypi/pypi/simple"
python3 -m pip index versions torch --index-url "$MUSA_PIP_INDEX"
python3 -m pip index versions torch_musa --index-url "$MUSA_PIP_INDEX"
python3 -m pip index versions triton --index-url "$MUSA_PIP_INDEX"
```

在项目 `pyproject.toml` 中将 `mthreads` 设为显式索引并用 `override-dependencies` 锁死版本行（以下版本号为 MUSA 5.2 `cp312` 已验证示例行，跨 SDK 版本须重查）：

```toml
[project]
name = "musa-project"
version = "0.1.0"
requires-python = "==3.12.*"
dependencies = [
  "torch==2.9.1+musa5.2.0",
  "torch-musa==2.9.1",
  "torchvision==0.24.1.post1+musa5.2.0",
  "torchaudio==2.9.1+musa5.2.0",
  "triton==3.6.0",
  "numpy==1.26.4",
  "transformers",
  "accelerate",
  "safetensors",
]

[[tool.uv.index]]
name = "mthreads"
url = "https://dl.mthreads.com/repo/api/pypi/pypi/simple"
explicit = true

[tool.uv.sources]
torch = { index = "mthreads" }
torch-musa = { index = "mthreads" }
torchvision = { index = "mthreads" }
torchaudio = { index = "mthreads" }
triton = { index = "mthreads" }

[tool.uv]
override-dependencies = [
  "torch==2.9.1+musa5.2.0",
  "triton==3.6.0",
  "numpy==1.26.4",
]
```

## 3. 运行时环境变量与验证脚本

导入 `torch` 前必须已加载同代 MUSA 用户态路径（`MUSA_DRIVER_LIB_DIR` 位于 `$MUSA_HOME/lib` 之前）：

```bash
PURELIB="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"
ldd "$PURELIB"/torch_musa/lib/libmusa_python.so.* | awk '/not found/'
ldd "$PURELIB"/torch/lib/libtorch_global_deps.so | awk '/not found/'

MUSA_VISIBLE_DEVICES=0 python3 - <<'PY'
import torch, torch_musa
print("torch:", torch.__version__, "torch_musa:", torch_musa.__version__)
assert torch.musa.is_available()
x = torch.randn(64, 64, device="musa", dtype=torch.bfloat16)
with torch.amp.autocast(device_type="musa", dtype=torch.bfloat16):
    y = x @ x
torch.musa.synchronize()
print("ok:", y.shape, y.dtype)
PY
```

## 4. MUSA Python 层高频故障对照

| 症状 | 原因 | 处置方式 |
| --- | --- | --- |
| `torch.__version__` 丢失 `+musa` 后缀或出现 `nvidia-*` 包 | 下游依赖从公共 PyPI 拉取了 CUDA 版 `torch` | 在 `pyproject.toml` 补齐 `[tool.uv.sources]` 与 `override-dependencies`，重新 `uv sync`。 |
| `@triton.jit` 装饰器退化或报缺 MUSA 后端模块 | 公共 PyPI 上游 `triton` 覆盖了厂商 `Triton-MUSA` | 卸载环境中所有 `triton`，将 `triton` 显式绑定到 `mthreads` 索引重装。 |
| `torch.musa.is_available()` 为 `False` | `MUSA_VISIBLE_DEVICES` 未设，或 `LD_LIBRARY_PATH` 加载了异代 `libmusa.so.1` | 先跑 `musaInfo` 校验 C++ 用户态，再用 `ldd` 检查 `libmusa_python.so` 命中的 `libmusa.so.1`。 |
| 扩展报 `A module that was compiled using NumPy 1.x cannot be run in NumPy 2.x` | MUSA 预编译 wheel 针对 NumPy 1.x 构建 | 约束 `numpy<2`（如 `numpy==1.26.4`）。 |
