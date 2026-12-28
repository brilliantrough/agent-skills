---
name: accel-pytorch-python
description: "加速平台 PyTorch Python 环境管理：用 uv 分裂视野索引绑定锁定厂商 torch/后端/triton 预编译包并与公共 PyPI 生成可复现锁表。Use when creating or repairing CUDA/Ascend/MUSA/ROCm Python environments or resolving wheel ABI and triton shadowing conflicts."
---

# Accelerator PyTorch Python Packaging

加速平台 Python 环境的核心模型是**分裂视野依赖图（Split-Horizon Dependency Graph）**：含硬件二进制或底层补丁的包（`torch`、`torch_<vendor>`、平台版 `triton`、厂商算子库）必须显式绑定到厂商索引并免疫传递依赖篡改，而纯 Python 与设备无关库从公共 PyPI 解析并写入同一份可复现锁表（`uv.lock`）。

各平台索引与生态矩阵查 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)；摩尔线程 MUSA `uv` 配置与包族路由示例见 [musa.md](references/musa.md)。用户态 SDK 与动态库路径交 [`accel-platform-install`](../accel-platform-install/SKILL.md)，业务代码迁移交 [`accel-pytorch-code-porting`](../accel-pytorch-code-porting/SKILL.md)。

## Glossary

- **Split-Horizon Index Pinning（分裂视野索引绑定）**：在 `pyproject.toml` 将厂商索引声明为 `explicit = true`，通过 `[tool.uv.sources]` 仅将指定硬件包路由至厂商源，杜绝跨源抢高版本。
- **Transitive Dependency Override（`override-dependencies` 传递依赖覆写）**：在 `[tool.uv]` 强制锁定 `torch`、平台 `triton` 等核心包版本，防止 `vllm`、`accelerate`、`timm` 等下游包将公共 PyPI 的 CUDA 版 `torch` 或 `nvidia-*` 拉入环境。
- **PEP 440 Local Version Identifier（本地版本标识符）**：wheel 版本尾部的 `+cu124`、`+musa5.2.0`、`+metax` 或 `.post4` 标签，用于核验当前生效的是否为硬件适配构建。
- **Namespace Shadowing（同名命名空间遮蔽）**：厂商 `triton` 分支（如 `triton-ascend` 或同名 `Triton-MUSA`）与上游 `triton` 共存占同一 `triton` 导入路径，导致算子装饰器静默失效或缺后端子模块。

## 1. 实查锁定版本矩阵行

建环境前先确认宿主机用户态 SDK 版本与目标 Python ABI（`cp310`–`cp313`、`x86_64`/`aarch64`），对照 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md) 实查厂商索引的 `/simple/` 文件列表（公共镜像站的 JSON 元数据常滞后数月，以实际 `.whl` 文件名为准）：

```bash
uv python list
python3 -m pip index versions torch --index-url "$VENDOR_PIP_INDEX"
```

一次选齐完整兼容行：`(Python ABI, User-Space SDK, torch, torch_<vendor>, torchvision/torchaudio, 平台版 triton)`。接入第三方项目的 `requirements.txt` 前，先剥离 `nvidia-*`、`nccl`、CUDA 版 `triton`/`flash-attn`/`xformers`/`bitsandbytes` 等平台互斥项。

## 2. 主流程：`uv` 声明式分裂视野绑定

用 `uv venv --python <ver>` 初始化环境，在 `pyproject.toml` 一次性声明双源边界与传递依赖保护：

```toml
[project]
name = "accel-workload"
version = "0.1.0"
requires-python = "==3.11.*"
dependencies = [
  "torch==2.10.0",
  "torch-npu==2.10.0.post4",
  "triton-ascend",
  "transformers>=4.48",
  "accelerate>=1.2",
  "safetensors",
]

[[tool.uv.index]]
name = "vendor"
url = "https://mirrors.huaweicloud.com/ascend/repos/pypi"
explicit = true

[tool.uv.sources]
# 仅将需从厂商源获取的硬件二进制包显式指派给 vendor（MUSA 完整配置见 references/musa.md）
triton-ascend = { index = "vendor" }

[tool.uv]
override-dependencies = [
  "torch==2.10.0",
]
```

执行 `uv lock && uv sync` 完成解析与安装。遇到 `triton-ascend` 等与上游 `triton` 互斥的包族时，确保依赖图中只存在厂商包；若历史环境曾混装两者，必须同时卸载干净后再同步，防止残留文件触发 Namespace Shadowing。

**传统 `pip` 回退路径（仅限无 `uv` 或厂商自定义源元数据损坏时）**：部分专用源在解析传递依赖时会返回错误包名；此时先用 `python3 -m pip install --no-deps --index-url "$VENDOR_PIP_INDEX"` 精确安装硬件包集合，再从公共 PyPI 补齐纯 Python 依赖并以 `python3 -m pip check` 校验闭包。

## 3. 动态链接与计算验证（Done when）

用标准库 `sysconfig` 定位 `site-packages`（不硬编码 `$CONDA_PREFIX`），依次检验包元数据、C++ 动态库与设备混合精度计算：

```bash
PURELIB="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"
ldd "$PURELIB"/torch/lib/libtorch_global_deps.so | awk '/not found/'
python3 - <<'PY'
import importlib.metadata as meta, torch
print("torch:", meta.version("torch"))
if hasattr(torch, "accelerator"):  # PyTorch 2.6+
    assert torch.accelerator.is_available(), "No active accelerator"
    dev = torch.device(torch.accelerator.current_accelerator().type, 0)
    sync = torch.accelerator.synchronize
else:  # PyTorch 2.4–2.5 vendor forks
    mod_name = next((k for k in ("npu", "musa", "cuda") if hasattr(torch, k) and getattr(torch, k).is_available()), None)
    assert mod_name is not None, "No active accelerator"
    dev, sync = torch.device(mod_name, 0), getattr(torch, mod_name).synchronize
x = torch.randn(64, 64, device=dev, dtype=torch.bfloat16)
with torch.amp.autocast(device_type=dev.type, dtype=torch.bfloat16):
    y = x @ x
sync()
print("verified:", dev, y.shape, y.dtype)
PY
```

- [ ] `uv pip list`（或 `pip show`）确认 `torch` 与后端包版本精确配对、保留预期 PEP 440 本地版本后缀，且非 CUDA 环境中零 `nvidia-*` 包混入。
- [ ] `triton` 命名空间唯一，无上游 `triton` 与厂商分支并存遮蔽。
- [ ] 基于 `sysconfig.get_path("purelib")` 的 `ldd` 扫描零 `not found`，单卡 `bfloat16` `matmul` + `autocast` + `synchronize()` 及空闲双卡集合通信冒烟通过。

## Rejected framings

- **把厂商源设为全局默认 `index-url` 或开启 `--extra-index-url` / `unsafe-best-match`**：多源比大小会让解析器随时用公共 PyPI 的新版本号覆盖厂商 `+musa`/`+metax` 构建，或从滞后的厂商镜像拉取陈旧纯 Python 库。
- **不审 `requirements.txt` 直接整表安装 CUDA 项目依赖**：一行未过滤的 `torch>=2.4`、`triton` 或 `bitsandbytes` 就会破坏已配平的硬件后端栈。
- **在脚本中写死 `$CONDA_PREFIX/lib/python*/site-packages`**：`uv venv`、容器系统环境与 `pixi` 均不保证存在 `$CONDA_PREFIX`，统一用 `sysconfig.get_path("purelib")` 查询。
