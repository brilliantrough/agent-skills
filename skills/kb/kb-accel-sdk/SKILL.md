---
name: kb-accel-sdk
description: "多厂商加速平台（CUDA/Ascend CANN/MUSA/ROCm/PPU/MACA）SDK 兼容矩阵、Triton/TileLang/vLLM/SGLang 渠道速查与昇腾 Profiler 离线工具台账。Use when checking vendor SDK/wheel tuples, Namespace Shadowing, or torch_npu SQLite/JSON traces."
---

# Accelerator SDK & Ecosystem Registry (`kb-accel-sdk`)

多厂商算力生态的底层规律是**四元版本强耦合（`Kernel Driver ↔ User-Space SDK ↔ PyTorch Backend Wheel ↔ Compiler Fork / Hardware Plugin`）**：公共 PyPI 极少承载完整厂商二进制闭包，而安装 `vllm`、`sglang` 或平台版 `triton` 时极易触发**传递依赖篡改**与**同名命名空间遮蔽（Namespace Shadowing）**，必须通过厂商官方 OCI 容器或 `uv` 分裂视野索引（`explicit = true` + `override-dependencies`）声明式锁死。

本库维护跨机共享的平台生态注册表与课题组实证案例（昇腾软件源与 TileLang 细则见 [ascend-install-notes.md](references/ascend-install-notes.md)，MoE 算子与双卡图捕获实证台账见 [case-moe-eval.md](references/case-moe-eval.md)）；系统安装与 `uv` 绑定方法论分别见 [`accel-platform-install`](../../accel/accel-platform-install/SKILL.md) 与 [`accel-pytorch-python`](../../accel/accel-pytorch-python/SKILL.md)。

## Glossary

- **Split-Horizon Index Pinning（分裂视野索引绑定）**：将厂商源标记为 `explicit = true`，仅将含硬件二进制的包定向指派给厂商源，并用 `override-dependencies` 阻止下游框架从公共 PyPI 拉取冲突版本。
- **PEP 440 Local Version Identifier（本地版本标识符）**：版本尾部的 `+cu124`、`+musa5.2.0`、`+metax` 或 `.post4` 构建后缀；后缀丢失即表明硬件适配包已被公共源通用构建静默替换。
- **Namespace Shadowing（同名命名空间遮蔽）**：厂商 `triton` 分支（`triton-ascend`、`Triton-MUSA`）与上游 `triton` 共用 `import triton` 路径，并存会导致文件互相覆盖及 JIT 装饰器退化。
- **Prebuilt Wheel Distribution（预编译二进制发行包）**：绑定 `cp310`–`cp313` 与 `x86_64`/`aarch64` ABI 的 `.whl` 构件；国内镜像 JSON 元数据常滞后数月，核查可用 ABI 一律直读 `/simple/` HTML 文件名列表。

## 1. 多平台 SDK 与生态兼容矩阵

| 平台 | 硬件厂商 | 用户态软件栈 | SMI 工具 | PyTorch 后端与通信库 | Prebuilt Wheel / 容器主渠道 |
| --- | --- | --- | --- | --- | --- |
| **CUDA** | NVIDIA | CUDA Toolkit（`nvcc`/cuBLAS/cuDNN/TensorRT） | `nvidia-smi` | 原生 `torch.cuda` / `NCCL` | NGC 容器；`download.pytorch.org/whl/cuXXX` |
| **Ascend** | 华为昇腾 | CANN（toolkit/kernels/NNAL ATB）+ MindIE | `npu-smi` | `torch_npu` / `HCCL` | `quay.io/ascend/cann`；PyPI `torch_npu` + 华为云 Ascend 镜像源 |
| **MUSA** | 摩尔线程 | MUSA SDK（`musart`/Toolkit/`muDNN`） | `mthreads-gmi` | `torch_musa` / `MCCL` | 官方容器；`dl.mthreads.com/repo/api/pypi/pypi/simple` |
| **ROCm** | AMD | ROCm（HIP/hipBLAS/MIOpen） | `rocm-smi` | HIP 转译（设备名仍为 `cuda`）/ `RCCL` | `rocm/pytorch` 容器；`download.pytorch.org/whl/rocmX.Y` |
| **PPU** | 阿里平头哥 | 真武 810/810E GPGPU 软件栈 | 实例镜像内附 | 专有后端（随云镜像预置） | 阿里云官方实例镜像与工单文档（无公共 PyPI 源） |
| **MACA** | 沐曦 | MXMACA（`mcBLAS`/`mcDNN`/`mcFlashAttn`） | `mx-smi` | `mcPytorch`（`+metax`）/ `mcCL` | 沐曦开发者社区容器（挂载 `/dev/mxcd`、`/dev/dri`）与发布包 |

