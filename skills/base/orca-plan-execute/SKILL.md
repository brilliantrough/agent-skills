---
name: orca-plan-execute
description: "在 Orca 会话中用跨 Agent／跨模型流程完成“初稿→异构只读审方案→主会话定稿”，获执行授权后交 `opencode`／`pi` 实施与功能复核，再由主会话审结构与观感。用于与 `goal-run`／`goal-explore` 并用的 Orca 跨模型协作、方案互审、跨机派发前验证和受管节点排查。命令走上游 orchestration 或 orca-cli；T3 双核用 t3-plan-execute。"
---

# Orca 跨模型双核开发

适用基线：Orca v1.4.281+（已核对至 v1.4.302 CLI 帮助），2026-12。已实机验证的一条双核组合：Antigravity 聊天作协调者，派发指定模型的 OpenCode 终端 worker 并被其回报唤醒。本流程自主调度的异构 worker 聚焦 **`opencode`** 与 **`pi`** 两端，不展开其他 Agent。仅查能力、讲方案或排查部署时保持只读；本机只读方案互审仅做审阅，写代码、建 worktree、跨机或推送仍须用户明确授权。收到带 Task 和 Dispatch ID 的 worker 前言时按前言执行，不重新当协调者启动本流程。

## 先确认入口和执行位置

- 按 Orca 的发现入口解析 `ORCA` 为当前会话的实际 CLI。用 `ORCA skills get orchestration` 读取派发、消息和恢复指南；工作区、终端或单向交接用 `ORCA skills get orca-cli`。跨机先读 `ORCA skills get orchestration --reference references/placement-and-remote.md`。命令以内置指南与已安装版本为准，不另维护完整命令表。
- 在受管 Linux 节点，优先用会话注入的 `ORCA_CLI_COMMAND`。普通 shell 先核对 CLI 身份，再用维护方提供的 Orca 可执行文件（如 `orca-ide`）和与运行服务匹配的 `ORCA_USER_DATA_PATH`；不能凭命令名 `orca` 排除调到 GNOME 读屏器。能读指南不等于能派发：Chat 会话看环境里有没有 `ORCA_AGENT_SESSION_ID`，Orca 终端看有没有 `ORCA_TERMINAL_HANDLE`，都没有就跳过 Orca 派发，不伪造身份，不改跑裸 CLI。
- 网关浏览器入口和节点配对是两件事。回环监听和 `--no-pairing` 不证明禁止配对。Agent 的命令、凭据和出网条件取决于目标节点及服务进程环境；连接异常先核对服务侧的配置来源，不输出配置值，不擅改服务、代理或配对设置。
- Orca 在终端里按命令名启动 Agent，会经过那台机器登录 shell 的别名和函数。节点若把 Agent 命令名包装成别名，而当前目录缺它依赖的文件，启动会在 `agent_readiness` 退出。接入新节点时，在 Orca 终端里用 `type -a <Agent 命令>` 核对它指向真实程序。

## 角色分工与模型选型（严禁反用）

本流程依靠 Orca 在不同 Agent 与模型之间直接切换，无需手动搬运上下文；未处 Orca 受管会话时不强行套用。

- **架构与观感角色（主会话／协调者）**：选用全局把握强、抓重点快的模型与宿主（如 Gemini 4 Neon `high`）。负责调研、起草方案初稿、吸收审稿意见后定稿，以及交付前的结构、Ponytail 精简度与人类观感审查。
- **方案细节审阅与代码落地角色（`opencode` / `pi` worker）**：选用细节敏感、工程实现稳健的异构模型（如 `opencode` 或 `pi` 下的 GPT-6.3 Astra，`pi` 传 `--effort high`，`opencode` 沿用端侧常规高档）。负责只读审初稿揪出遗漏边界，以及按定稿写代码并验证；写代码不为求全盲目拉高到 `xhigh`/`max`（慢且代码易啰嗦）。
- **严禁反用角色**：不要让擅长搭骨架的架构模型直接写大段复杂实现、再交由细节控模型反复审代码打回；反用会导致边角补丁层层堆叠、难以收口。
- **审阅放行铁律（防死循环）**：派发细节型模型审方案或审代码，spec 中**必须写明“只判阻塞性缺陷（架构硬伤、需求漏项、真实接口／状态／数据／安全风险、可复现功能 bug）；无阻塞即放行，非阻塞建议单列供参考、不打回”**。方案互审最多 1 轮，品味／结构返工最多 1 轮。
- **验收分级与全自动三角色**：低风险小改动（轻量档）由主会话看一眼差异并核对最小路径即可；核心功能或大重构在标准档基础上，可经授权再派一路高档位或异构只读把关 worker（如 `pi` 配 `--effort xhigh` 或另一模型家族，同样附“无阻塞性 bug 即放行”），配合 `--worktree new-child` 分阶段实施与验收、全过再合并。

