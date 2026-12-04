# A finished debate cannot be restarted — design

**Date:** 2026-12-04
**Size:** small change
**Status:** approved by Chris, 2026-12-04

## Intent

`listening.start_segment` ends with

```sql
UPDATE listening.debates
SET status = 'live', actual_start = COALESCE(actual_start, NOW())
WHERE id = p_debate_id;
```

Unconditional. A debate that has been `completed` or `cancelled` is written back to
`live` by anything that reaches this RPC — and the three things most likely to reach
it are the three we have just spent four PRs building:

* the **idle watcher** cancels a debate; a moderator's in-flight Start lands a
  moment later and resurrects it;
* `endDebate` completes a debate from the **abandon watcher** or from
  `EndDebateControl`; same race;
* the **segment expiry timer** ends the final segment, `end_segment` completes the
  debate, and a moderator's Start on an already-advanced rail brings it back.

A resurrected debate is not a cosmetic problem. `status = 'live'` is what the idle
watcher, the abandon watcher and the observer routes all read, and
`teardownDebateMedia` has already run — so the row says live while the LiveKit room,
the Mux stream and the Deepgram worker are gone. That is the exact shape of the
billing leak this sequence of work was meant to close, arriving from the one
direction the watchers cannot see.

## Why the route guard is not enough

PR #167 added a guard to `app/api/debates/[debateId]/segments/[segmentId]/route.ts`:
the SELECT joins `listening.debates`, and a `cancelled` or `completed` debate is
refused with 409 before the action switch. That **narrows** the window — it does not
close it. `d.status` is read at the SELECT and the RPC runs afterwards, on a separate
connection and a separate snapshot; anything that ends the debate in between is lost.

CLAUDE.md states the rule this falls under directly:

> 🔴 **The service-role pool bypasses RLS, so a gate that lives only in a policy is
> not a gate.** Put the condition in the SQL.

The gate belongs in `start_segment`.

## Goals

* A `completed` or `cancelled` debate cannot be returned to `live` by `start_segment`,
  under any interleaving.
* The refusal reaches the moderator's rail as a clean 409, never as a 500 carrying raw
  server text.
* No behaviour change for the ordinary path: a `scheduled` debate still goes `live`
  on the first Start, and a `live` debate stays `live`.

## Non-goals

* Closing the same race in `end_segment`, `repeat_segment`, `pause_segment` or
  `resume_segment`. None of them writes `debates.status = 'live'`; `end_segment`'s
  write is a flip *to* `completed`, which is the direction we want. If one of them
  later gains such a write, it gains this guard with it.
* Removing the route guard. It is a cheap early refusal that produces a better
  message, and it stays.
* Any change to how the route maps RPC exceptions. See below — the wording is chosen
  so none is needed.

## Anti-goal

A refusal the route does not recognise. The route maps RPC exceptions by regex:

```ts
const conflict =
  /not authorized/i.test(msg) ? 403
    : /cannot (end|start) that segment|invalid sequence|not found/i.test(msg) ? 409
      : 500;
```

Anything unmatched is a **500 with raw server text on the moderator's rail, mid-debate**
— a failure mode CLAUDE.md records as having happened here before, and the reason
every `RAISE EXCEPTION` in this schema must stay ASCII. A guard that fires correctly
and then shows the moderator a Postgres error string is worse than the race it closed.

## Constraints

* `CREATE OR REPLACE`, never `DROP` — a DROP takes the June 2026 revokes with it and
  re-grants `EXECUTE` to `PUBLIC` (CLAUDE.md; `20260617000000`).
* Every string literal ASCII-only. The API apply transliterates, and inside a literal
  that silently rewrites an error message.
* The migration filename follows the version the apply stamps, not the other way round.
* `SECURITY DEFINER`, `SET search_path = ''`, as every sibling.
* `listening.debates.status` is constrained to `scheduled | live | completed | cancelled`.

## Approaches

**A. Guard the final UPDATE** — add `AND status NOT IN ('completed','cancelled')` to
the trailing UPDATE. Shortest diff. Rejected: it makes the write a no-op but lets the
whole of the rest of the function run first. The segment is completed, charged, banked
and activated; prep is charged; only the debate row is spared. The debate then reads
`completed` with an `active` segment under it, and the moderator is told the segment
started. It swaps one inconsistency for another and tells nobody.

