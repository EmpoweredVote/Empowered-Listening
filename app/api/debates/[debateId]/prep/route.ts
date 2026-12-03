import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyToken } from '@/lib/auth/jwks';
import { getPool } from '@/lib/db/pool';
import { startPrep, endPrep } from '@/lib/debate/transitions';
import { schedulePrepForceEnd, cancelPrepForceEnd } from '@/lib/debate/expiry-registry';
import { prepWindow } from '@/lib/debate/prep-window';
import { notifyDebateChanged } from '@/lib/debate/notify';
import type { BetweenSegments } from '@/lib/debate/segments';
import type { DebateSegmentRow, DebateSpeakerRow } from '@/store/debateStore';

export const runtime = 'nodejs';

/**
 * Prep is the gap before a debater's own turn, so the route names no seat and
 * no duration: the window decides whose prep it is (`prepWindow`), and the
 * pools decide how long it can last.
 */
const bodySchema = z.object({ action: z.enum(['start', 'end']) });

/** The SQL's refusals, as the status a client should act on. */
function statusForSqlError(message: string): number {
  if (/not authorized/i.test(message)) return 403;
  if (/cannot take prep|already running|no prep is running|not found/i.test(message)) return 409;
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

  const pool = getPool();
  const [debate, segs, spkrs] = await Promise.all([
    pool.query<{ between_segments: BetweenSegments }>(
      `SELECT between_segments FROM listening.debates WHERE id = $1`, [debateId]),
    pool.query<DebateSegmentRow>(
      `SELECT id, segment_type, sequence_order, status, prep_started_at
         FROM listening.debate_segments WHERE debate_id = $1`, [debateId]),
    pool.query<DebateSpeakerRow>(
      `SELECT id, user_id, role FROM listening.debate_speakers WHERE debate_id = $1`, [debateId]),
  ]);
  if (debate.rows.length === 0) return NextResponse.json({ error: 'Debate not found' }, { status: 404 });
  const segments = segs.rows;
  const speakers = spkrs.rows;

  try {
    if (action === 'start') {
      // The route refuses early for a better error; the RPC is the gate.
      const window = prepWindow({ betweenSegments: debate.rows[0].between_segments, segments, speakers });
      if (!window) {
        return NextResponse.json({ error: 'There is no prep window open' }, { status: 409 });
      }
      const isModerator = speakers.some(s => s.role === 'moderator' && s.user_id === callerUserId);
      if (!isModerator && window.ownerUserId !== callerUserId) {
        return NextResponse.json({ error: 'Not authorized to take this prep' }, { status: 403 });
      }

      const segment = await startPrep({
        debateId, segmentId: window.segmentId, speakerId: window.ownerSpeakerId, callerUserId,
      });
      // Armed only after the RPC has written prep_time_end_time. A failure here
      // must not fail a request whose prep is already running: the timer only
      // makes the stop timely, the charge is the SQL's, and a 500 here would
      // leave a clock draining behind a UI that was never told.
      try {
        await schedulePrepForceEnd(debateId, window.segmentId);
      } catch (err) {
        console.error('[prep] could not arm the force-end for segment %s:', window.segmentId, err);
      }
      await notifyDebateChanged(debateId, 'prep-start');
      return NextResponse.json({ segment });
    }

    // Ending finds the running prep by the reader rule rather than through
    // `prepWindow`: a prep must be stoppable even if the debate's setting was
    // changed while it ran. `end_prep` authorises the caller from the segment.
    const running = segments.find(s => s.status === 'upcoming' && s.prep_started_at);
    if (!running) return NextResponse.json({ error: 'No prep is running' }, { status: 409 });

    const segment = await endPrep({ debateId, segmentId: running.id, callerUserId });
    cancelPrepForceEnd(running.id);
    await notifyDebateChanged(debateId, 'prep-end');
    return NextResponse.json({ segment });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    return NextResponse.json({ error: msg }, { status: statusForSqlError(msg) });
  }
}
