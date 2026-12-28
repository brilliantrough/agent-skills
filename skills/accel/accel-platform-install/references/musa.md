# Moore Threads MUSA 系统与用户态供给参考（MTT S5000 / Ubuntu 22.04 x86_64）

本参考提供摩尔线程 MUSA 平台（以 MUSA 5.2 / MTT S5000 / Ubuntu 22.04 x86_64 为已验证基准）的可迁移用户态供给、环境变量契约与动态库排障细则。单台服务器的实际挂载路径与已装环境名写入宿主机本地档案，不写入本文件。

## 1. 内核态与用户态组件边界

- **宿主机内核态（全局唯一）**：`mtgpu` 内核模块、GPU 固件与 `/dev/musa*` 设备节点。切勿在有 GPU 进程运行时升级或重载 `mtgpu`。
- **可并存用户态栈**：
  - 用户态驱动 API 库 `libmusa.so.1`（来自 `libmthreads-compute`，类似 `libcuda.so.1`）；
  - MUSA Toolkit 与运行时 `libmusart.so`、数学库（`muBLAS`、`muFFT`、`muSPARSE`、`muSOLVER`）；
  - 深度学习算子库 `muDNN`（如 `libmudnn3-musa-5-2`）；
  - **按卡型分包**的集合通信库 `MCCL`（MTT S5000 必须选 `mccl-s5000`，不可混用 S4000 包）；
  - 编译器与诊断工具：`mcc`、`musaInfo`、`musa_version_query`、`mccl_version`。

官方资料入口：
- 安装指南：`https://docs.mthreads.com/musa-sdk/musa-sdk-doc-online/install_guide`
- SDK 下载：`https://developer.mthreads.com/sdk/download/musa`
- `torch_musa` 仓库与矩阵：`https://github.com/MooreThreads/torch_musa`
- 厂商 Python wheel 索引：`https://dl.mthreads.com/repo/api/pypi/pypi/simple`

## 2. 只读环境核查与兼容元组

安装前先采集宿主机内核与驱动版本：

```bash
uname -a && lsb_release -a
lspci -nn | grep -iE 'musa|mthreads|display|3d'
mthreads-gmi
lsmod | awk '$1 == "mtgpu" {print}'
```

锁定完整兼容行后再拉取介质：`torch` 与 `torch_musa` 主次版本号必须精确一致，带 `+musa5.2.0` 后缀的 wheel 必须配对 MUSA 5.2 用户态栈与匹配的 `libmusa.so.1`。

## 3. 供给路径：容器优先，版本化前缀与离线解包回退

1. **官方容器镜像（首选）**：具备容器运行时权限时，直接使用摩尔线程官方 MUSA 容器镜像并挂载宿主机 MUSA 设备，省去裸机 `OpenMPI`/`MKL` 配平。
2. **版本化用户态目录布局**（裸机多版本并存标准结构）：

```bash
export MUSA_ROOT="${MUSA_ROOT:-$HOME/opt/musa}"
export MUSA_VERSION="5.2.0"
export MUSA_HOME="$MUSA_ROOT/$MUSA_VERSION"
export MUSA_DRIVER_LIB_DIR="$MUSA_ROOT/runtime-deps/$MUSA_VERSION/lib"
```

将各版本 Toolkit 置于 `$MUSA_ROOT/<version>/`，对应版本的用户态 `libmusa.so.1` 置于 `$MUSA_ROOT/runtime-deps/<version>/lib/`。若官方离线包 `install.sh -h` 支持 `--prefix` 则直接指定；若走 APT 仓库非 root 提取（裸机回退）：

