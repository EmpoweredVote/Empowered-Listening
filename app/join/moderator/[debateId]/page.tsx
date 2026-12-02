import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { DesktopGate } from '@/components/desktop-gate/DesktopGate';
import { getPool } from '@/lib/db/pool';
import { ModeratorJoinClient } from './ModeratorJoinClient';

export default async function ModeratorJoinPage(props: {
  params: Promise<{ debateId: string }>;
  searchParams: Promise<{ s?: string }>;
}) {
  const { debateId } = await props.params;
  const { s: speakerId } = await props.searchParams;
  const h = await headers();
  const joinUrl = `https://listening.empowered.vote/join/moderator/${debateId}${speakerId ? `?s=${speakerId}` : ''}`;

  if (h.get('x-mobile-gate') === '1') {
    return <DesktopGate joinUrl={joinUrl} />;
  }
  if (!speakerId) notFound();

  const pool = getPool();
  // Both are primary-key lookups and neither depends on the other, so they go
  // in parallel rather than adding a round trip to the join path. The cockpit
  // header shows the topic, and the realtime snapshot does not carry it.
  const [{ rows }, { rows: debateRows }] = await Promise.all([
    pool.query<{
      id: string;
      role: 'affirmative' | 'negative' | 'moderator';
      display_name: string;
      livekit_identity: string;
    }>(
      `SELECT id, role, display_name, livekit_identity
       FROM listening.debate_speakers
       WHERE debate_id = $1
       ORDER BY role`,
      [debateId],
    ),
    pool.query<{ topic: string | null }>(`SELECT topic FROM listening.debates WHERE id = $1`, [
      debateId,
    ]),
  ]);
  if (rows.length !== 3) notFound();

  const speakers = rows.map(r => ({
    id: r.id,
    role: r.role,
    displayName: r.display_name,
    livekitIdentity: r.livekit_identity,
  }));

  return (
    <ModeratorJoinClient
      debateId={debateId}
      speakerId={speakerId}
      speakers={speakers}
      topic={debateRows[0]?.topic ?? null}
    />
  );
}
