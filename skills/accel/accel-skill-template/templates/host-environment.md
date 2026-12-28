# 宿主机本地环境档案模板（Host-Bound Profile Template）

> **使用方式**：将本模板复制到宿主机本地的 `.agents/host-profile.md`（项目级，确保被 `.git/info/exclude` 或 `.gitignore` 忽略）或 `~/.agents/skills/local-python-environment/SKILL.md`（整机用户级）。**本档案仅保存在本机，绝不提交至公共仓库（`never upstreamed`）。**

```yaml
---
name: local-python-environment
description: "Use ONLY on this host when inspecting hardware, storage mounts, container/Lmod modules, or creating/repairing uv/pixi/Conda environments; records host-bound hardware inventory, /data storage topology, cache locations, and validated accelerator stacks."
---
```

# Local Host Profile（`{{HOST_IDENTIFIER}}`）

## 1. 硬件、驱动与存储拓扑

| 项目 | 本机实况 |
| --- | --- |
| 主机架构与系统 | `{{架构 / 发行版 / 内核版本}}` |
| 加速器与内核驱动 | `{{卡数 × 型号 / 显存容量 / 驱动与固件版本 / SMI 命令}}` |
| 容器与集群调度 | `{{Docker / Apptainer / Slurm / Kubernetes / Lmod 可用状态}}` |
| 系统盘边界 | `{{挂载点与剩余空间；仅放系统与轻量配置，禁放大模型与缓存}}` |
| 大容量数据卷 | `{{/data 实际物理挂载或软链目标、容量与共享读写规则}}` |

## 2. 模型、数据集与缓存目录约定

- 模型与数据集存储策略（遵循 `model-datasets`）：`{{Flat Local Directory (/data/models, /data/datasets) 或 Content-Addressed Cache (HF_HUB_CACHE) 实际路径}}`。
- 包与编译缓存落点：`UV_CACHE_DIR={{路径}}`、`PIP_CACHE_DIR={{路径}}`、`TORCHINDUCTOR_CACHE_DIR={{路径}}`。

## 3. 运行时与 Python 环境清册

| 环境类型 | 入口路径 / 镜像标签 | 用途与绑定平台栈 | 维护约束 |
| --- | --- | --- | --- |
| 厂商容器 / 预置 venv | `{{镜像 URI 或 /usr/local/... 路径}}` | `{{如 CANN / MUSA 专用推理环境}}` | `{{只读复用，禁止在原环境直接 pip upgrade}}` |
| `Lmod` 模块 | `{{module load ...}}` | `{{集中维护的用户态 SDK}}` | `{{配合项目独立 uv venv 使用}}` |
| `uv` / `pixi` / `conda` | `{{路径与版本}}` | `{{日常项目虚拟环境}}` | `{{共享机命名规范：<user>_<project>}}` |

本机镜像源与代理实况（先实查再记录，不硬猜）：

```bash
command -v uv pixi conda apptainer module
python3 -m pip config list
```

- PyPI / 内网制品库索引：`{{实际生效 URL}}`
- Hugging Face / ModelScope 镜像或离线缓存策略：`{{HF_ENDPOINT / HF_HUB_OFFLINE 状态}}`

## 4. 已验证加速平台栈台账（Validated Stacks）

每跑通一套 L1–L6 验证阶梯追加一行（脱除临时 PID 与私有作业名）：

| 验证日期 | 环境 / 容器标识 | 兼容元组（SDK / Python / `torch` / 后端 / `triton` / 推理框架） | 已通过阶梯 | 备注与激活脚本 |
| --- | --- | --- | --- | --- |
| `{{YYYY-MM-DD}}` | `{{env 或 image}}` | `{{精确版本行}}` | `{{L1–L6}}` | `{{env.sh 路径或特殊环境变量}}` |

## 5. 与跨平台 Skill 的协作分工

- 本档案只记录当前宿主机的物理路径、配额与已装实例（`never upstreamed`）。
- 跨平台供给、Python 依赖绑定与代码移植方法论分别遵循 `accel-platform-install`、`accel-pytorch-python`、`accel-pytorch-code-porting` 及其 `references/<vendor>.md` 与 `kb-accel-sdk`。
- 本机安全禁区：`{{不动系统 Python、不占他人活跃卡、不清理共享正在使用的包缓存、需要管理员权限的驱动操作清单}}`。
