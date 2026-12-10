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
        affirmative: null,
        negative: null,
      };
      byId.set(r.id, d);
    }
    if (r.role === 'moderator') d.moderatorSeatId = r.speaker_id;
    else d[r.role] = { name: r.display_name, joined: r.claimed };
  }
  return [...byId.values()];
}