（寒武纪 `MLU` 对应 `Neuware`/`torch_mlu`/`CNCL`；海光 `DCU` 对应 `DTK`/ROCm 生态。）

| 上层框架 | CUDA | ROCm | Ascend CANN | Moore Threads MUSA |
| --- | --- | --- | --- | --- |
| **`triton`** | 上游原生 | 上游原生 | **`triton-ascend`**（与上游 `triton` 同命名空间互斥） | **`Triton-MUSA`**（发行包名即 `triton`，已至 3.6） |
| **`tilelang`** | 上游原生 | 上游 HIP | **`TileLang-Ascend`**（`ascendc_pto` / `npuir` 双分支） | **`tilelang_musa`**（厂商索引） |
| **`transformers`** | 上游原生 | 上游原生 | 上游原生对接 `torch_npu` | 上游对接 `torch_musa`（融合扩展需逐一实测） |
| **`vllm`** | 上游原生 | 上游原生 | **`vllm-ascend`**（官方硬件插件，版本对齐上游 `vllm`） | **`vLLM-MUSA`**（厂商维护后端分支） |
| **`sglang`** | 上游原生 | 上游支持 | 主线支持（`--device npu --attention-backend ascend` + `sgl-kernel-npu`） | 已合入主线（源码构建 + `sgl-kernel`） |

## 2. 重点平台实证要点与依赖风险

### Ascend CANN（`910B2 × 8` / `aarch64` / `CANN 9.0.0` 实机基线，2026-09～11）

- **已验证版本元组**：`Driver 25.2.1 / Firmware 7.7.0.9.220` ↔ `CANN 9.0.0` ↔ `torch 2.10.0 + torch_npu 2.10.0.post4`（或 `2.9.0 + 2.9.0.post2`）↔ `triton-ascend 3.2.2` ↔ `vllm 0.23.0 + vllm-ascend 0.23.x`。
- **兼容矩阵实时重查**：直读 `Ascend/pytorch` 主仓 `README.md` 与 `pypi.org/pypi/vllm-ascend/<ver>/json` 的 `requires_dist`。
- **`vllm-ascend` 与编译器生态五项核心约束**：
  1. **上游 `vllm` 与插件的 `torch` 版本错位**：`vllm 0.23.0` 声明 `torch 2.11` 而 `vllm-ascend 0.23.x` 要求 `2.10`；优先用 `quay.io/ascend` 容器，裸机则在 `pyproject.toml` 用 `uv` `override-dependencies` 锁死匹配的 `torch`。
  2. **`aarch64` 部分 `.post` 版本仅发源码包（`sdist`）**：先查 `/simple/` 页确认目标 ABI 是否存在 Prebuilt Wheel Distribution（同线 `rc` 常带完整 wheel），优先经容器或 `uv` 覆写锁定，仅在锁表受阻时回退 `--no-deps`。
  3. **`triton-ascend` Namespace Shadowing**：与上游 `triton` 并存会报 `'function' object is not subscriptable` 或缺 `triton._C.libtriton.ascend`；清空两者后仅绑定华为云首发源 `triton-ascend`。
  4. **NNAL（`libatb.so`）系统动态库硬依赖**：`vllm-ascend` 运行前必须同时 `source` CANN `set_env.sh` 与 `/usr/local/Ascend/nnal/atb/set_env.sh`（裸机缺失时可从 `quay.io/ascend/cann` 镜像层提取）。
  5. **`transformers` 双向版本冲突**：`vllm-ascend` 绑定新版 `transformers`，而部分旧模型 `trust_remote_code` 依赖 `4.x` 旧符号；为旧模型单开独立 `uv venv`，不在共享环境打猴子补丁。
- **硬件与算子实证边界**：
  - `910B2` 单卡可用 HBM 按 `~61 GB` 规划（系统预留约 `3.4 GB`）；报错末尾 `ERR99999` 仅为收尾行，真因在其上方首个栈帧。
  - AI Core 区分 Cube 与 Vector，单核 Unified Buffer（UB）仅 `192 KB`；**访存越界无容错、会直接触发 Device Hang**，自定义算子 mask 必须严格闭合。
  - `TileLang-Ascend` 安装细节见 [ascend-install-notes.md](references/ascend-install-notes.md)；MoE `npu_grouped_matmul` 与双卡 96 图捕获实证见 [case-moe-eval.md](references/case-moe-eval.md)（深层算子调优另接独立 `kernel-knowledge`）。

### Moore Threads MUSA、CUDA、ROCm、PPU 与 MACA 速查

