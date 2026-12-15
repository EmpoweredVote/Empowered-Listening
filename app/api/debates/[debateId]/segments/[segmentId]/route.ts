import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  requireUserFromRequest,
  hasModeratorRole,
  ModeratorGateError,
} from '@/lib/auth/require-moderator';
import { startSegment, repeatSegment } from '@/lib/debate/transitions';
import { applySegmentMicPermissions } from '@/lib/debate/mic-control';
import { performSegmentEnd } from '@/lib/debate/end-segment-flow';
import { canEndSegment } from '@/lib/debate/end-segment-authz';
import { scheduleSegmentExpiry, cancelSegmentExpiry, cancelPrepForceEnd } from '@/lib/debate/expiry-registry';
import { getPool } from '@/lib/db/pool';
import { activeWorkers } from '@/lib/transcription/registry';
import { TranscriptionWorker } from '@/lib/transcription/worker';
import { sweepOrphanedEgress } from '@/lib/debate/teardown';
import { notifyDebateChanged } from '@/lib/debate/notify';

// Required: this route reaches pg — directly and now also through the
// moderator gate, which reads the role from public.user_roles. Without it the
// route can be built for the edge runtime, where pg's native bindings fail.
export const runtime = 'nodejs';


const bodySchema = z.object({
  action: z.enum(['start', 'end', 'repeat']),
});

/**
 * May this caller end this segment? The route's half of issue #136.
 *
 * Two ways in, and either is enough:
 *
 *  - they hold the `listening_moderator` role — the same database read the
 *    moderator gate has always done, so nothing a moderator can do today
 *    becomes harder. This also covers the cases the seat rule deliberately
 *    does not, such as ending a segment that prep has paused;
 *  - or they hold the seat this segment belongs to, by `canEndSegment`.
 *
 * 🔴 This is an early refusal, not the gate. `listening.end_segment` makes the
 * same decision in SQL and is what actually binds, because the pool connects
 * as `postgres` and bypasses RLS. Answering 403 here only means the caller
 * gets a clear status instead of a `RAISE EXCEPTION` surfaced as a 500.
 *
 * The seat test is tried first: a moderator holds a `debate_speakers` row too,
 * so in the ordinary case this answers in one query instead of two.
 */
async function mayEndSegment(
  debateId: string,
  segmentId: string,
  callerUserId: string,
): Promise<boolean> {
  const pool = getPool();

  const [segmentResult, seatResult] = await Promise.all([
    // 🔴 `segment_type` is read for the cross-examination rule: a CX carries
    // no `speaker_id`, and the type is what says which side is asking the
    // questions and may therefore end it. Without it every CX would refuse
    // both debaters here and 403 in front of a function that would have
    // allowed the questioner.
    pool.query<{ speaker_id: string | null; status: string; segment_type: string }>(
      `SELECT speaker_id, status, segment_type FROM listening.debate_segments
        WHERE id = $1 AND debate_id = $2`,
      [segmentId, debateId],
    ),
    pool.query<{ id: string; user_id: string | null; role: string }>(
      `SELECT id, user_id, role FROM listening.debate_speakers WHERE debate_id = $1`,
      [debateId],
    ),
  ]);

  if (
    canEndSegment({
      segment: segmentResult.rows[0] ?? null,
      speakers: seatResult.rows,
      userId: callerUserId,
    })
  ) {
    return true;
  }

  return hasModeratorRole(callerUserId);
}

/**
 * May this caller start this segment? The route's half of `I'm ready`.
 *
 * Two ways in, and either is enough:
 *
 *  - they hold the `listening_moderator` role, which is the clause this route
 *    has always had and is tried first, so widening cannot narrow it;
 *  - or a prep is running for *this* segment and they hold the seat it
 *    belongs to.
 *
 * 🔴 **This mirrors a widening that already happened in SQL.**
 * `listening.start_segment` authorises `ds.role = 'moderator' OR ds.id =
 * (SELECT prep_speaker_id … WHERE prep_started_at IS NOT NULL)`, and it
 * charges the prep itself — which is why `I'm ready` is one call rather than
 * an `end_prep` followed by a start: ending the prep first clears
 * `prep_speaker_id`, and the start that followed would refuse the very person
 * who pressed the button. Left unwidened here, the early refusal answered 403
 * before the RPC was ever reached, and the SQL's widening was unreachable.
 *
 * As with `mayEndSegment`, this is an early refusal and not the gate: the pool
 * connects as `postgres` and bypasses RLS, so the `RAISE EXCEPTION` in the
 * function is what binds. If the two ever disagree, the SQL wins.
 *
 * The seat is matched through `prep_speaker_id` rather than by looking for any
 * seat this account holds: one account can hold two seats, and only the one
 * the prep belongs to may end it by starting the turn.
 */
