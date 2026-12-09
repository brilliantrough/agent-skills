---
name: multi-agent
description: Coordinate optional native subagents for independent investigation or implementation, or reciprocal branches that coordinate directly in team mode, with clear write ownership. Use for multi-agent, Swarm, 小队, 多 Agent, 联合开发, 并行开发, team mode, or when branches each change the deliverable (Swarm/小队 means team mode here). Ordinary development uses steady-do; project pstack adoption uses trust-pyramid.
---

# Multi Agent

Use the host's native subagents to deliver independent branches, not to simulate activity or promise a speedup. The primary Agent owns the goal, critical path, integration, and final verification. An explicit request activates this skill, not a quota of workers.

Read the complete [task decomposition and optional worktree guide](references/guide.md) before launching workers. It is the single rule source for branch eligibility, write ownership, isolation, briefs, failure handling, integration, and cleanup.

When asked to execute a [Plan Brief](../plan-brief/SKILL.md), start from its dependencies, candidate slices and acceptance checks. Recheck what has changed and keep the serial path where delegation adds no value. A planning-only request does not start execution workers.

## Enter and reduce

1. State the shared outcome, the primary-session critical path, each proposed branch, and the decision or artifact each branch will change. Include the budget and stopping condition in the existing session todo.
   - For an unclear multi-step chain, first write explicit inputs, outputs, and independent acceptance criteria; split only when at least two parallel steps or a reciprocal pair emerge, otherwise stabilize the single chain first.
2. Classify interdependence before choosing a mode:
   - Pooled (branches share only the outcome) → divergent exploration or sectioning.
   - Strictly sequential (B cannot start until A finishes) or overlapping same-file edits → keep it serial.
   - Reciprocal (separable write sets whose decisions interact while working) → **actively pair 2 background peers in team mode** instead of routing every exchange through the primary.
3. High-leverage patterns to trigger proactively:
   - Two substantial independent branches are a reason to use this skill, as are 3-5 distinct read-only axes in divergent exploration.
   - For reciprocal coupling, prefer 2-peer team mode on: **core/backend ↔ adapter/frontend**, **builder/optimizer ↔ test/profiler/repro**, and **analyst ↔ prober**.
   - Tool calls extend capability; multi-agent decomposes tasks. Keep a few lookups, overlapping same-file edits, globally constrained single-context edits (pair with a deterministic check tool), or an unclear acceptance path single-agent.
4. Default to one Agent when no branch qualifies. `quick-do` keeps implementation in one session; its default standard-quality `verification-reviewer` is independent review, not an implementation worker. Resolve a workflow conflict only when the user explicitly names `quick-do` and multi-agent implementation together. Other workflows keep their own scope and verification rules.

## Launch with explicit ownership

1. Choose divergent exploration, sectioning, a candidate race, or only the independent stages of a pipeline.
   - Read-only divergent exploration across distinct information axes: launch 3-5 workers in parallel (never pad with redundant lookups).
   - Writable branches: start with at most two workers; scale to 3-5 only under an explicit high-budget workflow (such as [goal-run](../goal-run/SKILL.md)) or user-authorized budget once shared contracts and write isolation are locked.
   - Team mode (reciprocal branches): launch **2 background peers** under the [team brief](references/team-brief.md) with callsigns, disjoint write sets, and a first-step-then-handshake routine using the host's peer channel from [§5](references/guide.md#5-map-to-existing-entries); scale to 3-5 only under an explicit high-budget workflow, reporting to the primary only at sync points or on escalation.
   - No nested delegation except the explicit handoffs named in [§5](references/guide.md#5-map-to-existing-entries) (T3, Orca).
2. Choose isolation separately from delegation. Read-only branches share the checkout. Writable branches need declared file ownership; use worktrees only when the guide's overlap, baseline, race, duration, or clean-diff conditions hold. Creating a worktree or copying uncommitted changes requires current user authorization.
   - Isolate ports, devices, dependencies, databases, and other shared runtime state separately.
3. Give every worker a self-contained brief: exact goal and slice, relevant paths and baseline, allowed write set and resources, forbidden actions, acceptance result or command, budget, stopping condition, and evidence to return. Do not dump the parent conversation or expand permissions.
   - Require each worker to self-check against its brief's acceptance criteria before returning and fix obvious failures within budget; if still blocked, return the failing evidence rather than partial guesses.
   - For local source questions, put the route in the brief: `glob` for paths (`find` on Pi), `grep` for content, `read` for known files. Send independent searches in the same turn; once paths are known, send independent reads together as separate native calls when supported. Read short files whole and long files by complete relevant blocks (`offset`/`limit`).
   - Don't wrap those native calls in `execute`/Code Mode or use shell scripts to find and slice source. Keep shell for execution or a read-only fallback if a native tool is missing or fails; never bypass access denials. Use context correction only if an irrelevant result would get in the way of further work. Once the evidence answers the question, reply without a cleanup turn.
4. Launch independent workers together through the host's native subagent or documented background mechanism. Continue the primary critical path. Do not create a scheduler, mailbox, DAG runtime, task registry, or second memory system.

Terms map to the patterns above, so a request lands on the right one: **Swarm / 小队 / agent team** = team mode (guide §6) — peers with reciprocal interdependence that message each other directly, report at sync points and escalate exceptions; enable it only when the branches change each other's decisions while working, never for independent slices. **Fan-out / 并行** = divergent exploration, sectioning or races — workers that never talk to each other; for a race, agree how to choose a winner before launching candidates. **pstack `swarm`** is the project's slice/race tool, not team mode: use the project's adapted pstack Swarm when available, otherwise native workers. Delegation does not require installing pstack.

## Integrate and finish

1. Consume completion notifications without polling. Do not repeat delegated work; spot-check decisive or conflicting findings. If internal contracts, write sets, or resource splits collide, re-partition and retry from the primary session; pause to ask the user only for external scope changes or unauthorized worktrees.
   - Classify failures before retrying: worker execution error (retry that slice), split/contract error (re-partition in primary), or handoff constraint loss (tighten brief constraints). When the cause is unclear, collapse back to a single-agent pass on the explicit checklist before deciding whether to re-split.
2. Inspect each actual diff and evidence, then integrate serially through the project's normal file or Git path. Worker completion and local `PASS` are branch evidence, not final acceptance. Git mutations and external actions require their own current authorization.
3. Run the project's relevant checks on the integrated result. Apply `verification` when its normal triggers apply; do not add a second Reviewer merely because several workers ran.
   - Run the agreed audit and delivery steps through the authorized endpoint. For “到 PR”, open and follow up on the task PR, leaving it unmerged; for “到合并”, check the current head, required approvals and final merged state. Neither Swarm nor plan approval grants those permissions by itself.
4. Stop fan-out when branches no longer change the result, coordination exceeds serial work, or the budget is exhausted. Preserve and report unfinished work, active sessions, uncommitted changes, and unmerged commits; never discard them during cleanup.
5. In team mode, close out from the team board (sync points, escalations, decisions) instead of every peer exchange; each peer's final result still lands in the primary, and `verification-reviewer` stays independent and is never a peer.
6. Deliver the integrated outcome, not a bundle of worker summaries. Report the branch mode, isolation used, checks actually run, unresolved gaps, and any worktrees or background work left active.
