import 'server-only';
import { getPool } from '@/lib/db/pool';
import { endSegment, startSegment, startPrep } from '@/lib/debate/transitions';
import { applySegmentMicPermissions } from '@/lib/debate/mic-control';
import {
  scheduleSegmentExpiry,
  schedulePrepForceEnd,
  cancelPrepForceEnd,
} from '@/lib/debate/expiry-registry';
import { teardownDebateMedia } from '@/lib/debate/teardown';
import { notifyDebateChanged } from '@/lib/debate/notify';
import { gapPlan } from '@/lib/debate/gap-plan';
import type { SegmentRow } from '@/lib/debate/transitions';
import type { BetweenSegments } from '@/lib/debate/segments';
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';

/**
 * Everything that has to happen when a segment ends.
 *
 * This used to live inline in the segments route, which was fine while the
 * only thing that could end a segment was the moderator's browser tab. The
 * server-side expiry timer now ends segments too, and it has to do the *whole*
 * job — a debate whose final segment auto-expired would otherwise leave the
 * LiveKit egress running, the Mux stream open, the Deepgram worker subscribed,
 * both speakers' mics live, and every connected client still showing a segment
 * that is over.
 *
 * Safe to run twice. `end_segment` charges the bonus pool only on the
 * transition out of 'active', `teardownDebateMedia` is explicitly re-runnable,
 * and revoking a mic that is already revoked is a no-op.
 */
export async function performSegmentEnd(args: {
  debateId: string;
  segmentId: string;
  /**
   * Whoever is ending it. Not necessarily the moderator since #136 — a speaker
   * may finish their own segment — so the SQL function's third parameter is
   * `p_caller_user_id` and this one follows its name. The authorisation is the
   * SQL's, not this function's: it is passed through, never trusted here.
   */
  callerUserId: string;
}): Promise<SegmentRow> {
  const { debateId, segmentId, callerUserId } = args;
  const pool = getPool();

  const segment = await endSegment({ debateId, segmentId, callerUserId });

  // end_segment flips the debate to 'completed' when this was the last
  // segment. That is the only case where the debate's media should be
  // released — a debate between segments is still running.
  // Two things, in one read, because they are asked at the same instant and a
  // second round trip would only widen the window between them.
  //
  // 🔴 `segment_active` is what makes a repeat run safe. `end_segment` is
  // already idempotent — it returns the prior row untouched when the segment
  // is `completed` — but it returns the *same shape* either way, so nothing
  // here could tell a real end from a no-op, and the side effects below ran
  // again regardless.
  const { rows: statusRows } = await pool.query<{ status: string; segment_active: boolean }>(
    `SELECT d.status,
            EXISTS (
              SELECT 1 FROM listening.debate_segments s
               WHERE s.debate_id = d.id AND s.status = 'active'
            ) AS segment_active
       FROM listening.debates d
      WHERE d.id = $1`,
    [debateId],
  );

  if (statusRows[0]?.status === 'completed') {
    // One teardown path, shared with POST /end, the abandon watcher and the
    // orphan sweep, so egress, Mux and the transcription worker can only be
    // released one way. This was inlined here once, which is why every other
    // way a debate could end leaked all three — see CLAUDE.md.
    await teardownDebateMedia(debateId);
  }

  // 🔴 **Only when nothing is running.** `revokeSpeakerMics` is debate-wide and
  // unconditional — it silences both debating seats, not the ended segment's
  // speaker — and its own premise is that "after a segment ends no segment is
  // active". When one *is* active that premise is false and the microphone it
  // would take down belongs to whoever is speaking now.
  //
  // That is not hypothetical. On 2026-12-14 the expiry timer ended CX1 and
  // started the Negative Constructive while the moderator's End press for the
  // same CX1 was in flight; the press arrived ~800ms later, `end_segment`
  // returned the already-completed row, and this line stripped the grant the
  // new segment had just been given. The negative spoke for 7m45s into a dead
  // mic and that segment's transcript is empty. The press returned 200, not
  // 409, because ending an already-ended segment is legitimate.
  //
  // Same shape as the `WHERE ... AND status IN (...)` guards on the debates
  // row, for the same reason: this is a destructive write with no guard, and
  // the pool bypasses RLS. It differs only in being a LiveKit side effect
  // rather than SQL, which is exactly why the existing guards did not cover it.
  if (!statusRows[0]?.segment_active) {
    await revokeSpeakerMics(debateId);
  }

  // Sent last, once the segment is closed, the media is released and the mics
  // are down: clients answer this by re-reading the snapshot, and if it
  // arrived first they would re-read a state that is still changing.
  await notifyDebateChanged(debateId, 'segment-end');

  // 🔴 The gap decides itself, and the decision is `gapPlan`'s. The status
  // test that used to live here — `=== 'live'`, never `!== 'completed'`,
  // because a cancelled debate keeps its `upcoming` rows and `start_segment`
  // would resurrect it — moved there with it, so there is one copy.
  await runGap(debateId, segment.sequence_order);

  return segment;
}