async function mayStartSegment(
  debateId: string,
  segmentId: string,
  callerUserId: string,
): Promise<boolean> {
  if (await hasModeratorRole(callerUserId)) return true;

  const { rows } = await getPool().query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM listening.debate_segments seg
         JOIN listening.debate_speakers ds ON ds.id = seg.prep_speaker_id
        WHERE seg.id = $1
          AND seg.debate_id = $2
          AND seg.prep_started_at IS NOT NULL
          AND ds.user_id = $3
     ) AS ok`,
    [segmentId, debateId, callerUserId],
  );
  return rows[0]?.ok === true;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string; segmentId: string }> },
) {
  const { debateId, segmentId } = await params;

  // Authentication first, exactly as before: who is asking, and a 401 for a
  // missing, malformed or unverifiable token before anything else is
  // considered. Authorisation now depends on which action was asked for, so
  // it waits for the body — but 401 still comes before 400, as it did.
  let callerUserId: string;
  try {
    callerUserId = await requireUserFromRequest(req);
  } catch (e) {
    if (e instanceof ModeratorGateError) return NextResponse.json({ error: e.message }, { status: e.status });
    // Not a ModeratorGateError means verifyToken itself threw — unknown
    // issuer, unreachable JWKS, missing external_id. Surfaced rather than
    // swallowed; see app/api/debates/route.ts for why.
    console.error('[segments] token verification failed:', e);
    return NextResponse.json(
      { error: 'Auth failed', reason: e instanceof Error ? e.message : String(e) },
      { status: 401 },
    );
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  const { action } = parsed.data;

  // Authorisation.
  //
  // `repeat` is unchanged — the moderator's alone, decided by the same
  // `hasModeratorRole` read against the same verified id, answering the same
  // 403, that `requireModeratorFromRequest` performed here before. `end` is
  // widened to the seat whose segment it is (#136), and `start` to the owner
  // of a prep running for that segment, which is what `I'm ready` presses.
  //
  // The 403 below must not be confused with the 401 above: a bad token is not
  // an unauthorised one, and the two are answered on separate paths.
  if (action === 'end') {
    if (!(await mayEndSegment(debateId, segmentId, callerUserId))) {
      return NextResponse.json({ error: 'Not authorized to end this segment' }, { status: 403 });
    }
  } else if (action === 'start') {
    if (!(await mayStartSegment(debateId, segmentId, callerUserId))) {
      // 🔴 Not "Missing listening_moderator role". Since `I'm ready` this
      // refusal reaches debaters as often as strangers — the prep ended a beat
      // before the press landed — and it renders in a red alert on their rail.
      // Telling a debater they are missing a moderator role is false about
      // their own account; the `end` branch above already says the true thing.
      return NextResponse.json({ error: 'Not authorized to start this segment' }, { status: 403 });
    }
  } else if (!(await hasModeratorRole(callerUserId))) {
    return NextResponse.json({ error: 'Missing listening_moderator role' }, { status: 403 });
  }

  // Resolve allocated_seconds for the segment — needed for start / repeat —
  // and, in the same round trip, every segment of this debate carrying a
  // running prep.
  //
  // 🔴 The prep list has to be read *before* the RPC, because the RPC is what
  // clears `prep_started_at`: afterwards there is nothing left to find and the
  // force-end timer for a prep that is over stays armed. `start_segment`
  // charges the prep on the segment it starts; `repeat_segment` charges every
  // prep in the debate, which is why this is a list rather than one id.
  const pool = getPool();
  const { rows } = await pool.query<{ allocated_seconds: number; prepping: string[] | null; debate_status: string }>(
    `SELECT s.allocated_seconds, d.status AS debate_status,
            (SELECT array_agg(p.id) FROM listening.debate_segments p
              WHERE p.debate_id = $2 AND p.prep_started_at IS NOT NULL) AS prepping
       FROM listening.debate_segments s
       JOIN listening.debates d ON d.id = s.debate_id
      WHERE s.id = $1 AND s.debate_id = $2`,
    [segmentId, debateId],
  );
  if (rows.length === 0) return NextResponse.json({ error: 'Segment not found' }, { status: 404 });
  // 🔴 A debate that has ended stays ended. Refused before the action switch,
  // not inside the start branch: every action on a finished debate is a no-op
  // at best.
  //
  // This used to be the only guard anywhere — listening.start_segment ended
  // with an unconditional SET status = 'live' that would resurrect a debate
  // the idle watcher had just cancelled and released the media of. It never
  // closed that race and could not: debate_status is read here and the RPC
  // runs on a later statement, under a later snapshot. The RPC now guards its
  // own write (20261204072016). This stays as the early refusal, which gives a
  // better message than the RPC's and costs nothing.
  if (rows[0].debate_status !== 'scheduled' && rows[0].debate_status !== 'live') {
    return NextResponse.json(
      { error: `This debate is ${rows[0].debate_status} and can no longer be changed` },
      { status: 409 },
    );
  }
  const durationSeconds = rows[0].allocated_seconds;
  const preppingSegmentIds = rows[0].prepping ?? [];

  try {
    if (action === 'start') {
      // Pre-transition debate to 'live' in its own transaction BEFORE startSegment.
      // Supabase Realtime evaluates the debate_segments RLS by querying debates.status.
      // When both happen in the same transaction, Realtime may see the pre-transaction
      // value ('scheduled') and block the event.  Committing this first ensures the
      // Realtime worker sees status='live' when it evaluates the segment change.
      await pool.query(
        `UPDATE listening.debates
         SET status = 'live', actual_start = COALESCE(actual_start, NOW())
         WHERE id = $1 AND status = 'scheduled'`,
        [debateId],
      );
      const segment = await startSegment({ debateId, segmentId, moderatorUserId: callerUserId, durationSeconds });
      // `start_segment` charged and cleared this segment's prep, so whatever
      // was watching it has nothing left to watch. Cancelled after the RPC,
      // never before: a start that failed leaves the prep running, and the
      // force-end is the only thing that will ever stop it.
      cancelPrepForceEnd(segmentId);
      await applySegmentMicPermissions(debateId, segmentId);

      // Server-authoritative expiry. The moderator's tab no longer drives this.
      await scheduleSegmentExpiry(debateId, segmentId);

      // ---- Phase 03-01: bootstrap Mux + LiveKit egress on first-segment start ----
      const { rows: debateRows } = await pool.query<{
        livekit_room_name: string;
        livekit_egress_id: string | null;
      }>(
        `SELECT livekit_room_name, livekit_egress_id FROM listening.debates WHERE id = $1`,
        [debateId],
      );
      const debateRow = debateRows[0];

      if (debateRow && !debateRow.livekit_egress_id) {
        // Tracked outside the try so the catch can release a Mux stream that
        // was created before egress failed.
        let createdMuxStreamId: string | null = null;
        try {
          const { createMuxLiveStream } = await import('@/lib/mux/client');
          const { startDebateEgress } = await import('@/lib/livekit/egress-service');

          const { muxStreamId, muxStreamKey, muxPlaybackId } = await createMuxLiveStream();
          createdMuxStreamId = muxStreamId;

          await pool.query(
            `UPDATE listening.debates
             SET mux_stream_id = $1, mux_stream_key = $2, mux_playback_id = $3
             WHERE id = $4`,
            [muxStreamId, muxStreamKey, muxPlaybackId, debateId],
          );

          const egressId = await startDebateEgress(debateRow.livekit_room_name, muxStreamKey);

          await pool.query(
            `UPDATE listening.debates
             SET livekit_egress_id = $1, mux_stream_key = NULL
             WHERE id = $2`,
            [egressId, debateId],
          );
        } catch (egressErr) {
          // Video is not going to happen for this debate — most likely the
          // LiveKit transcode allowance is spent, which blocks egress while
          // leaving rooms, audio and transcription working normally.
          //
          // The debate still runs. What must not happen is observers being
          // handed a player pointed at a Mux stream nothing will ever push
          // to: that shows a dead video frame instead of the transcript-only
          // placeholder the page already knows how to render. So the playback
          // id is cleared, and the Mux stream is deleted.
          //
          // Deleted, not completed. This stream never received a frame, so
          // there is no session to end and no recording to protect, and
          // `complete()` would leave the object behind as `idle` forever —
          // issue #99. `mux_stream_id` is cleared just below, so an orphan
          // here is one nothing in the app can ever find again.
          console.error('[egress] bootstrap failed — debate continues without video:', egressErr);

          if (createdMuxStreamId) {
            try {
              const { deleteMuxLiveStream } = await import('@/lib/mux/client');
              await deleteMuxLiveStream(createdMuxStreamId);
            } catch (cleanupErr) {
              console.error('[egress] deleting the unused Mux stream failed:', cleanupErr);
            }
          }

          try {
            await pool.query(
              `UPDATE listening.debates
               SET mux_stream_id = NULL, mux_stream_key = NULL, mux_playback_id = NULL
               WHERE id = $1 AND livekit_egress_id IS NULL`,
              [debateId],
            );
          } catch (clearErr) {
            console.error('[egress] clearing the dead playback id failed:', clearErr);
          }
        }
      }

      // Opportunistic sweep: every debate that starts cleans up after the last
      // one. Not awaited — a sweep failure must never stop a segment starting,
      // and the moderator should not wait on LiveKit's API to begin speaking.
      //
      // This bounds the damage without needing a cron (Render schedules live
      // in ev-infra, not this repo). It is a backstop, not the fix: the fix is
      // that every ending now calls teardownDebateMedia.
      void sweepOrphanedEgress().catch(err =>
        console.error('[teardown] opportunistic sweep failed:', err),
      );

      // ---- Phase 04-02: bootstrap transcription worker on first-segment start ----
      if (!activeWorkers.has(debateId)) {
        try {
          const worker = new TranscriptionWorker(debateId, debateRow.livekit_room_name);
          activeWorkers.set(debateId, worker);
          worker.start().catch(err => {
            console.error('[transcription] worker start failed:', err);
            activeWorkers.delete(debateId);
          });
        } catch (workerErr) {
          console.error('[transcription] worker bootstrap failed:', workerErr);
        }
      }

      // Sent last, after LiveKit permissions are in place: clients answer this
      // by re-reading the snapshot and re-evaluating their microphone, and if
      // it arrived first they would decide against permissions that did not
      // exist yet.
      await notifyDebateChanged(debateId, 'segment-start');

      return NextResponse.json({ segment });
    }

    if (action === 'end') {
      // The timer, if any, has been superseded by this explicit end.
      cancelSegmentExpiry(segmentId);

      // Teardown, mic revoke and the change notification all moved into
      // performSegmentEnd so the server-side expiry timer runs the identical
      // path — see lib/debate/end-segment-flow.ts. A segment that expires on
      // the server has to do the whole job, not most of it.
      let segment;
      try {
        segment = await performSegmentEnd({ debateId, segmentId, callerUserId });
      } catch (endErr) {
        // The deadline was dropped above on the assumption this would work.
        // It did not, so the segment is still active with nothing scheduled
        // to close it — put the deadline back before surfacing the error, or
        // a failed End leaves the debate depending on the moderator trying
        // again, which is the dependency this is meant to remove.
        await scheduleSegmentExpiry(debateId, segmentId).catch(rearmErr =>
          console.error('[expiry] could not re-arm after a failed end:', rearmErr),
        );
        throw endErr;
      }
      return NextResponse.json({ segment });
    }

    // 'repeat' — full reset of the segment timer + clear bonus used; re-apply mic permissions
    const segment = await repeatSegment({ debateId, segmentId, moderatorUserId: callerUserId, durationSeconds });
    // A retake stops every prep in the debate and charges each — ordinarily a
    // prep on the segment *after* the one being repeated, which is why this
    // releases the list read above rather than this segment's own timer.
    for (const prepSegmentId of preppingSegmentIds) cancelPrepForceEnd(prepSegmentId);
    await applySegmentMicPermissions(debateId, segmentId);
    // repeat resets end_time, so the old deadline is wrong — re-arm from the
    // new one before telling anyone the clock is running again.
    await scheduleSegmentExpiry(debateId, segmentId);
    await notifyDebateChanged(debateId, 'segment-repeat');
    return NextResponse.json({ segment });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    // RPC RAISE EXCEPTION text bubbles up here — surface to the moderator UI.
    //
    // 🔴 A refusal about the segment's *state* is a conflict, not a server
    // fault: the row moved under the press, which is ordinary on a rail three
    // controls share. `listening.end_segment` refuses a segment that has not
    // started, and `start_segment` refuses one that is not upcoming, and both
    // are reachable by a press landing a beat late. A 500 on those tells the
    // moderator the server broke when it did not, and it is the shape of bug
    // this project already met once — an unmatched refusal pattern putting raw
    // server text on the rail mid-debate.
    const conflict =
      /not authorized/i.test(msg)
        ? 403
        : /cannot (end|start) that segment|invalid sequence|not found/i.test(msg)
          ? 409
          : 500;
    return NextResponse.json({ error: msg }, { status: conflict });
  }
}
