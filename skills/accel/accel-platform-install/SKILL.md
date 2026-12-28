---
name: accel-platform-install
description: "加速平台系统与用户态运行时（驱动边界、SDK、通信库、LD_LIBRARY_PATH 动态链接闭包）供给与排障方法论。Use when installing, isolating (Docker/Apptainer/Lmod), or debugging CUDA/Ascend/MUSA/ROCm system stacks and missing .so symbols."
---

# Accelerator Platform Install

内核驱动是宿主机内核持有的**全局单例（Host Singleton）**，而驱动 API 桩库、编译工具链、数学/DNN 库与集合通信库都是**可多版本并存的用户态树（Selectable User-Space Tree）**。平台供给的要义是用容器、环境模块或版本化前缀隔离用户态栈，绝不为切换 SDK 版本改写宿主机系统库表，且在启动模型前先用 `ldd` 证伪动态链接闭包。

跨平台生态速查见 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)；摩尔线程 MUSA S5000 用户态供给与排障细则见 [musa.md](references/musa.md)。Python 依赖图锁定交 [`accel-pytorch-python`](../accel-pytorch-python/SKILL.md)，本机挂载与目录清单归宿主机本地档案（见 [`accel-skill-template`](../accel-skill-template/SKILL.md)）。

## Glossary

- **Kernel/User-Space Split（内核态／用户态分离）**：内核模块与固件（`nvidia.ko`、`davinci`、`mtgpu`、`amdgpu` 及 `/dev/*` 设备节点）全机唯一；用户态 SDK（`CUDA Toolkit`、`CANN`、`MUSA Toolkit`、`ROCm`）可按项目按版本并存切换。
- **Provisioning Hierarchy（供给优先级）**：优先 **厂商官方 OCI 容器（`Docker` / 无 root `Apptainer`）** → **集群环境模块（`Lmod`）** → **官方前缀安装器（`--prefix` / `--install-path`）或 `pixi` 用户态 sysroot** → **非 root 归档／`dpkg-deb -x` 离线解包**（仅作裸机无容器时的回退手段）。
- **Dynamic Linker Contract（动态链接契约）**：显式控制 `LD_LIBRARY_PATH` 解析顺序（匹配版本的用户态驱动 API 桩库 → SDK 运行时/DNN/通信库 → `OpenMPI`/`MKL`/`libstdc++` 等底层运行库），禁止向 Python `site-packages` 随意拷入散装 `.so`。

## 1. 只读预检与兼容元组核对

动手前执行只读检查，确认内核驱动健康且无正在运行的计算作业受扰：

```bash
uname -a && cat /etc/os-release
lspci -nn | grep -iE 'nvidia|3d|display|accelerator|musa|huawei|amd'
lsmod | grep -E 'nvidia|davinci|mtgpu|amdgpu|metax'
```

1. **严守驱动变更窗口**：有计算任务或容器占用设备时，绝不升级、卸载或 `modprobe -r` 重载内核模块。SMI 工具（`nvidia-smi`/`npu-smi`/`mthreads-gmi`/`rocm-smi`）正常仅证明内核驱动与管理库可用，不代表用户态 SDK 或 PyTorch wheel ABI 匹配。
2. **锁定兼容元组**：对照 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md) 与厂商发行说明，一次锁定 `(GPU 型号/架构, 内核驱动, 用户态驱动桩库, SDK/Toolkit, DNN 库, 型号匹配的集合通信库, Python ABI, torch/后端包)`。

## 2. 按隔离杠杆选择供给机制

| 供给方式 | 适用场景 | 关键执行要点 |
| --- | --- | --- |
| **OCI 容器（`Docker` / `Apptainer`）** | 云主机、支持无 root `Apptainer` 的 HPC 集群（首选） | 直接拉取 NGC、`quay.io/ascend/cann`、ROCm 或厂商镜像；透传设备节点（`--gpus all`、`apptainer exec --nv/--rocm` 或 `--bind /dev/davinci*`），宿主机只需内核驱动。 |
| **Environment Modules（`Lmod`）** | 已部署集中式工具链的共享裸机集群 | 通过 `module avail` / `module load` 声明式切换 `PATH` 与 `LD_LIBRARY_PATH`，避免手工拼接路径。 |
| **官方 `--prefix` + `pixi`** | 无容器权限但官方安装器支持自定义用户目录 | 用 `--prefix`/`--install-path` 装入 `$HOME/opt/<vendor>/<version>`；缺 `OpenMPI`/`MKL`/新版 `libstdc++` 时用 `pixi` 在用户态提供 C/C++ 运行库。 |
| **非 root 包解包（`dpkg-deb -x`）** | 仅提供 `.deb`/`.rpm` 且无 root、无容器的裸机回退 | 先校验仓库 GPG 签名与包哈希，剔除内核驱动/DKMS 包后解包至临时目录，再迁入版本化用户态前缀（MUSA 完整流程见 [musa.md](references/musa.md)）。 |

## 3. 环境变量契约与动态库闭包审计

将用户态栈激活固化为显式 `env.sh` 或 `Lmod` modulefile，不把关键 SDK 变量藏进 Conda activate 隐式钩子：

