import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyToken } from '@/lib/auth/jwks';
import { getPool } from '@/lib/db/pool';
import { pauseSegment, resumeSegment, pausePrep, resumePrep } from '@/lib/debate/transitions';
import { applyPauseMicPermissions } from '@/lib/debate/mic-control';
import {
  scheduleSegmentExpiry,
  cancelSegmentExpiry,
  schedulePrepForceEnd,
  cancelPrepForceEnd,
} from '@/lib/debate/expiry-registry';
import { notifyDebateChanged } from '@/lib/debate/notify';

// Required: reaches pg and, through the mic calls, LiveKit.
export const runtime = 'nodejs';

/**
 * No segment id in the body: a debate has one running or paused segment, or
 * between segments one running or paused prep, and the server finds it rather
 * than trusting a caller to name one.
 */
const bodySchema = z.object({ action: z.enum(['pause', 'resume']) });

/** The SQL's refusals, as the status a client should act on. */
function statusForSqlError(message: string): number {
  if (/not authorized/i.test(message)) return 403;
  if (/cannot pause|cannot resume|not found/i.test(message)) return 409;
  return 500;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;

  const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
  if (!bearer) return NextResponse.json({ error: 'Missing token' }, { status: 401 });
  let callerUserId: string;
  try { callerUserId = (await verifyToken(bearer)).userId; }
  catch { return NextResponse.json({ error: 'Invalid token' }, { status: 401 }); }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  const { action } = parsed.data;

  // 🔴 Moderator-only, and the gate is in the SQL — `pause_segment` /
  // `resume_segment` for a speech, `pause_prep` / `resume_prep` for the prep
  // between segments. This pool bypasses RLS. Nothing here decides who may.
  //
  // A speech wins over a prep: the two cannot coexist (`start_prep` refuses
  // while a segment runs, and starting a segment charges and clears its prep),
  // so the order only matters if the data is already wrong, and then the
  // speech is the clock people are watching. Segment pause is unchanged by
  // #163 — this branch is the whole of what it was.
  const wanted = action === 'pause' ? 'active' : 'paused';
  const { rows } = await getPool().query<{ id: string }>(
    `SELECT id FROM listening.debate_segments WHERE debate_id = $1 AND status = $2`,
    [debateId, wanted],
  );
  const moderatorUserId = callerUserId;

  if (rows.length === 0) {
    // Between segments: the prep, if one is running (to pause) or paused (to
    // resume). A paused prep is still `upcoming` with `prep_started_at` set.
    const { rows: preps } = await getPool().query<{ id: string }>(
      `SELECT id FROM listening.debate_segments
        WHERE debate_id = $1 AND status = 'upcoming' AND prep_started_at IS NOT NULL
          AND (prep_paused_at IS NULL) = $2
        ORDER BY sequence_order
        LIMIT 1`,
      [debateId, action === 'pause'],
    );
    if (preps.length === 0) {
      return NextResponse.json(
        { error: action === 'pause' ? 'No segment is running' : 'No segment is paused' },
        { status: 409 },
      );
    }
    const prepSegmentId = preps[0].id;
    try {
      if (action === 'pause') {
        const segment = await pausePrep({ debateId, segmentId: prepSegmentId, moderatorUserId });
        // A paused prep has no deadline. Left armed, the force-end would start
        // the segment in the middle of the very interruption that paused it.
        cancelPrepForceEnd(prepSegmentId);
        await notifyDebateChanged(debateId, 'prep-pause');
        return NextResponse.json({ segment });
      }
      const segment = await resumePrep({ debateId, segmentId: prepSegmentId, moderatorUserId });
      // 🔴 Resume moved the floor forward by the pause, so re-arm against the
      // new one. Every path that changes a deadline re-arms its timer.
      await schedulePrepForceEnd(debateId, prepSegmentId);
      await notifyDebateChanged(debateId, 'prep-resume');
      return NextResponse.json({ segment });
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unknown error';
      return NextResponse.json({ error: msg }, { status: statusForSqlError(msg) });
    }
  }

  const segmentId = rows[0].id;

  try {
    if (action === 'pause') {
      const segment = await pauseSegment({ debateId, segmentId, moderatorUserId });
      // The deadline is gone with end_time. Left armed, the timer would end a
      // segment the moderator has deliberately stopped.
      cancelSegmentExpiry(segmentId);
      // The database state is the truth clients need, whether or not LiveKit
      // answered: the notify is in a `finally` so a failed mic call still
      // tells everyone the debate is paused. The error still reaches the caller.
      try {
        await applyPauseMicPermissions(debateId, segmentId, true);
      } finally {
        await notifyDebateChanged(debateId, 'segment-pause');
      }
      return NextResponse.json({ segment });
    }

    const segment = await resumeSegment({ debateId, segmentId, moderatorUserId });
    // 🔴 resume wrote a new end_time, so re-arm against it — and before the mic
    // calls, so that a LiveKit failure cannot leave a running clock with no
    // deadline. Every path that changes end_time re-arms.
    await scheduleSegmentExpiry(debateId, segmentId);
    // Last, once the permissions are in place: clients answer this by
    // re-reading the snapshot and re-evaluating their microphone. In a
    // `finally` for the same reason as pause: the segment is running whether
    // or not LiveKit answered, and clients must not keep showing a pause.
    try {
      await applyPauseMicPermissions(debateId, segmentId, false);
    } finally {
      await notifyDebateChanged(debateId, 'segment-resume');
    }
    return NextResponse.json({ segment });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    return NextResponse.json({ error: msg }, { status: statusForSqlError(msg) });
  }
}
