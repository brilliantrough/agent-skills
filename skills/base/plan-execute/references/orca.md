# Orca 传输适配参考

适用基线：Orca v1.4.281+。利用异构模型互补偏置：低防御架构模型（如 `agy` / Gemini）主导全局规划、定稿与反过度工程终审；高细节工程模型（如 `opencode` / `pi` 下的 GPT）主导边界挑错、严谨落地与实跑复核。在 Orca 中直接使用 `pi` / `opencode` 开发时，亦可反向按需唤 1 路只读 `agy` worker 审结构与防御膨胀。

## 1. 环境门与模型参数核实

```bash
# 1. 核验真实 Orca 受管会话；未命中则自动切回 references/native-subagent.md，不改跑裸 CLI
[ -n "${ORCA_CLI_COMMAND:-}" ] && { [ -n "${ORCA_AGENT_SESSION_ID:-}" ] || [ -n "${ORCA_TERMINAL_HANDLE:-}" ]; }

# 2. 按需读取与当前二进制匹配的最新编排手册；跨机派发加 --reference references/placement-and-remote.md
"$ORCA_CLI_COMMAND" skills get orchestration
```

- **CLI 消歧与登录 Shell 别名**：优先调用注入的 `ORCA_CLI_COMMAND`（普通 shell 须核实 `orca-ide` 与匹配的 `ORCA_USER_DATA_PATH`，避免误调 `/usr/bin/orca` 屏幕阅读器）；接入新节点先在 Orca 终端跑 `type -a <Agent 命令>` 确认指向真实可执行文件，防止依赖当前目录的 alias 在 `agent_readiness` 退出。
- **模型参数实查（不凭记忆编造未登记 ID）**：用户未指定时只读检查目标机 `opencode` / `pi` 已登记的模型 ID（本仓模板默认路由为 `codex-newapi/gpt-6.3-astra`，不输出密钥）：
  - **`opencode`**：`--agent opencode --model <provider>/<model>`，**禁传 `--effort`**；
  - **`pi`**：`--agent pi --model <provider>/<model> --effort high`（核心重构终审可经授权用 `xhigh`）。
- **角色不可反用**：不让架构模型写大段复杂实现再交细节模型反复退回；若合法任务在执行端遭遇明显策略误拒，单步切回异构模型处理。跨机派发须先获节点级授权并跑通无敏感数据连通烟测。

## 2. 模式 A：常驻执行体首启与跨轮续派

**首轮启动常驻执行体**（加 `--keep-open` 使执行体标签页在完工后保持打开，便于用户旁观与后续续接）：

```bash
"$ORCA_CLI_COMMAND" orchestration worker-start \
  --environment local --worktree current --keep-open \
  --agent opencode --model "<MODEL>" \
  --task-title "<首轮任务标题>" --json --spec-file - <<'EOF'
目标与改动范围：<增量契约、允许写集与禁区>（不再向下续派实施 worker）。
质量档与验证：标准档依次执行叶级常驻 unslop-reviewer 清理增量差异、实跑静态检查与最小真实路径，再调叶级原生 verification-reviewer（附“无阻塞性 bug 即放行”）；显式轻量档完成实现并跑通真实路径后直出。
途中急报与完工简报：命中主文档三类例外事件时立即调用编排工具 `orchestration ask` 等待回复（常规阶段注记仅写 `task-update --note`，不唤醒）；完工通过 `worker_done` 按主文档 5 槽位回传。
EOF
```

记录回执中的 `dispatch:<dispatch_id>`，**结束本回合等待 Orca 唤醒**（绝不 `sleep` 或轮询 `check`）；收到 worker 的 `question` 唤醒时，主会话用 `"$ORCA_CLI_COMMAND" orchestration reply --id <message_id>` 应答（需先请示用户时，先发状态说明再等用户回复）。

**后续轮次原地续派同一执行体**（Orca 原生支持对同一 Run 内活跃、已完成或已关闭的 worker 执行 `send`，原地续接或重开其历史对话并在完工后再次以 `worker_done` 唤醒主会话；回执会标明 `follow_up` / `reopened` / `started_fresh`）：

```bash
"$ORCA_CLI_COMMAND" orchestration send \
  --to "dispatch:<dispatch_id>" \
  --subject "<本轮增量任务标题>" \
  --body-file - <<'EOF'
本轮增量目标：<新问题、根因结论与具体改动要点，无需重述已有背景>。
写集与验收：<受影响文件、需跑的真实检查命令与质量档要求>。
EOF
# 若执行体仍在执行旧轮次且需立刻改向，追加 --interrupt
```

- 发出 `send` 后同样**结束本回合等待 Orca 唤醒**；若唤醒载荷因超大被截断，按通知给出的 `check` 命令单次取回。
- 命中主文档轮换条件时，另调一次新的 `worker-start`；`send` 若报 `consumer_fenced` 或远端旧版本报 `dispatch_inactive`，按需另起新 worker。

## 3. 模式 B：正式双核闭环（与 `goal-run` / `goal-explore` 组合）

### 步骤 1：1 轮异构只读审方案 → 定稿门禁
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
收到启动回执后**结束本回合等待 Orca 唤醒**。收到 `worker_done` 后吸收阻断项原位定稿，向用户展示定稿路径与 3–5 行修订摘要，停在执行授权门禁（定稿与只读互审均不等于授权写代码）。

### 步骤 2：获授权后派发实施与复核
- 单分支默认 `--worktree current`（可带 `--keep-open` 便于后续返工续派）；获授权的多阶段或互斥分片用 `--worktree new-child` 分阶段推进、全过再合并：
```bash
"$ORCA_CLI_COMMAND" orchestration worker-start \
  --environment local --worktree current \
  --agent opencode --model "<MODEL>" \
  --task-title "按定稿实施与功能复核" --json --spec-file - <<'EOF'
定稿路径：<方案定稿路径>（严守写集、禁区、出口谓词与质量档；不再向下续派实施 worker）。
验证流水：标准档完成后依次调用叶级常驻 unslop-reviewer 清理增量差异、实跑静态检查与最小真实路径，再调用叶级原生 verification-reviewer（附“无阻塞性 bug 即放行”）；角色缺失如实披露。
途中急报与完工简报：命中主文档三类例外事件时立即调用 `orchestration ask` 等待应答；完工按主文档 5 槽位回传。
EOF
```
- 发出后同样**结束本回合等待 Orca 唤醒**。

### 步骤 3：主会话四轴反审与定点返工
- 核对实跑证据与 `verification-reviewer` 结论（Dispatch 退出不等于验收通过），完成四轴异构反审；核心重构可经授权加派 1 路高推理档只读终审（附“无阻塞性 bug 即放行”）。
- 需改代码时优先用 `orchestration send --to dispatch:<dispatch_id>` 交回原执行体实施并重过受影响检查与复核（结构返工封顶 1 轮）；全部通过后按授权合并 `--worktree new-child`。
