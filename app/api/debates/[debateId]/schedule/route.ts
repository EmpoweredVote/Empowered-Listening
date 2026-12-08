import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireModeratorFromRequest, ModeratorGateError } from '@/lib/auth/require-moderator';
import { getPool } from '@/lib/db/pool';
import { scheduledStartSchema } from '@/lib/moderator/schedule';

// Required: pg's native bindings do not exist on the edge runtime.
export const runtime = 'nodejs';

const bodySchema = z.object({ scheduledStart: scheduledStartSchema });

/**
 * PATCH /api/debates/[debateId]/schedule — move a debate that has not started
 * to a new time.
 *
 * It is the same debate afterwards: the same id, the same seats, so every
 * speaker link already sent keeps working. Only `scheduled_start` changes.
 *
 * 🔴 Both gates are in the SQL, because the service-role pool bypasses RLS:
 * `created_by` makes it the owner's alone (like share-links), and
 * `status = 'scheduled'` means a debate that has gone live, finished or been
 * cancelled cannot be moved. The status test is in the UPDATE's own WHERE, not
 * a read beforehand, so a Start that lands at the same moment cannot slip
 * between the check and the write (CLAUDE.md: a path that touches
 * `listening.debates` guards in the WHERE clause).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ debateId: string }> }) {
  const { debateId } = await params;

  let userId: string;
  try {
    userId = await requireModeratorFromRequest(req);
  } catch (err) {
    if (err instanceof ModeratorGateError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('[debates/schedule] token verification failed:', err);
    return NextResponse.json({ error: 'Auth failed' }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Invalid input' },
      { status: 400 },
    );
  }

  const { rows } = await getPool().query<{ scheduled_start: Date }>(
    `UPDATE listening.debates
        SET scheduled_start = $3
      WHERE id = $1 AND created_by = $2 AND status = 'scheduled'
      RETURNING scheduled_start`,
    [debateId, userId, parsed.data.scheduledStart],
  );

  if (rows.length === 0) {
    // One answer for "not yours", "no such debate" and "already started":
    // never confirm to a non-owner that a debate exists.
    return NextResponse.json({ error: 'This debate can no longer be rescheduled.' }, { status: 409 });
  }

  return NextResponse.json({ scheduledStart: new Date(rows[0].scheduled_start).toISOString() });
}
