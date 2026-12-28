---
name: multi-agent
description: "Coordinate native subagents for independent branches or 2-peer reciprocal team mode with disjoint write ownership. Use for multi-agent, Swarm, 小队, 并行开发, team mode, or when branches each change the deliverable. Single-session work uses steady-do."
---

# Multi Agent

Use the host's native subagents to deliver genuinely independent or reciprocally coupled branches—never to simulate activity or build a custom scheduler. **The primary Agent owns the goal, critical path, serial integration, and final verification.**

Read the complete [task decomposition and optional worktree guide](references/guide.md) before launching workers. When executing a [Plan Brief](../plan-brief/SKILL.md), start from its milestone DAG and candidate slices, keeping serial steps serial.

## 1. Classify interdependence before splitting

1. State the shared outcome, primary critical path, proposed branches, decision/artifact each branch changes, budget, and stopping criterion in the session todo. For a messy multi-step chain, write explicit inputs, outputs, and acceptance checks first; split only when parallel or reciprocal structure emerges.
2. Map coupling (Thompson, *Organizations in Action*):
   - **Pooled** (branches share only the final outcome) → **divergent exploration** (3-5 read-only axes) or **sectioning** (disjoint write slices).
   - **Sequential** (B requires A's output) or overlapping same-file edits → **keep single-agent serial**.
   - **Reciprocal** (separable write sets whose findings reshape each other mid-flight: **core ↔ adapter**, **builder ↔ test/profiler**, **analyst ↔ prober**) → **actively pair 2 background peers in team mode** under the [team brief](references/team-brief.md).
3. **Tool calls extend capability; multi-agent decomposes tasks.** Two substantial independent branches are a reason to use this skill. Default to one Agent when no branch qualifies.
   - A few file lookups, globally constrained single-context edits (pair one Agent with a deterministic checker), or small bounded [`steady-do`](../steady-do/SKILL.md) fast-path edits keep implementation in one session (standard-quality `verification-reviewer` is independent review, not an implementation worker).

## 2. Launch with explicit write ownership & isolation

- **Fan-out caps**:
  - Read-only divergent exploration across distinct axes: **3-5 workers** in parallel (shared checkout).
  - Writable slices: start with **at most two** workers; scale to **3-5** only under an explicit high-budget workflow (such as [`goal-run`](../goal-run/SKILL.md)) or user-authorized budget with locked contracts and isolation.
  - Team mode (reciprocal): launch **2 background peers** with callsigns, disjoint write sets, and cold-start handshake using the host's peer channel ([guide §5](references/guide.md#5-map-to-host-primitives)).
  - No nested delegation except the explicit cross-model handoffs in [guide §5](references/guide.md#5-map-to-host-primitives) (Orca, T3).
- **Separate isolation from delegation**: declare disjoint file ownership for every writable branch; create Git worktrees only when overlap, competing races, or clean per-branch diff conditions require it **and** the user authorizes the Git mutation. Isolate ports, GPUs, and databases separately.
- **Self-contained worker brief**: exact slice goal, source paths/baseline, allowed write set, forbidden actions, acceptance check, budget/stop rule, and **mandatory pre-return self-check** (fix local failures within budget or return exact failing evidence).
  - For local source lookups, put the native tool route in the brief (`glob`/`find` for paths, `grep` for content, parallel native `read` calls for known files—never wrap simple reads in shell slicing scripts).

**Terminology anchors**: **Swarm / 小队 / agent team** = reciprocal team mode (peers message directly, escalate only contract breaks/blockers). **Fan-out / 并行** = pooled exploration, sectioning, or candidate races (agree the selection rule before racing). **pstack `swarm`** = project slice/race tool ([`trust-pyramid` pstack contract](../trust-pyramid/references/pstack.md)), not reciprocal team mode.

## 3. Integrate and verify in the primary session

1. Consume notifications without polling; spot-check decisive or conflicting findings instead of repeating delegated work.
2. **Triage failures before retrying**: worker execution error (retry slice), split/contract collision (re-partition in primary), or handoff distortion (tighten brief). When unclear across retries, **collapse back to a single-agent pass** on the explicit checklist before re-splitting.
3. Inspect every diff, integrate serially, and run project gates plus [`verification`](../verification/SKILL.md) on the integrated result (`verification-reviewer` stays independent and is never a peer). Preserve and report any active sessions, worktrees, or unfinished branches without discarding user work.

- [ ] Disjoint write ownership was respected, integrated checks ran on the merged result, and any active worktrees or unverified gaps are disclosed.
