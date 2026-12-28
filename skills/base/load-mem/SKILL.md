---
name: load-mem
description: 按主题接手跨会话工作。用户问“X 上次做到哪了”“接着上次的 X”或要求项目交接时使用。查清试过什么、哪些结论仍成立、代码与部署是否存在漂移，并给出一个具体下一步。Use for project handoffs and “where did we leave off on X?”.
---

# Load Memory

Reconstruct **decision-relevant state** for a named topic without asking the user to repeat history. Start from active `AGENTS.md` (including `user-discipline`) and the repository's overview (`ARCHITECTURE.md`, `CONTEXT.md`, `docs/adr/`, or `docs/handbook/project-profile.sdoc` in StrictDoc repos).

## Source hierarchy (Epistemic Provenance)

| Question | Authoritative source |
| --- | --- |
| What norm or boundary applies today? | Active `ADR`s (`docs/adr/`) or active StrictDoc decisions (`decisions.sdoc`); superseded entries explain history, not current policy |
| What domain terms and module boundaries hold? | `CONTEXT.md`, `ARCHITECTURE.md` / project profile, verified against live source code |
| What was tried, why did it fail, and what still blocks it? | Claude-Mem (`mem-search`: index search → timeline around hit → selected `get_observations`), open risks, and Git log/PRs |
| What exact wording preceded session compaction? | Magic Context transcript expansion |

## Handoff discipline

- **Search the named topic first**: Project instructions and profiles are not topic evidence. Before writing a brief for a named topic, search that topic unless the user supplied a complete handoff. If the user provides a complete handoff, use it without mining older chats.
- **Bound the lookback**: With no range, start at the latest relevant decision, failure or handoff and work backward only until the gap closes. Don't ask the user to repeat a named topic or choose a time range. If the host cannot search memory backends, say so and answer strictly from available repo/Git records.
- **Verify live deployment drift**: cross-check old chat claims against current code, commits, PRs, or benchmark artifacts. If a PR merged but deployment is unverified, report exactly that; missing evidence does not prove it never shipped.
- **Deliver a concise conversational brief**: report current thread status, what was tried (including why an attempt failed or was reverted), and **one concrete next move**. Cite records you actually consulted; never guess a path or a date.
- **Status query ≠ execution permission**: a handoff question does not authorize taking that next step. Keep the brief in the conversation; invoke [`save-mem`](../save-mem/SKILL.md) only on an explicit save request or verified norm change—do not archive the brief itself by default.
