// Stands in for: GET /api/moderator/debates — served by the API, but reading it
// needs database access, which a local copy is kept away from. Used only by the
// local-only moderator preview (app/preview/moderator/page.dev.tsx).
//
// Speakers carry role labels, not names, so nothing here can be mistaken for
// a real debate. One entry per status, so every action can be seen.

import type { ModeratorDebateSummary } from '@/lib/moderator/types';

const DAY = 24 * 60 * 60 * 1000;

/** Dates count back from now, so "Created" always reads sensibly. */
export function sampleModeratorDebates(nowMs: number = Date.now()): { debates: ModeratorDebateSummary[] } {
  const at = (daysAgo: number) => new Date(nowMs - daysAgo * DAY).toISOString();
  const ahead = (hours: number) => new Date(nowMs + hours * 60 * 60 * 1000).toISOString();
  return {
    debates: [
      {
        id: 'sample-scheduled-soon',
        topic: 'The city should plant a tree on every residential street.',
        status: 'scheduled',
        createdAt: at(2),
        scheduledStart: ahead(26),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: false },
        negative: { name: 'Negative speaker', joined: false },
        // Email invites are not served yet: this shows the design for a bounced one.
        invites: {
          affirmative: { kind: 'sent', email: 'affirmative@example.com' },
          negative: { kind: 'failed', email: 'negative@exmaple.com', reason: 'Their mail server says this address doesn’t exist.' },
        },
      },
      {
        id: 'sample-scheduled-later',
        topic: 'Our county should hold an annual budget town hall.',
        status: 'scheduled',
        createdAt: at(1),
        scheduledStart: ahead(24 * 9),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: false },
        negative: { name: 'Negative speaker', joined: false },
      },
      {
        id: 'sample-waiting',
        topic: 'Our town should extend library opening hours.',
        status: 'scheduled',
        createdAt: at(0),
        scheduledStart: at(0),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: true },
        negative: { name: 'Negative speaker', joined: false },
      },
      {
        id: 'sample-live',
        topic: 'School days should start an hour later.',
        status: 'live',
        createdAt: at(1),
        scheduledStart: at(0),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: true },
        negative: { name: 'Negative speaker', joined: true },
      },
      {
        id: 'sample-finished',
        topic: 'Downtown parking should be free on weekends.',
        status: 'completed',
        createdAt: at(9),
        scheduledStart: at(8),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: true },
        negative: { name: 'Negative speaker', joined: true },
      },
      {
        id: 'sample-cancelled',
        topic: 'The county should build a second recycling centre.',
        status: 'cancelled',
        createdAt: at(15),
        scheduledStart: at(12),
        moderatorSeatId: 'sample-moderator-seat',
        affirmative: { name: 'Affirmative speaker', joined: true },
        negative: { name: 'Negative speaker', joined: false },
      },
    ],
  };
}
