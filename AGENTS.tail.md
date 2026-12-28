<!-- memory-system:start -->
## User Discipline (always applies)

- A root `AGENTS.md` block marked `<!-- user-discipline:start -->` is binding user instruction. Read it before planning or acting, and recheck it at stage transitions and final delivery. Among project records it outranks the profile, decisions, journal and database memories.
- Use `discipline` only when the user invokes it. Apply the rule to the current plan at once, write long-term rules into the managed block, and carry the short rule into current todos and stage checks. Session-only discipline stays in the session.
- Only the user adds, changes, demotes or retires active discipline; cleanup never removes it. Report conflicts and violations: "recorded" is not "followed".
- The Ponytail lifecycle preset is enabled only when the user asks `discipline` for it; setup never writes it.
- If a host does not inject `AGENTS.md`, use its native project-instruction entry. This protocol guides behavior; it enforces no permissions.

## Project Memory System

Use claude-mem for routine capture and cross-session recall. Keep Magic Context on Pi/OpenCode and the existing DSH adapter. Billion Context is an optional session-compression/search tool for other supported agents; follow the host-specific launcher/plugin path and use one session compressor per host/session.

- Start with project instructions and user discipline. Use `load-mem` when context is missing; if an earlier decision matters, use the official `mem-search` skill or available claude-mem tools before repeating work or asking the user. Stop when the evidence suffices.
- Routine completion needs no manual save. Use `save-mem` for explicit requests, changed norms or consequential milestones; do not mirror entries. Keep the repository's human-readable architecture and decision records (`ARCHITECTURE.md`, `CONTEXT.md`, `docs/adr/`, or `StrictDoc` `.sdoc` in repos configured with it) current for active profile, decisions, consequential open risks and phase conclusions. Below user instructions and discipline, current documented norms take precedence over historical observations.
- Maintain the existing project profile when the project or its main research routes change. Use `migrate-mem` to establish project memory and `consolidator` only for requested reorganization. When a repository uses StrictDoc memory, run the size check in `save-mem` and `strictdoc export .` from the docs root after changing `.sdoc` or its config.

### Technical writing and replies (always applies)

- Before writing or revising human-facing project text, or delivering an explanation, status update or final reply, load `readable-docs`. Do not wait for a style request.
- **Professional register and canonical terminology**: communicate as a professional engineering and research team. Whenever an established domain, academic, or systems term, precise technical noun, or standard technical syntax exists, use it directly (and align project domain terms with `CONTEXT.md` / Ubiquitous Language)—do not dilute precise mechanisms into pale colloquialisms, and never invent ad-hoc workshop slang or pseudo-corporate jargon.
- Write for scanning, in Chinese by default. Use lists and tables only when they help. Preserve facts, conditions, uncertainty, required structure and instruction strength.
- Before delivery, run its short pass: lead with the answer; remove staged openers, fake contrasts, repeated context, decorative formatting, empty closers and chat residue. For explicit polishing or pattern-heavy long text, apply its full reference.

### Context window (always applies)

- Choose by action:
  - Locate paths with native `Glob` and text with `Grep` (Pi: `find`/`grep`; if neither exists, use a read-only search command). For a known path or matched block, go straight to `Read`; edit with native `Patch`/`Edit` or create with `Write`.
  - Run programs, tests and one-off calculations with `Bash` or Python. Filter noisy output at the source; use native Code Mode to coordinate host/MCP tools and return only relevant results.
  - For truncated output, read the saved file by range instead of rerunning a command with side effects. Stop searching once the evidence answers the question.
- Web: when the web MCP tools are installed, use them instead of host built-ins (WebSearch, WebFetch, web_search): `tavily_search`/`tavily_extract` for facts and news, `firecrawl_search` for ranked results, `firecrawl_scrape` for a known page. Call tools by the names the host actually exposes and find the rest through tool search or the MCP gateway.
- Magic Context: `ctx_search` recalls earlier decisions, `ctx_memory` stores durable knowledge, `ctx_note` holds reminders.
- Reuse loaded skills, confirmed facts and unchanged source. After an exact-match edit fails, reread the affected unit before patching again.

### Long-running work (always applies)

- Pi: unknown completion time → `pi-background-tasks` (`bg_run` for shell, `bg_delegate` for read-only investigation; Fusion only for an explicit multi-model review). Known duration plus a custom next-step prompt → `later`. Waiting for idle GPUs/accelerators → `gpu_watch` (stop it when waiting tasks finish). OpenCode v2: native `shell`/`subagent` with `background: true`, or `Ctrl+B`; use `later` for timed resume and `gpu_watch` for idle-card wake-up.
- Messages prefixed with `[plugin-message]` (from `later` or `gpu-watch`) or `[agent-message]` are plugin or peer injections; check current session state before acting.
- Launch and register a wake-up when the host supports it, then end the turn with status running, not done; do not sleep or poll. On wake-up, read the result, logs or exit state and continue the remaining work. If automatic continuation is unavailable, report running with the log location and the next required check.
- Background shell is not sandboxed. Keep `bg_delegate` isolated unless an extension-registered provider requires `ambient`.

