---
name: accel-init
description: "深度学习算力节点初始化编排器：探测硬件与容器/调度器环境，选定 OCI 容器、Lmod 或用户态隔离方案并执行 L1-L6 验证阶梯。Use when provisioning or repairing a deep learning server (CUDA/Ascend/MUSA/ROCm/MACA)."
---

# Accelerator Server Provisioning (`accel-init`)

算力节点初始化的核心不是无条件重装双套包管理器或裸机解包，而是在**最轻量的可用隔离层内锁定唯一一组版本兼容元组（`Kernel Driver ↔ User-Space SDK ↔ PyTorch Backend ↔ Compiler/Collective Runtime`）**，并用渐进式验证阶梯（L1–L6）逐层证伪。

单层细则按阶段委派：生态矩阵查 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)，系统与用户态运行时走 [`accel-platform-install`](../accel-platform-install/SKILL.md)，Python 依赖图绑定走 [`accel-pytorch-python`](../accel-pytorch-python/SKILL.md)，模型与数据集存储走 [`model-datasets`](../model-datasets/SKILL.md)，可迁移适配与本机档案分离走 [`accel-skill-template`](../accel-skill-template/SKILL.md)。

## Glossary

- **Compatibility Tuple（版本兼容元组）**：必须协同匹配的内核驱动、用户态 SDK、Python ABI、`torch` 与厂商后端包、集合通信库（`NCCL`/`HCCL`/`MCCL`/`RCCL`）及平台编译器分支（`triton`/`tilelang`）。
- **Provisioning Tier（供给隔离层级）**：按隔离杠杆从高到低依次为 **厂商 OCI 容器（`Docker` / 无 root HPC `Apptainer`）** → **集群环境模块（`Lmod`）** → **独立 `uv`（`uv python install` + `uv venv`）或 `pixi`** → **版本化用户态 SDK 前缀目录**。
- **Validation Ladder（验证阶梯 L1–L6）**：从 CLI 工具链（L1）、`ldd` 动态链接（L2）、单卡低精度算子与同步（L3）、单进程通信初始化（L4）、双卡 `torchrun` `all_reduce`（L5）到真实短负载冒烟（L6）的有序门禁。

## 1. 只读环境与边界探测（Probe）

即使已知目标硬件型号，也先通过只读命令核实内核态、容器/集群边界与网络可达性：

```bash
nvidia-smi -L 2>/dev/null; npu-smi info 2>/dev/null; mthreads-gmi 2>/dev/null; rocm-smi --showproductname 2>/dev/null
lspci | grep -iE 'nvidia|display|3d|accelerator|musa|huawei|amd/ati'
ls /dev/nvidia* /dev/davinci* /dev/musa* /dev/kfd /dev/mxcd 2>/dev/null
uname -m && df -h
ls /.dockerenv 2>/dev/null; grep -qE 'docker|kubepods|apptainer' /proc/1/cgroup 2>/dev/null && echo "container"
command -v apptainer docker module uv pixi conda 2>/dev/null
```

- 对照 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md) 识别平台型号与软件栈状态（驱动+SDK 齐备 / 仅内核驱动 / 无驱动裸机）。
- 容器内 `lspci` 可能受限，以 `/dev/*` 设备节点与厂商 SMI 输出为准；`aarch64` 节点需重点核查预编译 wheel 的 ABI 覆盖范围。
- 实测镜像源与代理连通性（如 PyPI、镜像站或内网制品库）；科研内网不可达时切勿照搬公网镜像配置。

## 2. 最小决策对齐（Alignment）

仅向用户确认会改变供给方案的未知项：

- **权限与隔离偏好**：是否有 `sudo`/root（无驱动且无 root 时立即停止并交管理员安装驱动），是否优先采用 `Docker`/`Apptainer` 容器或集群 `Lmod`。
- **目标负载深度与 ABI**：仅需基础 `torch` 训练/评测栈，还是包含 `transformers`、`vllm`/`sglang` 及多卡分布式；项目是否锁定特定 Python 版本。
- **共享机资源约束**：大容量数据盘路径、缓存目录归属、空闲测试卡编号（绝不在他人作业占用的设备上跑验证）及离线包/内网源/代理入口。

## 3. 选择供给层级与存储基座（Provisioning & Storage）

按环境现状选择最简供给方式，保留机器既有的私密源与可用环境：

