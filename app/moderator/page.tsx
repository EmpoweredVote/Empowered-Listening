import { ModeratorFrame } from '@/components/moderator/ModeratorFrame';
import { MODERATOR_ROUTES } from '@/lib/moderator/types';
import { DashboardClient } from './DashboardClient';

/**
 * The moderator dashboard: create a debate, pick up where you left off, and
 * every debate this moderator created. `?scheduled=<id>` confirms one just made.
 */
export default async function ModeratorDashboardPage({ searchParams }: { searchParams: Promise<{ scheduled?: string }> }) {
  const { scheduled } = await searchParams;
  return (
    <ModeratorFrame routes={MODERATOR_ROUTES}>
      <DashboardClient justScheduledId={scheduled ?? null} />
    </ModeratorFrame>
  );
}
