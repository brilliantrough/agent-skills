---
name: steady-do
description: Develop ordinary features, plugins and cross-module changes in the current session. Clarify open decisions, implement and verify; when asked to execute an agreed plan start at implementation. Use quick-do for bounded changes and plan-brief for large frameworks, long migrations or a durable multi-stage plan.
---

# Steady Do: understand → clarify → implement here → verify

Apply `goal-first`: anchor work to the agreed outcome, current uncertainty, next useful action and stopping condition. Recheck on surprises or scope/cost growth; finish the full requirement, not every improvement discovered along the way.

## When this skill applies

- Ordinary feature, plugin, extension, and cross-module work in an existing project, implemented and verified in this session.
- The user's explicit workflow choice wins. Bounded and clear → `quick-do`; a large framework or migration needing a durable staged plan → [plan-brief](../plan-brief/SKILL.md); in T3 Code's Antigravity session, planning here and delegating execution to OpenCode → [t3-plan-execute](../t3-plan-execute/SKILL.md). Do not turn ordinary implementation into a planning-only handoff.
- **An agreed plan plus an instruction to execute:** read the plan and project instructions, verify the baseline, prerequisites and task endpoint, then start at step 3. Use the plan's decisions, verification and deliverables; ask only if a changed premise affects them. Merely writing or approving a design is not an instruction to implement it.
- These workflows govern requested development work; explanations and read-only questions need no workflow. Skill instructions are in English; replies and deliverables follow the user's language (Chinese by default).

## 1. Understand the request and project

- **User discipline first:** check any root AGENTS `user-discipline` block, apply relevant rules to scope and design, and immediately activate a newly invoked rule in the current plan and related work.
- Read the complete requirement and the decisions already settled in this conversation. Separate explicit requirements from open questions; establish the task baseline and distinguish existing user work before modifying files.
- If a proposed fix keeps recurring or two interpretations would pass the same check, use `problem-framing` to find a case that separates them. Carry the resulting behavior into acceptance; skip framing when the contract is clear.
- Read project rules, README, relevant entry points and modules. Trace the real flow, reuse opportunities, affected callers, and compatibility boundaries. Expand by relevance: wider than a single function, narrower than a whole-repo tour.
- **Prior art and mature solutions first:** for non-trivial new features, mechanisms, or library choices (not local fixes or existing-pattern edits), invoke [`prior-art`](../prior-art/SKILL.md) to run a real external primary-source search and align on an **Adopt / Wrap / Build** call before coding.
- **Look at the live site first (seconds, no approval):** activation command and interpreter, dependency versions that actually import now, launch commands, input/output formats, config paths, and whether anything relevant is already running. Inspect the interpreter instead of assuming system Python. Skipping ceremony is the point; skipping this look is not.
- Briefly state the goal, scope, non-goals, and observable completion criteria in chat. Do not create a plan document.

## 2. Grill the unresolved decisions

Use the round-based method below; it is self-contained and needs no separate skill or document workflow.

- **Find facts yourself; ask the user for decisions.** Consult code, config, project memory, and docs first. For uncertain external APIs or platform limits, check upstream docs, source, or issues before stating a constraint.
- Ask only questions that involve irreversible actions, breaking external contracts, or material scope/product acceptance splits. Give a recommendation and a brief trade-off for each. Resolve ordinary implementation details using project conventions.
- Group independently answerable questions in one round; defer questions that depend on unanswered ones. Use structured questions when available, otherwise numbered questions in chat, then wait for answers.
- After each round, recompute what its answers unblocked and ask the next round. Rounds continue while a further question would change one of those; stop once none remain, and pick the minimal reversible default for ordinary behavior/compatibility details—stating it in one recap line and starting.
- Skip settled questions. If the request and context already resolve the decisions, proceed to the recap.
- **Verification mode — mandatory decision; name it in the recap and justify it in one line:**
  - **Standard engineering mode (default for ordinary software work)**: reuse the project's checks, run the smallest real path, and keep one minimal executable regression for any new feature.
  - **TDD mode** — when explicitly requested or required by project policy; use the `tdd` skill and choose a seam that actually verifies the requirement.
  - **Smoke-and-read mode** (default for research, long-running, or heavy-compute work): the smallest real path + rereading your change + checking adjacent behavior; "the user runs the real workload afterwards" applies only when local compute/hardware is unavailable. No test scaffolding.
  - Rule of thumb: if writing and running an extra test costs more than the failures it would catch, skip it—this never waives the minimal executable regression required for new features.
