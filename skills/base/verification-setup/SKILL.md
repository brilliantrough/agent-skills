---
name: verification-setup
description: "在开启工程开发或科研课题前，先剖析问题并借助成熟测试/评测工具链搭建统一的验证与评价基座（Verification / Evaluation）及静态快拦截，经红灯或基线校准后再反推规划与迭代。默认标准档，小任务支持轻量版或直接跳过。日常单次改动复核用 verification，长期建规查 trust-pyramid。"
---

# Verification Setup：评测与验证基座先行（Harness & Oracle First）

在复杂工程或科研课题开写业务代码前，先把**快而可信的反馈标尺（Test Harness & Evaluation Oracle）**立住并完成校准。面向 Agent 开发时，**Verification（确定性二值正反例）**与 **Evaluation（连续指标、基线对照与 Rubric 评分）**处于**同一层级**，按问题性质组合使用。

**完整流程是默认标准档，不是所有任务的必经门槛**：
- **直接跳过**：行为与验证命令已清晰的局部修改，直走 [`steady-do`](../steady-do/SKILL.md) Fast-Path；
- **轻量版**：非安全/防损高风险的小型工具或独立小实验，免写蓝图文书，直接锁定 **1 条真实入口命令 + 1 个核心正例 + 1 个高代价反例（或基线指标）**，校准能抓错后立即开干。

## 1. 剖析风险面与选型成熟评测栈

- 用 [`problem-framing`](../problem-framing/SKILL.md) 锁定目标不变量与最易出现**空洞通过（Vacuous Pass）**的伪绿灯场景；只读盘点仓库既有门禁、CI 与依赖，并对照 [领域风险探针与成熟评测栈](references/domain-probes.md) 初筛缺口。
- **拒绝从零手搓评测/检查框架**：优先接入各领域成熟工具（如静态 AST 规则用 `ast-grep`、CLI 回归用 `bats-core` / `trycmd`、性质测试用 `Hypothesis` / `fast-check`、LLM/Agent/RAG 评测用 `promptfoo` / `inspect-ai` / `RAGAS` / `DeepEval`、UI 无障碍对比度用 `@axe-core/playwright`）。

## 2. 对齐 P0 最小基座（按需停顿门禁）

遵循 **P0 最小必需项** 原则：首条垂直切片跑通前，只建当前即要消费的 **1 条真实入口 + 1 个核心正例 + 1 个致命反例/可复现基线**，绝不预搭多表面大矩阵或空壳测试平台。

- **无分歧直通，有分歧按需停顿**：若仓库惯例与验收口径已清晰，亮明 1 行默认假设直接进入第 3 步；仅当防损边界、评测指标口径或高成本算力预算存在实质分歧时，合并一轮提问（附推荐项）并以 `验证蓝图待确认，尚未修改项目` 停顿等待（T3 双核环境获批后可衔接 [`t3-plan-execute`](../t3-plan-execute/SKILL.md) 落地）。

## 3. 落地与校准标尺（红灯证明与基线锁死）

1. **毫秒级静态快拦截**：按 [`trust-pyramid/references/static-checks.md`](../trust-pyramid/references/static-checks.md) 前置类型、Schema、导入边界与敏感信息扫描。
2. **单一门禁与诚实 `SKIP`**：确定性正反例与轻量评测并入项目既有单一检查入口（慢速全量评测单设子命令，不拖慢快循环）；缺 GPU/凭据/真机宿主时显式输出 `SKIP` 与原因，逐条排除 [反伪绿灯清单](references/domain-probes.md#反伪绿灯自检清单)。
3. **红灯证明（Red-Capable Proof）与基线校准**：
   - *Verification*：必须在最小违规输入或临时故障注入上**实跑确认变红（`FAIL`）**、恢复后变绿（`PASS`）；
   - *Evaluation*：在未改码基线上实跑出可复现基准值（锁定 commit、模型、seed、split 与硬件口径）。
4. **遵循质量门禁**：基座代码自身按约定质量档经 [`unslop-changes`](../unslop-changes/SKILL.md) 与 [`verification`](../verification/SKILL.md) 验收，并在项目既有测试说明（如 `tests/README.md`）补几行口径记录。

## 4. 反推规划，驱动迭代（Done when）

将校准完毕的正反例、基线与退化阈值直接作为 [`plan-brief`](../plan-brief/SKILL.md)（工程）或 `exp-workflow`（科研）的里程碑准出判据：后续每步开发（[`steady-do`](../steady-do/SKILL.md)）实时跑此快循环，新功能按 [`verification`](../verification/SKILL.md) 增量补最小回归，重复失误按 [`trust-pyramid`](../trust-pyramid/SKILL.md) 升格静态规则。

- [ ] P0 验证/评测入口已并入统一命令，且已通过真实红灯故障注入或可复现基线运行完成校准。
