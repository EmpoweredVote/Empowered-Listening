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

**A. Lock the debate row near the top and refuse.** Read `debates.status` under
`FOR UPDATE` after the auth check, before the segment lock, and raise if the debate is
finished. This was chosen, built, applied as `20261204070551` — **and it was wrong.** It
deadlocks; see *Lock order* below. Superseded by C.

**B. Serializable isolation for this transaction.** Correct, and far more than this
needs: it changes the failure mode to a retryable serialization error that no caller is
written to retry, and it would be the only function in the schema using it.

**C. Guard the write itself, and raise when it matches nothing (chosen).** Put
`AND status IN ('scheduled','live')` on the trailing UPDATE and follow it with
`IF NOT FOUND THEN RAISE`.

An earlier draft of this document rejected the guarded UPDATE on the grounds that it
"makes the write a no-op but lets the whole of the rest of the function run first — the
debate then reads `completed` with an `active` segment under it, and the moderator is
told the segment started." That objection is answered by the `RAISE`: the exception
propagates out of the function, the implicit transaction aborts, and the charging,
banking, prep and activation above are all rolled back. Nothing is left half-done. The
objection was to a *silent* no-op, and this one is not silent.

C also takes no lock the function did not already take, which is the property A lacked,
and it is the idiom the rest of the app already uses — `endDebate`'s guarded
`status IN ('scheduled','live')` write and the idle watcher's guarded cancel are both
this shape.

## The design

Two halves, and only the second one closes the race.

**The cheap refusal.** After the authorization check, an *unlocked* read:

```sql
SELECT status INTO v_debate_status
FROM listening.debates
WHERE id = p_debate_id;

IF v_debate_status IS NULL THEN
  RAISE EXCEPTION 'Debate % not found', p_debate_id;
END IF;

IF v_debate_status NOT IN ('scheduled', 'live') THEN
  RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
END IF;
```

It is a snapshot read and settles nothing under a race. What it buys is that the
ordinary case — a Start on a debate that is plainly over — charges nothing before it
refuses. `listening.start_prep` reads the debate the same unlocked way.

**The race closer.** The trailing write, guarded:

```sql
UPDATE listening.debates
SET status = 'live', actual_start = COALESCE(actual_start, NOW())
WHERE id = p_debate_id AND status IN ('scheduled', 'live');

IF NOT FOUND THEN
  SELECT status INTO v_debate_status FROM listening.debates WHERE id = p_debate_id;
  IF v_debate_status IS NULL THEN
    RAISE EXCEPTION 'Debate % not found', p_debate_id;
  END IF;
  RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
END IF;
```

Under READ COMMITTED an UPDATE that blocks on a concurrently-updated row re-evaluates
its `WHERE` against the new version (EvalPlanQual). So a debate cancelled between the
two halves matches nothing, `FOUND` is false, and the `RAISE` aborts everything.

**The explicit NULL branch**, in both halves. `SELECT … INTO` on no rows leaves the
variable NULL, and `NULL NOT IN (...)` is NULL — not true — so without it a missing
debate passes the guard silently. Defensive (the auth check fails first for a debate
with no speakers) and one line.

**The wording.** `Cannot start that segment: the debate is cancelled` matches the
route's `/cannot (end|start) that segment/i`; `Debate % not found` matches
`/not found/i`. Both → 409, **no route change**. That is a property of the message text,
which is why it is pinned here rather than left to the implementer.

### Lock order

🔴 **This section got it wrong the first time, and the error is worth recording.** It
said: *"No `listening` function locks the debates row today — verified against all ten
functions containing `FOR UPDATE`."* The search criterion was the bug. **An `UPDATE`
takes a row lock exactly as `FOR UPDATE` does**, and `listening.end_segment` takes
`FOR UPDATE` on the segment and then, in the same transaction, runs
`UPDATE listening.debates SET status = 'completed'` when the last segment ends. So
end_segment is **segments → debates**, and approach A's debates-first lock closed a
cycle with it:

* a moderator's Start on segment A holds the debate row, then wants segment B through
  the completion loop (which charges and banks the previously active segment);
* the expiry timer ending segment B holds B, and wants the debate row.

Postgres aborts one with SQLSTATE `40P01`. Its message, `deadlock detected`, matches
neither of the route's patterns — so it arrives as a 500 with raw server text on the
moderator's rail, which is this document's own anti-goal. If the victim is the timer, a
legitimate segment end is rolled back instead.

`endDebate` is not a counter-example and sets no order either way: its status UPDATE and
`settleClocks` are separate `pool.query` calls, so it never holds both locks at once.
The earlier claim that approach A "matched `endDebate`" was comparing statement order
across transactions, which constrains nothing.

**The real invariant: segments → speakers → debates.** The debate row goes last,
because that is where `end_segment` takes it. Approach C holds to it — it adds no lock
at all, and the only thing in `start_segment` that touches the debate row is the final
UPDATE.

**When checking a claim like this, grep for `UPDATE listening.debates`, not just
`FOR UPDATE`.** This is now in CLAUDE.md.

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