## `opencode` / `pi` 参数核实与先验组合

- 锁定协调者、审方案／执行 Agent（`opencode` 或 `pi`）、目标节点、工作区和模型；不把某台机器的模型 ID 写死成唯一值，也**严禁凭记忆编造模型名**：用户已指定就直用；未指定时只读核对目标机 `opencode`／`pi` 配置里的真实可用模型 ID（不打印密钥）或沿用其默认配置，无法证实就停，不换机、不换模型。
  - **`opencode`**：agent ID 必须是 `opencode`（`opencode2` 带 `--model` 会被拒）；`--model <provider>/<model>`（如 `codex-newapi/gpt-6.3-astra`），**不支持 `--effort`**；要求已有工作区、核实的 CLI 和可用模型，不套用 T3 默认模型或 `variant`。OpenCode 2.4.4 终端不收 `--model`，Orca 通过 `OPENCODE_CONFIG_CONTENT` 注入，排查时不要自己往命令里加。
  - **`pi`**：agent ID 为 `pi`；`--model <provider>/<model>`（如 `codex-newapi/gpt-6.3-astra`），可与 `--effort <level>` 成对传入（常规审方案／写代码用 `high`，核心把关按授权用 `xhigh`）。Pi Chat 走 RPC；需要特定扩展、命令反馈或定时任务时先实跑验证。
- 派发失败先读回执和它的 `next`，按提示清理残留；回执里有 Dispatch 而 Agent 没就绪时，再用 `worker-read` 查看输出。绕开命令名排查时用绝对路径起 Agent 并以 `worker-start --terminal` 接管，做法见上游 `references/low-level-topology.md`。
- 首次使用某台机器的新组合，经用户授权先跑一次无敏感数据的小任务，核实启动回执、实际 Agent／模型／启动面、终态及主会话唤醒；反向派发成功不能替代本次路线。不把 TUI 行为、源码或内部保活接口当作实际结果。
- 跨机先取得**节点级授权**。在受管部署中，发起节点可借配对使用目标 Orca，权限边界不是浏览器账号；共享节点无明确访问与撤销规则就不派。按上游参考核对目标项目、工作区和基线并走一次两节点轻量试跑；目标不会自动拿到未提交改动或私有文件，移交材料、建工作区或推送分别确认授权，不传凭据。

## 标准动作示范（`opencode` / `pi`）

下面示范给出最小不跑偏动作骨架（按本机实际模型替换 `<MODEL>`，不照抄僵化参数）。

### 动作 0：环境门与内置指南

```bash
# 1. 仅真 Orca 受管会话执行；不满足则跳过跨模型步骤并一句说明，严禁改跑裸 opencode/pi CLI 或原生同模型子代理冒充
[ -n "${ORCA_CLI_COMMAND:-}" ] && { [ -n "${ORCA_AGENT_SESSION_ID:-}" ] || [ -n "${ORCA_TERMINAL_HANDLE:-}" ]; }

# 2. 若当前宿主未安装 orchestration 技能，先从内置 CLI 读最新派发与恢复规则
"$ORCA_CLI_COMMAND" skills get orchestration
```

### 动作 1：初稿落盘后自动 1 轮本机只读审方案（回合 A → 回合 B）

```bash
# 回合 A：方案初稿落盘后自动发起（--spec-file - 避免引号转义事故；沿用端侧默认模型时可省去 --model）
# OpenCode 形态（禁传 --effort）：
"$ORCA_CLI_COMMAND" orchestration worker-start \
  --environment local --worktree current \
  --agent opencode --model "<MODEL>" \
  --task-title "只读审查方案初稿" --json --spec-file - <<'EOF'
角色与禁区：只读审查，严禁修改任何文件、严禁新建 worktree、严禁执行写操作。
审查对象：<方案初稿文件路径>（可对照阅读相关代码：<关键目录或文件>）。
审查焦点：遗漏边界、接口/状态假设漏洞、不可行前提、反例与出口谓词缺口。
放行铁律：只判阻塞性缺陷；无阻塞即明确回复“放行”，非阻塞建议单列供参考、不打回。
返回格式：结论（放行 / 需修订）+ 阻塞项（证据位置与改法）+ 非阻塞建议（可选）。
EOF

# Pi 等价形态（可传 --effort high）：将上面 --agent / --model 一行换为
#   --agent pi --model "<MODEL>" --effort high
```

