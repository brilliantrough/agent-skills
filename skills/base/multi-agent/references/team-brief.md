# Team brief: reciprocal branches that coordinate directly

Use only for reciprocal interdependence (guide §6): branches that change each other's decisions while working. This is what "swarm" means in this skill: peers coordinating directly, not a fan-out. Write the brief before launching anyone; the task's `decisions.tsv` team section is the shared board (roster, sync points, decisions) and the primary keeps the same text as the team board's header.

## 1. Brief fields

| Field | Content |
| --- | --- |
| Outcome | One sentence the team is delivering; the stop condition from the primary's task record |
| Peers | Callsign, role, write set or data owned, what it may decide alone |
| Interfaces | Shared contracts locked before launch: file paths, data shapes, message formats, function signatures. A change here is an escalation, never a silent edit |
| Roster | For each peer: whom to ask about what, and the callsign to address (`to: "<agent>: <callsign>"`) |
| Sync points | Named moments (milestone reached, round finished, interface frozen) at which each peer sends one `STATUS` line to the primary |
| Escalation thresholds | Shared-interface change, cross-owner conflict, irreversible or risky action, blocked past the agreed wait; anything else stays between peers |
| Budget and limits | Wall clock, model budget, the bus's hard limits (10 messages per minute per sender, 6 reply hops, 8000 characters) |
| Done | Per-peer done definition and the final artifact each returns to the primary |

## 2. Spawn prompt template

```text
<CALLSIGN>: <one-line role>. You are one of <N> peers in a team delivering <Outcome>.
Own only: <write set>. Decide alone within it; never edit another peer's files.
Interfaces (locked): <paths, shapes, signatures>. Changing any of them requires a DECISION-REQUEST to the primary first.
Peers: <callsign> (<agent>: <callsign>) owns <...>, ask them about <...>; ...
First step: call agent_list and note the ids of the peers and the primary. Address peers by "<agent>: <callsign>"; reply with reply_to set to the Message-Id you answer.
Message formats (one line each): STATUS <callsign> · <sync point> · done: <…> · next: <…> · blockers: <none | …>; DECISION-REQUEST <callsign> · context: <…> · options: A <…> / B <…> · recommendation: <…> · impact: <…>; DECISION <from primary> · chosen: <…> · because: <…> · effective: <…> · in-reply-to <Message-Id>.
<Wait path for this host: Pi background runs → "Wait with agent_wait (≤200s, repeat) whenever you need a peer or a decision; never end your turn while the team is still working — a finished run cannot receive messages." OpenCode / DSH → "After sending STATUS, end your turn; the primary relights you with the next round.">
Send STATUS to the primary at: <sync points>. Send DECISION-REQUEST only for: <escalation thresholds>.
Budget: <limits>. Done when: <definition>; then return <artifact> as your final result.
```

Hosts: `agent_wait` exists on Pi only (background runs, `async: true`). OpenCode and DSH peers can address each other (`agent_list`/`agent_send`, steer/queue, depth ≤ 2) but have no wait primitive: there each peer sends its STATUS and ends its turn, and the primary relights it with the next round through the normal completion path.

## 3. Message formats

- `STATUS` (peer → primary, at a sync point): `STATUS <callsign> · <sync point> · done: <…> · next: <…> · blockers: <none | …>`.
- `DECISION-REQUEST` (peer → primary, only at a threshold): `DECISION-REQUEST <callsign> · context: <2-3 lines> · options: A <…> / B <…> · recommendation: <…> · impact: <who waits, for how long>`.
- `DECISION` (primary → team, one message per peer or a short chain): `DECISION <from primary> · chosen: <…> · because: <…> · effective: <immediately | at sync point> · in-reply-to <Message-Id>`.
- Peer-to-peer coordination carries no special format beyond the bus header; keep it about interfaces, findings and handoffs, not progress narration.

## 4. Primary's loop

1. Launch the peers together; record the roster and sync points in the task's `decisions.tsv` team section.
2. Consume `STATUS` and `DECISION-REQUEST` only. For a decision: decide from the task's goal, evidence and stop conditions, or call `ask_user_question` when it concerns user preference, budget, or an irreversible action; answer with `DECISION`.
3. Close out from the team board: each peer's final result, the decisions log, and the integrated checks. Peer reports are evidence; `verification-reviewer` stays independent.

## 5. Worked example: a three-round research dialogue

Outcome: a sourced brief on a model inference framework. Peers: `INTERVIEWER` asks three rounds of questions and judges coverage; `RESEARCHER` searches and answers each round. Interfaces: the question and answer formats below, nothing else is written by the interviewer. Sync points: after each round, `STATUS` from both. Escalation: only if the researcher cannot find any primary source for a question.

```text
INTERVIEWER: You ask, you do not search. Round 1: 3 questions on architecture and scheduling. Round 2: 3 follow-ups on the answers. Round 3: 2 questions on failures and operations.
Send each round as one message to RESEARCHER; wait with agent_wait for the answers; send STATUS after each round; done after round 3 with a coverage verdict.
RESEARCHER: You search, you do not ask. For each round from INTERVIEWER answer every question with sources; then send STATUS and agent_wait for the next round. Done after round 3.
```
