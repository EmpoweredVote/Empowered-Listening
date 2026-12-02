import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { DesktopGate } from '@/components/desktop-gate/DesktopGate';
import { isSeatOnDebate, requireSeatRole } from '@/lib/debate/joinable';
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
  // The seat is the only thing that says who the viewer is — see
  // `isSeatOnDebate`. A seat id from somewhere else renders a room for a seat
  // nobody holds.
  if (!isSeatOnDebate(speakerId, rows)) notFound();
  // 🔴 And it has to be *the moderator's* seat, which the line above does not
  // check: a speaker's seat is on this debate too. The share screen hands out
  // all three links side by side, so opening this page with a speaker's `?s=`
  // is the likeliest mix-up there is — and it costs the moderator every
  // control they have, silently, or claims that speaker's seat out from under
  // them if nobody has taken it yet.
  if (!requireSeatRole(speakerId, rows, 'moderator')) notFound();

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
