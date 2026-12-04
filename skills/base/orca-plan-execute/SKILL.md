---
name: orca-plan-execute
description: "在 Orca 会话中对齐方案、授权后交给另一 Agent 实施与功能复核，并由主会话审查结构与观感。用于 Orca 双核开发、Orca 跨机派发前的验证和受管节点差异排查。操作命令走上游 orchestration 或 orca-cli；T3 Code 的双核协作用 t3-plan-execute。"
---

# Orca 双核开发

适用基线：Orca v1.4.281，2026-12。已实机验证的一条组合：Antigravity 聊天作协调者，派发指定模型的 OpenCode 终端 worker 并被其回报唤醒。Pi、OpenCode、Antigravity 等其他组合按实际验证过的启动面和执行组合使用。仅查能力、讲方案或排查部署时保持只读；只有用户明确授权 Orca 派发执行后才进入双核流程。收到带 Task 和 Dispatch ID 的 worker 前言时按前言执行，不重新当协调者启动本流程。

## 先确认入口和执行位置

- 按 Orca 的发现入口解析 `ORCA` 为当前会话的实际 CLI。用 `ORCA skills get orchestration` 读取派发、消息和恢复指南；工作区、终端或单向交接用 `ORCA skills get orca-cli`。跨机先读 `ORCA skills get orchestration --reference references/placement-and-remote.md`。命令随已安装版本查，不另维护命令表。
- 在受管 Linux 节点，优先用会话注入的 `ORCA_CLI_COMMAND`。普通 shell 先核对 CLI 身份，再用维护方提供的 Orca 可执行文件（如 `orca-ide`）和与运行服务匹配的 `ORCA_USER_DATA_PATH`；不能凭命令名 `orca` 排除调到 GNOME 读屏器。能读指南不等于能派发：Chat 会话看环境里有没有 `ORCA_AGENT_SESSION_ID`，Orca 终端看有没有 `ORCA_TERMINAL_HANDLE`，都没有就只查指南，不伪造身份或借用另一终端。
- 网关浏览器入口和节点配对是两件事。回环监听和 `--no-pairing` 不证明禁止配对。Agent 的命令、凭据和出网条件取决于目标节点及服务进程环境；连接异常先核对服务侧的配置来源，不输出配置值，不擅改服务、代理或配对设置。
- Orca 在终端里按命令名启动 Agent，会经过那台机器登录 shell 的别名和函数。节点若把 Agent 命令名包装成别名，而当前目录缺它依赖的文件，启动会在 `agent_readiness` 退出。接入新节点时，在 Orca 终端里用 `type -a <Agent 命令>` 核对它指向真实程序。

## 先验组合，再派业务任务

- 先锁定协调者、执行 Agent、目标节点、工作区和用户指定的模型。安装列表只证明该 Agent 已被识别，不证明它能以指定模型和启动面运行。OpenCode 显式选模型的已验证组合是 agent ID `opencode`，`opencode2` 带 `--model` 会被拒；它还要求已有工作区、目标执行机上核实的 CLI 和可用模型。不传 `--effort`，不套用 T3 默认模型或 `variant`。OpenCode 2.4.4 的终端界面不收 `--model`，Orca v1.4.281 是把模型写进启动配置的 `OPENCODE_CONFIG_CONTENT`，排查时也不要自己往命令里加。未指定模型时沿用目标端配置；指定路线无法证实就停，不换机、不换模型。
- 派发失败先读回执和它的 `next`，按提示清理残留；回执里有 Dispatch 而 Agent 没就绪时，再用 `worker-read` 查看它可用的输出。需要绕开命令名排查时，用绝对路径起 Agent，再以 `worker-start --terminal` 接管，做法见上游 `orchestration` 指南的 `references/low-level-topology.md`。
- 第一次使用某个组合，经用户授权跑一次无敏感数据的小任务。查启动回执、实际 Agent／模型／启动面、worker 终态及主会话收到的唤醒与结果。终端协调者另验状态上报、提示和自身取信；反向派发成功不能替代本次路线。Pi Chat 走 RPC；需要某个扩展、交互、命令反馈或定时任务时，先实跑该路径。不把 TUI 行为、源码或内部保活接口当作实际结果。
- 跨机先取得**节点级授权**。在受管部署中，发起节点可借配对使用目标 Orca，权限边界不是浏览器账号；共享节点没有明确的访问和撤销规则就不派。按上游参考核对目标自己的项目、工作区和基线，再走一次两节点的轻量试跑，证明任务在目标执行、Run 留在发起侧、结果回到发起会话。目标不会自动拿到发起端未提交的改动或私有文件；要移交材料、建工作区或推送基线，分别确认授权，不传凭据。

## 双核流程

1. **主会话敲定执行契约。** 按 [`goal-first`](../goal-first/SKILL.md) 锁定目标和停止条件；跨模块或高风险工作用 [`plan-brief`](../plan-brief/SKILL.md) 落盘，小任务直接在对话里约定。明确写入范围、禁区、验收与质量档，拿到执行授权后再派。主会话获准规划不等于能写、能建 worktree 或能推送。
2. **执行 worker 实施并验证。** 按上游编排派自包含任务：计划或其可见摘要、基线与既有改动、写集、Git／外部操作边界、停止条件和回传证据。同一工作区只设一名写入者；冲突和隔离条件按 [`multi-agent`](../multi-agent/SKILL.md) 处理。执行 worker 不再向下委派，唯一的例外经协调者在任务里写明：标准档先执行 [`unslop-changes`](../unslop-changes/SKILL.md)，再跑适用静态检查和最小真实路径，然后按 [`verification`](../verification/SKILL.md) 调用一个叶级的原生功能 `verification-reviewer`；不得续派实施 worker 或其他 Agent。宿主没有这个角色时报未完成，不拿主会话自查代替。轻量档只按项目允许的低风险范围裁剪。
3. **主会话核对回传并审结构。** 按上游回执结束回合，靠 Orca 唤醒，不轮询，不用终端注入补发。只读核查用上游的只读入口，不消费别人邮箱。收到回传后先确认授权差异、实跑结果、独立复核和未验项；Dispatch 结算成功不等于项目通过。冻结写入后，标准档调用主宿主原生只读角色审结构、Ponytail 精简度与人类观感。没有已验证的只读审查路径就披露缺口，不拿工作区或一段提示词冒充隔离。
4. **原执行端定点返工，主会话验收。** 结构或功能问题回交执行端，沿用已确认的工作区和写入归属。品味返工最多一轮；功能缺陷修通或明确阻塞。补跑受影响路径，行为或边界变更重过功能复核。主会话按授权整合并核对最终差异，交付功能验证、结构审查和未通过的门禁。沉默、超时或入口不可见不证明旧 worker 已退出，按上游恢复指南处理，不重复派发。

升级 Orca、切换 Chat／终端、改变执行路由或目标节点后，先重验受影响的路径。只把可复现的流程差异回流本 skill。