- **回合 A 收尾**：确认回执就绪并记下 `dispatchId`／`runId` 后，一句说明“已派发只读方案审查，等待回传”并**立刻结束本回合等待 Orca 唤醒**；严禁 `sleep`、轮询 `orca orchestration check` 或通过终端读/写 worker。
- **回合 B 收敛**：被 Orca 唤醒拿到 `worker_done`（载荷过大时按唤醒给出的 `check` 命令取一次）后，吸收真实阻塞项原位修订初稿，过滤或单列非阻塞建议，向用户展示定稿路径与 3–5 行审稿修订摘要，**停在执行授权门禁**。

### 动作 2：获执行授权后派发实施

```bash
# 单分支用 --worktree current；经授权的多阶段或并行隔离用 --worktree new-child
"$ORCA_CLI_COMMAND" orchestration worker-start \
  --environment local --worktree current \
  --agent opencode --model "<MODEL>" \
  --task-title "按定稿实施与功能验证" --json --spec-file - <<'EOF'
定稿路径：<方案定稿文件路径>（以定稿中的写集、禁区、出口谓词与质量档为准）。
范围与约束：只改授权写集，不触碰禁区，不自行 git push；不再向下续派实施 worker。
验证要求：标准档完成代码后先跑 unslop-changes，再跑适用静态检查与最小真实路径，最后调用叶级原生 verification-reviewer（附“无阻塞性 bug 即放行”）；角色缺失如实汇报。
回传证据：改动清单、实跑命令与结果、独立复核结论、未验项与阻塞。
EOF
# Pi 等价形态同上改为 --agent pi --model "<MODEL>" --effort high；拿到回执后同样立刻结束回合等唤醒。
```

## 跨模型双核流程（含与 `goal-run` / `goal-explore` 并用）

用户同时显式调用 `goal-run`／`goal-explore` 与本 skill 时：需求解构、高密度对齐（`grilling`）与蓝图初稿落盘由 `goal-*` 负责，**不重复访谈或另写一套计划**；初稿落盘后自动接动作 1 完成 1 轮跨模型互审定稿，停在 Hard Gate，获启动授权后接动作 2 执行。

1. **主会话起草初稿 → 自动 1 轮本机只读审方案 → 主会话定稿。**
   - 单独使用本 skill 时，主会话按 [`goal-first`](../goal-first/SKILL.md) 与 [`grilling`](../grilling/SKILL.md) 对齐问题并写出方案初稿（跨模块或长任务按 [`plan-brief`](../plan-brief/SKILL.md) 落盘，小任务落短契约）。
   - 初稿写完后、提交用户定案前，按动作 0→1 自动向本机 `opencode`／`pi` 派发 **1 轮只读**异构审方案（跨机须先拿节点级授权）；收到回传后收敛定稿并摘要修订点，**停在执行授权门禁**。定稿与只读互审均不等于授权写代码、建 worktree 或推送。
2. **获执行授权后，执行 worker 实施并验证。**
   - 按动作 2 派自包含任务；同一工作区只设一名写入者，多阶段或并行写分片按 [`multi-agent`](../multi-agent/SKILL.md) 隔离，经授权用 `--worktree new-child` 分阶段实施与验收、全过再合并。
   - 执行 worker 不再向下委派，唯一例外由协调者在 spec 里写明：标准档依次跑 [`unslop-changes`](../unslop-changes/SKILL.md)、适用静态检查与最小真实路径，以及一个叶级原生功能 [`verification`](../verification/SKILL.md) `verification-reviewer`（附无阻塞性 bug 即放行）；宿主缺该角色则报未完成。轻量档仅按低风险范围裁剪。
3. **主会话核对回传并审结构与观感（核心／大重构可加高档把关）。**
   - 靠 Orca 唤醒，不轮询、不终端注入；只读核查走上游只读入口，不消费他人邮箱。收到回传后核对授权差异、实跑结果、独立复核和未验项；Dispatch 结算成功不等于项目通过。
   - 冻结写入后，标准档调用主宿主原生只读角色审结构、Ponytail 精简度与人类观感；缺已验证只读审查路径就披露缺口。核心功能或大重构需要加强把关时，经授权再派一路高档（如 `pi --effort xhigh`）或异构只读把关 worker（附无阻塞性 bug 即放行）。
4. **原执行端定点返工，主会话验收与合并。**
   - 结构或功能问题回交原执行端并沿用既有工作区与写权；品味／结构返工最多 1 轮，功能缺陷修通或报阻塞，行为变更须重过功能复核。
   - 按授权合并验过的 worktree 并核对最终差异，交付功能验证、结构审查和未过门禁。沉默、超时或入口不可见不证明旧 worker 已退出，按上游恢复指南处理，不重复派发。

升级 Orca、切换 Chat／终端、改变 `opencode`／`pi` 路由或目标节点后，先重验受影响路径。只把可复现的流程差异回流本 skill。
