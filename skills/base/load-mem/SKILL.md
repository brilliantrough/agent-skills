---
name: load-mem
description: 按主题接手跨会话工作。用户问“X 上次做到哪了”“接着上次的 X”或要求项目交接时使用。查清试过什么、哪些结论仍成立，并给出一个下一步。Use for project handoffs and “where did we leave off on X?”.
---

# Load Memory

Start from the task and the project's instructions, including any active user discipline. Reuse context already in the session. On a handoff, the **project profile** (usually `docs/handbook/project-profile.sdoc`) is the starting point for the project's purpose, structure, research routes and current evidence.

## What to consult

| Question | Source |
|---|---|
| What rule applies now? | Read the relevant active decision in StrictDoc. A superseded decision or dated journal entry explains history, not current policy. |
| What still blocks this route? | Read the relevant risk in `docs/project_memory/risks.sdoc` if the project uses it, or the current handoff. Check what evidence would resolve it. |
| Why did we choose this? What did we already try? | Use Claude-Mem's official `mem-search`: search for an index, inspect the timeline around a promising result, then fetch selected observations. |
| What exactly was said before the conversation was compacted? | Use Magic Context to locate and expand the original exchange. |

Claude-Mem's injected summary can already answer a question. When it cannot, use the installed skill or the host's available search, timeline and observation tools; their names vary by host. If the backend is unavailable, use project records or Git and flag a gap only if it affects the decision. Check the current implementation before treating a historical observation as today's behavior. Stop when the evidence is sufficient.

## Pick up a topic across sessions

- Stay in the current project and the requested time range. With no range, start at the latest relevant decision, failure or handoff and work backward only to fill a gap. Search by topic, not just the last session. If the user provides a complete handoff, use it without mining older chats. Don't ask the user to repeat a named topic or choose a time range.
- Before writing a brief for a named topic, search that topic unless the user supplied a complete handoff. Project instructions and profiles are not topic evidence; if the host cannot search, say so and answer only from records already available.
- Check only what could change the next move: a PR, release or deployment record for engineering; a configuration, result or comparison for research. An old chat saying “done” is a lead. If the PR merged but deployment is unverified, report exactly that; missing evidence does not prove it never shipped.
- In the reply, give the current status of each relevant thread, what was tried (including why an attempt failed or was reverted), and one concrete next move. Cite records you actually consulted; never guess a path or a date. A status question does not authorize taking that next step.
- Keep the brief in the conversation. Use [save-mem](../save-mem/SKILL.md) only for an explicit save request or a verified change that meets its existing criteria; do not archive the brief itself by default.
