import 'server-only';
import { getPool } from '@/lib/db/pool';
import { endSegment, startSegment } from '@/lib/debate/transitions';
import { applySegmentMicPermissions } from '@/lib/debate/mic-control';
import { scheduleSegmentExpiry } from '@/lib/debate/expiry-registry';
import { teardownDebateMedia } from '@/lib/debate/teardown';
import { notifyDebateChanged } from '@/lib/debate/notify';
import type { SegmentRow } from '@/lib/debate/transitions';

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
  const { rows: statusRows } = await pool.query<{ status: string; between_segments?: string | null }>(
    `SELECT status, between_segments FROM listening.debates WHERE id = $1`,
    [debateId],
  );

  if (statusRows[0]?.status === 'completed') {
    // One teardown path, shared with POST /end, the abandon watcher and the
    // orphan sweep, so egress, Mux and the transcription worker can only be
    // released one way. This was inlined here once, which is why every other
    // way a debate could end leaked all three — see CLAUDE.md.
    await teardownDebateMedia(debateId);
  }

  await revokeSpeakerMics(debateId);

  // Sent last, once the segment is closed, the media is released and the mics
  // are down: clients answer this by re-reading the snapshot, and if it
  // arrived first they would re-read a state that is still changing.
  await notifyDebateChanged(debateId, 'segment-end');

  // 🔴 `=== 'live'`, not `!== 'completed'`. A `cancelled` debate keeps its
  // `upcoming` rows, and `start_segment` sets `status = 'live'`
  // unconditionally — so an end arriving after the abandon watcher cancelled
  // the debate would resurrect it with no egress, no worker and nobody in the
  // room. `listening.start_prep` refuses on exactly this reasoning; it was
  // carried to prep and not to here.
  if (statusRows[0]?.status === 'live' && statusRows[0]?.between_segments === 'none') {
    await advanceToNextSegment(debateId, segment.sequence_order);
  }

  return segment;
}

/**
 * Start the next segment on the server, for a debate set to *No downtime*.
 *
 * 🔴 A convenience, never the only way forward. The moderator's Start button
 * is available under every setting, so a miss here costs a press, not a
 * debate — which is why this never throws, never retries and has no boot
 * recovery. Timers live in one process's memory, `shouldRunSegmentExpiry`
 * keeps them off in dev, and `expireSegment` gives up after four attempts;
 * a debate left between segments after a deploy simply waits for the gavel.
 *
 * Acts as the moderator for the reason `expireSegment` does: the SQL
 * authorises its caller and the server has no user of its own. Segment 1 is
 * never reached from here — there is no segment to end before it.
 *
 * Two guards make a repeat harmless. A client End and the expiry timer can
 * both arrive at `performSegmentEnd`; the second must not start N+2 over a
 * running N+1, so nothing starts while another segment is active or paused.
 * And a segment with a prep running belongs to the person prepping.
 */
async function advanceToNextSegment(debateId: string, endedOrder: number): Promise<void> {
  interface NextSegment {
    id: string;
    allocated_seconds: number;
    prep_started_at: string | null;
    moderator_user_id: string | null;
    livekit_room_name: string | null;
  }

  let next: NextSegment | undefined;
  try {
    const pool = getPool();
    const { rows } = await pool.query<NextSegment>(
      // 🔴 `sequence_order > $2` is what stops the server ever beginning a
      // debate. This runs only after a segment has ended, and it looks
      // strictly past that segment — so the lowest row it can return is
      // segment 2, and segment 1 is always a person's decision.
      `SELECT s.id, s.allocated_seconds, s.prep_started_at,
              (SELECT ds.user_id FROM listening.debate_speakers ds
                WHERE ds.debate_id = s.debate_id AND ds.role = 'moderator'
                LIMIT 1) AS moderator_user_id,
              (SELECT d.livekit_room_name FROM listening.debates d
                WHERE d.id = s.debate_id) AS livekit_room_name
         FROM listening.debate_segments s
        WHERE s.debate_id = $1
          AND s.status = 'upcoming'
          AND s.sequence_order > $2
          AND NOT EXISTS (
            SELECT 1 FROM listening.debate_segments o
             WHERE o.debate_id = s.debate_id AND o.status IN ('active', 'paused')
          )
        ORDER BY s.sequence_order
        LIMIT 1`,
      [debateId, endedOrder],
    );
    next = rows[0];
  } catch (err) {
    console.error('[advance] could not read the next segment of debate %s — the moderator can start it:', debateId, err);
    return;
  }

  if (!next || next.prep_started_at) return;

  if (!next.moderator_user_id) {
    console.error('[advance] no moderator on debate %s — the moderator must start the next segment', debateId);
    return;
  }

  try {
    await startSegment({
      debateId,
      segmentId: next.id,
      moderatorUserId: next.moderator_user_id,
      durationSeconds: next.allocated_seconds,
    });
  } catch (err) {
    console.error('[advance] could not start the next segment of debate %s — the moderator can start it:', debateId, err);
    return;
  }

  console.info('[advance] started segment %s of debate %s', next.id, debateId);

  // 🔴 Past this line the segment is running, and a failure is no longer a
  // failure to start. Logged as one, it sent whoever read it to the wrong
  // repair — and under `none` this log is the only record, because nobody is
  // watching. So each step names itself, and none of them aborts the rest:
  // they are independent, and the one that must not be skipped is the last.
  const room = next.livekit_room_name;
  const segmentId = next.id;
  const afterStart = async (step: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      console.error(
        '[advance] segment %s of debate %s started, but %s failed:',
        segmentId, debateId, step, err,
      );
    }
  };

  await afterStart('applying the mic permissions', () => applySegmentMicPermissions(debateId, segmentId));
  // start_segment writes a new end_time: the deadline has to be re-armed.
  await afterStart('arming the expiry timer', () => scheduleSegmentExpiry(debateId, segmentId));
  await afterStart('starting the transcription worker', () => bootstrapTranscription(debateId, room));
  await afterStart('telling the connected clients', () => notifyDebateChanged(debateId, 'segment-start'));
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