1. **厂商官方 OCI 容器（首选）**：云主机用 `Docker`，无 root 共享超算用 `Apptainer`（`apptainer pull docker://...`），直接获得预对齐的用户态 SDK、通信库与推理引擎。
2. **集群环境模块 + `uv`**：共享裸机已维护 `Lmod`（`module avail`）时，加载对应 SDK 模块并用 `uv python install <ver> && uv venv` 构建隔离虚拟环境。
3. **`uv` 单栈或 `pixi`**：纯 Python 与预编译 wheel 栈直接用 `uv` 管理；缺少无 root 系统级 C/C++ 运行库（如 `OpenMPI`、`MKL`、`libstdc++`）时选用 `pixi`（conda-forge 用户态 sysroot），无需强装完整 Miniconda 双栈。
4. **大容量缓存与模型存储**：将 `UV_CACHE_DIR`、`PIP_CACHE_DIR`、`HF_HUB_CACHE` 指向大容量盘（配置或软链），防止写满 `/home` 配额；按 [`model-datasets`](../model-datasets/SKILL.md) 配置 `/data` 存储目录与 `hf`/`modelscope` 下载工具。

## 4. 锁定版本兼容元组与执行验证阶梯（Execute & Ladder）

1. **先查厂商一手矩阵再查软件源**：从 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)、厂商文档中心及后端 GitHub 仓库查清 `OS ↔ Driver ↔ SDK ↔ torch ↔ triton/vllm` 兼容表，再实查厂商索引的可用 wheel 与 ABI 标签，给出 1–2 行具体版本供用户确认。
2. **分层安装**：用户态 SDK 与环境变量契约按 [`accel-platform-install`](../accel-platform-install/SKILL.md) 执行；Python 依赖按 [`accel-pytorch-python`](../accel-pytorch-python/SKILL.md) 用 `uv` 分裂视野索引（Split-Horizon Index Pinning）声明式锁定。大体积镜像拉取、SDK 下载与源码编译放入后台异步执行。
3. **逐级通过 L1–L6 验证阶梯**：
   - **L1 工具链与版本**：厂商编译器、SMI 与 SDK 版本查询正常。
   - **L2 动态链接闭包**：`ldd` 检查用户态 SDK 与 `torch` 后端 `.so` 无 `not found`。
   - **L3 单卡计算与混合精度**：设备可见，`bfloat16`/`float16` 矩阵乘、`torch.amp.autocast` 与 `synchronize()` 正常。
   - **L4–L6 通信与真实负载**：单进程集合通信初始化（L4）→ 空闲双卡 `torchrun` `all_reduce`（L5）→ 短真实模型/算子冒烟（L6）。任一层失败即回到兼容元组核查，不盲目重装。

- [ ] `df -h` 确认缓存与环境目标卷余量充足，且未篡改宿主机既有私有源或系统 APT 配置。
- [ ] 版本兼容元组已通过实查厂商软件源或官方容器镜像确认，Python 环境无公共 CUDA 包误覆盖厂商后端包。
- [ ] L1–L6（或用户授权的目标层级）全部通过并保留脱敏命令输出与版本号。

## 5. 知识分层归档（Distillation）

验证阶梯通过后，按 [`accel-skill-template`](../accel-skill-template/SKILL.md) 将产出拆入两处独立边界：

- **宿主机本地档案（永不入公共仓）**：将本机挂载点、容器/模块路径、已验证环境名与硬件清单写入 `.agents/host-profile.md` 或本机专用环境档案。
- **跨机可迁移厂商参考（经审计入仓）**：若本次验证沉淀了新平台或新版本行的通用规律，更新 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md) 或 `accel-*/references/<vendor>.md`，并在提交前运行 [`platform-environment-skill-audit`](../platform-environment-skill-audit/SKILL.md) 扫描脱敏。

## Rejected framings

- **无条件在每台服务器重装 Miniconda + `uv` 双栈或手搓 `dpkg-deb -x` 解包**：当厂商官方 OCI 容器（`Docker`/`Apptainer`）、集群 `Lmod` 或 `uv python install` / `pixi` 可用时，硬铺裸机双栈只会增加动态库冲突与维护负担。
- **在公共 PyPI 搜不到包就断定硬件不支持**：国产与非 CUDA 平台的 `torch` 后端、定制 `triton` 与通信算子通常只发在厂商专属索引或容器镜像中。
- **就地改写 `accel-*/SKILL.md` 记录单机状态**：把本机路径或单一平台实例覆写进跨平台方法论文件，既阻断套件升级又容易在提交时造成主机指纹泄露。
