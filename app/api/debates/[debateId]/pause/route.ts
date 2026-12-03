import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyToken } from '@/lib/auth/jwks';
import { getPool } from '@/lib/db/pool';
import { pauseSegment, resumeSegment } from '@/lib/debate/transitions';
import { applyPauseMicPermissions } from '@/lib/debate/mic-control';
import { scheduleSegmentExpiry, cancelSegmentExpiry } from '@/lib/debate/expiry-registry';
import { notifyDebateChanged } from '@/lib/debate/notify';

// Required: reaches pg and, through the mic calls, LiveKit.
export const runtime = 'nodejs';

/**
 * No segment id in the body: a debate has one running or paused segment, and
 * the server finds it rather than trusting a caller to name one.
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

  // 🔴 Moderator-only, and the gate is `listening.pause_segment` /
  // `resume_segment`: this pool bypasses RLS. Nothing here decides who may.
  const wanted = action === 'pause' ? 'active' : 'paused';
  const { rows } = await getPool().query<{ id: string }>(
    `SELECT id FROM listening.debate_segments WHERE debate_id = $1 AND status = $2`,
    [debateId, wanted],
  );
  if (rows.length === 0) {
    return NextResponse.json(
      { error: action === 'pause' ? 'No segment is running' : 'No segment is paused' },
      { status: 409 },
    );
  }
  const segmentId = rows[0].id;
  const moderatorUserId = callerUserId;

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