- **MUSA（S5000 / MUSA 5.2 基线）**：`MCCL` 按卡型分包（S5000 用 `mccl-s5000`）；`torch == torch_musa` 必须精确同版且带 `+musa` PEP 440 标签；通过 `uv` 分裂视野将 `torch`/`torch-musa`/`triton` 绑定至 `dl.mthreads.com` 索引；兼容层含 `torchada` 与 `MATE`。完整指南见 `accel-*` 下的 `references/musa.md`。
- **CUDA / ROCm**：CUDA 仅要求宿主机内核驱动支持的 CUDA 版本 `>=` wheel 内置 Runtime 版本，首选 NGC 容器；ROCm 装前核对 `rocm.docs.amd.com` 内核支持表，PyTorch 内仍复用 `"cuda"` 设备类型与 `RCCL`。
- **PPU / MACA**：阿里平头哥真武 810E 依托阿里云实例预置镜像与文档；沐曦 MACA 预编译包带 `+metax`/`+maca` 标签，同样须用 `uv` 分裂视野防止被公共 PyPI 通用包覆盖。

## 3. 昇腾离线 Profiler 诊断与 Trace 归一化工具（`assets/`）

本目录 `assets/` 统一收纳 `torch_npu` SQLite 性能轨迹离线分析、SVG 对比绘图与 Perfetto JSON 时间戳归一化脚本（SQLite 脚本以只读不可变模式 `?mode=ro&immutable=1` 打开已关闭的回滚日志模式 `.db`；遇到 WAL 模式数据库时先用 SQLite `.backup` 生成独立快照，不触碰原 `-wal`/`-shm` 文件）：

- **`assets/ascend_trace_report.py`**（时间区间与因果时钟校准由 `assets/ascend_trace_timing.py` 提供）：盘点 `(PID, deviceId)` 与 `STEP_TIME`（`--list`），统计主流 kernel 并集、空窗分箱、热点（`--match`）、SDMA 路径及同机校准（`--aligned`/`--clock-markers`）下的多卡空窗与宿主阶段重叠上下界（`--phase STAGE=SCOPE --json`）。
- **`assets/ascend_trace_plot.py`**：读取一份或多份 `ascend_trace_report.py --json` 报告，生成跨 rank／跨实验对比的独立矢量 SVG 图表（涵盖 Kernel 执行覆盖率、按空窗时长分箱的无 Kernel 时间分布与宿主机阶段耗时）。
- **`assets/normalize_ascend_trace.py`**：针对昇腾 `trace_view.json` 的字符串型绝对大时间戳与超大整数 Flow ID，在 `Decimal` 高精度域平移至相对微秒偏移并重映射连续小整数 Flow ID，修复 `ui.perfetto.dev` 微秒事件粘连与连线丢失（拒绝覆写已存在的输出路径）。

```bash
SKILL_DIR="${SKILL_DIR:-skills/kb/kb-accel-sdk}"
python3 "$SKILL_DIR/assets/ascend_trace_report.py" "$TRACE_DB" --list
python3 "$SKILL_DIR/assets/ascend_trace_report.py" "$TRACE_DB" --steps 3 4 --json > trace_report.json
python3 "$SKILL_DIR/assets/ascend_trace_plot.py" trace_report.json --title "Rank Stream Coverage" --output trace_report.svg
python3 "$SKILL_DIR/assets/normalize_ascend_trace.py" "$RAW_TRACE_JSON" trace_perfetto.json
```

## 4. 跨平台核验与演进判据（Done when）

- [ ] 每次引入推理框架或扩展后，已校验 `torch`、后端包与平台 `triton` 的 PEP 440 本地版本后缀未丢失，且无同名包遮蔽。
- [ ] 可见设备环境变量已匹配目标平台（`CUDA_VISIBLE_DEVICES` / `ASCEND_RT_VISIBLE_DEVICES` / `MUSA_VISIBLE_DEVICES` / `HIP_VISIBLE_DEVICES`）。
- [ ] 报 `cannot open shared object file` 时已先通过 `ldd` 与厂商系统依赖表排查底层 C/C++ 子包（如 `NNAL`/`OpenMPI`/`MKL`），而非盲目重装 Python wheel。
- [ ] 新增入库的平台实证结论均附有核验日期、硬件/SDK 版本元组及重查入口，且不包含单机私有路径（单机信息归宿主机档案）。

## Rejected framings

- **手工解包改写 `.whl` 的 `METADATA` 文本作为常规装包手段**：应优先采用厂商官方容器或在 `pyproject.toml` 配置 `uv` `override-dependencies` 声明式覆盖上游过严/错位的版本约束。
- **直接拿多张卡各自的原始设备纳秒时间戳相减算跨卡共同空窗**：不同设备时钟未经同机因果见证点（`--aligned` / `--clock-markers`）校准前，直接求交集会产生伪精确结论。
- **依赖国内镜像源的 `pip index` JSON 元数据判断最新版 ABI 是否存在**：镜像 JSON 索引可能长期停留在旧版本，核实 Prebuilt Wheel Distribution 必须直接查看 `/simple/<pkg>/` 文件列表。
