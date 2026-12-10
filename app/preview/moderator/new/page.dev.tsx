'use client';

// ⚠ LOCAL DEVELOPMENT ONLY (`.dev.tsx`: a page only under `next dev`).
// The setup form with nothing sent anywhere: the same form the real
// /moderator/new renders, with email invites switched on to show the design
// they will have once sending exists, and a stand-in submit.

import { useRouter, useSearchParams } from 'next/navigation';
import { PreviewBar } from '@/components/preview/PreviewBar';
import { CreateDebateScreen } from '@/components/moderator/CreateDebateScreen';
import { CreateDebateView, type CreateDebateValues } from '@/components/moderator/CreateDebateView';
import { PREVIEW_MODERATOR_ROUTES } from '@/lib/moderator/types';

export default function CreateDebatePreviewPage() {
  const router = useRouter();
  const when = useSearchParams().get('when') === 'instant' ? 'instant' : 'scheduled';

  async function fakeSubmit(values: CreateDebateValues): Promise<string | null> {
    await new Promise((r) => setTimeout(r, 600)); // let the button's busy state show, as it would for real
    // What was typed goes along in the address, so the next screen shows the same debate.
    const q = new URLSearchParams({
      topic: values.topic,
      aff: values.affirmativeName,
      neg: values.negativeName,
      affEmail: values.affirmativeEmail ?? '',
      negEmail: values.negativeEmail ?? '',
      start: values.scheduledStart ?? new Date().toISOString(),
    });
    // Scheduled: back to the dashboard, which confirms it. Instant: its lobby.
    router.push(values.when === 'scheduled' ? `/preview/moderator?scheduled=1&${q}` : `/preview/moderator/lobby?${q}`);
    return null;
  }

  return (
    <CreateDebateScreen routes={PREVIEW_MODERATOR_ROUTES} banner={<PreviewBar current="moderator" />}>
      {/* Keyed on the option, so following the other dashboard button resets the choice. */}
      <CreateDebateView key={when} invites initialWhen={when} onSubmit={fakeSubmit} />
    </CreateDebateScreen>
  );
}