**B. Lock the debate row and refuse (chosen).** Read `debates.status` under
`FOR UPDATE` near the top, before any clock is touched, and raise if the debate is
finished. Nothing is charged, nothing is banked, nothing is activated, and the
moderator gets a 409 that says why.

**C. Serializable isolation for this transaction.** Correct, and far more than this
needs: it changes the failure mode to a retryable serialization error that no caller
is written to retry, and it would be the only function in the schema using it.

B is also the function's own established idiom — it already does exactly this for the
*segment* row, with a long comment explaining why an unlocked read does not serialize
two callers under READ COMMITTED. This extends that pattern one table over.

## The design

In `listening.start_segment`, **after** the authorization check and **before** the
segment's `FOR UPDATE`:

```sql
SELECT status INTO v_debate_status
FROM listening.debates
WHERE id = p_debate_id
FOR UPDATE;

IF v_debate_status IS NULL THEN
  RAISE EXCEPTION 'Debate % not found', p_debate_id;
END IF;

IF v_debate_status NOT IN ('scheduled', 'live') THEN
  RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
END IF;
```

Four decisions in that, each load-bearing:

**Position — after auth, before the segment lock.** After auth, so a caller who is not
the moderator gets 403 rather than a 409 that leaks whether the debate is over. Before
the segment lock, so the lock order is debates → segments → speakers.

**`FOR UPDATE`, not a bare read.** The same reason the segment guard gives: under READ
COMMITTED each statement takes a fresh snapshot, so an unlocked read does not
serialize. The lock is what makes the check and the trailing UPDATE one decision
instead of two.

**The explicit NULL branch.** `SELECT … INTO` on no rows leaves the variable NULL, and
`NULL NOT IN (...)` is NULL — not true — so without this branch a missing debate would
pass the guard silently. It is defensive (the auth check already fails first for a
debate with no speakers) and it costs one line.

**The wording.** `Cannot start that segment: the debate is cancelled` matches the
route's existing `/cannot (end|start) that segment/i` and maps to 409. `Debate % not
found` matches `/not found/i`. **No route change is needed**, and that is a property of
the message text, which is why it is written down here rather than left to the
implementer.

### Lock order

`endDebate` (`lib/debate/end-debate.ts`) updates `listening.debates` first, then calls
`settleClocks`, which touches segments: **debates → segments**. No `listening` function
locks the debates row today — verified against all ten functions containing
`FOR UPDATE`. So taking the debate lock before the segment lock introduces no
counter-ordering, and either interleaving ends correctly:

* **Start wins the lock.** `endDebate`'s UPDATE blocks until Start commits, then
  cancels the debate and `settleClocks` closes the segment Start just activated.
* **`endDebate` wins.** It commits (separate `pool.query` calls, so the lock releases
  immediately), Start's `SELECT … FOR UPDATE` then reads `cancelled` and refuses.

### Tests

`lib/debate/banking-sql.test.ts` is the pattern: read the migration from source, strip
comments so prose cannot satisfy a rule, assert on the code. A new sibling test file
pins this migration.

🔴 One thing it must do beyond the new guard. `banking-sql.test.ts` finds the newest
file defining `bank_unused_segment_time` — which this migration does not touch — so
its `start_segment` assertions go on reading the *superseded* definition in
`20261203215435`. Those guards (the `<> 'upcoming'` check, `FOR UPDATE` before that
check, `charge_segment_overrun`, `bank_unused_segment_time`, `id <> p_segment_id`)
would stay green even if this migration dropped them. The new test file re-pins them
against the new migration, so the protection moves forward with the definition.

## Left to the builder

* How to split the new test file's cases, and its exact assertions beyond the ones
  named above.
* Whether the migration carries only `start_segment` or restates its neighbours. It
  should carry only `start_segment`: nothing else changes, and a redundant
  `CREATE OR REPLACE` is one more copy to keep in step.
* Comment prose. Keep 🔴 and em-dashes in comments; keep every literal ASCII.
