import 'server-only';
import { getPool } from '@/lib/db/pool';
import { countParticipants } from '@/lib/livekit/room-service';
import { endDebate } from '@/lib/debate/end-debate';
import { notifyDebateChanged } from '@/lib/debate/notify';
import { nextEmptySince, shouldEndAbandoned, type AbandonCandidate } from './abandon-rules';
import {
  CLOCK_RUNNING_SQL,
  IDLE_GRACE_AFTER_ANSWER_MS,
  IDLE_GRACE_MS,
  idleWarningDeadline,
  nextQuietSince,
  shouldWarnIdle,
} from './idle-rules';

/**
 * Ends a debate that everybody has left.
 *
 * A debate stays `live` until something ends it, and until now only two things
 * did: the moderator pressing **End debate**, or the moderator driving the
 * debate to the end of segment 7, which flips the row to `completed` and tears
 * down there. Everything else — a closed laptop, a crashed tab, a walkthrough
 * abandoned two minutes in — left the row reading `live` indefinitely. On
 * 2026-11-20 one sat that way for six and a half hours.
 *
 * `sweepOrphanedEgress` does not catch this. It works from LiveKit's list of
 * active egresses, so a debate that never started one is invisible to it. It
 * guards the bill; this guards the record, and the two overlap only when an
 * abandoned debate happens to be streaming.
 *
 * Only speakers and the moderator count. All three hold LiveKit seats, so the
 * room's participant count answers "is anyone running this debate" without a
 * client heartbeat and without trusting a client for a liveness signal.
 * Observers watch Mux HLS anonymously, hold no seat, and so cannot hold a dead
 * debate open — which is the decision, not an oversight.
 *
 * **The clock is in memory.** A restart forgets how long a room has been empty
 * and the grace window starts over, so an abandoned debate can outlive a
 * redeploy by up to one extra window. That is cheap for a backstop measured in
 * minutes, and it avoids a column and a migration for state that is worthless
 * after a restart anyway. LiveKit remains the source of truth for presence;
 * only the stopwatch is ours.
 *
 * **Single instance.** This holds module-scope state, the same shape as
 * `lib/transcription/registry.ts`, and that works because this is a
 * long-running Node service running one instance (`numInstances: 1` on
 * Render). **If this service is ever scaled past one instance, every instance
 * will run its own watcher** and they will race to end the same debate. The
 * outcome stays correct — `teardownDebateMedia` is safe to call more than
 * once, and the status UPDATE in `endDebate` is guarded on
 * `status IN ('scheduled','live')`, so the second caller gets
 * `already ended` — but at that point this belongs in a single worker or
 * behind an advisory lock rather than in every web process.
 *
 * **A second question, asked of the same rows: is anybody running it?** A room
 * can hold people while no clock runs, because a moderator who walks away with
 * the tab open keeps the debate (and its egress, Mux stream and transcription
 * billing) going indefinitely. Each tick therefore also reads `busy` — a
 * correlated EXISTS in the one query, not a second round trip — and keeps a quiet
 * clock the way it keeps `emptySince`. After `IDLE_GRACE_MS` of quiet it writes
 * `idle_warning_expires_at` and nudges clients, which asks the room whether
 * anyone is still there. Ending the debate when that lapses is not done here.
 * A `scheduled` debate is never timed: `status` only becomes `live` in the same
 * branch that bootstraps the Mux stream and the egress, so a `scheduled` debate
 * holds nothing, and the `d.status = 'live'` filter already excludes it.
 */

/** How often the watcher looks. Grace is two minutes, so this costs little. */
export const ABANDON_POLL_MS = 30_000;

/** debateId -> when its room was first seen empty. */
const emptySince = new Map<string, number>();

/** debateId -> when it was first seen with no clock running. Pruned with `emptySince`. */
const quietSince = new Map<string, number>();

/**
 * Debates this process has written a warning for and not yet seen answered.
 *
 * 🔴 It is the only way a tick can tell an *answered* warning from one that was
 * never written. Clearing `idle_warning_expires_at` is the whole of the
 * still-here route's answer — it cannot reach this module's maps — so without
 * this set the next tick reads a quiet debate with no warning standing, which
 * is indistinguishable from the tick before the first warning, and re-warns
 * from the same `quietSince`. The press would then buy `IDLE_WARNING_MS` and a
 * tick, not a fresh window, and the debate would be cancelled about two and a
 * half minutes after somebody said they were sitting in it.
 */
const warned = new Set<string>();

