---
name: gpu-idle-watch
description: 为 Pi、OpenCode、Codex、Claude Code 或 agy 当前会话开启、查看、信任或关闭项目级 GPU/加速器空卡监测，并基于骨架模板在项目 .agents/gpu-watch/ 初始化自定义探针。用户说「有空卡就提醒我」「帮我等卡」「盯卡」或调用 gpu_watch / gpu-idle-watch 时使用。
---

# GPU 空卡监测

## 底座与项目分工

- **先确认谁在采样**：选装 `agent-runtime` 后，服务按宿主、会话和工作目录保存任务，每轮重读项目规则并校验探针。宿主离线期间服务继续采样；原会话可用后，Pi 用 `followUp`、OpenCode V2 用 `queue` 投递 `[plugin-message]`。服务异常时排查服务，禁止另开本地轮询。未安装时仅 Pi 和 OpenCode 有本套件的原生调度。
- **Codex、Claude Code、agy**：使用 `agent_runtime` 的 `gpu_watch`。Codex 用线程队列，Claude Code 需启用本机消息并保存会话。agy 须在顶层会话启动监测或恢复等待后挂一次后台 `runtime_wait`；收到一条后仍需等待才重挂。没有收件工具或权限被拒时，明确报告未接收，禁止轮询冒充唤醒。
- **规则与探针归当前项目**：监测规则、主机列表和自定义探针放在当前项目的 `.agents/gpu-watch.json` 与 `.agents/gpu-watch/`，不读取用户级共享配置或脚本；项目未定制时默认回退本机 `nvidia-smi`。
- **探针只是无状态单次查询**：脚本只负责运行一次、向 `stdout` 输出单段 JSON 并退出。严禁在脚本内写 `while True` 轮询或调用宿主接口往会话发消息。

## 项目级声明式配置

常规 CUDA 节点和筛选条件无需写脚本，直接在 `<projectRoot>/.agents/gpu-watch.json` 配置：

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

- `gpuIndices`：只监测指定卡号（例如 `[4, 5, 6, 7]`），忽略其余卡。
- `minFreeMiB`：单卡最小可用显存（MiB），默认 `0`。
- `minIdleCards`：单机至少同时空出该张数才触发提醒，默认 `1`；未达标时侧栏仍显示当前空卡数。
- `allowShared`：布尔值，默认 `false`（严格独占，要求无计算进程且满足默认 `maxUsedMiB=1024`、`maxUtilPct=5`）。设为 `true` 后允许拼低负载有进程卡，只按显式配置的 `minFreeMiB`、`maxUsedMiB`、`maxUtilPct` 筛选（须至少指定其一），适合精度评测、调试等非测速任务；若需按用户名等业务条件筛选，则写项目探针。
- 探针查找顺序：显式 `probe` 参数 → 命中 `profile.probe` → 顶层 `probe` → `target` 匹配 `.agents/gpu-watch/probes/<名称>.{py,sh,mjs,js}` → 默认 `.agents/gpu-watch/probe.{py,sh,mjs,js}` → 内置 `nvidia-smi` 主机。

## 初始化项目探针

遇到昇腾 NPU、阿里 PPU、MUSA、ROCm、Slurm、跳板机或项目自定义就绪条件时：

1. 先实测一次目标平台的原生查询命令（如 `nvidia-smi`、`npu-smi`、`squeue`），确认卡标识和空闲判断字段。
2. 从 [probe-template.py](references/probe-template.py) 复制骨架到 `<projectRoot>/.agents/gpu-watch/probe.py`（多套方案放 `.agents/gpu-watch/probes/<名称>.py`），只改目标主机和采样/过滤逻辑。
3. 默认写入仓库本地排除规则，避免把个人机器名或 SSH 别名提交进仓库：
   `excl="$(git rev-parse --git-path info/exclude 2>/dev/null)"`（兼容 worktree），追加 `.agents/gpu-watch` 和 `.agents/gpu-watch.json`；只有用户明确要求团队共享且确认不含敏感信息时才纳入 Git。
4. 让用户先核对探针并按下方说明授权，再用 `gpu_watch({ action: "check" })` 验证输出。命名探针须在信任、检查和启动时指定同一个目标。
5. 启动监测：`gpu_watch({ action: "start", interval: "10m" })`。

探针 `stdout` JSON 契约与运行时注入环境变量：

```json
{
  "summary": "npu-a 1/8空",
  "idle": [
    { "id": "npu-a:chip-3", "label": "npu-a NPU 3（空闲 61.0 GiB）" }
  ],
  "scopes": { "npu-a": [{ "id": "npu-a:chip-3", "label": "npu-a NPU 3（空闲 61.0 GiB）" }] },
  "failedScopes": ["npu-b"],
  "errors": ["npu-b: ssh timeout"]
}
```

- `idle`（必填）：每项须含稳定唯一的 `id`（优先硬件 UUID/卡编号，用于去重）和可读 `label`。
- `scopes` / `failedScopes` / `errors`（多机推荐）：部分节点失败时不清空其历史去重记录；全部节点失败时写一行原因到 `stderr` 并以非零退出码退出。
- 运行环境：底座以 `<projectRoot>` 为 `cwd` 启动探针，并透传 `GPU_WATCH_PROJECT_DIR`，以及生效的 `GPU_WATCH_MAX_USED_MIB`、`GPU_WATCH_MAX_UTIL_PCT`、`GPU_WATCH_MIN_FREE_MIB`、`GPU_WATCH_MIN_IDLE_CARDS`、`GPU_WATCH_ALLOW_SHARED`、`GPU_WATCH_GPU_INDICES`。

## 常用动作与信任边界

- **常用工具调用**：`gpu_watch({ action: "start", interval: "10m" })`、`gpu_watch({ action: "start", target: "local,node-a" })`、`gpu_watch({ action: "check" })`、`gpu_watch({ action: "status" })`、`gpu_watch({ action: "stop" })`。
- **Pi / OpenCode 输入框直控**：`/gpu-watch on [target] [interval]`、`/gpu-watch on probe <脚本>`、`/gpu-watch trust [目标或脚本]`、`/gpu-watch status`、`/gpu-watch now`、`/gpu-watch off`。
- **信任由用户确认**：共享服务对显式和隐式探针都检查 SHA-256 指纹。首次使用、脚本改动或换目标后，让用户核对并运行 `/gpu-watch trust [目标或脚本]`；另三端在项目目录由用户运行 `node "${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills/agent-runtime/lib/cli.mjs" trust [目标或脚本]`。禁止绕过校验或代替用户授权。自定义条件写进当前项目的配置或探针，不改宿主适配器。
- **运行纪律**：开启后写明目标、间隔与状态（含是否内存态）；收到 `[plugin-message]` 唤醒先复查实时卡况，再按已授权计划推进；等待任务全部完成后主动调用 `gpu_watch({ action: "stop" })` 并说明。
