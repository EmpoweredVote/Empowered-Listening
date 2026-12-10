// Shapes shared by the moderator API routes, their pages and the local previews.

export type DebateStatus = 'scheduled' | 'live' | 'completed' | 'cancelled';

/** Where one speaker's emailed invitation stands. */
export type InviteState =
  /** Email sending is not configured; the moderator sends the link themselves. */
  | { kind: 'not-set-up' }
  | { kind: 'sending'; email: string }
  | { kind: 'sent'; email: string }
  | { kind: 'failed'; email: string; reason: string };

/** One speaker as a moderator's list sees them: no seat id, no account id. */
export interface SpeakerSummary {
  name: string;
  /** True once someone has opened the seat's link and claimed it. */
  joined: boolean;
}

/** One row of GET /api/moderator/debates. */
export interface ModeratorDebateSummary {
  id: string;
  topic: string;
  status: DebateStatus;
  createdAt: string;
  /** When it is due to start. An instant debate's is the moment it was created. */
  scheduledStart: string;
  /** The moderator's own seat, for "Return to debate". */
  moderatorSeatId: string | null;
  /**
   * The debating seat the moderator ALSO holds — a two-person debate — or
   * null, which is the ordinary case.
   *
   * 🔴 When it is set, this and not `moderatorSeatId` is the seat they open
   * the debate on. They hold two identities and can occupy only one, and
   * `lib/transcription/worker.ts` attributes every transcript row by the
   * publishing identity: join on the moderator identity and their own
   * constructive is filed under the chair, with the egress composite
   * following the same identity. The rail comes from the account's seats, not
   * the joined one, so nothing is lost by joining as a speaker.
   */
  moderatorSpeakingSeatId?: string | null;


  affirmative: SpeakerSummary | null;
  negative: SpeakerSummary | null;
  /** Each speaker's invitation. Absent until email invites exist (docs/moderator-email-invites.md). */
  invites?: Partial<Record<'affirmative' | 'negative', InviteState>>;
}

/** Where each moderator screen lives: the real app, or the local preview. */
export interface ModeratorRoutes {
  /** The moderator dashboard: create, pick up where you left off, My debates. */
  dashboard: string;
  /** The setup form, opened on scheduling or on an instant debate. */
  create: (when: 'scheduled' | 'instant') => string;
  lobby: (debateId: string) => string;
}

export const MODERATOR_ROUTES: ModeratorRoutes = {
  dashboard: '/moderator',
  create: (when) => `/moderator/new?when=${when}`,
  lobby: (id) => `/moderator/${id}`,
};

export const PREVIEW_MODERATOR_ROUTES: ModeratorRoutes = {
  dashboard: '/preview/moderator',
  create: (when) => `/preview/moderator/new?when=${when}`,
  lobby: () => '/preview/moderator/lobby',
};