```bash
export SDK_HOME="$VENDOR_ROOT/$SDK_VERSION"
export PATH="$SDK_HOME/bin${PATH:+:$PATH}"
export LD_LIBRARY_PATH="$DRIVER_STUB_LIB:$SDK_HOME/lib64:$SDK_HOME/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
```

- **可见卡隔离**：按平台设置专有设备可见变量（`CUDA_VISIBLE_DEVICES`、`ASCEND_RT_VISIBLE_DEVICES`、`MUSA_VISIBLE_DEVICES`、`HIP_VISIBLE_DEVICES`），非 CUDA 原生后端不依赖 `CUDA_VISIBLE_DEVICES` 限卡。
- **附加子栈显式加载**：存在独立推理加速子包时（如昇腾 `vllm-ascend` 依赖 NNAL 的 `libatb.so`），运行前须同时加载主 SDK 与子栈 `set_env.sh`。
- **`ldd` 全链路排障**：用 `python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))'` 定位虚拟环境目录，对 SDK 核心库、`torch/lib/*.so` 及厂商后端 `.so` 执行 `ldd ... | awk '/not found/'`。

| 高频动态链接与运行时症状 | 根因定位 | 标准处置 |
| --- | --- | --- |
| `cannot open shared object file`（如 `libmpi.so.40`、`libatb.so`） | 缺少底层 C/C++ 运行库或未加载厂商子栈环境脚本 | 用 `pixi`／系统包补齐运行库或加载对应 `set_env.sh`，并对新库二次跑 `ldd` |
| `undefined symbol`（DNN 库、数学库或 `iJIT_NotifyEvent`） | `LD_LIBRARY_PATH` 跨版本混载，或 MKL/OpenMPI SONAME 相同但符号 ABI 不兼容 | 将同代驱动桩库与 SDK 目录置顶，锁定与 wheel 编译期一致的 MKL/MPI 版本 |
| SMI 工具可见卡，但用户态查询失败或进程报无设备 | 容器未挂载全套 `/dev/*` 节点、权限组缺失或内核/用户态大版本越界 | 核查设备节点权限（`video`/`render`/`HwHiAiUser`）、容器 `--device` 透传与驱动兼容下限 |
| 扩展报 `compiled using NumPy 1.x cannot be run in NumPy 2.x` | 厂商预编译 C++ 扩展针对 NumPy 1.x ABI 构建 | 在项目环境显式约束 `numpy<2`（如 `numpy==1.26.4`） |

## 4. 系统验证阶梯（Done when）

按风险从低到高逐级放行，回滚只需切换容器标签、`Lmod` 模块或版本化前缀目录，不污染宿主机系统包数据库。L3 单卡通用验证片段：

```bash
python3 - <<'PY'
import torch
if hasattr(torch, "accelerator"):  # PyTorch 2.6+
    assert torch.accelerator.is_available(), "Accelerator runtime unavailable"
    dev, sync = torch.device(torch.accelerator.current_accelerator().type, 0), torch.accelerator.synchronize
else:  # PyTorch 2.4–2.5 vendor forks
    mod = next((k for k in ("npu", "musa", "cuda") if hasattr(torch, k) and getattr(torch, k).is_available()), None)
    assert mod is not None, "Accelerator runtime unavailable"
    dev, sync = torch.device(mod, 0), getattr(torch, mod).synchronize
x = torch.randn(128, 128, device=dev, dtype=torch.bfloat16)
with torch.amp.autocast(device_type=dev.type, dtype=torch.bfloat16):
    y = x @ x
sync()
print("L3 ok:", dev, torch.__version__, y.shape, y.dtype)
PY
```

- [ ] **L1 工具链就绪**：厂商编译器、版本查询工具与通信库版本命令返回预期版本行。
- [ ] **L2 动态链接干净**：`ldd` 扫描 SDK 运行库、`torch/lib/libtorch_global_deps.so` 及厂商后端扩展库，零 `not found`、零跨版本混载。
- [ ] **L3 单卡算子与同步**：最小 Python 脚本完成张量分配、`bfloat16`/`float16` 矩阵乘、`torch.amp.autocast` 及设备 `synchronize()`。
- [ ] **L4–L6 通信与短负载**：空闲设备上通过单进程集合通信初始化（L4）、双进程 `torchrun` `all_reduce`（L5）及真实应用短冒烟（L6）。

## Rejected framings

- **凭 SMI 命令正常就跳过 `ldd` 直接跑大模型**：`nvidia-smi`、`npu-smi` 或 `mthreads-gmi` 只覆盖内核驱动与管理接口，无法发现 DNN 库缺件、`libmpi`/`libmkl` 符号不兼容或用户态 `libmusa`/`acl` 版本错位。
- **把散装 `.so` 拷进 `site-packages` 掩盖报错**：手工塞库会破坏版本升级与排障可复现性，所有共享库均应通过版本化目录与 `LD_LIBRARY_PATH`／`Lmod`／容器层声明。
- **在 `SKILL.md` 内就地覆写单平台安装流水**：跨平台方法论保持不变，具体厂商包名与命令归入 `references/<vendor>.md`（如 [musa.md](references/musa.md)），单台机器路径归入宿主机本地档案。
