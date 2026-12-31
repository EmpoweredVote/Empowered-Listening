export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { getPool } from '@/lib/db/pool';

/**
 * GET /api/debates/[debateId]/transcript
 *
 * Anonymous-accessible transcript snapshot endpoint.
 * No auth required — transcript is a public civic record.
 *
 * Query parameters:
 *   before  (optional ISO timestamp): cursor — returns entries with spoken_at < before
 *   limit   (optional integer, max 200): omit it and the whole debate comes back
 *
 * 🔴 No limit means NO `LIMIT` CLAUSE, and that is the fix for #236, not an
 * oversight. This route defaulted to fifty rows ascending and nothing in the
 * app ever sent `before`, so `TranscriptPanel` showed the oldest fifty rows of
 * a debate and then a hole: the sitting of 2026-12-29 produced 189. Raising the
 * default would have moved the cliff eleven rows, since `MAX_LIMIT` is 200 and
 * a full Lincoln-Douglas sitting already makes 189.
 *
 * An uncapped query is correct here for three reasons, and a reader who finds
 * one is owed them:
 *
 *   1. it is filtered by `debate_id`, so it is bounded by the format — 1920
 *      speaking seconds plus banked and bonus time, a few hundred rows;
 *   2. the two sibling readers of this table have always done exactly this —
 *      `app/api/moderator/debates/[debateId]/transcript/route.ts` and the PDF
 *      export in `app/api/debates/[debateId]/notes/export/route.ts` both select
 *      from `listening.transcript_entries` with no `LIMIT` at all;
 *   3. it is not an aggregate, which is what the shared instance's Disk IO
 *      budget actually cares about (ev-cto decision 0038).
 *
 * ⚠ An unusable `limit` (`0`, negative, or not a number) falls back to the whole
 * debate rather than to one row. The old `parseInt(...) || DEFAULT_LIMIT` put
 * all three on 50, so nothing depends on the previous answer.
 *
 * The debate existence gate uses the service-role pool (bypasses RLS), so we
 * guard explicitly in the WHERE clause (same pattern as observer-snapshot).
 */

export interface TranscriptEntryRow {
  id: string;
  speaker_id: string;
  spoken_at: string;        // ISO timestamp string
  /**
   * When the utterance stopped, or null when it was not measured (#217, #223).
   *
   * Null for every row written before 2026-12-29 and for any row Deepgram gave
   * no usable word offsets for, so a reader degrades rather than assuming one.
   */
  ended_at: string | null;
  debate_time_mmss: string;
  text: string;
  confidence_score: number | null;
}

const MAX_LIMIT = 200;

/**
 * The caller's `limit`, or null for "every row of this debate".
 *
 * Null covers absent, unparseable and below one alike: none of them names a
 * number of rows the caller could have meant, and the whole debate is the
 * honest answer to all three.
 */
function parseLimit(raw: string | null): number | null {
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return Math.min(MAX_LIMIT, parsed);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;
  const pool = getPool();

  // Parse query params
  const url = req.nextUrl;
  const beforeParam = url.searchParams.get('before') ?? null;
  const limit = parseLimit(url.searchParams.get('limit'));

  // Gate: verify debate exists (any status — transcript is a public record regardless of status)
  const debateCheck = await pool.query(
    `SELECT id FROM listening.debates WHERE id = $1`,
    [debateId],
  );

  if (debateCheck.rows.length === 0) {
    return NextResponse.json({ error: 'Debate not found' }, { status: 404 });
  }

  // Fetch transcript entries with optional cursor and optional cap. The LIMIT
  // clause and its parameter appear together or not at all — a sentinel row
  // count would be a number the caller never asked for.
  const result = await pool.query<TranscriptEntryRow>(
    `SELECT
       te.id,
       te.speaker_id,
       te.spoken_at,
       te.ended_at,
       te.debate_time_mmss,
       te.text,
       te.confidence_score
     FROM listening.transcript_entries te
     WHERE te.debate_id = $1
       AND ($2::timestamptz IS NULL OR te.spoken_at < $2)
     ORDER BY te.spoken_at ASC${limit === null ? '' : '\n     LIMIT $3'}`,
    limit === null ? [debateId, beforeParam] : [debateId, beforeParam, limit],
  );

  const res = NextResponse.json({ entries: result.rows });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