/**
 * Debates that have answered at least once in the quiet stretch they are in.
 *
 * They are asked again only after `IDLE_GRACE_AFTER_ANSWER_MS` of *continuous*
 * quiet rather than `IDLE_GRACE_MS` — a press is evidence and earns a longer
 * leash (*Chris, 2026-12-04*). Flat, never escalating: a second answer buys the
 * same fifteen minutes, not twenty.
 *
 * 🔴 Dropped the moment a clock runs, in the same breath as `quietSince`, so
 * "this quiet stretch" means what it says. A debate that got busy again is
 * genuinely being run; the next silence is a fresh stretch and the first ask is
 * back to ten minutes, which is the ask that catches a walked-away moderator.
 */
const answered = new Set<string>();

let timer: NodeJS.Timeout | null = null;
/** One pass at a time: a slow LiveKit call must not overlap the next tick. */
let running = false;

interface LiveDebateRow {
  id: string;
  status: AbandonCandidate['status'];
  /** Nullable in the schema, so a row can arrive with no room to ask about. */
  livekit_room_name: string | null;
  /** The debate's own seats — see `countParticipants` on why this is needed. */
  identities: string[];
  /** A clock is genuinely running. Null when the reading is unavailable. */
  busy: boolean | null;
  /** The standing idle warning's deadline, if one has been written. */
  idle_warning_expires_at: Date | string | null;
}

export interface AbandonSweepResult {
  checked: number;
  /** Debates ended by this pass. */
  ended: string[];
  /** Debates this pass warned of idleness. */
  warned: string[];
  /** Debates ended because nobody answered an idle warning. */
  idleEnded: string[];
}

/** How many debates are being timed. Exported for tests. */
export function pendingAbandonClocks(): number {
  return emptySince.size;
}

/** How many debates have a quiet clock running. Exported for tests. */
export function pendingIdleClocks(): number {
  return quietSince.size;
}

/**
 * One pass.
 *
 * Exported so tests can drive it with an explicit `nowMs` instead of waiting
 * on timers. Never rejects: a pass that threw would kill the interval, and the
 * watcher would stop silently — the same class of failure it exists to catch.
 */
export async function sweepAbandonedDebates(
  nowMs: number = Date.now(),
): Promise<AbandonSweepResult> {
  if (running) return { checked: 0, ended: [], warned: [], idleEnded: [] };
  running = true;

  const result: AbandonSweepResult = { checked: 0, ended: [], warned: [], idleEnded: [] };
  // Read once per pass, so one pass is all-on or all-off.
  const idleOn = shouldRunIdleWatch();

  try {
    // Filtered to live debates, never a scan: this instance is shared and on a
    // daily Disk IO budget (CLAUDE.md). The seats come back on the same query
    // rather than one lookup per debate.
    const { rows } = await getPool().query<LiveDebateRow>(
      `SELECT d.id,
              d.status,
              d.livekit_room_name,
              COALESCE(
                array_agg(ds.livekit_identity) FILTER (WHERE ds.livekit_identity IS NOT NULL),
                '{}'
              ) AS identities,
              d.idle_warning_expires_at,
              -- See CLOCK_RUNNING_SQL.
              EXISTS (${CLOCK_RUNNING_SQL}) AS busy
         FROM listening.debates d
         LEFT JOIN listening.debate_speakers ds ON ds.debate_id = d.id
        WHERE d.status = 'live'
        GROUP BY d.id, d.idle_warning_expires_at`,
    );
    result.checked = rows.length;

    // Anything no longer live is no longer ours to time. Without this the map
    // keeps an entry per debate ever seen, in a process that runs for weeks.
    const live = new Set(rows.map(r => r.id));
    for (const id of emptySince.keys()) {
      if (!live.has(id)) emptySince.delete(id);
    }
    for (const id of quietSince.keys()) {
      if (!live.has(id)) quietSince.delete(id);
    }
    for (const id of warned) {
      if (!live.has(id)) warned.delete(id);
    }
    for (const id of answered) {
      if (!live.has(id)) answered.delete(id);
    }

    // Idle first, as its own loop. Interleaved with the presence loop, the Nth
    // row would be decided after rows 1..N-1 had each awaited LiveKit and maybe
    // a teardown, yet from a `nowMs` taken at pass start -- so the warning
    // deadline would be short by the pass duration and the room would be given
    // less than IDLE_WARNING_MS to answer. Still ahead of the room-name check, so
    // a debate with no room is timed too.
    for (const row of rows) {
      if (!idleOn) break;
      try {
        const idle = watchIdle(row, nowMs);
        if (idle) await applyIdle(row.id, idle, nowMs, result);
      } catch (err) {
        console.error(`[abandon-watch] idle check for debate ${row.id} failed:`, err);
      }
    }

    for (const row of rows) {
      try {
        // Ended by the idle loop a moment ago; its room is no longer ours to ask.
        if (result.idleEnded.includes(row.id)) continue;
        if (!row.livekit_room_name) {
          // Nullable column. A null handed to listParticipants would read as a
          // missing room, which reads as an empty one — cancelling a debate on
          // the strength of a column that was never written.
          emptySince.delete(row.id);
          continue;
        }

        const participants = await countParticipants(
          row.livekit_room_name,
          new Set(row.identities),
        );
        const since = nextEmptySince(emptySince.get(row.id) ?? null, participants, nowMs);

        if (since === null) {
          emptySince.delete(row.id);
          continue;
        }
        emptySince.set(row.id, since);

        if (!shouldEndAbandoned({ status: row.status, participants, emptySinceMs: since, nowMs })) {
          continue;
        }

        // `cancelled`, not `completed`: a debate that ran to the end of
        // segment 7 is already `completed`, so one still reading `live` did
        // not finish. The record should say what happened.
        await endDebate(row.id, 'cancelled');
        emptySince.delete(row.id);
        result.ended.push(row.id);
        console.warn(
          `[abandon-watch] ended debate ${row.id} — room ${row.livekit_room_name} empty since ` +
          `${new Date(since).toISOString()}`,
        );
      } catch (err) {
        // One debate's failure must not abandon the rest of the pass.
        console.error(`[abandon-watch] debate ${row.id} failed:`, err);
      }
    }
  } catch (err) {
    console.error('[abandon-watch] pass failed:', err);
  } finally {
    running = false;
  }

  return result;
}

