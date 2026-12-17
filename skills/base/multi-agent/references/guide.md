# Multi-agent task decomposition and optional worktrees

Read this before delegating implementation writes. The default remains one primary Agent. Multi-agent execution is for independent delivery, evidence coverage, or isolation; it is not a presumed speedup. The primary session owns the goal, critical path, integration, and final verification.

Do not add a scheduler, global DAG, task registry, or second memory system. Use native subagents, the existing session todo, and the project's normal checks. Read-only divergent exploration across distinct information axes may launch 3-5 workers immediately with zero write conflict; writable branches start with at most two workers and scale to 3-5 only under an explicit high-budget workflow (such as `goal-run`) or explicit project budget with locked contracts and write isolation. Delegation and isolation never expand the user's current write, resource, or compute authorization; project documentation alone does not authorize Git mutations or external writes.

## 1. Split only after a useful reduction

An independent branch is worth delegating only when all of these hold (reciprocal branches do not pass these tests by nature; they follow §6):

- it answers a distinct question or produces an independently checkable artifact;
- it can start without waiting for another branch's decision or implementation;
- it contains enough work to justify a fresh context and coordination;
- its scope, resources, acceptance, and stopping condition can be stated before launch;
- its result will change the parent task rather than merely add activity.

Resolve shared data shapes, API contracts, and ownership before parallel writes. A few known files or assertions need parallel tool calls, not subagents. Overlapping edits to the same files, strictly sequential migrations, or an unclear acceptance path stay single-agent; coupled tasks with separable write sets and interacting decisions use 2-peer team mode (§6).

Separate capability extension from task decomposition: when a single-context task only needs deterministic checks (formatting, schema, lint, or numeric verification), keep one Agent with a check tool instead of passing full text back and forth across roles. Before splitting a messy multi-step chain, write its steps as an explicit input/output/acceptance checklist; split only if two or more steps can run in parallel with independent acceptance (or form a §6 reciprocal pair), otherwise stabilize the single chain on that checklist first.

Choose the mode explicitly:

| Mode | Use | Aggregation |
| --- | --- | --- |
| Divergent exploration | Distinct read-only axes (codebase site, history/memory, external solutions, counterexamples/risks, alternative routes) | Deduplicate and synthesize only findings and candidate routes that change decisions; do not dump raw logs. |
| Sectioning | Different modules, evidence sources, or independently deliverable slices | Collect evidence for every required slice. A missing or blocked slice leaves a gap, not a pass. |
| Race | Independent candidates for the same question | Choose first passing candidate, rank all, or best-of before launch. State the common baseline and acceptance criteria. Majority opinion is not verification. |
| Pipeline | Later steps depend on earlier outputs | Run the dependent steps serially; parallelize only independent stages |
| Team (reciprocal) | Branches change each other's decisions while working, e.g. a shared interface both sides evolve, or a question-and-answer pair | Peers message each other directly under a [team brief](team-brief.md); the primary sees only sync points and escalations (§6) |

## 2. Decide isolation separately from delegation

A worktree is one isolation option, not a requirement for multi-agent work.

| Situation | Default isolation |
| --- | --- |
| Read-only investigation, review, or evidence gathering | Shared checkout; no worktree |
| Only the primary Agent writes, or one worker writes while others only read | No additional worktree |
| Small concurrent writes with proven disjoint files, no shared generated outputs, and no interfering tests | Shared checkout is allowed; freeze each write set and integrate after all writes finish |
| Overlapping or uncertain write sets, competing implementations, different baselines, long tasks, or a clean per-task diff is needed | One worktree per writable task branch |
| Different dependencies, runtime state, ports, databases, devices, or large generated outputs | Worktree plus explicit runtime/resource isolation; a worktree alone is insufficient |
| Disposable prototypes or document-only candidates | An isolated temporary/output directory may be simpler than a Git worktree |

A worktree isolates the working directory and branch state. Create one only with the user's current authorization; creation is a Git mutation, not a side-effect-free default. It does not isolate devices, ports, databases, external services, global caches, or every project configuration. It is not a security sandbox: shell commands and external processes can still write outside it, so path and permission checks still apply. Record the baseline commit and any approved uncommitted snapshot. Do not assume ignored files, `.env`, dependencies, or local data appear in a new worktree; use the project's setup path and do not copy secrets or user changes without authorization.

In a shared checkout, each worker owns only its declared write set. No worker edits another branch's files, runs broad formatters, switches branches, or performs other Git mutations. Serialize tests that observe changing shared files or runtime state. If ownership becomes uncertain, stop and move the affected work to separate worktrees or back to the primary session.

## 3. Give every worker a complete brief

Use the existing task record or a self-contained kickoff with:

- goal and the exact slice or candidate;
- relevant source paths, baseline, and necessary context;
- allowed write set, output location, resources, and forbidden actions;
- acceptance command or observable result, budget, and stopping condition;
- the evidence and unresolved gaps to return.

Workers must self-check their output against the brief's acceptance criteria before returning and fix failures within their budget; if blocked or out of budget, return the exact failing command and evidence instead of unverified guesses. Self-checks cut rework noise but remain branch evidence, not final acceptance.

