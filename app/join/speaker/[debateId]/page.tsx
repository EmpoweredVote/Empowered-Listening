import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { DesktopGate } from '@/components/desktop-gate/DesktopGate';
import { isSeatOnDebate } from '@/lib/debate/joinable';
import { getPool } from '@/lib/db/pool';
import { SpeakerJoinClient } from './SpeakerJoinClient';

export default async function SpeakerJoinPage(props: {
  params: Promise<{ debateId: string }>;
  searchParams: Promise<{ s?: string }>;
}) {
  const { debateId } = await props.params;
  const { s: speakerId } = await props.searchParams;
  const h = await headers();
  const joinUrl = `https://listening.empowered.vote/join/speaker/${debateId}${speakerId ? `?s=${speakerId}` : ''}`;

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
  // 🔴 The seat is the only thing that says who the viewer is — see
  // `isSeatOnDebate`. A `?s=` naming no seat on this debate renders a room for
  // a seat nobody holds, which lets anyone hide the tile carrying their own
  // mic and camera.
  //
  // Only membership, deliberately: there is no `requireSeatRole` here as there
  // is on the moderator page. Affirmative and negative get the same surface
  // and the room reads the role off the seat, so this page cannot tell a
  // speaker who opened the other speaker's link from one who opened their own.
  if (!isSeatOnDebate(speakerId, rows)) notFound();

  const speakers = rows.map(r => ({
    id: r.id,
    role: r.role,
    displayName: r.display_name,
    livekitIdentity: r.livekit_identity,
  }));

  return (
    <SpeakerJoinClient
      debateId={debateId}
      speakerId={speakerId}
      speakers={speakers}
      topic={debateRows[0]?.topic ?? null}
    />
  );
}