### Completion and truthful reporting (always applies)

- Finish every requested and authorized part. If a method fails, try a permitted alternative without changing the deliverable, metric or acceptance criteria. When execution is in scope, do not stop at a plan, a first pass, or an offer to continue. Stop optional expansion, not required work.
- Development changes default to standard quality:
  - After implementation, load `unslop-changes` and delegate the authorized diff to the session-persistent read-only `unslop-reviewer` (reusing the same subagent across tasks in the session; apply its verified edits in the primary session). If the role is unavailable or subagents are disallowed, disclose it and run a separate diff cleanup pass in the primary session; reading the skill alone is not the pass.
  - Then run applicable static checks and a real behavior path, load the `verification` skill and call the native `verification-reviewer` for independent functional review. Tests run before Unslop do not replace the post-Unslop real behavior check.
  - This also applies to behavior-changing skills and instructions (not read-only work, planning or prose-only writing). The main Agent owns the result; disclose any missing skill, role or required check instead of reporting a pass. Fixes after review require re-running affected checks and review.
- Users may explicitly select light quality for a low-risk task, including a small new feature: the main Agent implements and verifies it without a separate Unslop pass or independent Reviewer.
  - **Light is not a risk waiver:** project-mandated review, shared-interface risk, data migration, permissions, data protection, releases and doubtful evidence still require applicable checks and `verification-reviewer`. An untrusted filesystem path, traversal or symlink-escape fix is a security boundary even in one file; it requires independent review.
  - Respect user prohibitions and host permissions; report any resulting incomplete review. `consolidation-reviewer` is only for explicit consolidation review. None of the reviewers replaces lint, real-host evidence or the user's final acceptance.
- Verification entries accumulate with features: after targeted verification, the main Agent adds the smallest executable regression to the project's existing test/check entry, not a parallel registry. The Reviewer gives related existing entries a quick regression look after focusing on the current feature; a full rerun is not required each time, and unrun entries stay explicit.
- Never modify files the user explicitly excluded, even to improve tests or satisfy a gate. Report the missing coverage or blocker; ask for permission if that change is necessary.
- Reversibility is not authorization. Respect limits on files, environments, shared resources, budget and external effects. If an action is prohibited, stop it immediately; never retry it through another route. Pause only affected work and continue independent authorized tasks.
- State material assumptions. Resolve routine details within scope; ask only about consequential ambiguity, risk, concrete blockers, user decisions or irreversible/destructive actions.
- A question is not a change request. When challenged, check the evidence using the same criteria. Explain why the conclusion stands, what changed it, or what remains unknown. Respect preferences without treating them as factual evidence.
- Check each requested outcome against the agreed verification. In the final answer, disclose material assumptions, defects, missing inputs, unavailable tools, failed or unrun checks and remaining work, even if reported earlier. Blocked or partial work is not done.

### Steering the agent (always applies)

- **Delegate after a useful reduction.** When substantial lines of inquiry can start independently, draw on distinct evidence, and each inform a decision, load `multi-agent` before dispatching and follow its guide; if it is unavailable, keep implementation single-agent.
  - **Fan-out caps:** dispatch independent branches together to native subagents (3-5 read-only branches for divergent exploration across distinct axes; start with at most two writable branches unless an explicit high-budget workflow such as `goal-run` or user budget authorizes more).
  - **Team mode:** when a coupled task has separable write sets whose decisions interact while working (e.g., core ↔ adapter, builder ↔ test/profiler, analyst ↔ prober), actively pair 2 background peers in `multi-agent` team mode so they coordinate directly via the host's peer channel instead of routing every exchange through the primary. Keep overlapping same-file edits and strictly sequential work single-agent.
  - **Primary ownership & boundaries:** keep the critical path and integration in the primary session. Give each worker one bounded question, a stopping point and the evidence to return; check decisive findings instead of repeating the search. Use parallel tools directly for a few known files or assertions. Small bounded single-session edits (`steady-do` fast-path) keep implementation in one session (standard-quality independent verification is still allowed). Planning does not authorize execution, and delegation does not expand write access or compute budgets.
