# 项目级 pstack 接入与特化契约

`pstack`（官方基线：[`cursor/plugins` pstack 0.15.48](https://github.com/cursor/plugins/tree/005d8f6e8ec057b738adcd08a08b30db0478402d/pstack)，MIT 许可）是面向重度工程仓库的可选外部工作流组件，而非本套件全局依赖。仅在跨模块长期维护、具备完整 CI/PR 流水线且用户明确要求评估或引入时接入；日常开发与科研直接复用本套件的 [`steady-do`](../../steady-do/SKILL.md) 与 [`multi-agent`](../../multi-agent/SKILL.md)。

## 1. 本地化接入的四项核心能力

不引入 Cursor 云端 VM 或第二套配置/记忆系统，全部映射到目标开发机的原生子代理与项目既有 Git/CI 入口：

| 模块 | 本地宿主适配要求 |
| --- | --- |
| **Swarm** | 主会话分片或同基线竞速（预先锁定取首个通过 / 排名 / 择优），收回全部分片证据后串行集成；未装 pstack 的项目直接用 [`multi-agent`](../../multi-agent/SKILL.md) |
| **Arena** | 同题同基线生成 $\ge 2$ 个独立候选，按预设标尺交叉评审、选底稿吸收优点并实跑验证；无跨厂商评委时如实声明 |
| **Worktree** | 竞争写入时经用户授权建隔离 Git worktree；改写上游 `worktree-audit.sh` 使其检查当前宿主的活跃会话、未提交改动与未合并提交，存疑一律留存不删 |
| **交付终点（Endpoint）** | 按任务单次授权区分**“做到 PR”**（建分支/推送/开 PR 跟进 CI，留给人类合并）与**“做到合并”**（核验必需 CI、独立复核与平台审批后合并并回读确认）；禁止借降低门禁凑绿灯 |

## 2. 与本套件共存的四条边界

1. **先打冲突补丁再启用路由**：将上游 `feature` 单线强制委派改为按 [`multi-agent`](../../multi-agent/SKILL.md) 独立性触发；将 `swarm` 默认 `cloud` 改为显式本地 `shared`/`worktree`；将 `setup-pstack` 全局 `alwaysApply` 收窄为项目级作用域。移植后的规则落入项目技能目录（不塞入 OpenCode Commands 双份维护）。
2. **验证资产与记忆唯一**：pstack 产出的驱动脚本与测试并入项目既有门禁，不建第二份台账或长期记忆库；`interrogate`（会复制未提交改动进隔离 worktree）仅作按需对抗审查，不与 `verification-reviewer` 叠加成每次必跑的双重门禁。
3. **独立复核不可替代**：pstack 负责生成候选与过程证据；最终集成结果仍按 [`verification`](../../verification/SKILL.md) 触发条件由 `verification-reviewer` 独立复核。

## 3. `no-comments` 双文件补丁契约

项目引入上游 `no-comments` 与 `comment-sicko` 时，必须**同时修补这两个实际加载文件**，在保持“默认删除、保留举证”强约束的前提下兼容真实工程边界：

1. **承认有效技术债标记**：在 `comment-sicko.md` 保留名单中加入带明确升级条件的既有 `shortcut: <限制>, <何时升级>`（属 `ponytail-debt` 输入；本轮范围内能修则修并删标签，范围外则保留并报告，禁止为逃避清理新造 `shortcut:`）。
2. **保护未获准编码时的真实外部约束**：在 `no-comments/SKILL.md` 恢复分支中，对已被源码或外部协议证实的算法/单位/硬件/数据格式约束，优先编码进类型或测试后删注释；若当前仅做只读/受限清理未获准改业务代码，允许保留一行最小事实注释并报 `open`，不盲目删光警告留下静默陷阱。
3. **单会话快速通道隔离**：走 [`steady-do`](../../steady-do/SKILL.md) Fast-Path 的局部小改由主会话直接执行同一注释标准，不额外拉起 Comment Sicko 子会话。

## 4. 项目接入验收（Done when）

- [ ] 项目 `check` / CI 能静态校验已启用 pstack 入口及其角色/脚本路径可达（缺承诺入口时非零报错）。
- [ ] 从用户真实调用入口跑通所选模块（Swarm 分片回收、Arena 双候选合成，或 `no-comments` 对 `shortcut:` 与废注释的正反例区分），且交付终点严格停在当次授权边界。
