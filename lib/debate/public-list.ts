import 'server-only';
import { getPool } from '@/lib/db/pool';

/**
 * The public list of debates, for the landing page.
 *
 * This replaces `mocks/debates.ts`, which stood in for a route that did not
 * exist: `app/api/debates` had POST only, so the homepage rendered six
 * invented debates — one of them labelled "Live" — with buttons that went
 * nowhere, on a service that deploys to the public site on every merge to
 * master.
 *
 * 🔴 Anonymous by design, so it returns nothing that is a capability.
 * `debate_speakers.id` is the right to claim that seat (see the share-links
 * route), and the observer page is anonymous, which makes a debate id public
 * already — so seat ids, `created_by` and `livekit_room_name` are all absent
 * from the SELECT rather than dropped afterwards. The id it does return is the
 * one `/debates/[debateId]` already serves to anybody.
 *
 * Filtered and capped, so it never scans unbounded on the shared instance
 * (CLAUDE.md: no unfiltered aggregates in production).
 */

export type PublicDebateStatus = 'scheduled' | 'live' | 'completed';

export interface PublicDebate {
  id: string;
  title: string;
  status: PublicDebateStatus;
  /** ISO 8601. The card formats it; the wire carries no Date. */
  scheduled_start: string;
  /**
   * What is coming up in a live debate. Not served yet: there is no agenda
   * column, and the LD schedule is the same seven segments for every debate,
   * so deriving one here would say nothing per debate. The card renders this
   * block only when the field is present.
   */
  agenda?: string[];
}

/** Enough to fill both sections generously; the page splits them. */
const LIMIT = 24;

interface Row {
  id: string;
  topic: string;
  status: PublicDebateStatus;
  scheduled_start: Date;
}

export async function listPublicDebates(): Promise<PublicDebate[]> {
  // 🔴 `cancelled` is excluded here rather than in the page. A cancelled
  // debate is one somebody decided should not happen, and the pool bypasses
  // RLS, so the condition has to be in the SQL (CLAUDE.md).
  const { rows } = await getPool().query<Row>(
    `SELECT id, topic, status, scheduled_start
       FROM listening.debates
      WHERE status IN ('scheduled', 'live', 'completed')
      ORDER BY scheduled_start DESC
      LIMIT ${LIMIT}`,
  );

  return rows.map((r) => ({
    id: r.id,
    title: r.topic,
    status: r.status,
    scheduled_start: new Date(r.scheduled_start).toISOString(),
  }));
}

/**
 * The two sections the landing page shows, from one list.
 *
 * Live first, then the soonest upcoming; replays newest first. Pure, so the
 * ordering is tested without a database.
 */
export function splitForLanding(debates: readonly PublicDebate[]): {
  current: PublicDebate[];
  recorded: PublicDebate[];
} {
  const current = debates
    .filter((d) => d.status === 'live' || d.status === 'scheduled')
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'live' ? -1 : 1;
      // Soonest first: what is about to happen matters more than what is far off.
      return a.scheduled_start.localeCompare(b.scheduled_start);
    });

  const recorded = debates
    .filter((d) => d.status === 'completed')
    .sort((a, b) => b.scheduled_start.localeCompare(a.scheduled_start));

  return { current, recorded };
}
