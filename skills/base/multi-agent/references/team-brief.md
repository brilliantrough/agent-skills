# Team Brief: Reciprocal 2-Peer Coordination

Use a 2-peer team when branches own disjoint write sets (or read/probe vs. write roles) and their intermediate findings reshape each other's next move—typically **core ↔ adapter**, **builder ↔ test/profiler**, or **analyst ↔ prober**.

Fill the host-specific discovery, messaging, and wait primitives from [guide §5](guide.md#5-map-to-host-primitives) before dispatching so each peer receives one concrete communication route.

## 1. Standard 2-Peer Kickoff Template

Launch both peers in the background in the same turn:

```text
<CALLSIGN>: <one-line role>. Paired with <PEER_CALLSIGN> (<peer role>) to deliver <Shared Outcome>.
Write ownership: ONLY <allowed files/dirs>. Never edit <PEER_CALLSIGN>'s files.
Locked outer contract: <shared interfaces / schemas / CLI boundaries>.

Handshake & direct coordination loop:
1. Complete your independent first step (<skeleton / baseline measurement / failing repro>) so both peers are live before discovery.
2. Locate <PEER_CALLSIGN> via <host discovery route from guide §5> (if not visible yet, complete one more local check and retry once).
3. Exchange concrete findings, interface adjustments, or repro cases directly via <host send/reply route from guide §5>.
4. While awaiting <PEER_CALLSIGN>'s reply, hold turn liveness via <host wait/resume route from guide §5> (after 2 unanswered waits, escalate to primary).

Escalate to primary ONLY when: the locked outer contract must change, file ownership collides, an action requires new user authorization, or a blocker persists.
Done when: <binary completion check>; confirm final interface parity with <PEER_CALLSIGN> once, then return <deliverable & verification evidence> to primary.
```

## 2. Sync & Escalation Messages (Peer ↔ Primary)

Peer-to-peer messages carry free-form code snippets, repro outputs, and interface proposals without rigid formatting. Messages to the primary session use two concise structured blocks:

- **Sync checkpoint (`STATUS`)**:
  ```text
  [STATUS] <callsign> @ <sync-point>
  Done: <verified milestone>
  Next: <next step>
  Blockers: <none | concrete blocker>
  ```
- **Contract / boundary escalation (`DECISION-REQUEST`)**:
  ```text
  [DECISION-REQUEST] <callsign>
  Context: <why the locked contract or budget cannot hold, with evidence>
  Options: (A) <option + trade-off> | (B) <option + trade-off>
  Recommendation: <preferred choice and who is blocked waiting>
  ```

## 3. Primary Session Supervision Loop

1. Record the peer callsigns, disjoint write sets, and sync points in the primary session's active plan or todo tracker.
2. Resolve `DECISION-REQUEST` escalations from project constraints (or ask the user if scope, external contracts, or irreversible actions are affected) and broadcast the updated contract to both peers.
3. Integrate serially once both peers return their final artifacts, run integrated checks, and invoke independent `verification-reviewer` review when applicable.
