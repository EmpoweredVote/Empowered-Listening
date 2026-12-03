import 'server-only';
import { getPool } from '@/lib/db/pool';
import { setMicPermission } from '@/lib/livekit/room-service';
import { LD_SEGMENTS, type LDSegmentType } from '@/lib/debate/segments';
import { micPermissionTargets, isAbsentParticipantError, type MicTarget, type SeatRow } from '@/lib/debate/mic-targets';

/**
 * Reads the segment + all three speakers from the DB, then issues setMicPermission calls
 * so the LiveKit room reflects the segment's active-speaker rule:
 *
 *   affirmative_constructive / affirmative_rebuttal_1 / affirmative_rebuttal_2
 *     -> affirmative.canPublish = true, negative.canPublish = false
 *   negative_constructive / negative_rebuttal
 *     -> negative.canPublish = true, affirmative.canPublish = false
 *   cross_examination_by_neg / cross_examination_by_aff
 *     -> both speakers canPublish = true
 *
 * The moderator publishes by design (lib/livekit/tokens.ts grants canPublish to every
 * role but the transcription worker, because with it false they could not be heard in
 * their own room at all), and their mic is off the segment schedule.  We do not touch
 * moderator permissions.
 */
export async function applySegmentMicPermissions(debateId: string, segmentId: string): Promise<void> {
  const pool = getPool();
  const { rows: segRows } = await pool.query<{ segment_type: LDSegmentType }>(
    `SELECT segment_type FROM listening.debate_segments WHERE id = $1 AND debate_id = $2`,
    [segmentId, debateId],
  );
  if (segRows.length === 0) throw new Error('Segment not found');
  const segmentType = segRows[0].segment_type;

  const { rows: speakerRows } = await pool.query<{
    role: 'affirmative' | 'negative' | 'moderator';
    livekit_identity: string;
    user_id: string | null;
  }>(
    `SELECT role, livekit_identity, user_id FROM listening.debate_speakers WHERE debate_id = $1`,
    [debateId],
  );
  const { rows: debateRows } = await pool.query<{ livekit_room_name: string }>(
    `SELECT livekit_room_name FROM listening.debates WHERE id = $1`,
    [debateId],
  );
  if (debateRows.length === 0) throw new Error('Debate not found');
  const roomName = debateRows[0].livekit_room_name;

  const meta = LD_SEGMENTS.find(s => s.segmentType === segmentType);
  if (!meta) throw new Error(`Unknown segment_type: ${segmentType}`);

  // 🔴 Only the seats someone actually holds. See lib/debate/mic-targets.ts:
  // an unclaimed seat has an identity LiveKit has never seen, and failing on
  // it took down the egress, the transcription worker, the expiry timer and
  // the realtime notification, all of which run after this call.
  const targets = micPermissionTargets(speakerRows, meta.activeSpeakerRole);

  await applyTargets(roomName, targets);
}

/**
 * Pause stops the room; resume gives it back.
 *
 * Pause revokes **both** debaters whatever the segment is. A cross-examination
 * carries `speaker_id IS NULL` and both mics live, so "the active speaker" is
 * not a thing to revoke there, and for a single-speaker segment the other seat
 * is already silent — revoking both is the one rule that is right everywhere.
 * Resume restores what the segment's own rule says, which for a CX is both and
 * is exactly what `applySegmentMicPermissions` computes, so it is called rather
 * than copied.
 *
 * The moderator is not touched either way: a pause is not silence, and the one
 * person who should be explaining is the one who can still be heard.
 */
export async function applyPauseMicPermissions(
  debateId: string,
  segmentId: string,
  paused: boolean,
): Promise<void> {
  if (!paused) return applySegmentMicPermissions(debateId, segmentId);

  const pool = getPool();
  const { rows: segRows } = await pool.query(
    `SELECT 1 FROM listening.debate_segments WHERE id = $1 AND debate_id = $2`,
    [segmentId, debateId],
  );
  if (segRows.length === 0) throw new Error('Segment not found');

  const { rows: speakerRows } = await pool.query<SeatRow>(
    `SELECT role, livekit_identity, user_id FROM listening.debate_speakers WHERE debate_id = $1`,
    [debateId],
  );
  const { rows: debateRows } = await pool.query<{ livekit_room_name: string }>(
    `SELECT livekit_room_name FROM listening.debates WHERE id = $1`,
    [debateId],
  );
  if (debateRows.length === 0) throw new Error('Debate not found');

  // 'both' only chooses *who* is a target (claimed debating seats, never the
  // moderator); every one of them is then told to stop publishing.
  const targets = micPermissionTargets(speakerRows, 'both').map(t => ({ ...t, canPublish: false }));
  await applyTargets(debateRows[0].livekit_room_name, targets);
}

async function applyTargets(roomName: string, targets: MicTarget[]): Promise<void> {
  const results = await Promise.allSettled(
    targets.map(t => setMicPermission(roomName, t.identity, t.canPublish)),
  );

  // A speaker who has claimed their seat but is not connected right now —
  // reloading, reconnecting, stepped out — is not a reason to fail the
  // segment either. Their permissions are reapplied on the next transition
  // and by `participantPermissionsChanged` when they return.
  const failures = results
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .filter(r => !isAbsentParticipantError(r.reason));

  if (failures.length > 0) {
    const reasons = failures.map(r => String(r.reason)).join('; ');
    throw new Error(`LiveKit updateParticipant failed for ${failures.length} speaker(s): ${reasons}`);
  }
}

/**
 * Called when a speaker's allocated_seconds + bonus_seconds are fully consumed.
 * Forces canPublish=false on that speaker so their mic stops publishing.
 */
export async function handleBonusExhaustion(debateId: string, speakerId: string): Promise<void> {
  const pool = getPool();
  const { rows } = await pool.query<{ livekit_identity: string; livekit_room_name: string }>(
    `SELECT ds.livekit_identity, d.livekit_room_name
     FROM listening.debate_speakers ds
     JOIN listening.debates d ON d.id = ds.debate_id
     WHERE ds.id = $1 AND ds.debate_id = $2`,
    [speakerId, debateId],
  );
  if (rows.length === 0) return;
  await setMicPermission(rows[0].livekit_room_name, rows[0].livekit_identity, false);
}