A worktree belongs to a task branch, not to an Agent persona. Reuse its state for a fix round when relocation would be wasteful; otherwise use a fresh worker with the original brief and prior result. Workers stay within their scope and do not delegate again except for the explicit handoffs below (T3, Orca). They do not commit, push, merge, or contact external systems unless the user explicitly authorizes that exact action for the current run; project documentation alone does not grant it.

## 4. Integrate and verify in the primary session

1. Launch independent branches together and keep the primary critical path moving. Do not repeat delegated searches or edits; spot-check only decisive or conflicting findings.
2. Consume notifications without polling; a slow branch blocks only dependents. Re-partition internal contract, write-set, or resource conflicts in the primary session (ask the user only for scope expansion or new unauthorized worktrees). On failure, inspect real state and classify the cause before acting (silence/timeout is not exit): worker execution error (fix or retry that slice), split/contract error (divergent goals, incompatible assumptions, or hidden sequential coupling → re-partition in primary), or handoff distortion (missing format/constraint in the brief → tighten the brief rather than blindly retrying). If the cause remains unclear across retries, collapse execution back into a single-agent pass on the explicit input/output checklist, verify the checklist itself works, and only then decide whether to re-split.
3. Inspect each actual diff and evidence. Integrate serially through the project's normal file or Git path. Uncommitted worktree changes require an explicit integration step; branch commits, cherry-picks, and merges require their own authorization.
4. Run the project's relevant checks on the integrated result. A worker's `PASS` covers only its local scope and does not raise the evidence level. Apply [`verification`](../../verification/SKILL.md) to the final result when its normal triggers apply; use `consolidation-reviewer` only for explicit consolidation.
5. Before worktree removal, check for active sessions, uncommitted changes, and unmerged commits; preserve the worktree and report when any remain. Never discard uncommitted work or force-remove a worktree without explicit user confirmation; leave pre-existing worktrees alone.

Stop fan-out when the remaining branches no longer change a decision, coordination exceeds serial work, or the agreed budget is exhausted. Incomplete branches report their gaps; they are not silently converted into success.

## 6. Team mode for reciprocal branches

Use 2-peer team mode proactively whenever two branches have separable write sets (or read-only vs writable roles) and one branch's next step depends on what the other is learning or deciding right now — routing every exchange through the primary wastes context and turns fast parallel iteration into slow hub-and-spoke relay. High-value pairs: **core/backend ↔ adapter/frontend**, **builder/optimizer ↔ test/profiler/repro**, and **analyst ↔ prober**.

- **Lock only the outer contract.** Lock write sets and major shared boundaries before launching; let peers negotiate implementation details, edge cases, and quick repro fixes directly without bouncing through the primary.
- **Check the channel.** Confirm both peers can run concurrently in the background and use `agent_list` / `agent_send` / `agent_wait` (or the host equivalent in §5). If the host cannot keep peers reachable, coordinate in the primary.
- **Cold-start handshake (avoids empty `agent_list` at t=0).** Give each peer a clear callsign as the first word of its task. Instruct both to complete their independent first step (e.g. skeleton, baseline read, or initial probe) before calling `agent_list()` to locate the peer, then exchange messages with `agent_send(..., reply_to)` and call `agent_wait` when expecting a reply so the peer stays alive across turns.
- **Management by exception.** Peers exchange technical questions, counterexamples, and interface tweaks directly; notify the primary only at named sync points or on escalation (major locked-contract change, cross-owner conflict, irreversible/risky action, or timeout past the agreed wait).
- **Acceptance.** A peer's checks are evidence for the primary. `verification-reviewer` stays independent and never acts as a peer.

## 5. Map to existing entries

- **Suite agent bus (Pi, OpenCode V2, DSH)**: on Pi and OpenCode V2, copy `to` from the current tree’s `agent_list()` or send to your direct parent with `to:".."`. Only use `scope:"all"` to discover a cross-tree target and address it by full ID. On DSH, list the live runtime and copy the target ID instead. When replying, pass the incoming `Message-Id` as `reply_to`. Limits: 10 messages per sender per minute, 6 reply hops, 8000 characters per message. Use peers on the same host type and machine.
  - **Pi**: launch background subagents with `async: true` (or separate T3 Pi threads); foreground subagents share the primary's process and cannot peer-message. Between exchanges keep the run active with `agent_wait` (up to 200 seconds per call; repeat within budget).
  - **OpenCode V2**: launch background child sessions (suite depth ≤ 2); both `agent_send` and `agent_wait` (up to 200 seconds per call) are available so peers can run multi-round `send ↔ receive ↔ reply` directly without ending their turns.
  - **DSH**: children can message peers but have no `agent_wait`; after `STATUS`, end the turn and let the primary open the next round.
