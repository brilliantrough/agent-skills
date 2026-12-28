# Ascend 专用软件源与 `TileLang-Ascend` 安装实证记录

核验日期：2026-10-23 至 2026-10-24。已验证基准环境：`Ascend 910B2` / `aarch64` / Ubuntu 22.04 / `CANN 9.0.0` / Python 3.11 / `torch 2.9.0` / `torch-npu 2.9.0.post2`。跨 CANN 主版本、跨芯片型号或不同 Python ABI 时须重新核查。

## 1. 专用软件源元数据异常与分裂视野隔离

- **实测软件源元数据错配案例**：在访问特定社区构建源（如 `https://triton-ascend.osinfra.cn/pypi/simple`）解析传递依赖时，曾触发 `expected distribution for pybind11, got distribution for triton-ascend` 校验失败（反映当时该源索引页的依赖包归属异常）。
- **声明式绑定与回退策略**：
  - 在 `uv` 中严禁开启全局 `index-strategy = "unsafe-best-match"`（跨源按高版本号抢包会引入严重的依赖混淆与覆盖风险，详见 [`uv` 索引文档](https://docs.astral.sh/uv/concepts/indexes/)）；应将专用源设为 `explicit = true` 并仅在 `[tool.uv.sources]` 中显式绑定目标硬件包，配合 `override-dependencies` 固定 `torch` 与 `torch-npu`。
  - 若专用源自身的 HTTP 索引元数据损坏导致 `uv` 解析器拒收，直接从官方 Release 下载精确匹配的 Prebuilt Wheel Distribution（`.whl` 文件）本地引用，或仅对该单包执行 `--no-deps` 安装后再由可信公共 PyPI 补齐纯 Python 依赖并以 `pip check` 验算闭包。

## 2. `TileLang-Ascend` 双后端路线与已验证构件表

`tile-ai/TileLang-Ascend` 仓库同时存在两条互不等价的编译器后端路线（2026-10-24 核查默认分支为 `ascendc_pto`）：
- **`ascendc_pto` 分支**：基于 AscendC / PTO 路线；
- **`npuir` 分支**：基于 NPU IR / MLIR 路线。

| 官方 Release / Wheel PEP 440 标签 | 实测与构建条件 | 适用边界 |
| --- | --- | --- |
| `v0.1.1.010-release` / `0.1.1.10+ubuntu.20.4.cann900-cp311-cp311-linux_aarch64` | 在上述 Ubuntu 22.04 + `CANN 9.0.0` + `cp311` 环境中实测运行通过 | `ascendc_pto` 已验证基线；跨 CANN 版本未验证 |
| `TileLang-ascend-v0.1.2.000-release` / `0.1.4+ubuntu.24.3.cann910-cp312-…-linux_aarch64` | 面向 `CANN 9.1.0`、`cp312` 构建 | ABI 与 `cp311` 不兼容，不可混装 |
| `v0.1.1.030-pre-release` / `0.1.1.30+ubuntu.22.4.npuir-cp311-…-linux_aarch64` | `npuir` 后端路线预览包 | 与 `ascendc_pto` 算子接口及编译链不同，未在本基线混用 |

- **防环境漂移**：当时 `TileLang-Ascend` 的 wheel 元数据未锁定 `torch`/`torch-npu` 上界；必须在已钉死 `torch` 与 `torch-npu` 版本对的隔离环境中接入，防止顺带升级 `torch` 破坏评测基线。
- **主机 C++ 标准库头文件匹配（`bisheng` 编译期）**：JIT 编译算子前必须已加载 CANN 环境（确认 `ASCEND_HOME_PATH` 与 `bisheng` 编译器在 `PATH` 中）。若 `bisheng` 报 `cstdint file not found`，根因是 `bisheng` 自动选用了主机较高版本的 GCC 工具链目录（如 `gcc-12`），而系统仅装了 C 编译器却缺同版本的 `g++-12` / `libstdc++-12-dev` 头文件；按主机实际命中的 GCC 主版本补齐对应 C++ 标准库开发头即可。

## 3. 上游重查入口与独立领域库分工

- 版本与分支实时核查：[TileLang-Ascend Releases](https://github.com/tile-ai/TileLang-Ascend/releases) 与 [Branches API](https://api.github.com/repos/tile-ai/TileLang-Ascend/branches)（公共 PyPI 上的同名 `tilelang` 默认面向 CUDA/ROCm，装前务必核对发行包来源）。
- 算子 DSL 语法、流水线排布与硬件级性能调优由独立领域库 `kernel-knowledge` 中的 `tilelang-ascend` 维护（本套件仅通过 `kernel-worker` 对接任务边界与验证契约，不重复托管算子教程）。