/**
 * The idle half of a tick: hold the quiet clock, warn when it has run long
 * enough, clear a standing warning the moment a clock runs again.
 *
 * Independent of presence on purpose — it runs before the room is consulted, so
 * a debate with no room name or an unreachable LiveKit still gets timed. A
 * failure here is the caller's per-debate catch, never the pass's.
 */
type IdleAction = { kind: 'clear' } | { kind: 'warn'; since: number } | { kind: 'cancel' };

function watchIdle(row: LiveDebateRow, nowMs: number): IdleAction | null {
  const busy = row.busy ?? null;
  let since = nextQuietSince(quietSince.get(row.id) ?? null, busy, nowMs);
  if (since === null) {
    quietSince.delete(row.id);
    // 🔴 Only a running clock drops the quiet clock, so this is the one place
    // "this quiet stretch" ends -- and **both** memos go with it, here, before
    // any of the returns below. The longer, answered window must not outlive
    // the stretch it was granted for; neither must the record of a warning,
    // because the reset further down reads that record as an answer and would
    // hand the *next* silence fifteen minutes instead of ten.
    //
    // 🔴 The path that makes this matter: the moderator presses "We're still
    // here" and starts a segment inside one tick window. The next tick then
    // reads busy with nothing standing, which the clear branch below never
    // sees, so dropping `warned` only when a warning is still on the row left
    // it behind on exactly the sequence a moderator is likeliest to take --
    // dismiss the nag, then get going.
    answered.delete(row.id);
    warned.delete(row.id);
  } else {
    quietSince.set(row.id, since);
  }

  const standing = row.idle_warning_expires_at
    ? new Date(row.idle_warning_expires_at).getTime()
    : null;

  if (busy === null) {
    // 🔴 Unknown reading: hold the clock (nextQuietSince did) and warn nothing.
    // shouldWarnIdle takes no busy argument, so it cannot tell a quiet tick from
    // one where the database could not be asked; calling it here would warn on
    // stale evidence while activity may well have resumed.
    return null;
  }

  // Something is running again, so a standing question is moot.
  if (busy) return standing !== null ? { kind: 'clear' } : null;

  // 🔴 Somebody answered: a warning this process wrote is no longer on the row,
  // and the debate is still quiet. Only the still-here route nulls the column
  // under those conditions, so the press that this module cannot be told about
  // is read off the row instead. The quiet clock restarts from here, and from
  // here the debate must be quiet for a continuous IDLE_GRACE_AFTER_ANSWER_MS
  // before anyone is asked again -- not a timer that fires in fifteen minutes
  // regardless: anything starting in between clears the clock and nobody is
  // asked anything.
  //
  // Without this reset the clock still reads from the original silence,
  // shouldWarnIdle is true again on this very tick, and the room is cancelled
  // two minutes after being told people are in it.
  //
  // 🔴 Not reached by the watcher's own cancel-clear: that path removes the id
  // from `warned` before it ends the debate, so if endDebate throws after the
  // guarded UPDATE has nulled the column, the next tick retries from the clock
  // it already had rather than starting a fresh window.
  if (standing === null && warned.has(row.id)) {
    since = nowMs;
    quietSince.set(row.id, nowMs);
    warned.delete(row.id);
    answered.add(row.id);
  }

  // 🔴 A warning that has lapsed on a still-quiet debate is the cancel's, and the
  // decision is the database row's -- read at the top of the pass -- never the
  // in-memory clock. It is only a candidate: applyIdle re-asks the row.
  if (standing !== null && standing <= nowMs) return { kind: 'cancel' };

  if (since === null) return null;
  const graceMs = answered.has(row.id) ? IDLE_GRACE_AFTER_ANSWER_MS : IDLE_GRACE_MS;
  return shouldWarnIdle({ quietSinceMs: since, warningExpiresAtMs: standing, graceMs, nowMs })
    ? { kind: 'warn', since }
    : null;
}