/**
 * Start the gap after a segment, for a debate that runs itself.
 *
 * 🔴 **A convenience, never the only way forward.** The moderator's Start is
 * available under every setting, so a miss here costs a press, not a debate —
 * which is why nothing below throws, nothing retries and there is no boot
 * recovery. Timers live in one process's memory, `shouldRunSegmentExpiry`
 * keeps them off in dev, and `expireSegment` gives up after four attempts; a
 * debate left between segments after a deploy simply waits for the gavel.
 *
 * Acts as the moderator for the reason `expireSegment` does: the SQL
 * authorises its caller and the server has no user of its own. Both RPCs
 * accept the moderator — `listening.start_prep` by design, because a seat
 * created with `user_id NULL` would otherwise mean nobody could start that
 * prep at all.
 *
 * What it does *not* do is decide. `gapPlan` does that, and is pure.
 */
async function runGap(debateId: string, endedOrder: number): Promise<void> {
  interface DebateRow {
    status: 'scheduled' | 'live' | 'completed' | 'cancelled';
    between_segments: BetweenSegments;
    livekit_room_name: string | null;
  }

  let debate: DebateRow | undefined;
  let segments: DebateSegmentRow[] = [];
  let speakers: DebateSpeakerRow[] = [];

  try {
    const pool = getPool();
    const [debateRes, segmentRes, speakerRes] = await Promise.all([
      pool.query<DebateRow>(
        `SELECT status, between_segments, livekit_room_name
           FROM listening.debates WHERE id = $1`,
        [debateId],
      ),
      pool.query<DebateSegmentRow>(
        `SELECT id, segment_type, sequence_order, status, allocated_seconds, prep_started_at
           FROM listening.debate_segments WHERE debate_id = $1`,
        [debateId],
      ),
      // 🔴 The pools come down with the seats, and this is the read `gapPlan`
      // needs. `revokeSpeakerMics` has its own, narrower one: it wants LiveKit
      // identities and only the two debating roles.
      pool.query<DebateSpeakerRow>(
        `SELECT id, user_id, role, prep_time_seconds, bonus_time_seconds
           FROM listening.debate_speakers WHERE debate_id = $1`,
        [debateId],
      ),
    ]);
    debate = debateRes.rows[0];
    segments = segmentRes.rows;
    speakers = speakerRes.rows;
  } catch (err) {
    console.error(
      '[gap] could not read debate %s — the moderator can start the next segment:',
      debateId, err,
    );
    return;
  }

  if (!debate) return;

  const plan = gapPlan({
    betweenSegments: debate.between_segments,
    debateStatus: debate.status,
    segments,
    speakers,
    endedSequenceOrder: endedOrder,
  });

  if (plan.kind === 'wait') return;

  // Both branches act as the moderator, so the absence of one stops both.
  const moderatorUserId = speakers.find(s => s.role === 'moderator')?.user_id ?? null;
  if (!moderatorUserId) {
    console.error(
      '[gap] no moderator on debate %s — the moderator must start the next segment',
      debateId,
    );
    return;
  }

  if (plan.kind === 'prep') {
    try {
      await startPrep({
        debateId,
        segmentId: plan.segmentId,
        speakerId: plan.speakerId,
        callerUserId: moderatorUserId,
      });
    } catch (err) {
      console.error(
        '[gap] could not start the prep before segment %s of debate %s — the moderator can start the segment:',
        plan.segmentId, debateId, err,
      );
      return;
    }

    // 🔴 Armed only after the RPC has written `prep_time_end_time`. A failure
    // here must not undo a prep that is already running: the timer only makes
    // the stop timely, the charge is `listening.charge_prep`'s by whichever
    // path ends the prep, and reporting a running prep as one that failed
    // would leave a clock draining behind a page that was never told.
    try {
      await schedulePrepForceEnd(debateId, plan.segmentId);
    } catch (err) {
      console.error(
        '[gap] prep before segment %s of debate %s is running, but arming its force-end failed:',
        plan.segmentId, debateId, err,
      );
    }

    await notifyDebateChanged(debateId, 'prep-start').catch(err =>
      console.error('[gap] could not tell the clients a prep started on debate %s:', debateId, err),
    );
    return;
  }

  try {
    await startSegment({
      debateId,
      segmentId: plan.segmentId,
      moderatorUserId,
      durationSeconds: plan.durationSeconds,
    });
  } catch (err) {
    console.error(
      '[gap] could not start the next segment of debate %s — the moderator can start it:',
      debateId, err,
    );
    return;
  }

  console.info('[gap] started segment %s of debate %s', plan.segmentId, debateId);

  await afterServerSegmentStart({
    debateId,
    segmentId: plan.segmentId,
    roomName: debate.livekit_room_name,
  });
}