- **Acceptance and responsibility** — what is observed, the expected result, and who runs/verifies what at the end. Reuse an agreed verification approach instead of asking again.
- Grill what the current requirement needs: implementation-critical and acceptance-critical ambiguity. Future requirements and per-function design stay out.

## 3. Recap and implement here

- Briefly recap the agreed scope, approach, and verification, then begin without an extra plan-approval gate. If the recap introduces an unresolved material choice, wait for its answer first.
- Keep the critical path and integration in this session; default to single-agent implementation. For two or more substantial independent branches or an explicit multi-agent request, use [multi-agent](../multi-agent/SKILL.md) and follow its mandatory guide for investigation or implementation. Use direct tools for short lookups; do not redo a worker’s search while waiting.
- For a source investigation, include the tool route in the handoff: native Glob for paths, Grep for text, Read for the relevant block (Pi: find/grep/read). If the path is known, start with Read; stop once the evidence answers the question.
- For ordinary development, use the session todo without a plan, launcher or separate report. When executing someone’s plan, deliver the evidence and artifacts it calls for.
- Run the project's agreed audits and checks, then continue to the task endpoint without asking about each covered action. A request to open a PR stops short of merge. Neither endpoint requires multiple workers.
- Work in coherent units: keep current exact source plus callers/contracts available through the edit, group independent lookups, and reuse unchanged evidence. Reread the affected unit after a match failure instead of retrying from a summary. For generated or minified output, find the editable source and generation path first.
- Change a failing method within scope and report the deviation. If a restriction applies to the action itself, stop that action immediately; never try another route to it. Reversibility is not authorization. Pause affected work if scope, external contracts or acceptance would change. Continue independent authorized work.
- Before destructive or irreversible actions, show the impact and obtain explicit authorization. Permission to start does not permit overwriting secrets or changing unrelated environments.

## 4. Keep ponytail taste and design hygiene

- Keep the smallest complete change that satisfies the agreed outcome: reuse existing code, then stdlib/native features, then mature installed dependencies or proven community libraries (with user approval if adding a new dependency). Do not hand-roll non-trivial parsers, protocols, or utilities when a mature fit exists; do not add a heavy dependency for a few trivial lines.
- Apply positive design anchors: favor **Deep Modules** and **Information Hiding**, **Make Illegal States Unrepresentable**, **Parse, Don't Validate** at trust boundaries (so internal code stays free of redundant checks), and **Functional Core, Imperative Shell**.
- Run a minimal vertical slice (**Tracer Bullet**) on real input before building generic abstractions or multi-module config layers; no over-encapsulation, speculative abstractions, defensive boilerplate, redundant checks, future scaffolding, or unrelated cleanup.
- Follow **Tidy First**: when both structural changes (renaming, moving, extracting) and behavioral changes are needed, separate them into distinct **Atomic Commits** instead of mixing them in one diff. When committing, follow the repo's convention, defaulting to **Conventional Commits** (`feat:`/`fix:`/`refactor:`/`chore:`) when unspecified.
- Finish with a clean tree: scratch scripts, probes, temporary tests, logs and derived outputs either become a minimal real asset or are deleted. If a small detail is needed later, rebuild it then.
- Fix root causes along the real call chain; inspect sibling callers of shared logic.
- When the fix answers a repeated problem (>=2 times) or a single costly mistake, read `trust-pyramid` and encode the rule in an API shape, type, or existing check by default (explain in one line only if static enforcement is infeasible).
- Preserve real trust boundaries, security, data protection, and normal-path semantics (e.g. async GradScaler). Treat old comments, workarounds, and non-semantic hot-path diagnostic guards (per-step NaN/Inf/`.item()` checks, report-only asserts) as historical evidence—strip, downsample (every N steps), or debug-gate them in scope and report a risk list.

## 5. Verify and finish

