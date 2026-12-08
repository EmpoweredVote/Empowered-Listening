import { ModeratorFrame } from '@/components/moderator/ModeratorFrame';
import { MODERATOR_ROUTES } from '@/lib/moderator/types';
import { LobbyClient } from './LobbyClient';

/**
 * A debate's lobby, for the moderator who created it.
 *
 * Renders no debate data server-side, on purpose: the speaker links carry seat
 * ids, which claim seats, so they come from the owner-only share-links route
 * with the bearer token (see share/page history and CLAUDE.md).
 */
export default async function LobbyPage({ params }: { params: Promise<{ debateId: string }> }) {
  const { debateId } = await params;
  return (
    <ModeratorFrame routes={MODERATOR_ROUTES}>
      <LobbyClient debateId={debateId} />
    </ModeratorFrame>
  );
}
