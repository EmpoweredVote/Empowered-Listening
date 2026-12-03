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

  // The last segment completed the debate: there is nothing to advance to.
  if (statusRows[0]?.status !== 'completed' && statusRows[0]?.between_segments === 'none') {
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
  try {
    const pool = getPool();
    const { rows } = await pool.query<{
      id: string;
      allocated_seconds: number;
      prep_started_at: string | null;
      moderator_user_id: string | null;
    }>(
      `SELECT s.id, s.allocated_seconds, s.prep_started_at,
              (SELECT ds.user_id FROM listening.debate_speakers ds
                WHERE ds.debate_id = s.debate_id AND ds.role = 'moderator'
                LIMIT 1) AS moderator_user_id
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
    const next = rows[0];
    if (!next || next.prep_started_at) return;

    if (!next.moderator_user_id) {
      console.error('[advance] no moderator on debate %s — the moderator must start the next segment', debateId);
      return;
    }

    await startSegment({
      debateId,
      segmentId: next.id,
      moderatorUserId: next.moderator_user_id,
      durationSeconds: next.allocated_seconds,
    });
    await applySegmentMicPermissions(debateId, next.id);
    // start_segment writes a new end_time: the deadline has to be re-armed.
    await scheduleSegmentExpiry(debateId, next.id);
    await notifyDebateChanged(debateId, 'segment-start');
    console.info('[advance] started segment %s of debate %s', next.id, debateId);
  } catch (err) {
    console.error('[advance] could not start the next segment of debate %s — the moderator can start it:', debateId, err);
  }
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
