---
name: orca-plan-execute
description: "Orca 受管会话跨模型双核协作：主会话起草 → 异构模型 1 轮只读审方案 → 定稿门禁 → 派 opencode／pi 实施与功能复核 → 主会话异构终审。可与 goal-run／goal-explore 组合；T3 环境用 t3-plan-execute。"
---

# Orca 跨模型双核协作

利用异构模型的互补偏置消除同源盲区：**低防御架构模型（如 `agy` / Gemini）负责全局设计、定稿与反过度工程终审；高细节工程模型（如 `opencode` / `pi` 下的 GPT）负责边界挑错、严谨落地与实跑功能复核。** 全程遵循**仅阻断级缺陷拦截准则（无阻塞即放行）**，方案互审与结构返工各封顶 **1 轮**。

适用基线：Orca v1.4.281+。局部小改、纯样式微调或已有高覆盖回归保护的常规修补，直接在单端 `SOLO` 按 [`steady-do`](../steady-do/SKILL.md) 完成，不付跨模型调度开销；收到带 Task / Dispatch ID 的 worker 前言时按 worker 身份执行，不再二次充当协调者。

## 1. 环境门与模型参数核实

```bash
# 1. 仅在真实 Orca 受管会话启用；否则跳过跨模型步骤并一句说明，不改跑裸 CLI
[ -n "${ORCA_CLI_COMMAND:-}" ] && { [ -n "${ORCA_AGENT_SESSION_ID:-}" ] || [ -n "${ORCA_TERMINAL_HANDLE:-}" ]; }

# 2. 按需读取内置最新编排指南；跨机派发前另加 --reference references/placement-and-remote.md
"$ORCA_CLI_COMMAND" skills get orchestration
```

- **CLI 身份消歧与登录 Shell 别名排查**：
  - 受管会话优先用注入的 `ORCA_CLI_COMMAND`（普通 shell 须核实 `orca-ide` 与匹配的 `ORCA_USER_DATA_PATH`，避免误调 `/usr/bin/orca` GNOME 屏幕阅读器）。
  - Orca 启动终端 Agent 会经过目标机登录 shell 的 alias 与函数；接入新节点先在 Orca 终端跑 `type -a <Agent 命令>` 确认指向真实程序，防止依赖当前目录的 alias 在 `agent_readiness` 阶段退出。
- **模型参数实查（不凭记忆编造未登记 ID）**：用户未指定时只读检查目标机 `opencode`／`pi` 配置中已登记的模型 ID（本仓模板默认路由为 `codex-newapi/gpt-6.3-astra`，不输出密钥）：
  - **`opencode`**：`--agent opencode --model <provider>/<model>`（如模板默认 `codex-newapi/gpt-6.3-astra`），**禁传 `--effort`**；
  - **`pi`**：`--agent pi --model <provider>/<model> --effort high`（核心重构终审可经授权用 `xhigh`）。
- **角色不可反用**：不让架构模型写大段复杂实现再交细节模型反复退回；若合法任务在执行端遭遇明显策略误拒，单步切回异构模型处理。跨机派发须先获节点级授权并跑通无敏感数据连通烟测。

## 2. 标准双核闭环（支持与 `goal-run` / `goal-explore` 组合）

与 `goal-run`／`goal-explore` 并用时，问题解构、访谈与初稿保存由 `goal-*` 完成，初稿落定后直接接入下方**步骤 1B**。

### 步骤 1：主会话起草 → 1 轮异构只读审方案 → 定稿门禁
- **1A 初稿**：单独调用时，主会话按 [`goal-first`](../goal-first/SKILL.md) 与 [`grilling`](../grilling/SKILL.md) 写出方案初稿（复杂改造用 [`plan-brief`](../plan-brief/SKILL.md)）。
- **1B 派发只读审方案**：
  ```bash
  "$ORCA_CLI_COMMAND" orchestration worker-start \
    --environment local --worktree current \
    --agent opencode --model "<MODEL>" \
    --task-title "只读审查方案初稿" --json --spec-file - <<'EOF'
  角色与边界：只读审方案，不改文件，不建 worktree。
  审查对象：<方案初稿路径>（对照代码：<相关路径>）。
  焦点：接口/状态假设漏洞、边界反例、不可行前提与出口谓词缺口。
  放行准则：只判阻断级缺陷；无阻塞即放行，非阻塞建议单列供参考、不退回修改。
  EOF
  # Pi 等价形态改为 --agent pi --model "<MODEL>" --effort high
  ```
- **1C 唤醒定稿**：拿到启动回执后**结束本回合等待 Orca 唤醒**（不 `sleep`、不轮询 `check`）。被唤醒收到 `worker_done` 后（若载荷因超大被截断，按唤醒通知给出的 `check` 命令单次取回），吸收阻断项原位定稿，向用户展示定稿路径与 3–5 行修订摘要，停在**执行授权门禁**（定稿与只读互审均不等于授权写代码）。

### 步骤 2：获授权后派发实施与功能复核
- 单分支默认 `--worktree current`；获授权的多阶段或互斥分片可用 `--worktree new-child` 分阶段推进、全过再合并：
  ```bash
  "$ORCA_CLI_COMMAND" orchestration worker-start \
    --environment local --worktree current \
    --agent opencode --model "<MODEL>" \
    --task-title "按定稿实施与功能复核" --json --spec-file - <<'EOF'
  定稿路径：<方案定稿路径>（严守写集、禁区、出口谓词与质量档；不再向下续派实施 worker）。
  验证流水：标准档完成后依次调用叶级常驻 unslop-reviewer 清理增量差异、实跑静态检查与最小真实路径，再调用叶级原生 verification-reviewer（附“无阻塞性 bug 即放行”）；角色缺失如实披露。
  回传证据：diff 清单、实跑命令与输出、独立复核结论、未验项与阻塞。
  EOF
  ```
- 发出后同样结束回合等待 Orca 唤醒。

### 步骤 3：主会话异构反审与收敛合并
- 冻结写入，核对实跑证据与 `verification-reviewer` 结论（Dispatch 退出不等于验收通过）。
- **四轴异构反审**（若主会话本身是 `pi`／`opencode`，可按需唤 1 路只读 `agy` worker；与执行端同族 [`unslop-changes`](../unslop-changes/SKILL.md) 互补，不替代手动全仓 [`codebase-taste`](../codebase-taste/SKILL.md)）：
  1. 过度工程与多余透传抽象；
  2. 投机防御与热路径非语义同步断言；
  3. 边角功能膨胀；
  4. 需求语义与 UI/文本观感偏离。
  核心重构可经授权加派 1 路高推理档只读终审（附“无阻塞性 bug 即放行”）。
- **定点返工**：需要改代码时交回原执行端工作区实施并重过受影响检查与功能复核；结构返工最多 **1 轮**。全部通过后按授权合并 `--worktree new-child` 并交付最终证据。

- [ ] 方案互审与结构返工均未超过 1 轮上限，执行端完成了实跑路径与 `verification-reviewer` 复核，未验项已显式披露。

## Rejected framings

- **围绕非阻断风格偏好跨模型往返拉锯**：非阻断建议一律单列备查，不退回重改。
- **在普通 shell 伪造句柄或改跑裸 CLI 轮询**：非受管会话直接走单端流程，不轮询、不跨终端强行注入。
