import 'server-only';
import { randomUUID } from 'node:crypto';
import { getPool } from '@/lib/db/pool';
import { LD_SEGMENTS, type BetweenSegments } from '@/lib/debate/segments';

export interface CreateDebateInput {
  topic: string;
  moderatorUserId: string;
  moderatorDisplayName: string;
  affirmativeName: string;
  negativeName: string;
  scheduledStart?: Date;
  /** Omitted: the column's default ('prep') applies. */
  betweenSegments?: BetweenSegments;
  /**
   * The side the creator will also speak for, if they are debating as well as
   * chairing. Omitted for an ordinary three-person debate.
   *
   * 🔴 A single value, not a set, and that is the whole guard against one
   * person taking both sides — the input's shape refuses it, so there is no
   * check here to drift out of step with one somewhere else.
   */
  moderatorSide?: 'affirmative' | 'negative';
}


export interface CreateDebateResult {
  debateId: string;
  roomName: string;
  affirmativeSpeakerId: string;
  negativeSpeakerId: string;
  moderatorSpeakerId: string;
  /**
   * The debating seat the creator also holds, or null for an ordinary chair.
   *
   * 🔴 This, and not `moderatorSpeakerId`, is the seat a chair who debates
   * opens the debate on: they hold two identities and can occupy only one, and
   * `lib/transcription/worker.ts` attributes every transcript row by the
   * publishing identity. Join on the moderator identity and their own
   * constructive is attributed to the chair; the egress composite follows the
   * same identity, so the video would disagree with the transcript in the same
   * direction. The rail follows the account's seats, not the joined one — see
   * `components/debate/DebateRoom.tsx`.
   */
  moderatorSpeakingSeatId: string | null;
}


export async function createDebate(input: CreateDebateInput): Promise<CreateDebateResult> {
  const debateId = randomUUID();
  const roomName = `ld-${debateId}`;
  const start = input.scheduledStart ?? new Date();

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // The column is only named when the caller chose a value, so an omitted
    // setting takes the column's default rather than one restated here.
    const gap = input.betweenSegments !== undefined;
    await client.query(
      `INSERT INTO listening.debates
         (id, title, topic, format, pillar, scheduled_start, status, livekit_room_name, created_by${gap ? ', between_segments' : ''})
       VALUES ($1, $2, $3, 'lincoln_douglas', 'connect', $4, 'scheduled', $5, $6${gap ? ', $7' : ''})`,
      [debateId, input.topic, input.topic, start, roomName, input.moderatorUserId, ...(gap ? [input.betweenSegments] : [])],
    );

    const affId = randomUUID();
    const negId = randomUUID();
    const modId = randomUUID();

    // 🔴 Three rows whatever happens, and the creator's id may land on two of
    // them. The seats are not interchangeable and must never be merged: the
    // speaking seat is what the schedule, the transcript, the pools and the
    // banking invariant point at, while the moderator seat is what ownership
    // and the rail's authority point at. They answer different questions about
    // the same person, which is why a chair who debates still gets both.
    //
    // The side they take carries THEIR display name, not one typed into the
    // form: they are the speaker, and that is the name the audience sees on
    // the tile and against every line of their transcript.
    const chairDebates = input.moderatorSide !== undefined;
    const affUserId = input.moderatorSide === 'affirmative' ? input.moderatorUserId : null;
    const negUserId = input.moderatorSide === 'negative' ? input.moderatorUserId : null;
    const affName = input.moderatorSide === 'affirmative' ? input.moderatorDisplayName : input.affirmativeName;
    const negName = input.moderatorSide === 'negative' ? input.moderatorDisplayName : input.negativeName;

    await client.query(
      `INSERT INTO listening.debate_speakers (id, debate_id, user_id, role, display_name, livekit_identity)
       VALUES
         ($1,  $2, $3,  'affirmative', $4,  $5),
         ($6,  $2, $7,  'negative',    $8,  $9),
         ($10, $2, $11, 'moderator',   $12, $13)`,
      [
        affId, debateId, affUserId, affName, `${debateId}:aff:${affId}`,
        negId,           negUserId, negName, `${debateId}:neg:${negId}`,
        modId,           input.moderatorUserId, input.moderatorDisplayName, `${debateId}:mod:${modId}`,
      ],
    );


    for (const seg of LD_SEGMENTS) {
      const speakerId =
        seg.activeSpeakerRole === 'affirmative' ? affId
        : seg.activeSpeakerRole === 'negative' ? negId
        : null;

      await client.query(
        `INSERT INTO listening.debate_segments
           (debate_id, segment_type, speaker_id, sequence_order, allocated_seconds, status)
         VALUES ($1, $2, $3, $4, $5, 'upcoming')`,
        [debateId, seg.segmentType, speakerId, seg.sequenceOrder, seg.allocatedSeconds],
      );
    }

    await client.query('COMMIT');
    return {
      debateId,
      roomName,
      affirmativeSpeakerId: affId,
      negativeSpeakerId: negId,
      moderatorSpeakerId: modId,
      moderatorSpeakingSeatId: chairDebates ? (input.moderatorSide === 'affirmative' ? affId : negId) : null,
    };

  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