async function applyIdle(
  debateId: string,
  action: IdleAction,
  nowMs: number,
  result: AbandonSweepResult,
): Promise<void> {
  if (action.kind === 'clear') {
    // Only for a live debate, like every other write here.
    await getPool().query(
      `UPDATE listening.debates
          SET idle_warning_expires_at = NULL
        WHERE id = $1 AND status = 'live' AND idle_warning_expires_at IS NOT NULL`,
      [debateId],
    );
    // No memo to drop here: a 'clear' is only ever produced by a busy tick, and
    // `watchIdle` dropped both memos with the quiet clock before deciding this.
    // Doing it here as well was how the gap above hid -- it looked covered.
    await notifyDebateChanged(debateId, 'idle-warning-cleared');
    return;
  }

  if (action.kind === 'cancel') {
    // 🔴 The WHERE clause is the authority, not the snapshot this pass holds.
    // "We're still here" may have landed since the SELECT -- or while an earlier
    // row was being worked -- and a cancel decided from stale state would end a
    // debate somebody just said they were sitting in. endDebate's own guard is
    // status alone and would not catch it, so nothing below this layer would.
    const { rows } = await getPool().query<{ id: string }>(
      `UPDATE listening.debates d
          SET idle_warning_expires_at = NULL
        WHERE d.id = $1
          AND d.status = 'live'
          AND d.idle_warning_expires_at IS NOT NULL
          AND d.idle_warning_expires_at <= NOW()
          AND NOT EXISTS (${CLOCK_RUNNING_SQL})
      RETURNING d.id`,
      [debateId],
    );
    // A cancel that matched no row leaves the id in `warned`, which is right:
    // the row's deadline was gone before this UPDATE ran, so somebody answered
    // during the pass and the next tick owes them a fresh grace window.
    if (rows.length === 0) return;

    // 🔴 Before endDebate, not after. This UPDATE nulled the column itself, and
    // that is the watcher's own doing, not an answer from the room. Leaving the
    // id in `warned` would hand a fresh IDLE_GRACE_MS to the next tick if
    // endDebate throws below -- the one case where the retry matters most.
    warned.delete(debateId);

    await endDebate(debateId, 'cancelled');
    quietSince.delete(debateId);
    answered.delete(debateId);
    emptySince.delete(debateId);
    result.idleEnded.push(debateId);
    console.warn(`[abandon-watch] ended debate ${debateId} — idle warning went unanswered`);
    return;
  }

  const { rowCount } = await getPool().query(
    `UPDATE listening.debates
        SET idle_warning_expires_at = $2
      WHERE id = $1 AND status = 'live'`,
    [debateId, idleWarningDeadline(nowMs)],
  );
  if (rowCount === 0) return;
  // Remember it, so the still-here route's clear can be recognised as an answer
  // on a later tick. See `warned`.
  warned.add(debateId);
  result.warned.push(debateId);
  console.warn(
    `[abandon-watch] warned debate ${debateId} — quiet since ${new Date(action.since).toISOString()}`,
  );
  await notifyDebateChanged(debateId, 'idle-warning');
}

