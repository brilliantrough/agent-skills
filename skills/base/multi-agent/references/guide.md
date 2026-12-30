# Multi-agent task decomposition and optional worktrees

Read this before delegating writable branches. Multi-agent execution is for independent delivery, orthogonal evidence coverage, or reciprocal co-design—never a presumed speedup. Do not create a custom scheduler, mailbox, DAG runtime, or second memory store.

## 1. Split eligibility & coordination modes

Delegate an independent branch only when all five hold (reciprocal pairs follow §6 instead):
- answers a distinct question or produces an independently verifiable artifact;
- starts without waiting for a sibling branch's implementation;
- carries enough work to justify fresh context overhead;
- has a pre-launch scope, write set, acceptance command, and stopping criterion;
- changes a parent decision or deliverable rather than adding activity.

Lock shared data shapes and interfaces before launching writable workers. Keep single-context tasks that only need deterministic validation (lint, schema, math check) on one Agent paired with the checker.

| Mode | Interdependence | Aggregation rule |
| --- | --- | --- |
| **Divergent exploration** | Pooled read-only axes (codebase, memory, prior art, counterexamples, alternatives; 3-5 workers) | Synthesize only decision-changing findings and primary sources; never dump raw logs |
| **Sectioning** | Pooled writable modules or independent evidence slices (at most two by default; 3-5 under `goal-run` / explicit budget) | Require evidence per slice; a blocked slice leaves an explicit gap |
| **Race** | Competing candidates for one problem | Lock baseline and winner-selection rule before launch; majority vote is not verification |
| **Pipeline** | Sequential stage dependencies | Run dependent stages serially; parallelize only independent sub-stages |
| **Team (reciprocal)** | Separable write sets whose findings alter each other's next step (§6) | Peers coordinate directly under [team-brief.md](team-brief.md); primary consumes sync points and escalations |

## 2. Isolation matrix (orthogonal to delegation)

| Scenario | Default isolation |
| --- | --- |
| Read-only exploration, audit, or single-writer + read-only peers | Shared checkout; zero worktrees |
| Small concurrent writes with proven disjoint files and non-interfering tests | Shared checkout with frozen per-worker write sets; serialize shared-state tests |
| Overlapping/uncertain write sets, candidate races, or clean per-branch diff required | One Git worktree per writable branch (requires explicit user authorization) |
| Distinct ports, GPUs, databases, env vars, or heavy build outputs | Explicit runtime/device isolation on top of filesystem isolation (worktrees are not sandboxes) |
| Throwaway prototypes or pure document drafts | Isolated scratch/output directory |

Before removing an authorized worktree, check for active sessions, uncommitted edits, and unmerged commits; never force-delete uncommitted work or touch pre-existing worktrees.

## 3. Worker brief & failure triage

Every worker brief must be self-contained (goal, exact paths/baseline, allowed write set, forbidden actions, acceptance command, budget, and required evidence) and require the worker to **self-check** against its acceptance criteria before returning. Workers never commit, push, merge, or delegate nested workers unless explicitly authorized below.

On failure, inspect actual workspace/process state (silence is not exit) and classify before acting:
1. **Worker execution error** → fix or retry that slice within budget.
2. **Split / contract collision** (hidden sequential coupling or incompatible interface assumptions) → re-partition in the primary session.
3. **Handoff distortion** (ambiguous constraint or missing tool route in brief) → tighten the brief.
If the failure mode remains unclear across retries, **collapse execution back into a single-agent pass** on the explicit input/output checklist, verify it works serially, and only then reconsider splitting.

## 4. Serial integration & acceptance

Inspect each worker's actual diff and command output, integrate serially into the primary checkout, and run the project's full applicable checks on the integrated state. A worker's local `PASS` is branch evidence, not final sign-off; apply [`verification`](../../verification/SKILL.md) to the integrated result when triggered.

## 5. Map to host primitives

- **Suite agent bus (Pi, OpenCode V2, DSH)**: copy `to` from `agent_list()` (or `to:".."` for direct parent; `scope:"all"` only for cross-tree discovery), pass incoming `Message-Id` as `reply_to` (limits: 10 msg/min, 6 hops, 8000 chars, same host/machine).
  - **Pi**: launch peers with `async: true`; stay reachable between exchanges via `agent_wait` (up to 200s/call).
  - **OpenCode V2**: background child sessions (depth ≤ 2) support direct multi-round `agent_send` + `agent_wait`.
  - **DSH**: children message peers via live runtime IDs; no `agent_wait` (end turn after status so primary advances the round).
- **Orca**: defaults to `--worktree current` (`--worktree new-child` on authorized isolation). Under [`plan-execute`](../../plan-execute/SKILL.md) ([references/orca.md](../../plan-execute/references/orca.md), combinable with [`goal-run`](../../goal-run/SKILL.md)), the coordinator may keep a standing implementation worker reused via `orchestration send --to dispatch:<id>`, or dispatch a read-only cross-model plan-review worker, an implementation worker authorized to invoke leaf `unslop-reviewer` and `verification-reviewer`, and an optional high-effort read-only review worker. Leaf workers never delegate further.
- **T3 Code**: `delegate_task` defaults to shared checkout (`isolation: "worktree"` when authorized). Under [`plan-execute`](../../plan-execute/SKILL.md) ([references/t3.md](../../plan-execute/references/t3.md), combinable with [`goal-run`](../../goal-run/SKILL.md)), the brief may authorize the OpenCode session to use leaf native subagents (3-5 read-only or authorized disjoint slices), followed by a native read-only structure/taste review subagent in Antigravity. Leaf workers never delegate further.
- **Claude Code / Codex / OpenCode native / Antigravity Swarm / Grok Build / pstack**: use each host's native subagent, mailbox/board `@mention`, or [`trust-pyramid` pstack `swarm`/`arena`](../../trust-pyramid/references/pstack.md) without adding custom wrappers. Specialized workers like `kernel-worker` keep their own domain contracts.

## 6. Reciprocal team mode (2-Peer Coordination)

Use 2-peer team mode when two separable write sets (or builder ↔ profiler / analyst ↔ prober) must adapt to each other's intermediate discoveries without hub-and-spoke relay through the primary:
- **Lock outer contracts, free inner negotiation**: freeze disjoint write sets and external boundaries up front; let peers negotiate edge cases and repros directly.
- **Cold-start handshake**: assign clear callsigns; both peers complete their independent first step (skeleton, baseline read, or initial repro) before discovering and messaging each other, avoiding empty roster races at $t=0$.
- **Management by exception**: peers report to the primary only at named sync points or on escalation (locked-contract change, ownership conflict, risky action, or peer timeout). `verification-reviewer` is never a peer.

## Sources

- Thompson, *Organizations in Action* (1967) & Galbraith, *Organization Design* (1974) — pooled/sequential/reciprocal interdependence and lateral management by exception.
- Anthropic Engineering: *Building effective agents* & *Multi-agent research system*; host docs for Claude Code, Codex, OpenCode, T3 Code, and Orca.
