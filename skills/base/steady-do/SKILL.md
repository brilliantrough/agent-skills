---
name: steady-do
description: "Execute bounded fixes (Fast-Path) and cross-module features or refactors (Standard Flow) in the current session via vertical slices and real-path verification. Use plan-brief for durable multi-stage specs or cross-session handoffs."
---

# Steady Do

Scale ceremony to **blast radius**, never to laziness. Every in-session change shares one spine: **inspect the live runtime → lock unresolved contracts → ship the smallest complete vertical slice → verify on a real execution path**.

Follow [`goal-first`](../goal-first/SKILL.md) and any active `AGENTS.md` `user-discipline` rules. When asked to execute an already-approved plan document, verify the baseline and prerequisites, then enter directly at **Phase 3**.

## Pick the execution track

- **Fast-Path (bounded single-session change)**: localized bug fixes, config tweaks, mechanical edits, or small scripts with clear contracts and known verification. Keep implementation in **one session** (no plan doc, no multi-agent fan-out, no multi-round interview; ask at most one focused question if a contract ambiguity blocks action).
- **Standard Flow (feature, plugin, or cross-module change)**: multiple callers, new interfaces, or open design trade-offs. Run all phases below.
- **Escalate out when**: a large migration needs a durable multi-stage spec or separate-session handoff → [`plan-brief`](../plan-brief/SKILL.md); upfront multi-axis reconnaissance + unattended full-milestone run → [`goal-run`](../goal-run/SKILL.md); unknown bottlenecks emerging iteratively via empirical experiments → [`goal-explore`](../goal-explore/SKILL.md).

## Phase 1: Live reconnaissance & prior art

1. **Inspect the live environment first (seconds, zero approval)**: active interpreter (`which python3` / venv, never assume system Python), actually importable package versions, entry commands, config paths, and running processes.
2. **Trace the real call chain**: grep all callers of shared logic and fix root causes at the single convergence point rather than scattering defensive guards across callers. If recurring symptoms suggest competing interpretations, run [`problem-framing`](../problem-framing/SKILL.md) to isolate a distinguishing counterexample.
3. **Prior art before custom building**: for non-trivial new modules, parsers, schedulers, or library choices (skipping local fixes), invoke [`prior-art`](../prior-art/SKILL.md) for primary-source **Adopt / Wrap / Build** selection.

- [ ] Live runtime, affected callers, and any `Adopt / Wrap / Build` choice are verified from real files rather than assumed.

## Phase 2: Resolve open decisions (Standard Flow only)

Fetch facts yourself; ask the user only for decisions (irreversible actions, external contract changes, material scope/acceptance splits).

- Delegate multi-question clarification to [`grilling`](../grilling/SKILL.md) (frontier rounds with recommended `➡️` defaults). Skip straight to Phase 3 when requirements are already unambiguous.
- **Lock the Verification Mode in a 1-line recap before coding**:
  - **Standard Engineering (default)**: project static checks + smallest real execution path + **one minimal executable regression for any new feature**.
  - **TDD**: when requested or mandated by repo policy; invoke [`tdd`](../tdd/SKILL.md) and confirm the public **Seam** first.
  - **Smoke-and-Read** (heavy-compute / research scripts): smallest real smoke path + diff/adjacent-caller audit; deferring full-scale runs to the user applies only when local hardware is unavailable.

## Phase 3: Implement with positive design hygiene

- **Single-session critical path**: default to one Agent. For two or more substantial independent branches or an explicit multi-agent request, use [multi-agent](../multi-agent/SKILL.md) and follow its decomposition guide.
- **Tracer-bullet vertical slice**: prove one end-to-end path on real input before adding abstractions or configuration surfaces.
- **Architectural aesthetics**: favor **Deep Modules** and **Information Hiding** ([`codebase-design`](../codebase-design/SKILL.md)), **Make Illegal States Unrepresentable**, **Parse, Don't Validate** at trust boundaries, and **Functional Core, Imperative Shell**.
- **Tidy First**: separate structural refactors (renames, moves, extractions) from behavioral changes into distinct **Atomic Commits** (**Conventional Commits** when unspecified).
- **Guard discipline**: trace unclear runtime checks to their consumers (**Chesterton's Fence**). Preserve real trust boundaries and semantic control flow (e.g., async AMP `GradScaler` step-skipping); strip, downsample, or debug-gate pure hot-path synchronous assertions and report a Guard-Change & Risk List.
- **Upgrade recurring mistakes**: encode repeated errors ($\ge 2\times$) into types or static checks via [`trust-pyramid`](../trust-pyramid/SKILL.md).
- **Clean working tree**: delete scratch probes, temporary fixtures, and derived debug outputs before verification.

## Phase 4: Verify and deliver

Apply the suite's standard quality pipeline (`AGENTS.md`):
1. Run [`unslop-changes`](../unslop-changes/SKILL.md) via the session-persistent read-only `unslop-reviewer` and apply verified cleanups in place (omitted only when the user explicitly selects the light tier for low-risk non-boundary work).
2. Execute project static checks and **re-run the real behavior path after Unslop**. New features in either tier need a minimal executable regression in the existing gate.
3. Run independent functional review via [`verification`](../verification/SKILL.md) (`verification-reviewer`, mandatory even in light tier for path-traversal, symlink, permission, or data-loss boundaries).

- [ ] Changed behavior is proven on a real execution path (stating the exact evidence tier: static check / load / local call / end-to-end interaction), and any blocked or unverified environment check is disclosed explicitly.

## Mid-task unattended continuation (Run-to-Predicate)

When the user asks to "finish unattended" or "run until green" mid-task (without needing a full [`goal-run`](../goal-run/SKILL.md) or [`goal-explore`](../goal-explore/SKILL.md) campaign):

- **Pin an immutable binary exit predicate** in chat (e.g., test suite green, repro eliminated, zero diff); never weaken the predicate to claim completion.
- **Event-driven wake-ups**: schedule known-duration waits via `later`, idle-accelerator waits via `gpu_watch` (stopping watch once acquired), or native background tasks—never `sleep` or poll. Re-verify live state upon `[plugin-message]` wake-up.
- **Bounded retries**: retry the same blocker only with new evidence or a distinct falsifiable hypothesis, capped at **连续 3 轮** without progress. Stop immediately on prohibited actions or out-of-scope contract breaks; report remaining blockers and recovery steps.

## Rejected framings

- **Treating `exit 0` or clean lint as behavioral proof**: a script that exits 0 without exercising the changed path is a vacuous pass.
- **Re-implementing multi-round interviews inline**: use `grilling` for open design trees and `Fast-Path` when contracts are already clear.
- **Hoarding "maybe useful" scratch scripts or defensive wrappers**: accept small, fast-to-rewrite rework over permanent codebase clutter.