- **T3 Code**: `delegate_task` defaults to the parent checkout and offers explicit `worktree` isolation from the parent commit; uncommitted edits stay out. Its self-contained task brief, async wake-up, and lack of automatic child-branch merge match this contract.
  - **Explicit handoff only**: When [`t3-plan-execute`](../../t3-plan-execute/SKILL.md) is active, the Antigravity brief may authorize its OpenCode execution session to use leaf native subagents within the existing scope, and Antigravity runs a native read-only subagent afterwards to review structure, code taste, and presentation. Under [`goal-run`](../../goal-run/SKILL.md) + `t3-plan-execute`, both T3 primary and OpenCode sessions may use 3-5 read-only exploration workers and authorized disjoint write slices under the agreed contract. Leaf workers and reviewers never delegate further; normal worker limits, `quick-do`, and review rules still apply.
- **Orca**: orchestration is optional and its worker recipe defaults to `--worktree current`, using a new worktree only on request or conflict. Keep its distinction between task outcome, dispatch attempt, and process liveness; do not import the DAG/mailbox runtime for ordinary delegation.
  - **Explicit handoff only**: When [`orca-plan-execute`](../../orca-plan-execute/SKILL.md) is active, the coordinator may dispatch a read-only cross-model plan-review worker during planning, an execution worker authorized to call one leaf native `verification-reviewer`, and an optional read-only high-effort or heterogeneous functional reviewer worker on core/major refactors; under [`goal-run`](../../goal-run/SKILL.md) + `orca-plan-execute`, the coordinator may also orchestrate authorized disjoint `--worktree new-child` stages and merge only after all pass. Leaf workers never delegate further.
- **Claude Code**: when Agent Teams is enabled, address teammates by name in the team mailbox and let incoming replies wake idle teammates. Subagents can opt into `isolation: worktree`; agent teams instead rely on file ownership. Agent teams and scripted dynamic workflows serve long-lived peers and batch-scale stages, not the default two-worker case.
- **Codex**: subagents inherit the parent turn's cwd, sandbox, and approval settings; a session-level worktree is not per-subagent isolation. Use explicit write ownership and a separately isolated session when a task needs it.
- **OpenCode**: native subagents provide fresh foreground/background child sessions. Native worktree operations provide creation, inventory, and safe removal; Git is the built-in strategy and creation may run project setup. Creating a worktree does not create an Agent, and a subagent does not require a worktree.
- **pstack**: use the project's adapted `swarm` for slices or races and `arena` for candidate comparison and synthesis. Follow the [project adoption contract](../../trust-pyramid/references/pstack.md). Unrequested cloud execution and nested fan-out stay off. `interrogate` copies uncommitted changes into worktrees and writes repros there; authorize the copy and isolation first.
- **Antigravity**: in native [Swarm](https://antigravity.google/docs/swarm), post the question or reply on the live board and `@mention` the intended member. The mention wakes a waiting member; no private bus call is needed. With ordinary workers that cannot reach each other, use the primary.
- **Grok Build 2.0+**: use [native agent messaging](https://docs.grok.com/build/features/agent-messaging) to address one peer in the same session. Reply to the sender by name; `steer` joins its current turn, `queue` waits for a later one. Use native turn delivery rather than a Pi wait tool. A peer message is not user approval.
- **Specialized workers**: existing entries such as `kernel-worker` keep their own workload, resource, and evidence contracts. Do not route them through a new generic orchestrator.
- **Long-running jobs**: background execution is process management, not automatically a multi-agent task. Add a model worker only when its independent judgment or artifact is needed.

Scripted dynamic workflows are a later option for repeated, stable, batch-scale stages, not a prerequisite for ordinary delegation. Evaluate them only when native briefs and the existing todo repeatedly become the bottleneck.

## Sources checked on 2026-11-24; team-mode additions 2026-12-02

- Thompson, *Organizations in Action* (1967) — pooled, sequential and reciprocal interdependence and their coordination mechanisms; Galbraith, *Organization Design* (1974) — lateral relations and management by exception under uncertainty.

- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) — sectioning versus voting, orchestrator-workers, and when added complexity is warranted.
- [Anthropic: Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) — complete delegation contracts and the cost of duplicated work.
- Claude Code: [subagents](https://code.claude.com/docs/en/sub-agents), [agent teams](https://code.claude.com/docs/en/agent-teams), [dynamic workflows](https://code.claude.com/docs/en/workflows), and [worktrees](https://code.claude.com/docs/en/worktrees) — separate orchestration levels and optional isolation.
- [Codex: Subagents](https://developers.openai.com/codex/agent-configuration/subagents) and [worktrees](https://developers.openai.com/codex/environments/git-worktrees) — read-heavy delegation, inherited permissions, and session-level isolation.
- [OpenCode: Agents](https://opencode.ai/docs/agents/), [configuration](https://opencode.ai/docs/config), and [SDK](https://opencode.ai/docs/sdk) — native child sessions and separate worktree lifecycle operations.
- [`pingdotgg/t3code@26f4c755`](https://github.com/pingdotgg/t3code/tree/26f4c7550e7ac954f63b9583a1905373aa07039c) — shared-by-default delegation, explicit worktree isolation, and wake-up-based completion.
- [`stablyai/orca@7daf01d9`](https://github.com/stablyai/orca/tree/7daf01d99f3d3301bf3c867e293ebb9d1f9a324e) — optional orchestration, current-workspace default, and evidence-based worker lifecycle.