/**
 * Should this process run the idle clock — warn a quiet debate, then end it?
 *
 * Its own switch, deliberately not `ABANDON_WATCH`. The abandon watcher fails
 * safe without LiveKit credentials: `countParticipants` returns `null` and an
 * unknown count never starts a clock. The idle clock needs nothing but the
 * database, which a local checkout pointed at the shared instance already has.
 * Sharing a switch would mean that `ABANDON_WATCH=1` on a staging box — exactly
 * what its documentation invites — silently cancels real sittings. Same shape
 * as `shouldRunSegmentExpiry`, for the identical reason.
 *
 * `IDLE_WATCH=1` turns it on anywhere; `IDLE_WATCH=0` turns it off in
 * production, as an escape hatch during a sitting. Unset means production only.
 *
 * 🔴 **This gates the idle half *within* the abandon watcher, so it is
 * necessary and not sufficient.** The only caller is `sweepAbandonedDebates`,
 * which only ever runs from the interval `startAbandonWatch` creates — so
 * `ABANDON_WATCH=0` stops the idle clock too, and `IDLE_WATCH=1` on a box where
 * `shouldStartAbandonWatch` says no does nothing at all. The two switches are
 * not independent and the separation is one-directional: it exists so that
 * turning the abandon watcher *on* somewhere it does not belong —
 * `ABANDON_WATCH=1` on a staging box, exactly what its own documentation
 * invites — cannot cancel real sittings. Reach for `ABANDON_WATCH=0` mid-sitting
 * and you have turned off the idle clock as well, which is the thing that has
 * twice cost a month's media budget; prefer `IDLE_WATCH=0` when the idle clock
 * is what is misbehaving. `clearStaleIdleWarnings` at boot is deliberately
 * outside both switches — see `instrumentation.ts`.
 */
export function shouldRunIdleWatch(
  env: { NODE_ENV?: string; IDLE_WATCH?: string } = process.env,
): boolean {
  if (env.IDLE_WATCH === '1') return true;
  if (env.IDLE_WATCH === '0') return false;
  return env.NODE_ENV === 'production';
}

/**
 * Null any deadline left on a live debate by a previous process.
 *
 * The quiet clock is in memory and a restart forgets it, so a deadline written
 * before the restart would otherwise run out against a debate this process never
 * saw go quiet. Clearing it makes the room be asked again from a clean clock.
 * Filtered to live debates, never a scan. Returns how many it cleared.
 */
export async function clearStaleIdleWarnings(): Promise<number> {
  const { rowCount } = await getPool().query(
    `UPDATE listening.debates
        SET idle_warning_expires_at = NULL
      WHERE status = 'live' AND idle_warning_expires_at IS NOT NULL`,
  );
  return rowCount ?? 0;
}

/**
 * Should this process run the watcher at all?
 *
 * Deployed: yes. A local checkout: no, unless asked.
 *
 * The hazard is not the extra polling, it is `countParticipants` mapping a
 * missing room to `0`. That reasoning holds only while you are asking the same
 * LiveKit project the debate is running in. A checkout pointed at the shared
 * database but at a different LiveKit project — or at none — sees `not_found`
 * for every room, reads every live debate as empty, and cancels a real debate
 * with people in it two minutes later. Unset credentials fail safe, because
 * `getRoomService()` throws and the count comes back `null`; *wrong* ones fail
 * destructively, and nothing from inside this process can tell the two apart.
 *
 * `ABANDON_WATCH=1` turns it on anywhere, for a staging box. `ABANDON_WATCH=0`
 * turns it off in production, as an escape hatch if it ever misbehaves during
 * a sitting.
 */
export function shouldStartAbandonWatch(
  env: { NODE_ENV?: string; ABANDON_WATCH?: string } = process.env,
): boolean {
  if (env.ABANDON_WATCH === '1') return true;
  if (env.ABANDON_WATCH === '0') return false;
  return env.NODE_ENV === 'production';
}

/** Start the watcher. Idempotent — a second call is a no-op. */
export function startAbandonWatch(): void {
  if (timer) return;
  timer = setInterval(() => {
    void sweepAbandonedDebates();
  }, ABANDON_POLL_MS);
  // Never hold the process open on account of this.
  timer.unref?.();
}

/** Stop the watcher and forget every clock. For tests and for shutdown. */
export function stopAbandonWatch(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  emptySince.clear();
  quietSince.clear();
  warned.clear();
  answered.clear();
  running = false;
}