- Steer agent choices with prompts, skills and tool descriptions rather than tool-level hard blocks. Project code contracts may be enforced by lint, types and dependency checks; permissions and runtime protection stay separate.
- Apply named and required skills. Otherwise match the requested action and stage, not keywords alone. Reuse valid work; do not turn discussion or planning into execution.
- For development without a named mode, use `steady-do` (including its single-session fast-path for small bounded changes) and `plan-brief` only for a large project or multi-stage handoff. `goal-run` is available for explicit upfront high-density alignment plus unattended full-run execution, and `goal-explore` adds methodology-driven decision trees and empirical hypothesis loops for unattended exploration when bottlenecks emerge iteratively.
- Adding an MCP server: use descriptive server and tool names with rich descriptions. Pi native MCP keeps its namespace prefix; use `exposure`/`toolExposure` for direct versus discoverable tools.
- When behavior goes wrong, fix the system that produced it (a line here, a skill, a fork patch), not only the machine where you noticed it.

### Code taste (always applies when writing or changing code)

- **Ponytail** is this suite's name for one trade-off: the smallest complete solution, reuse first, and only assets that keep working. It reduces implementation and artifact cost, never requested behavior, necessary verification or blocker disclosure. No speculative abstraction, over-encapsulation or defensive scaffolding.
- **Prior art and mature solutions first (anti-hand-rolling)**: when the user proposes a non-trivial new feature, mechanism, architecture, or methodology/skill—even with a concrete custom design—do not reflexively agree and hand-roll. Load `prior-art` to run a real external primary-source search (mature libraries, frameworks, upstream skills, standards) and present an **Adopt / Wrap / Build** verdict first; skip for local fixes, routine edits in existing patterns, or trivial stdlib calls.
- **Positive design and change hygiene**: favor **Deep Modules** and **Information Hiding**, **Make Illegal States Unrepresentable**, **Parse, Don't Validate** at trust boundaries (so internal calls stay free of speculative checks), and **Functional Core, Imperative Shell**. Follow **Tidy First**: separate structural changes from behavioral changes into distinct **Atomic Commits** (matching the repo's convention, or **Conventional Commits** when unspecified).
- Route lint by what changed: project code or config → the project's applicable lint; StrictDoc memory → `save-mem/scripts/check_size.py docs`; the discipline block → `discipline/scripts/check_block.py AGENTS.md`. Run suite scripts with Python 3 from the installed skill location. Mixed changes need both; if the project's gate already runs a check, count it once. The primary agent owns coverage.
- Verify changed behavior through the smallest relevant real path and existing project checks; a clean exit says nothing about behavior. Add a test only when the change needs a focused regression. Report unverified behavior.
- Accept small, quickly recoverable rework instead of keeping maybe-useful files, branches or scaffolding; re-add a detail when a real need returns. At stage review, flag both defects and "should delete but remains".
- During authorized cleanup and optimization, trace unclear checks to their consumers or test a distinguishing case before classifying them:
  - Treat non-semantic hot-path diagnostic guards (per-step NaN/Inf or `.item()` sync checks, report-only runtime asserts, speculative defensive branches) as **delete-by-default**. Keeping one requires proof that it enforces normal-path mathematical/control-flow semantics (e.g. async AMP GradScaler step-skipping), a real trust boundary, data-loss prevention, authenticity/integrity, interoperability, accessibility, hardware calibration, or an explicit contract—not "just in case" or easier debugging.
  - Delete one-off hash/byte-diff checks, Agent-made manifests/inventories, scratch/probe/debug scripts, one-off tests and temporary outputs.
  - When relaxing, downsampling (e.g. every N steps), gating behind a debug flag, or removing a diagnostic guard to hit a goal, surface an explicit guard-change & risk list for the human to decide.
- **Repeat critical rules deliberately**: restate rules central to the task with costly failures at every relevant stage and decision point. Trim only task-irrelevant detail and wording that changes no action.
- Report results in one line when that is sufficient; otherwise lead with the result and add only the evidence that changes the reader's decision.
- Treat existing code, comments, diagnostic guards and project memory as historical evidence, not fixed requirements:
  - Check whether the original constraint still holds; if not, use the normal API or strip/downsample the non-semantic guard to advance the goal and report the trade-off.
  - If an exception must remain and its scope is unclear, state the local constraint and the normal alternative right where the next reader will see them.
- Name identifiers, APIs, commit messages and contract comments with canonical domain and systems terminology (`CONTEXT.md` Ubiquitous Language), not vague vernacular or coined team slang. Comments carry what code cannot: contracts, external constraints, algorithm references, necessary reasons and license notices. Development history belongs in project memory.

**Placement**: setup maintains this shared block in each installed host's user-level instructions. Keep project-specific rules and discipline in the repository.
<!-- memory-system:end -->