/**
 * Everything that must follow a segment the **server** started.
 *
 * 🔴 Past the start a failure is no longer a failure to start. Logged as one,
 * it sent whoever read it to the wrong repair — and under `none`, or during an
 * automatic prep, this log is the only record, because nobody is watching. So
 * each step names itself, and none of them aborts the rest: they are
 * independent, and the one that must not be skipped is the last.
 *
 * 🔴 **The segments route's own version of this is deliberately not shared.**
 * It bootstraps Mux and the LiveKit egress on first-segment start, and segment
 * 1 is always a human press — no server-driven path ever needs that, and
 * folding the route in here would drag egress creation into a function that
 * must never create one.
 */
export async function afterServerSegmentStart(args: {
  debateId: string;
  segmentId: string;
  roomName: string | null;
}): Promise<void> {
  const { debateId, segmentId, roomName } = args;

  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      console.error(
        '[gap] segment %s of debate %s started, but %s failed:',
        segmentId, debateId, name, err,
      );
    }
  };

  // `start_segment` charged and cleared whatever prep was running on this row,
  // so anything still watching it has nothing left to watch. Cancelled after
  // the start, never before: a start that failed leaves the prep running, and
  // the force-end is the only thing that will ever stop it.
  await step('cancelling the prep force-end', async () => cancelPrepForceEnd(segmentId));
  await step('applying the mic permissions', () => applySegmentMicPermissions(debateId, segmentId));
  // start_segment writes a new end_time: the deadline has to be re-armed.
  await step('arming the expiry timer', () => scheduleSegmentExpiry(debateId, segmentId));
  await step('starting the transcription worker', () => bootstrapTranscription(debateId, roomName));
  await step('telling the connected clients', () => notifyDebateChanged(debateId, 'segment-start'));
}

/**
 * Put a transcription worker back if the registry has none.
 *
 * The same bootstrap the segments route performs on `start`, and it has to be
 * here too. `activeWorkers` is a module-scope Map (`lib/transcription/registry.ts`)
 * that a deploy or a restart empties, and nothing re-creates workers at boot.
 * Under `moderator` or `prep` the next Start press goes through the route and
 * the worker comes back with it; under `none` nobody presses anything, so
 * without this the rest of the debate is never transcribed and nothing says so.
 *
 * Imported dynamically, the way `revokeSpeakerMics` reaches LiveKit: this
 * module is pulled in at boot by `instrumentation.ts`, and the worker drags
 * `@livekit/rtc-node`'s native bindings behind it.
 */
async function bootstrapTranscription(debateId: string, roomName: string | null): Promise<void> {
  // A debate with no room has no audio to subscribe to.
  if (!roomName) return;

  const { activeWorkers } = await import('@/lib/transcription/registry');
  if (activeWorkers.has(debateId)) return;

  const { TranscriptionWorker } = await import('@/lib/transcription/worker');
  const worker = new TranscriptionWorker(debateId, roomName);
  activeWorkers.set(debateId, worker);
  // Not awaited, exactly as the route does it: the worker connects to LiveKit
  // and Deepgram, and the segment must not wait on either.
  worker.start().catch(err => {
    console.error('[transcription] worker start failed:', err);
    activeWorkers.delete(debateId);
  });
}

/**
 * Force canPublish=false on both debating speakers.
 *
 * After a segment ends no segment is active, so neither speaker should hold a
 * live microphone. `applySegmentMicPermissions` cannot be used for this: it
 * reads the segment_type that was just ended and would re-grant exactly the
 * mic we are trying to take down.
 *
 * This is also the body of `handleBonusExhaustion`, written in Phase 2 for
 * "mute the mic when the bonus pool reaches zero" and never called by
 * anything. With expiry driven server-side, pool exhaustion now *is* the end
 * of the segment, so the mute happens here rather than on a separate path.
 */
export async function revokeSpeakerMics(debateId: string): Promise<void> {
  const pool = getPool();

  const { rows: speakerRows } = await pool.query<{ role: string; livekit_identity: string }>(
    `SELECT role, livekit_identity FROM listening.debate_speakers
      WHERE debate_id = $1 AND role IN ('affirmative','negative')`,
    [debateId],
  );
  const { rows: debateRows } = await pool.query<{ livekit_room_name: string | null }>(
    `SELECT livekit_room_name FROM listening.debates WHERE id = $1`,
    [debateId],
  );
  const roomName = debateRows[0]?.livekit_room_name;
  if (!roomName) return;

  const { setMicPermission } = await import('@/lib/livekit/room-service');
  // allSettled, not all: one speaker whose seat LiveKit no longer knows about
  // must not leave the other speaker's microphone live.
  await Promise.allSettled(
    speakerRows
      .filter(s => s.livekit_identity)
      .map(s => setMicPermission(roomName, s.livekit_identity, false)),
  );
}
