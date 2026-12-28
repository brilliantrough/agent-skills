---
name: gpu-idle-watch
description: "为当前会话配置项目级加速器空闲监测（gpu_watch）并在 .agents/gpu-watch/ 初始化自定义探针。Use when requesting idle-GPU/NPU wake-ups（空卡提醒/等卡）、checking gpu_watch status/trust, or customizing readiness probes."
---

# Accelerator Idle Monitoring

**确定性批处理走作业队列，交互式决策走事件驱动空闲唤醒（Accelerator Idle Monitoring）**。命令与参数已完全确定的无人值守实验，直接提交至 **`Slurm`（`sbatch`）**、**`pueue`** 或 **`Task Spooler (ts)`** 顺序排队执行，无需挂起大模型会话；仅当加速器空闲后需要唤醒当前 Agent 会话进行现场检查、动态选型或人机协同决策时，才启用项目级 `gpu_watch` 监听 `[plugin-message]` 唤醒事件。

## 1. 宿主调度架构与项目级隔离

- **后台采样服务**：安装 `agent-runtime` 后，服务按 `(host, sessionId, projectRoot)` 持久化监测任务并周期执行已信任探针（未安装时仅 Pi 与 OpenCode 提供原生调度）。
- **跨宿主唤醒投递**：宿主离线期间采样不中断；会话就绪后，Pi、OpenCode V2 与 DSH 经 `steer` 实时注入 `[plugin-message]`，Codex 走线程队列，Claude Code 走本机消息，`agy` 在顶层会话启动或续等时单次挂载后台 `runtime_wait`。
- **项目目录自治**：监测配置与探针脚本固定存放在当前项目的 `<projectRoot>/.agents/gpu-watch.json` 与 `<projectRoot>/.agents/gpu-watch/`，不读取用户全局共享探针；项目未配置自定义探针时默认采样本机 NVIDIA 设备。
- **无状态单次探针契约**：探针脚本只执行单次快照查询、向 `stdout` 打印一个 JSON 对象后立即退出；周期调度、空闲卡去重与会话唤醒均由宿主插件完成，探针内部不写 `while True` / `sleep` 循环或消息投递调用。

## 2. 声明式配置与同卡混部（Co-located Shared-Device Execution）

标准 NVIDIA 节点无需编写脚本，直接在 `<projectRoot>/.agents/gpu-watch.json` 声明过滤条件与多环境 Profile：

```json
{
  "hosts": ["local"],
  "interval": "10m",
  "gpuIndices": [4, 5, 6, 7],
  "minFreeMiB": 40000,
  "minIdleCards": 2,
  "profiles": {
    "a800": { "hosts": ["node-a", "node-b"], "minIdleCards": 4 },
    "shared": { "hosts": ["local"], "allowShared": true, "minFreeMiB": 24000, "maxUtilPct": 20 },
    "npu": { "probe": ".agents/gpu-watch/probes/npu.py" }
  }
}
```

- **独占空闲 vs 同卡混部（`allowShared`）**：默认 `allowShared: false` 执行严格独占判定（要求无活动计算进程且满足默认 `maxUsedMiB=1024`、`maxUtilPct=5`）。对于不计墙钟吞吐的功能调试或小规模精度校验，可显式设 `allowShared: true` 启用**同卡低负载混部（Co-located Shared-Device Execution）**，此时必须显式指定 `minFreeMiB`、`maxUsedMiB`、`maxUtilPct` 至少一项作为准入阈值。
- **探针解析优先级**：显式 `probe` 参数 → 命中 `profile.probe` → 顶层 `probe` → `target` 匹配 `.agents/gpu-watch/probes/<name>.{py,sh,mjs,js}` → 默认 `.agents/gpu-watch/probe.{py,sh,mjs,js}` → 内置 `nvidia-smi` 查询。

## 3. 初始化自定义异构探针（NPU / PPU / MUSA / Slurm / MIG）

针对昇腾 NPU、阿里 PPU、摩尔线程 MUSA、ROCm、跳板机集群或特定用户过滤规则：

