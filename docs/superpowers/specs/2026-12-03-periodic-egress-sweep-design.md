# A periodic egress sweep — short design

**Date:** 2026-12-03
**Status:** design, awaiting approval
**Author:** Chris Andrews with Claude
**Closes part of:** [#158](https://github.com/EmpoweredVote/Empowered-Listening/issues/158)

---

## Intent

`sweepOrphanedEgress` is the backstop for an egress that outlives its debate —
the failure that actually happened, when one ran 6h18m compositing an empty
room. **But nothing runs it on a schedule.** It fires opportunistically when a
segment starts, and that is the one moment it is least needed: a debate that is
starting a segment is a debate somebody is running.

The case it is supposed to catch is the opposite. A debate ends badly — the
`POST /end` hangs, the tab closes, LiveKit is briefly unreachable — and the
egress survives. Nothing sweeps until some *other* debate's first segment,
which in a quiet week could be days. The maintenance route exists but is
manual, and its own comment says a Render cron would be a separate PR in
ev-infra.

Chris, 2026-12-03, on what #158 is really about: *"It was about the egress
staying up, but I guess both matter."* This is the half that keeps the egress
from staying up.

## Goals

1. An orphaned egress is found and stopped within minutes, with nobody
   watching and no other debate required.
2. It uses the sweep that already exists, unchanged.
3. It follows the pattern this repo has already accepted twice, so there is
   nothing new to reason about at 2am.

## Non-goals

- **Timeouts on the teardown's external calls.** `EgressClient` is constructed
  with no `requestTimeout`, so `stopDebateEgress` can hang indefinitely; Mux
  has a 1-minute default but retries past it; `worker.stop()` is unbounded.
  That is the other half of #158 and is *not* in this round. Chris's call:
  *"Let's start with sweep alone."*
- **The client-side timeout** on `EndDebateControl`, which stops the cockpit
  reading "Releasing the video stream…" for ever. Also #158, also not here.
- **A Render cron** calling `/api/maintenance/egress-sweep`. Strictly better as
  a backstop — it survives deploys and does not depend on app state — but it is
  a PR to ev-infra and the route is moderator-gated, so it needs a credential
  story. Worth doing after this; this does not block it.
- Changing `sweepOrphanedEgress` or `shouldStopEgress` in any way.

## Anti-goals

- **Stopping a live debate's egress.** The sweep already refuses
  (`status === 'live'`) and holds `SWEEP_GRACE_MS` of 2 minutes against the
  window where an egress is legitimately up while the row still reads
  `scheduled`. Running it on a timer must not weaken either.
- **A sweep that runs from a developer's laptop.** A local checkout points at
  the shared instance, so an ungated watcher would stop egresses belonging to
  somebody's real sitting. This is why its two siblings are gated and it is why
  this one is.
- **A tick that can take the process down.** `sweepOrphanedEgress` throws when
  `listActiveEgress` fails, and an unhandled rejection inside a timer is not a
  failed sweep, it is a failed service.
- **288 log lines a day saying nothing happened.**

## Constraints

- **Single instance.** Module-scope state works because Render runs
  `numInstances: 1`. If this is ever scaled, every instance runs its own
  watcher — the outcome stays correct, because `teardownDebateMedia` is safe to
  call twice and `endDebate` guards its UPDATE, but it then belongs in one
  worker or behind an advisory lock. The same note `abandon-watch.ts` already
  carries.
- **Never an unfiltered scan of `listening.debates`.** `sweepOrphanedEgress`
  already looks up only the ids it parsed out of room names; nothing here
  widens that.
- 🔴 This is a Node web service holding timers, and that is load-bearing
  (CLAUDE.md). This adds a third one.

## Approaches

**Chosen: an in-process interval, armed at boot from `instrumentation.ts`.**
The shape of `abandon-watch.ts` and `expiry-registry.ts`, both of which already
run this way: a module-scope timer, an env gate, a re-entrancy flag, `unref`'d
so it never holds the process open.

**Rejected: a Render cron hitting the maintenance route.** Better in two real
ways — it survives a deploy, and it does not care whether the web process is
healthy. Not chosen *now* only because it is a PR in another repo plus an
authentication decision for a moderator-gated route, and the billing exposure
is worth closing today. It should still be built; the two do not conflict, and
a cron plus this is belt and braces rather than duplication.

**Rejected: sweeping on more request paths** (on `/end`, on debate create). It
would still be "whenever somebody happens to use the app", which is the
property that makes today's trigger useless for the case that matters.

## The design

A new module, `lib/debate/egress-sweep-watch.ts`, mirroring `abandon-watch.ts`:

- `EGRESS_SWEEP_POLL_MS = 5 * 60_000`. **Five minutes.** *Claude's call.* With
  `SWEEP_GRACE_MS` at 2 minutes, worst-case exposure is about 7 minutes of an
  orphan billing, against "days" today. One `listEgress` call per tick is 288 a
  day on an idle service; 30 seconds like the abandon watcher would be 2,880
  for no gain, because an egress bills by the minute and the grace already
  costs 2 of them.
- `shouldRunEgressSweep(env)` — `EGRESS_SWEEP=1` on anywhere, `EGRESS_SWEEP=0`
  off as an escape hatch, otherwise production only. Verbatim the shape of
  `shouldStartAbandonWatch`, for the identical reason.
- `startEgressSweep()` / `stopEgressSweep()` — idempotent, `unref`'d, with a
  `running` flag so a slow pass never overlaps the next tick. `stop` is for
  tests and shutdown.
- The tick calls the existing `sweepOrphanedEgress()` inside a `try/catch` that
  logs and swallows. A LiveKit outage must cost a sweep, not the service.
- **Logs only when it acted.** `sweepOrphanedEgress` already `console.warn`s
  per stopped egress; the watcher adds a line only when `stopped.length > 0` or
  `errors.length > 0`.
- **First tick after one interval, not at boot.** *Claude's call.* The watcher
  holds no state a restart loses — unlike the expiry timers, which is exactly
  why those re-arm at boot and this does not need to. An orphan present at boot
  is caught five minutes later, and a quiet boot is worth more than those five
  minutes.

`instrumentation.ts` arms it alongside its two siblings, in its own `try/catch`
with its own log line, because a backstop that cannot start is a backstop lost
rather than a reason to refuse to serve.

## What's left to the builder

- Whether `stopEgressSweep` also clears any module state (it has none today —
  if it gains some, it clears it, as `stopAbandonWatch` does).
- Test shape: `shouldRunEgressSweep` is pure and tests directly; the timer
  tests follow `abandon-watch.test.ts`'s use of fake timers, and the one
  behaviour worth pinning beyond the gate is that a throwing sweep does not
  escape the tick and does not stop the interval.
- Whether the interval constant is worth exporting for the `instrumentation.ts`
  log line. `ABANDON_POLL_MS` is, so probably yes.

## Decisions

- **This round is the sweep alone** — not the SDK timeouts, not the client
  timeout. *Chris, 2026-12-03.*
- Five-minute interval, production-gated, first tick after one interval.
  *Claude's calls, flagged above.*
- The ev-infra cron remains worth building and is not blocked by this.
