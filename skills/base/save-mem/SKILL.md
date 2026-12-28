---
name: save-mem
description: Honor explicit save requests and maintain the repository's durable architecture profile, domain glossary, ADRs, risks, and phase conclusions. Leave routine session capture to Claude-Mem; completing a task requires no extra summary.
---

# Save Memory

Claude-Mem automatically records routine work. Run this skill only on an **explicit user save request**, a **settled change in project norms/architecture**, or a **consequential research milestone**. Never store secrets or mirror the same fact across multiple stores.

## Choose the repository's durable format

Follow whatever layout the repository already uses; default new repositories to **zero-dependency Markdown** (aligned with [`domain-modeling`](../domain-modeling/SKILL.md)):

| Artifact | Default Markdown path | StrictDoc path (only when `strictdoc_config.py` / `.sdoc` exists) | Update trigger |
| --- | --- | --- | --- |
| **Project Profile** | `ARCHITECTURE.md` | `docs/handbook/project-profile.sdoc` | Purpose, module boundaries, or primary research routes change ([`project-profile`](../project-profile/SKILL.md)) |
| **Domain Glossary** | `CONTEXT.md` | Domain section in handbook | Canonical domain terminology settles or sharpens ([`domain-modeling`](../domain-modeling/SKILL.md)) |
| **Decisions (ADRs)** | `docs/adr/NNNN-<slug>.md` | `docs/project_memory/decisions.sdoc` | Hard-to-reverse, non-obvious trade-offs settle; mark replaced decisions `Superseded` with a link |
| **Open Risks / Milestones** | Handoff section or `docs/notes.md` | `docs/project_memory/decisions.sdoc` & `journal.sdoc` | Material uncertainty blocks the next choice, or a major research phase concludes |

## In-place maintenance

1. Read the target record first; if it already states what future work needs, touch nothing. Otherwise edit in place, merging updates and deleting superseded statements.
2. When no repo doc applies (e.g., personal cross-session preference), save once via the host's Claude-Mem tool and state where it landed.
3. **StrictDoc validation (`.sdoc` repos only)**: run `python3 <save-mem-dir>/scripts/check_size.py docs` from the repo root, and run `strictdoc export .` from the `docs/` root whenever `.sdoc` files or grammar change.

- [ ] Updated only the authoritative single source of truth, preserved provenance/superseded links, and verified format checks if `.sdoc` was touched.
