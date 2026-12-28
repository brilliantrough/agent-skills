---
name: consolidator
description: 语义保持的项目重构整理与死资产剪枝（仅由用户显式触发）：借助静态死代码/克隆分析工具清理伪安全防御产物、临时囤积与浅层重复，重组长期文档/记忆，并委派独立只读 consolidation-reviewer。
disable-model-invocation: true
---

# Consolidator：语义保持的存量重构与去沉积

**仅在用户显式调用 `consolidator`、要求存量整理或落地 [`codebase-taste`](../codebase-taste/SKILL.md) 已拍板重构方案时启用。** 核心取舍遵循 [`goal-first`](../goal-first/SKILL.md) 的 **Ponytail** 契约：宁可承担少量可快速补回的小返工，也不长期背负无真实消费者的死代码、透传浅层、伪安全校验脚手架与过期流水账。

整理即在授权范围内**直接动刀删改**（无须先交另一份待办报告）；未指定范围时先向用户确认目标模块，绝不擅自全仓清洗或触碰他人未提交工作。

## 1. 先用确定性工具扫描，再做语义核实（Anti-Hand-Rolling）

宣称“未使用”或“重复”前，优先用语言生态成熟的静态工具扫描候选，再结合动态入口做一次消费者核实，不靠肉眼全仓盲搜：

- **死代码、孤儿导出与废依赖**：JS/TS 用 **`knip`**；Python 用 **`vulture`**（死代码）、**`deptry`**（废依赖）、**`ruff` (`F401`/`F841`/`ERA001`)**；配合 LSP `findReferences` 核查 CLI、配置字符串、反射与序列化读写双端。
- **重复克隆与结构坏味道**：用 **`jscpd`** 定位跨文件克隆块；若宿主装有外置 `ponytail-*` 套件（`ponytail-audit`/`ponytail-debt`/`ponytail-review`），直接复用其标准识别 `shortcut: <限制>, <何时升级>` 债务与过度封装。
- **迁移纪律**：结构搬迁与行为修补按 **Tidy First** 拆成独立提交；跨模块大改采用 **Strangler Fig** 渐进替换；移除旧保护前严守 **Chesterton's Fence**（先查明引入原因与真实消费者）。

## 2. 默认直接清除的两类沉积物

投机防御、**热路径非语义诊断守卫**与保留举证的唯一完整判据源见 [`trust-pyramid/references/quality-recipes.md`](../trust-pyramid/references/quality-recipes.md#1-注释与临时补丁)：

1. **伪安全校验与热路径纯诊断断言**：一次性 Agent 自产 `hash`／字节 diff／`manifest`／`inventory`／自检脚本连同生成器一并删净；内部重复判空、无消费者兼容层、以及确认不承载正常控制流（如异步 `GradScaler` 跳步）的热路径同步 `.item()`/`isnan` 体检在授权内直接清除或降频（交付时单列《守卫改动与风险清单》）。
2. **临时囤积（Scratch Hoarding）**：`scratch`/`probe`/`debug` 脚本、可重生成的中间缓存、变体副本与一次性快照**直接删除**——不新建 `archive/`、`attic/`、`keep/`、`v2` 换目录收藏。

**保留底线**：外部信任与路径安全边界、不可逆数据防损、真实故障恢复、原始实验数据、正式 lockfile／许可证、持续回归用例及有效 `shortcut:` 必须完好保留；高代价核心纪律在关键决策点的短句复现不视作冗余。

## 3. 三域不变量（代码 · 报告 · 记忆）

- **代码契约**：保持公开导入、CLI、返回值、错误语义与数值计算口径（`dtype`、随机性、梯度、checkpoint 恢复）不变；若生成物有误，必须追溯并修到**唯一生成源**。
- **实验与技术报告**：保留完整比较契约（模型、硬件、split、seed、单位、基线）以及**有效阴性结果、失败边界与未知项**，合并同义流水，行文走 [`readable-docs`](../readable-docs/SKILL.md)。
- **项目文档与记忆**：`AGENTS.md` 顶部的 `user-discipline` 块属用户强制指令，永不删改或降级。动笔改写未被 Git 跟踪的本地文档／记忆目录（如私有 `docs/`）前，先核实已有可恢复基线或在记忆目录外留一份整理前快照。
  - 按 [`save-mem`](../save-mem/SKILL.md) 与 [`project-profile`](../project-profile/SKILL.md) 沿用仓库既有载体（默认纯 Markdown `ARCHITECTURE.md` / `CONTEXT.md` / `docs/adr/`；StrictDoc `.sdoc` 仓保持被引用 UID 与历史 `Superseded` 链完好，改后跑 `save-mem/scripts/check_size.py docs` 与 `strictdoc export .`），并保持各并行科研路线的“推进状态 vs. 认识状态”独立清晰。

## 4. 验证与独立 `consolidation-reviewer` 审查（Done when）

1. **实跑最小真实路径与既有门禁**：确认调用链未破损（编译/导出通过不等于行为等价；无法本地执行的路径明示为未验证）。
2. **委派独立 `consolidation-reviewer`**：冻结整理范围，将整理前基线、完整 `git diff`、保护契约与验证输出自包含移交原生只读 `consolidation-reviewer`（审查规范见 [references/reviewer.md](references/reviewer.md)；Pi / OpenCode / Claude / Codex / DSH 调用各自注册角色，缺失角色如实披露；若整理中夹带了业务功能变更，还须按 [`verification`](../verification/SKILL.md) 过功能复核）。

- [ ] 授权范围内的死代码、伪安全脚手架与临时囤积已彻底删除（无换目录收藏），真实契约与阴性证据完好，且已通过既有门禁与 `consolidation-reviewer` 核验。
