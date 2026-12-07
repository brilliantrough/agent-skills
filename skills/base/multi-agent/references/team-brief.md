# Team brief: reciprocal branches that coordinate directly

Use a 2-peer team when branches have separable write sets (or read/probe vs write roles) and their findings change each other's next steps — e.g. **core ↔ adapter**, **builder ↔ test/profiler**, **analyst ↔ prober**. Record the roster and sync points in `decisions.tsv` when running a multi-stage plan; `decisions.tsv` is a board, not a message channel.

## 0. Fast 2-peer kickoff (default for reciprocal pairs)

Launch both peers in the background in the same turn, filling the peer discovery, send/reply, and wait route from [guide §5](guide.md#5-map-to-existing-entries) so they handshake and iterate directly:

```text
<CALLSIGN>: <role>. You are paired with <PEER_CALLSIGN> (<peer role>) to deliver <Outcome>.
Own only: <write set>. Never edit <PEER_CALLSIGN>'s files. Outer contract: <key interface/paths>.
Handshake & direct loop:
1. Do your first independent step first (<skeleton / baseline / initial repro>) so both peers are live.
2. Discover <PEER_CALLSIGN>'s address via <host discovery tool from guide §5> (if not listed yet, finish one more local step and retry once).
3. Message <PEER_CALLSIGN> directly via <host send/reply route from guide §5> for interface tweaks, findings, or failing repros; reference the incoming message when replying.
4. When expecting <PEER_CALLSIGN>'s answer, use <host wait/resume path from guide §5> instead of ending your turn (if no reply after 2 waits, notify primary and wrap up).
Escalate to primary only for major outer-contract changes, cross-owner conflicts, or blockers.
Done when: <definition>; confirm alignment with <PEER_CALLSIGN> once, then return <artifact> to primary.
```

Use §§1-4 below when a larger team (3+ peers) or formal `STATUS` / `DECISION-REQUEST` board is needed.

## 1. Brief fields

| Field | Content |
| --- | --- |
| Outcome | One sentence the team is delivering; the stop condition from the primary's task record |
| Peers | Callsign, role, write set or data owned, what it may decide alone |
| Interfaces | Shared contracts locked before launch: file paths, data shapes, message formats, function signatures. A change here is an escalation, never a silent edit |
| Roster | Each peer's callsign, whom to ask about what, and how to reach that person on this host |
| Sync points | Named moments (milestone reached, round finished, interface frozen) at which each peer sends one `STATUS` line to the primary |
| Escalation thresholds | Shared-interface change, cross-owner conflict, irreversible or risky action, blocked past the agreed wait; anything else stays between peers |
| Budget and limits | Wall clock, model budget and the selected channel's limits |
| Done | Per-peer done definition and the final artifact each returns to the primary |

## 2. Spawn prompt template

Fill in the communication line from the [host mapping](guide.md#5-map-to-existing-entries) before sending the brief. Give peers one usable route, not a menu of hosts.

```text
<CALLSIGN>: <one-line role>. You are one of <N> peers in a team delivering <Outcome>.
Own only: <write set>. Decide alone within it; never edit another peer's files.
Interfaces (locked): <paths, shapes, signatures>. Changing any of them requires a DECISION-REQUEST to the primary first.
Peers: <callsign> owns <...>; ask them about <...>.
Communication: <how to find and address peers and the primary; how to send and identify a reply; how to wait or resume here>.
Message formats (one line each): STATUS <callsign> · <sync point> · done: <…> · next: <…> · blockers: <none | …>; DECISION-REQUEST <callsign> · context: <…> · options: A <…> / B <…> · recommendation: <…> · impact: <…>; DECISION <from primary> · chosen: <…> · because: <…> · effective: <…> · in reply to <request>.
Send STATUS to the primary at: <sync points>. Send DECISION-REQUEST only for: <escalation thresholds>.
Budget: <limits>. Done when: <definition>; then return <artifact> as your final result.
```

## 3. Message formats

- `STATUS` (peer → primary, at a sync point): `STATUS <callsign> · <sync point> · done: <…> · next: <…> · blockers: <none | …>`.
- `DECISION-REQUEST` (peer → primary, only at a threshold): `DECISION-REQUEST <callsign> · context: <2-3 lines> · options: A <…> / B <…> · recommendation: <…> · impact: <who waits, for how long>`.
- `DECISION` (primary → team, one message per peer or a short chain): `DECISION <from primary> · chosen: <…> · because: <…> · effective: <immediately | at sync point> · in reply to <request>`. Use the host's reply reference, or name the question if it has none.
- Peer-to-peer coordination needs no status format; keep it about interfaces, findings and handoffs, not progress narration.

## 4. Primary's loop

1. Launch the peers together; record the roster and sync points in the task's `decisions.tsv` team section.
2. Consume `STATUS` and `DECISION-REQUEST` only. For a decision: decide from the task's goal, evidence and stop conditions, or ask the user when it concerns user preference, budget, or an irreversible action; answer with `DECISION`.
3. Close out from the team board: each peer's final result, the decisions log, and the integrated checks. Peer reports are evidence; `verification-reviewer` stays independent.

## 5. Worked example: a three-round research dialogue

Outcome: a sourced brief on a model inference framework. Peers: `INTERVIEWER` asks three rounds of questions and judges coverage; `RESEARCHER` searches and answers each round. Interfaces: the question and answer formats below, nothing else is written by the interviewer. Sync points: after each round, `STATUS` from both. Escalation: only if the researcher cannot find any primary source for a question.

```text
INTERVIEWER: You ask, you do not search. Round 1: 3 questions on architecture and scheduling. Round 2: 3 follow-ups on the answers. Round 3: 2 questions on failures and operations.
Send each round as one message to RESEARCHER; use the brief’s reply path to receive the answers; send STATUS after each round; done after round 3 with a coverage verdict.
RESEARCHER: You search, you do not ask. For each round from INTERVIEWER answer every question with sources; then send STATUS. Use the agreed wait or resume path between rounds; finish after round 3.
```
