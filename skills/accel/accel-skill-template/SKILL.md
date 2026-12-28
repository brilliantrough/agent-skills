---
name: accel-skill-template
description: "算力平台知识三层解耦与入仓模板（仅手动或交棒触发）：将跨平台方法论（accel-*/SKILL.md）、多厂商适配参考（references/<vendor>.md）与仅留本机的宿主机档案（.agents/host-profile.md）分层归档。"
disable-model-invocation: true
---

# Accelerator Skill Layering & Host Profile Template

平台经验沉淀的核心不变量是**按可变性三层解耦（Immutable Methodology × Coexisting Vendor Adapters × Local-Only Host Profile）**：跨平台方法论固定在 `SKILL.md` 永不随单台机器覆写，多厂商差异作为 `references/<vendor>.md` 在仓库内并存演进，而单台机器的路径、挂载与环境清单严格留在宿主机本地档案中，绝不入仓。

提交任何跨机共享改动前，必须用 [`platform-environment-skill-audit`](../platform-environment-skill-audit/SKILL.md) 完成凭证与主机指纹脱敏审计。

## Glossary

- **Immutable Methodology（不可变跨平台方法论）**：`accel-platform-install`、`accel-pytorch-python`、`accel-pytorch-code-porting` 与 `accel-init` 的 `SKILL.md` 主文件，承载厂商中立的抽象、隔离与验证契约。
- **Portable Vendor Adapter（可迁移厂商适配参考）**：各 Skill 目录下的 `references/<vendor>.md`（如 `references/musa.md`、`references/ascend.md`）与公共生态注册表 [`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md)，进入 `upstreaming path` 供所有同平台机器复用。
- **Host-Bound Profile（宿主机本地档案）**：实例化自 [host-environment.md](templates/host-environment.md) 的 `.agents/host-profile.md`（项目级）或 `~/.agents/skills/local-python-environment/SKILL.md`（用户级），标记为 `never upstreamed`。

## 1. 三层归属边界表

| 层级 | 载体路径 | 允许收录的内容 | 分发与演进策略 |
| --- | --- | --- | --- |
| **跨平台方法论** | `accel-*/SKILL.md` | `torch.accelerator` HAL、`uv` 分裂视野绑定、容器/`Lmod`/前缀隔离与 L1–L6 验证阶梯 | 随套件同步更新；**禁止**为单一硬件平台覆写正文 |
| **可迁移厂商适配** | `accel-*/references/<vendor>.md`、[`kb-accel-sdk`](../../kb/kb-accel-sdk/SKILL.md) | 厂商标准路径（如 `/usr/local/Ascend`）、包族路由表、兼容矩阵实查命令、已验证排障表 | 多厂商文件并存入仓（`upstreaming path`），经脱敏审计后提交 |
| **宿主机本地档案** | `.agents/host-profile.md` 或本机 `~/.agents/skills/<host>-environment/SKILL.md` | 主机名、内网/挂载卷拓扑、容器镜像缓存、本机 `uv`/`conda`/`Lmod` 路径与已装环境表 | **仅留本机（`never upstreamed`）**；按 [host-environment.md](templates/host-environment.md) 填写 |

## 2. 编写可迁移厂商适配参考（`references/<vendor>.md`）

仅在目标平台走完验证阶梯并拿到实测证据后提炼入库（未实跑的分支显式标 `(未验证)`）：

1. **版本行必附重查命令与日期**：记录已验证版本元组时，同步附上厂商索引实查命令（如 `pip index versions --index-url ...` 或官方矩阵 URL）与核验日期，避免过期版本变成死规则。
2. **保留厂商标准路径、剥离个人路径**：厂商安装包的标准前缀（如 `/usr/local/Ascend`、`$HOME/opt/<vendor>/<version>` 占位符）属于有效可迁移信息；真实用户名、私有 `/data` 挂载名、作业号与 PID 一律剔除。
3. **故障表按“症状 → 根因 → 确定性处置”成对记录**：只收录实机复现过的链接、ABI、命名空间遮蔽或算子数值问题，并在所属 `SKILL.md` 中用相对链接显式索引该 `references/<vendor>.md` 文件名。

## 3. 维护宿主机本地档案

在服务器上基于 [templates/host-environment.md](templates/host-environment.md) 建立本机档案：

- 单项目独占或团队共享工作目录时，写入项目未跟踪的 `.agents/host-profile.md`；整机跨项目共用时，写入本机 `~/.agents/skills/local-python-environment/SKILL.md`。
- 如实登记硬件卡型与数量、大容量存储卷与缓存软链、容器/`Lmod`/`uv`/`pixi`/`conda` 实际入口，以及每套已通过 L1–L6 阶梯的环境版本行与日期。

## 4. 入仓审计准出条件（Done when）

- [ ] `accel-*/SKILL.md` 保持平台中立，未因新增厂商经验而删除或覆盖既有其他厂商的 `references/<vendor>.md`。
- [ ] 每个新增或修改的 `references/<vendor>.md` 均已在其所属 `SKILL.md` 正文中通过相对链接可达，且所有版本行附有核验日期与重查入口。
- [ ] 已对候选提交文件运行 [`platform-environment-skill-audit`](../platform-environment-skill-audit/SKILL.md)（含密钥扫描与主机指纹检索），零个人路径、内网 IP、主机名或凭据残留。
- [ ] 宿主机本地档案（`.agents/host-profile.md` 或 `<host>-environment`）确认处于 git 未跟踪或仓外位置，未混入提交集。

## Rejected framings

- **就地改写 `SKILL.md` 把旧平台挤进 git 历史**：这会让同一团队无法同时维护 CUDA、Ascend 与 MUSA 服务器，也会在下一次 `skills-sync.sh` 更新时引发漂移冲突。
- **未跑通 L1–L6 就把猜测命令写进厂商参考**：未经实机验证的依赖组合极易遗漏隐藏系统库（如 `libatb.so`、`libmpi.so.40`）或 ABI 冲突。
- **为了“彻底脱敏”把厂商标准目录和精确包名也删成空话**：剥离的是宿主机私有指纹，厂商标准包名、索引 URL 与报错符号必须精确保留。