- **Discipline check:** verify each applicable user-discipline rule against the actual change and adjacent behavior, and report any violation.
- Standard quality is the default: after implementation, load [`unslop-changes`](../unslop-changes/SKILL.md) and delegate the authorized diff (including an in-scope user draft) to the persistent read-only `unslop-reviewer`, then apply verified edits in the primary session (or disclose unavailability and run a separate cleanup pass). Reading the skill alone is not cleanup.
- After final checks, load [`verification`](../verification/SKILL.md) and call the independent `verification-reviewer`. Do not run the same cleanup twice for explicit consolidation.
- Run the real behavior check after Unslop and before the Reviewer, even if cleanup changes nothing; a check run before Unslop does not replace it.
- An explicitly selected light tier skips the separate Unslop and Reviewer for low-risk work; stronger project rules and high-risk review still apply.
- A single-file security boundary is still high-risk: untrusted filesystem paths, traversal, or symlink escape require `verification-reviewer` even when light quality is selected. If review is unavailable, disclose it as incomplete.
- Run the smallest real execution path, then reread the change and the adjacent behavior it touches. Check the agreed observable outcome, since a clean exit alone proves little. For documentation-only changes, inspect content and applicable format checks.
- Check the source contract before expensive generation or broad validation: pin the relevant source/version and verify meanings, shapes, state transitions or parameter order against that source rather than against tables your own code produced. Validate a representative vertical slice before scaling out; the final agreed coverage still applies.
- When review is warranted, provide the baseline, changed scope, evidence paths and unresolved questions together. Stabilize shared components before repeated per-item reviews; re-review changed items and affected dependents, unless the agreed full review is required. Distinguish semantic defects from environment defects before regenerating artifacts.
- New features in either tier need a minimal executable regression in the existing gate; reuse existing coverage. Other changes do not add tests or TDD by default. Do not modify files the user excluded; report a required coverage gap instead.
- Name the level of what ran: static check, successful load, local call, injected input, or complete user interaction. A loadable plugin is weaker evidence than a working feature, and injected input is weaker than a physical terminal interaction.
- If execution needs the user's environment or is blocked, state what remains unverified and give concrete steps and expected observations. **Blocked is a legitimate outcome:** say so with the exact check the user must run. Never invent completion or silently omit blocked work.
- Report what changed, what actually ran, and what needs user confirmation. Use one line only when it preserves all three.

## 6. 长程与无人值守

用户明确说“做到完成”“我离开一会儿”“跑到绿”时，把任务当成一次有出口条件的运行，而不是把提问权留给自己。若从零启动重型目标，需要前段高密度对齐、多路发散调研与验证基座先行，改用 [`goal-run`](../goal-run/SKILL.md)；若目标与领域方法论已知、但具体瓶颈与下一步动作需靠多轮实验逐步揭示，改用 [`goal-explore`](../goal-explore/SKILL.md)；本节保留用于日常任务做到一半临时挂机续跑。

- **先把出口写成一个可判定的谓词**：测试全绿、复现消失、N 个 PR 全部合入、pixel-diff 为零。谓词写在会话里，**不放松它以宣布胜利**。
- **注册唤醒**：时长已知用 `later` 把下一步指令发回本会话；缺空闲算力卡时用 `gpu_watch`（见 `gpu-idle-watch`）盯卡并在不再等卡时关闭；宿主支持后台 shell／子任务时用它，结束时报告 running 与日志位置。不 sleep、不轮询。收到 `[plugin-message]` 自动唤醒时先结合当前阶段核对，再决定是否继续。
- **每轮只做证据支持的最小改动**，当轮验证。无效时只撤回自己的试探；提交须在约定的交付范围内。
- **途中发现**：只修影响目标且获准修改的缺口。检查坏了就按原契约修，不能降低验收标准。可逆不等于获准；禁止的动作立即停，不换入口绕行。
- **每轮一行记录**：追加到本地 `decisions.tsv`（时间、阶段、决定、原因、证据指针、结果），只记决策点和检查点，不记每个动作；默认不入库，需要复核时才提交。交接前按记录回看真实发生的事，不按记忆补写。
- **停的条件**：验证达标才算完成。同一阻塞只凭新证据或不同的可检验假设重试，连续 3 轮无进展是上限，不凑次数。无有效路径、触及权限或预算就停受影响的工作，说明缺口和恢复条件；有独立且获准的下一步就继续，不问是否继续。
