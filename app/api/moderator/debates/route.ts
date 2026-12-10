import { NextRequest, NextResponse } from 'next/server';
import { requireModeratorFromRequest, ModeratorGateError } from '@/lib/auth/require-moderator';
import { getPool } from '@/lib/db/pool';
import { summariseDebates, type DebateSeatRow } from '@/lib/moderator/summarise';

// Required: pg's native bindings do not exist on the edge runtime.
export const runtime = 'nodejs';

/** Enough for any one moderator's history; the list is newest first. */
const LIMIT = 100;

/**
 * GET /api/moderator/debates — the signed-in moderator's own debates, for
 * "My debates".
 *
 * Ownership is `debates.created_by`, the same test the share-links route uses.
 * The service-role pool bypasses RLS, so it has to be in the SQL.
 *
 * 🔴 Speaker seat ids are deliberately NOT returned. A seat id is the
 * capability to claim that seat (see share-links); this list only needs names
 * and whether each seat is taken. The lobby fetches the links separately.
 * The moderator's own seat id is returned, because "Return to debate" opens it.
 *
 * Filtered by creator and capped, so it never scans the shared instance's
 * tables unbounded (CLAUDE.md: no unfiltered aggregates in production).
 */
export async function GET(req: NextRequest) {
  let userId: string;
  try {
    userId = await requireModeratorFromRequest(req);
  } catch (err) {
    if (err instanceof ModeratorGateError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('[moderator/debates] token verification failed:', err);
    return NextResponse.json({ error: 'Auth failed' }, { status: 401 });
  }

  const { rows } = await getPool().query<DebateSeatRow>(
    `SELECT d.id, d.topic, d.status, d.created_at, d.scheduled_start,
            ds.id AS speaker_id, ds.role, ds.display_name,
            (ds.user_id IS NOT NULL) AS claimed,
            -- A derived boolean, never the account id. It is what tells a
            -- chair who is also debating which seat to open the debate on.
            (ds.user_id = $1) AS mine

       FROM (SELECT id, topic, status, created_at, scheduled_start
               FROM listening.debates
              WHERE created_by = $1
              ORDER BY created_at DESC
              LIMIT ${LIMIT}) d
       JOIN listening.debate_speakers ds ON ds.debate_id = d.id
      ORDER BY d.created_at DESC, d.id`,
    [userId],
  );

  return NextResponse.json({ debates: summariseDebates(rows) });
}
