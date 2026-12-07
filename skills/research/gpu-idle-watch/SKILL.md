---
name: gpu-idle-watch
description: 为当前 Pi 或 OpenCode 会话开启、查看、测试或关闭 GPU/加速器空卡监测，并按探针契约在用户目录编写跨机或异构平台（NPU/PPU/Slurm 等）自定义探针。用户说「有空卡就提醒我」「帮我等卡」「盯卡」或调用 gpu_watch / gpu-idle-watch 时使用。
---

# GPU 空卡监测

## 核心分工

- **监测底座归宿主插件**：定时调度、重启持久化、按卡去重、侧栏/底栏状态展示与非打断唤醒都由 Pi / OpenCode V2 插件完成，调用 `gpu_watch` 工具或 `/gpu-watch` 命令即可。
- **平台与拓扑差异归本地探针**：默认内置本机及 SSH `nvidia-smi` 探测；遇到昇腾 NPU、阿里 PPU、MUSA、ROCm、Slurm、Docker、跳板机或“同机多卡连续空闲”等规则时，不要在业务项目目录里建脚本，直接在用户目录 `~/.local/share/agent-skills/gpu-watch/probes/` 写一个自包含小探针。

## 常用动作

- 默认本机或简单 SSH 主机列表：
  - `gpu_watch({ action: "start", target: "local", interval: "10m" })`
  - `gpu_watch({ action: "start", target: "local,node-a,node-b", interval: "10m" })`
- 单次探测（验证卡况或验探针，不开启定时）：
  - `gpu_watch({ action: "check", target: "local" })`
  - `gpu_watch({ action: "check", probe: "~/.local/share/agent-skills/gpu-watch/probes/my-cluster.py" })`
- 查看与关闭：
  - `gpu_watch({ action: "status" })`
  - `gpu_watch({ action: "stop" })`
- 人类也可随时在输入框零 Token 直控：`/gpu-watch on [target] [interval]`、`/gpu-watch status`、`/gpu-watch now`、`/gpu-watch off`。

## 异构平台与跨机自定义探针

需要特事特办时（例如本地跑 Agent、经 SSH 登录远端昇腾/PPU 节点，或要按业务规则判定空卡）：

1. 在 `~/.local/share/agent-skills/gpu-watch/probes/<名称>.py`（或 `.sh`）写入探针脚本。**禁止放进业务项目仓库**；该目录随本机保存，套件升级不会覆盖。
2. 探针向 `stdout` 输出单段 JSON，并遵守以下契约：

```json
{
  "summary": "local 0/2空 · npu-a 1/8空",
  "idle": [
    { "id": "npu-a:chip-3", "label": "npu-a NPU 3（空闲 61.0 GiB）" }
  ]
}
```

- `idle`（必填数组）：每个元素须有稳定唯一的 `id`（底座按它去重，卡一直空不重复刷屏，忙后再空才重新提醒）和可读的 `label`。
- `summary`（可选字符串）：直接显示在侧栏里的最近采样摘要。
- 多机部分失败保护（可选）：若探针同时查多台机器，可额外输出 `"scopes": { "hostA": [...], "hostB": [...] }` 与 `"failedScopes": ["hostC"]`、`errors: ["hostC: ssh timeout"]`；失败主机不会清空其历史去重记录。
- 探针全部失败时以非零退出码退出并在 `stderr` 打印一行简短原因，底座会在侧栏显示该错误。

3. 写完探针后先跑一次 `gpu_watch({ action: "check", probe: "<路径>" })` 确认解析通过，再调 `start`。若需跨项目复用，可将别名写入 `~/.local/share/agent-skills/gpu-watch.json` 的 `profiles`（或直接用探针文件名作为 `target`）。

## 运行纪律

- **开启监测后**把目标、轮询间隔和状态告诉用户；若回执标出 `内存态·重启不保留`，明确告知当前环境未启用持久化。
- **收到空卡提醒后**先复查实时卡况，再按当前已授权的实验计划推进；启用监测本身不授权启动未批准的新实验。
- **任务结束即关闭**：当本会话等待的实验或算力任务全部完成、不再需要等卡时，主动调用 `gpu_watch({ action: "stop" })` 关掉当前会话监测并在回复中说明。
