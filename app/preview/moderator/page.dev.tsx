// ⚠ LOCAL DEVELOPMENT ONLY (`.dev.tsx`: a page only under `next dev`).
// The moderator dashboard with sample data. Preview toggles at the bottom:
// a first-time moderator, and the dashboard without a live debate (so the
// next scheduled one, with its bounced invite, is featured).

import Link from 'next/link';
import { PreviewBar } from '@/components/preview/PreviewBar';
import { ModeratorFrame } from '@/components/moderator/ModeratorFrame';
import { PREVIEW_MODERATOR_ROUTES, type InviteState, type ModeratorDebateSummary } from '@/lib/moderator/types';
import { sampleModeratorDebates } from '@/mocks/moderator-debates';
import { DashboardPreview } from './DashboardPreview';

type Params = {
  empty?: string;
  nolive?: string;
  // Sent by the preview's setup form after "Schedule debate".
  scheduled?: string;
  topic?: string;
  aff?: string;
  neg?: string;
  affEmail?: string;
  negEmail?: string;
  start?: string;
};

const invite = (email: string): InviteState =>
  /fail|bounce/i.test(email)
    ? { kind: 'failed', email, reason: 'Their mail server says this address doesn’t exist.' }
    : { kind: 'sent', email };

export default async function DashboardPreviewPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  let { debates } = sampleModeratorDebates();
  if (p.nolive) debates = debates.filter((d) => d.status !== 'live');

  const justScheduled: ModeratorDebateSummary | null =
    p.scheduled && p.start
      ? {
          id: 'preview-just-scheduled',
          topic: p.topic || 'Untitled debate',
          status: 'scheduled',
          createdAt: p.start,
          scheduledStart: p.start,
          moderatorSeatId: null,
          affirmative: { name: p.aff || 'Affirmative speaker', joined: false },
          negative: { name: p.neg || 'Negative speaker', joined: false },
          invites: {
            affirmative: invite(p.affEmail || 'affirmative@example.com'),
            negative: invite(p.negEmail || 'negative@example.com'),
          },
        }
      : null;
  if (justScheduled) debates = [justScheduled, ...debates.filter((d) => d.status !== 'live')];

  const toggle = (label: string, href: string) => (
    <Link href={href} className="font-semibold underline">
      {label}
    </Link>
  );

  return (
    <ModeratorFrame routes={PREVIEW_MODERATOR_ROUTES} banner={<PreviewBar current="moderator" />}>
      <DashboardPreview initial={p.empty ? [] : debates} justScheduledId={justScheduled?.id ?? null} />
      <p className="mt-10 flex flex-wrap gap-x-4 text-xs text-gray-500 dark:text-gray-400">
        <span>Preview only:</span>
        {toggle('with a live debate', '?')}
        {toggle('no live debate (shows a bounced invite)', '?nolive=1')}
        {toggle('first-time moderator', '?empty=1')}
      </p>
    </ModeratorFrame>
  );
}