1. **实测原生状态命令**：先在目标节点实跑一次 `npu-smi`、`mthreads-smi`、`rocm-smi` 或 `sinfo`/`squeue`，核实物理设备唯一 ID 与空闲指标字段。
2. **基于官方模板裁剪**：将 [probe-template.py](references/probe-template.py) 复制到 `<projectRoot>/.agents/gpu-watch/probe.py`（多套并存时放入 `.agents/gpu-watch/probes/<name>.py`）。模板在本机已安装 `nvidia-ml-py`（`pynvml`）时自动优先走进程内 NVML API 查询，远端或未装 `pynvml` 时回退 `nvidia-smi` CSV，并内置了对 MIG / 虚拟化显卡 `N/A`、`[N/A]` 字段的安全解析保护。
3. **隔离私有主机标识**：执行 `excl="$(git rev-parse --git-path info/exclude 2>/dev/null)"`（兼容 Git Worktree）将 `.agents/gpu-watch` 与 `.agents/gpu-watch.json` 写入本地排除列表，防止内网节点名或 SSH 别名进入公开提交。
4. **遵循标准 JSON 输出与环境变量**：底座以 `<projectRoot>` 为工作目录启动探针，注入 `GPU_WATCH_PROJECT_DIR`、`GPU_WATCH_MIN_FREE_MIB`、`GPU_WATCH_MAX_USED_MIB`、`GPU_WATCH_MAX_UTIL_PCT`、`GPU_WATCH_MIN_IDLE_CARDS`、`GPU_WATCH_ALLOW_SHARED`、`GPU_WATCH_GPU_INDICES`。输出须包含稳定硬件 UUID 构成的 `id`（保障跨轮去重）与多机容错 `scopes` / `failedScopes`（部分节点断联时保留其余节点结果，全部失败写 `stderr` 并以非零码退出）：

```json
{
  "summary": "npu-a 1/8空",
  "idle": [{ "id": "npu-a:chip-3", "label": "npu-a NPU 3（空闲 61.0 GiB）" }],
  "scopes": { "npu-a": [{ "id": "npu-a:chip-3", "label": "npu-a NPU 3（空闲 61.0 GiB）" }] },
  "failedScopes": ["npu-b"],
  "errors": ["npu-b: ssh timeout"]
}
```

## 4. 信任授权、会话控制与生命周期闭环

- **SHA-256 指纹用户显式信任**：运行时对所有自定义探针强制校验 SHA-256 指纹，首次新建、修改探针源码或切换目标后交由用户审阅并亲自授权：
  - Pi / OpenCode：用户在输入框执行 `/gpu-watch trust [目标或脚本]`；
  - 其他宿主：用户在项目根目录执行 `node "${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills/agent-runtime/lib/cli.mjs" trust [目标或脚本]`；
  - 授权后先用 `gpu_watch({ action: "check" })` 验证单次采样，再用 `gpu_watch({ action: "start", interval: "10m" })` 开启监测。
- **唤醒复检与及时关停**：收到 `[plugin-message]` 唤醒后，先实时复查目标卡当前确实仍处于空闲态并显式绑定 `*_VISIBLE_DEVICES` 再启动授权任务；所有待运行任务均已提交后，主动调用 `gpu_watch({ action: "stop" })`（或 `/gpu-watch off`）注销后台监测。

- [ ] 已评估批处理队列（`Slurm` / `pueue` / `ts`）是否够用；确需交互式会话唤醒才启用 `gpu_watch`。
- [ ] 自定义探针已写入本地 `.git/info/exclude`、经用户显式 `trust` 授权并通过 `action: "check"` 实测。
- [ ] 监测启动后已告知用户目标范围与采样间隔（`agy` 已单次挂起 `runtime_wait`），任务完成后已调用 `stop` 关停。

## Rejected framings

- **拿 `gpu_watch` 替代确定性作业队列**：参数固定的批量实验在深夜空闲时还需要先唤醒 LLM 会话再发 shell 命令，既增加故障点又浪费上下文；固定批跑直接进 `Slurm` / `pueue` / `Task Spooler`。
- **在探针脚本里写 `while True: time.sleep(...)` 或在 Shell 里轮询 `nvidia-smi`**：探针必须是秒级退出的无状态单次查询，轮询调度统一归宿主 `agent-runtime`。
- **开启同卡混部（`allowShared: true`）跑性能基准测速**：同卡其他进程的显存带宽争用与功耗限频会严重污染墙钟与微基准，性能调优与评测估时必须使用独占空闲设备。
- **用 `float(val)` 硬解 `nvidia-smi` CSV 输出，或代用户执行 `trust` 绕过指纹校验**：MIG 与虚拟化 GPU 常返回 `[N/A]` 导致直接转浮点数崩溃；探针代码属于可执行本地脚本，信任授权必须由用户本人确认。
