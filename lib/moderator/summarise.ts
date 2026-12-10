import type { DebateStatus, ModeratorDebateSummary } from './types';

/** One row per seat, as GET /api/moderator/debates selects them. */
export interface DebateSeatRow {
  id: string;
  topic: string;
  status: DebateStatus;
  created_at: Date | string;
  scheduled_start: Date | string;
  speaker_id: string;
  role: 'affirmative' | 'negative' | 'moderator';
  display_name: string;
  claimed: boolean;
  /**
   * Whether the asking moderator holds this seat. A derived boolean, never an
   * account id — the same rule the share-links route keeps, for the same
   * reason: a seat id is the capability to claim that seat.
   */
  mine?: boolean;
}


/** Folds one row per seat into one entry per debate, keeping the query's order. */
export function summariseDebates(rows: DebateSeatRow[]): ModeratorDebateSummary[] {
  const byId = new Map<string, ModeratorDebateSummary>();
  for (const r of rows) {
    let d = byId.get(r.id);
    if (!d) {
      d = {
        id: r.id,
        topic: r.topic,
        status: r.status,
        createdAt: new Date(r.created_at).toISOString(),
        scheduledStart: new Date(r.scheduled_start).toISOString(),
        moderatorSeatId: null,
        moderatorSpeakingSeatId: null,
        affirmative: null,
        negative: null,
      };
      byId.set(r.id, d);
    }
    if (r.role === 'moderator') d.moderatorSeatId = r.speaker_id;
    else {
      d[r.role] = { name: r.display_name, joined: r.claimed };
      // A debating seat the asking moderator holds themselves: they are
      // chairing AND speaking, and this is the seat they join on.
      if (r.mine) d.moderatorSpeakingSeatId = r.speaker_id;
    }

  }
  return [...byId.values()];
}
