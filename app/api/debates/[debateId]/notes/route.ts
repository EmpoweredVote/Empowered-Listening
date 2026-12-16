export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getPool } from '@/lib/db/pool';
import { verifyToken } from '@/lib/auth/jwks';
import { requireConnectedTier, mapTierError } from '@/lib/auth/connected';
import { requireChecklistAccess } from '@/lib/notes/checklist-access';

/**
 * NoteRow — shape returned by every notes API endpoint.
 * Also exported for use in the Zustand notesStore.
 */
export interface NoteRow {
  id: string;
  debate_id: string;
  content: string;
  debate_time_mmss: string | null;
  created_at: string;
  updated_at: string | null;
  is_edited: boolean;
  rebuttal_order: number | null;
  source_transcript_entry_id: string | null;
}

/** Extract and verify the bearer token; return the internal userId or null. */
async function getUserIdFromRequest(req: NextRequest): Promise<string | null> {
  const authHeader = req.headers.get('authorization');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!bearer) return null;
  try {
    const { userId } = await verifyToken(bearer);
    return userId;
  } catch {
    return null;
  }
}

/** Return the raw bearer string, or null if missing/malformed. */
function getBearerFromRequest(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
}

const NOTE_COLUMNS = `
  id,
  debate_id,
  content,
  debate_time_mmss,
  created_at,
  updated_at,
  is_edited,
  rebuttal_order,
  source_transcript_entry_id
`;

/**
 * The `debate_time_mmss` a new note is written with — `$4` from the client, or
 * the quoted transcript line's own time when the client did not send one.
 *
 * A note that quotes a transcript line used to be stored with no time at all:
 * `TranscriptSelectionPopup` sends `debateTimeMmss: null` alongside a real
 * `sourceTranscriptEntryId`, and the INSERT took the null verbatim. In the
 * exported PDF that note aligns to index -1, so it is parked in the
 * pre-transcript block with no `@ mm:ss` — away from the line it quotes, which
 * is the whole point of quoting it (issue #101).
 *
 * Derived here rather than in the popup for two reasons: it fixes every client
 * at once, including the ones that do not exist yet, and it cannot drift from
 * the entry the same statement writes into `source_transcript_entry_id`.
 *
 * `COALESCE` keeps a client-supplied time winning, so a free-typed note timed
 * against the running clock is untouched. The subselect is scoped to `$2` so a
 * note can never borrow a time from an entry on a different debate, and
 * `transcript_entries.debate_time_mmss` is `NOT NULL`, so a matched row always
 * has one.
 */
const QUOTED_NOTE_TIME = `
  COALESCE(
    $4::text,
    (SELECT te.debate_time_mmss
       FROM listening.transcript_entries te
      WHERE te.id = $5::uuid AND te.debate_id = $2::uuid)
  )
`;

/**
 * GET /api/debates/[debateId]/notes
 *
 * Returns the authenticated user's notes for the debate, ordered by
 * created_at ASC.  Never returns another user's notes.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;
  const userId = await getUserIdFromRequest(req);
  if (!userId) {
    return NextResponse.json({ error: 'Missing token' }, { status: 401 });
  }

  const pool = getPool();

  // Confirm debate exists
  const debateCheck = await pool.query(
    `SELECT 1 FROM listening.debates WHERE id = $1`,
    [debateId],
  );
  if (debateCheck.rows.length === 0) {
    return NextResponse.json({ error: 'Debate not found' }, { status: 404 });
  }

  const result = await pool.query<NoteRow>(
    `SELECT ${NOTE_COLUMNS}
     FROM listening.notes
     WHERE debate_id = $1 AND user_id = $2
     ORDER BY created_at ASC`,
    [debateId, userId],
  );

  const res = NextResponse.json({ notes: result.rows });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

const postBodySchema = z.object({
  content: z.string().trim().min(1).max(2000),
  debateTimeMmss: z.string().regex(/^\d{1,3}:\d{2}$/).nullable(),
  sourceTranscriptEntryId: z.string().uuid().nullable().optional(),
  addToRebuttal: z.boolean().optional(),
});

/**
 * POST /api/debates/[debateId]/notes
 *
 * Creates a new note for the authenticated Connected/Empowered user.
 * Inform-tier accounts receive 403 — unless the note goes straight into the
 * rebuttal checklist and they hold a debater seat in this debate (#154).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;
  const bearer = getBearerFromRequest(req);
  if (!bearer) {
    return NextResponse.json({ error: 'Missing token' }, { status: 401 });
  }

  let userId: string;
  try {
    ({ userId } = await verifyToken(bearer));
  } catch {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
  }

  const rawBody = await req.json().catch(() => null);
  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }

  const { content, debateTimeMmss, sourceTranscriptEntryId, addToRebuttal } = parsed.data;

  const pool = getPool();

  // Tier check — Inform accounts cannot create notes. A note created straight
  // into the rebuttal checklist is the exception for a seated debater (#154):
  // the checklist follows the seat, not the tier.
  try {
    if (addToRebuttal) {
      await requireChecklistAccess(pool, bearer, debateId, userId);
    } else {
      await requireConnectedTier(bearer);
    }
  } catch (err) {
    const { status, body } = mapTierError(err);
    return NextResponse.json(body, { status });
  }

  let result: { rows: NoteRow[] };

  if (addToRebuttal) {
    // Use a CTE to compute the next rebuttal_order atomically
    result = await pool.query<NoteRow>(
      `WITH next_order AS (
         SELECT COALESCE(MAX(rebuttal_order) + 1, 0) AS ord
         FROM listening.notes
         WHERE user_id = $1 AND debate_id = $2
       )
       INSERT INTO listening.notes
         (user_id, debate_id, content, debate_time_mmss, source_transcript_entry_id, rebuttal_order, created_at)
       VALUES ($1, $2, $3, ${QUOTED_NOTE_TIME}, $5, (SELECT ord FROM next_order), NOW())
       RETURNING ${NOTE_COLUMNS}`,
      [userId, debateId, content, debateTimeMmss ?? null, sourceTranscriptEntryId ?? null],
    );
  } else {
    result = await pool.query<NoteRow>(
      `INSERT INTO listening.notes
         (user_id, debate_id, content, debate_time_mmss, source_transcript_entry_id, created_at)
       VALUES ($1, $2, $3, ${QUOTED_NOTE_TIME}, $5, NOW())
       RETURNING ${NOTE_COLUMNS}`,
      [userId, debateId, content, debateTimeMmss ?? null, sourceTranscriptEntryId ?? null],
    );
  }

  return NextResponse.json({ note: result.rows[0] }, { status: 201 });
}
