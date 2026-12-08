// ⚠ LOCAL DEVELOPMENT ONLY (`.dev.tsx`: a page only under `next dev`).
// The moderator lobby, fed what was typed on the preview's create form.

import { PreviewBar } from '@/components/preview/PreviewBar';
import { ModeratorFrame } from '@/components/moderator/ModeratorFrame';
import { PREVIEW_MODERATOR_ROUTES } from '@/lib/moderator/types';
import { LobbyPreview } from './LobbyPreview';

export default async function LobbyPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; aff?: string; neg?: string; affEmail?: string; negEmail?: string; start?: string }>;
}) {
  const p = await searchParams;
  return (
    <ModeratorFrame routes={PREVIEW_MODERATOR_ROUTES} banner={<PreviewBar current="moderator" />}>
      <LobbyPreview
        topic={p.topic || 'Our town should extend library opening hours.'}
        affName={p.aff || 'Affirmative speaker'}
        negName={p.neg || 'Negative speaker'}
        affEmail={p.affEmail || 'affirmative@example.com'}
        negEmail={p.negEmail || 'negative@example.com'}
        scheduledStart={p.start || '2020-01-01T00:00:00.000Z'}
      />
    </ModeratorFrame>
  );
}
