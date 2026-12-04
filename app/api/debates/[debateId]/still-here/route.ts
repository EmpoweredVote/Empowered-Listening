import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db/pool';
import { verifyToken } from '@/lib/auth/jwks';
import { notifyDebateChanged } from '@/lib/debate/notify';

// Required: reaches pg directly.
export const runtime = 'nodejs';

/**
 * "We are still here" — the room's answer to the idle countdown.
 *
 * `lib/debate/abandon-watch.ts` writes `idle_warning_expires_at` when no clock
 * has run for a while, and cancels the debate once it passes. A room that is
 * mid-conversation, or paused for a fault, has no segment to start, so this is
 * how it says so. Any speaker or the moderator may.
 *
 * Clearing the column IS the whole answer. The watcher's cancel is guarded on
 * `idle_warning_expires_at IS NOT NULL AND <= NOW()`, so once this route has
 * nulled it that guard matches nothing. There is deliberately no call here to
 * reset the watcher's in-memory quiet clock: it lives in that module's closure
 * and this route cannot reach it.
 *
 * 🔴 **The watcher reads the press off the row, and it has to.** The quiet
 * clock does not restart by itself: it counts from the silence, not from the
 * warning, so a tick that found the column cleared and did nothing else would
 * re-warn immediately from the same `quietSince` and cancel the debate about
 * two and a half minutes after somebody said they were in the room — the press
 * buying 150 seconds instead of the window the design promises. So
 * `abandon-watch.ts` keeps a `warned` set, and a quiet tick that finds a
 * warning it wrote gone from the row treats that as this route's answer,
 * restarts the clock and remembers that this stretch has been answered: the
 * room is asked again only after `IDLE_GRACE_AFTER_ANSWER_MS` of *continuous*
 * quiet, fifteen minutes rather than ten. If this route ever stops being the
 * only thing that nulls a standing deadline on a still-quiet debate, that
 * inference stops holding.
 *
 * The participant check is in the SQL, not in a policy: the pool is the
 * service role and never consults RLS. `s.user_id = $2` cannot match a seat
 * whose user_id is NULL, which is correct, since an unclaimed seat is nobody.
 * The id is `verifyToken(...).userId`, never `sub` off the payload (two
 * issuers; CLAUDE.md).
 *
 *   204  cleared
 *   401  no or unverifiable token
 *   403  not a participant in this debate
 *   404  no such debate
 *   409  a participant, but nothing is warning (or the debate is not live)
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;

  const authHeader = req.headers.get('authorization');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!bearer) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let userId: string;
  try {
    ({ userId } = await verifyToken(bearer));
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const pool = getPool();

  const cleared = await pool.query(
    `UPDATE listening.debates d
        SET idle_warning_expires_at = NULL
      WHERE d.id = $1
        AND d.status = 'live'
        AND d.idle_warning_expires_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM listening.debate_speakers s
                     WHERE s.debate_id = d.id AND s.user_id = $2)
      RETURNING d.id`,
    [debateId, userId],
  );

  if ((cleared.rowCount ?? cleared.rows.length) > 0) {
    await notifyDebateChanged(debateId, 'idle-answered');
    return new NextResponse(null, { status: 204 });
  }

  // Nothing changed. One read tells a stranger from a participant with nothing to clear.
  const why = await pool.query(
    `SELECT d.status,
            EXISTS (SELECT 1 FROM listening.debate_speakers s
                     WHERE s.debate_id = d.id AND s.user_id = $2) AS is_participant
       FROM listening.debates d
      WHERE d.id = $1`,
    [debateId, userId],
  );
  const row = why.rows[0] as { status: string; is_participant: boolean } | undefined;
  if (!row) return NextResponse.json({ error: 'Debate not found' }, { status: 404 });
  if (!row.is_participant) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  return NextResponse.json({ error: 'No idle warning is standing' }, { status: 409 });
}
