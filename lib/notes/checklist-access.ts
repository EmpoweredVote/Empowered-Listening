import { getAccountMe } from '@/lib/auth/account';
import { requireConnectedTier, TierError } from '@/lib/auth/connected';

/** The slice of a `pg` pool this needs, so tests can stand one in. */
interface Queryable {
  query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
}

/**
 * The gate on a write to the rebuttal checklist — issue #154.
 *
 * The checklist is a speaker's equipment, not an audience convenience: a
 * seated debater is already a participant, so it follows the seat rather than
 * the account tier. Ordinary note-taking stays Connected-and-up, exactly as
 * `requireConnectedTier` enforces it; this only widens the checklist writes
 * (add from the transcript, reorder, promote/demote) to an `inform`-tier
 * account that holds an affirmative or negative seat in *this* debate.
 *
 * Account standing is still enforced for everyone: only the INFORM_TIER
 * refusal is waived, and only for a seat. Anything else is re-thrown for the
 * caller's `mapTierError`.
 *
 * The seat is checked in SQL against `listening.debate_speakers` because the
 * client's own view of its role is a rendering decision, never a gate.
 */
export async function requireChecklistAccess(
  pool: Queryable,
  accessToken: string,
  debateId: string,
  userId: string,
): Promise<void> {
  try {
    await requireConnectedTier(accessToken);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== 'INFORM_TIER') throw err;
    if (!(await holdsDebaterSeat(pool, debateId, userId))) throw err;
    // `requireConnectedTier` refuses on tier before it looks at standing, so
    // a seated inform account has not had its standing checked yet.
    const account = await getAccountMe(accessToken);
    if (account.account_standing !== 'active') {
      throw new TierError('Account standing prevents this action', 'STANDING');
    }
  }
}

async function holdsDebaterSeat(pool: Queryable, debateId: string, userId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM listening.debate_speakers
      WHERE debate_id = $1 AND user_id = $2 AND role IN ('affirmative', 'negative')
      LIMIT 1`,
    [debateId, userId],
  );
  return rows.length > 0;
}