- 仅下载并校验仓库 GPG keyring（`Release.gpg`）与 `Packages` 哈希；
- MUSA 5.2 用户态核心包族：`musa-toolkit-5-2`、`musa-musart-5-2`、`libmudnn3-musa-5-2`、`mccl-s5000`、`libmthreads-compute`（**剔除** `mthreads-driver` 与 `mthreads-dkms`）；
- 用 `dpkg-deb -x <pkg>.deb "$STAGING_ROOT"` 解包，将 `$STAGING_ROOT/usr/local/musa-5.2` 迁至 `$MUSA_HOME`，并将 `libmthreads-compute` 解出的 `libmusa.so.1` 放入 `$MUSA_DRIVER_LIB_DIR`。

## 4. 环境变量契约与 `OpenMPI` / `MKL` 依赖闭包

在项目 `env.sh` 或 `Lmod` 模块中显式声明路径顺序（匹配的 `MUSA_DRIVER_LIB_DIR` 必须排在 `$MUSA_HOME/lib` 之前）：

```bash
export MUSA_HOME="$MUSA_ROOT/$MUSA_VERSION"
export MUSA_INSTALL_PATH="$MUSA_HOME"
export PATH="$MUSA_HOME/bin${PATH:+:$PATH}"
export LD_LIBRARY_PATH="$MUSA_DRIVER_LIB_DIR:$MUSA_HOME/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export MUSA_VISIBLE_DEVICES="${MUSA_VISIBLE_DEVICES:-0}"
```

部分 MUSA `torch` 预编译 wheel 直接链接 `libmpi.so.40`（OpenMPI 4.1）及 Intel MKL（`libmkl_intel_lp64.so.2`、`libmkl_gnu_thread.so.2`、`libmkl_core.so.2`）。可通过 `pixi` 或独立用户态运行库目录补齐，并用 `sysconfig` 定位扩展库实测 `ldd`：

```bash
PURELIB="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"
ldd "$PURELIB"/torch/lib/libtorch_global_deps.so | awk '/not found/'
ldd "$PURELIB"/torch_musa/lib/libmusa_python.so.* | awk '/not found/'
```

## 5. MUSA 验证阶梯与高频故障表

```bash
musa_version_query && musaInfo && mccl_version && mcc --version
python3 - <<'PY'
import torch, torch_musa
assert torch.musa.is_available(), "MUSA runtime unavailable"
x = torch.randn(64, 64, device="musa", dtype=torch.bfloat16)
with torch.amp.autocast(device_type="musa", dtype=torch.bfloat16):
    y = x @ x
torch.musa.synchronize()
print(torch.__version__, torch_musa.__version__, y.shape, y.dtype)
PY
```

随后在空闲卡上依次执行单进程 `mccl` 初始化与双卡 `MUSA_VISIBLE_DEVICES=0,1 torchrun --standalone --nproc-per-node=2` `all_reduce` 验证。

| 故障症状 | 根因定位 | 标准处置 |
| --- | --- | --- |
| `libmpi.so.40: cannot open shared object file` | wheel 依赖 OpenMPI 4.1 运行库 | 用户态补齐 OpenMPI 4.1 并对 `libmpi.so.40` 二次执行 `ldd` 确认传递依赖。 |
| 导入 `torch` 报 `undefined symbol: iJIT_NotifyEvent` | 新版 MKL 移除了旧符号，与 wheel 编译期 MKL ABI 不兼容 | 锁定兼容的旧版 MKL 运行库（如 `mkl<2024.1`），不盲信相同 SONAME。 |
| `muBLAS` / `muDNN` / `torch_musa` 报 `undefined symbol` | `libmusa.so.1`、Toolkit 与 `+musa` wheel 版本跨代混载 | 检查 `LD_LIBRARY_PATH` 首位是否为同代 `MUSA_DRIVER_LIB_DIR`，用 `ldd` 核实实际命中路径。 |
| NumPy 1.x/2.x C-API 报错 | 预编译扩展针对 NumPy 1.x ABI 构建 | 在 `pyproject.toml` 约束 `numpy<2`（如 Python 3.12 下已验证 `numpy==1.26.4`）。 |
