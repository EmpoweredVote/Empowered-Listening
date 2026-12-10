'use client';

// ⚠ Used only by the local-only dashboard preview. Reschedule, cancel and
// retry change the sample list on this page and nothing else.

import { useState } from 'react';
import { DashboardView } from '@/components/moderator/DashboardView';
import { PREVIEW_MODERATOR_ROUTES, type ModeratorDebateSummary } from '@/lib/moderator/types';

export function DashboardPreview({
  initial,
  justScheduledId,
}: {
  initial: ModeratorDebateSummary[];
  justScheduledId: string | null;
}) {
  const [debates, setDebates] = useState(initial);
  const update = (id: string, patch: (d: ModeratorDebateSummary) => Partial<ModeratorDebateSummary>) =>
    setDebates((all) => all.map((d) => (d.id === id ? { ...d, ...patch(d) } : d)));
  const pause = () => new Promise((r) => setTimeout(r, 500));

  return (
    <DashboardView
      debates={debates}
      routes={PREVIEW_MODERATOR_ROUTES}
      roomHref={() => null}
      summaryHref={() => '/preview/viewer'}
      emailsSpeakers
      justScheduledId={justScheduledId}
      onReschedule={async (id, scheduledStart) => {
        await pause();
        update(id, () => ({ scheduledStart }));
        return null;
      }}
      onCancel={async (id) => {
        await pause();
        update(id, () => ({ status: 'cancelled' }));
        return null;
      }}
      onRetryInvite={(id, side, email) => {
        // An address containing "fail" bounces again, as in the lobby preview.
        update(id, (d) => ({
          invites: {
            ...d.invites,
            [side]: /fail|bounce/i.test(email)
              ? { kind: 'failed', email, reason: 'Their mail server says this address doesn’t exist.' }
              : { kind: 'sent', email },
          },
        }));
      }}
    />
  );
}
