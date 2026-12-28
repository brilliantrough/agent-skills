---
name: migrate-mem
description: Bootstrap or repair durable project documentation and memory for an existing repository (explicit manual invocation only).
disable-model-invocation: true
---

# Migrate Memory

Give an existing repository a **small, high-signal documentation baseline** by recovering architectural intent, domain vocabulary, and active decisions from live code, Git history, and session memory—without moving user files or inventing bureaucratic ledgers.

## 1. Reconstruct ground truth from primary evidence

- Survey `AGENTS.md` (preserving any `user-discipline` block untouched), `README.md`, entry-point implementations, existing notes/ADRs, and—for research repos—active experimental routes, derivations, and result tables.
- Query `Claude-Mem` / `Magic Context` when available to recover design rationales or failed experiments invisible in current source.
- Separate **active norms**, **live implementation**, **historical attempts**, and **open unknowns**; surface genuine contradictions to the user rather than guessing policy.

## 2. Choose the lightest fitting carrier

Adapt to what the repository already uses:

- **Default (zero-dependency Markdown)**:
  - `ARCHITECTURE.md` — single-file system & research-route map authored via [`project-profile`](../project-profile/SKILL.md);
  - `CONTEXT.md` — pure domain glossary authored via [`domain-modeling`](../domain-modeling/SKILL.md) (lazy creation: only if domain terms need disambiguation);
  - `docs/adr/NNNN-<slug>.md` — concise Architecture Decision Records for hard-to-reverse, non-obvious trade-offs.
- **StrictDoc (`.sdoc`) opt-in**: use `docs/handbook/project-profile.sdoc` and `docs/project_memory/{decisions,journal}.sdoc` (skeleton at `../save-mem/assets/docs-skeleton/`) **only when the repository already contains `strictdoc_config.py` / `.sdoc` or the user explicitly requests StrictDoc**.

Leave a one-line pointer to the profile path in `AGENTS.md` so [`load-mem`](../load-mem/SKILL.md) locates it immediately. Do not mirror file records back into vector/SQLite memory databases.

## 3. Verify and hand off (Done when)

- Draft prose through [`readable-docs`](../readable-docs/SKILL.md), citing concrete source paths and symbols rather than drifting line numbers.
- If StrictDoc `.sdoc` was initialized or modified, run `save-mem/scripts/check_size.py docs` and `strictdoc export .` from the docs root and inspect the rendered output.

- [ ] A newcomer reading the profile and active ADRs can tell what the project does, where key seams live, which decisions bind today, and what remains unverified.
