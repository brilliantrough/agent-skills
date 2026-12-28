---
name: plan-brief
description: Author durable engineering plans for large frameworks, migrations, and multi-stage work, then execute on request or generate self-contained cross-session handoffs and code reviews. Use for 制定计划、按计划执行、长程移植、跨会话交接、审查执行报告. Everyday single-session changes use steady-do.
---

# Plan Brief

A plan brief turns an ambiguous multi-stage initiative into an **executable contract** by separating ready specifications from the **Fog of War** and forcing a **Tracer-Bullet Vertical Slice** before any broad abstraction.

Stay strictly in **Plan, don't do** mode until the user explicitly authorizes execution. For everyday single-session work use [`steady-do`](../steady-do/SKILL.md); for front-loaded multi-axis reconnaissance plus unattended full-run execution use [`goal-run`](../goal-run/SKILL.md); for iterative bottleneck discovery use [`goal-explore`](../goal-explore/SKILL.md).

## Route by request intent

| User intent | Entry point | Authority boundary |
| --- | --- | --- |
| Draft or refine a plan | **Phases 0–3** below | Read-only investigation; end with plan path and `计划已就绪，尚未执行` |
| "按这份计划执行" (same session) | **Execute an agreed plan** | Enters [`steady-do`](../steady-do/SKILL.md) Phase 3 (+ [`multi-agent`](../multi-agent/SKILL.md) if independent slices qualify) |
| Cross-model plan review & execution | [`orca-plan-execute`](../orca-plan-execute/SKILL.md) or [`t3-plan-execute`](../t3-plan-execute/SKILL.md) | 1-round blocking-only plan critique before Hard Gate, then delegated execution |
| Separate-session handoff / audit | **Handoff & Review** below | Emits self-contained launcher prompt or audits `<slug>.report.md` against the spec |

## Phase 0: Classify the Fog of War & prior art

1. Restate the goal, non-goals, and observable "done" state in 2–3 sentences.
2. Partition scope into three explicit buckets (**Fog of War**):
   - **Specified & ready**: concrete enough to schedule and verify now.
   - **In-scope fog (`Not yet specified`)**: depends on earlier milestone findings; keep coarse rather than inventing speculative sub-tasks.
   - **Out of scope**: explicitly excluded.
3. Run [`problem-framing`](../problem-framing/SKILL.md) if competing interpretations would alter stage structure, and [`prior-art`](../prior-art/SKILL.md) to lock primary-source **Adopt / Wrap / Build** choices for any new module, framework, or protocol.

## Phase 1: Live codebase reconnaissance

Inspect facts yourself (`AGENTS.md` `user-discipline`, `ARCHITECTURE.md` / `CONTEXT.md` / ADRs or project profile, live interpreter/dependency versions, real call chains, and existing CI gates). Every path, flag, API signature, and version written into the plan must come from direct inspection.

## Phase 2: Clear the decision frontier

Invoke [`grilling`](../grilling/SKILL.md) to settle only unresolved decisions that change scope, external contracts, compatibility, execution topology, or acceptance. Confirm five mandatory anchors (from repo evidence or user choice):

- **Runtime environment**: exact interpreter/venv activation, package manager, working directory, and secret references (never copy credentials).
- **Interfaces & data contracts**: shared schemas, compatibility boundaries, and [`codebase-design`](../codebase-design/SKILL.md) seams.
- **Milestone DAG & slice boundaries**: **Step 1 / `M0` must be a minimal end-to-end vertical slice** on real input; forbid building generic abstractions before that slice passes. Declare disjoint write sets for any parallelizable slices.
- **Verification mode & tier**: choose **Standard Engineering**, **TDD** ([`tdd`](../tdd/SKILL.md)), or **Smoke-and-Read** with a 1-line justification, and record the quality tier (Standard default vs. explicit Light) plus destructive-action gates.
- **Artifact path & endpoint**: default `docs/plans/YYYY-MM-DD-<slug>.md`; target endpoint (local verification, PR via [`pr`](../pr/SKILL.md), or merge).

## Phase 3: Write the plan document

Author one scannable Markdown specification (Chinese headings by default, following [`readable-docs`](../readable-docs/SKILL.md)):

1. **目标与范围** — Goal, **Not yet specified** (in-scope fog), and **Out of scope**.
2. **现状与复用** — Inspected call chains, adopted third-party libraries, and reusable seams.
3. **环境与前提** — Verified activation commands, versions, and external prerequisites.
4. **执行步骤（Milestone DAG）** — Ordered steps (`What` / `Files or Command` / `Observable Result` / `Dependencies`), leading with the **minimal vertical slice** and locking shared interfaces before parallel adapter slices.
5. **约束与授权门禁** — Active `user-discipline`, compatibility invariants, and explicit approval gates for irreversible actions.
6. **验证方式** — Chosen verification mode, concrete commands, evidence tier (static / load / local call / real UI/CLI interaction), and minimal regression placement.
7. **交付物清单** — Target endpoint; append a fenced **Launcher Prompt** only when handing off to a separate session.

- [ ] Every command and path in the plan was verified against the live repo, Step 1 is a runnable vertical slice, and no open decision was silently assumed.

## Execute an agreed plan

1. Re-read the plan and active `AGENTS.md`; verify working tree baseline, environment readiness, and current authorization. Reopen only affected steps if a premise changed.
2. Execute via [`steady-do`](../steady-do/SKILL.md) Phase 3 (and [`multi-agent`](../multi-agent/SKILL.md) when disjoint slices warrant parallel workers or 2-peer reciprocal coordination). Preserve the goal, metric, acceptance criteria, contract and authorization. If implementation requires changing any of them, pause affected work and return the decision to the user.
3. Complete the agreed quality pipeline (`unslop-changes` → checks & real behavior path → `verification`) and update the plan status (`Status: done`) only when all required steps and checks pass.

## Separate-session handoff & review

- **Launcher prompt**: reference the plan path and `AGENTS.md`; instruct the executor to activate the verified environment and execute milestones in dependency order without re-grilling settled choices.
  - Test up to 3 distinct hypotheses on local build/config blockers before pausing, and maintain `<plan-basename>.report.md` in place (step completion table, commands/evidence tier, contract deviations, remaining blockers).
- **Auditing a returned execution**: rely on Git commit history or branch diffs for round-by-round revision tracking rather than multiplying `-2.md` / `-3.md` files.
  - Compare the plan spec, actual `git diff` (optionally via [`code-review`](../code-review/SKILL.md)), and `<slug>.report.md` without overwriting the executor's report; record the verdict (`符合 / 部分符合 / 不符合`), leftover slop ("should delete but remains"), and minimal fixes in `<slug>.review.md`.

## Rejected framings

- **Horizontal planning**: scheduling abstract base classes, config loaders, and directory scaffolds before a single vertical slice runs end-to-end.
- **File-suffix version control**: spawning `.report-2.md`, `.report-3.md` stacks instead of tracking fix rounds via Git commits/branches and updating a single audit record.
- **Treating plan approval as execution permission**: planning ends at the spec file until the user issues an explicit run instruction.
