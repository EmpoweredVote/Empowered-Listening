import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyToken } from '@/lib/auth/jwks';
import { getPool } from '@/lib/db/pool';
import { setMicPermission } from '@/lib/livekit/room-service';

// Required: reaches pg and LiveKit.
export const runtime = 'nodejs';

const bodySchema = z.object({
  /** The `debate_speakers.id` whose microphone this press is aimed at. */
  speakerId: z.string().uuid(),
  canPublish: z.boolean(),
});

/**
 * The one refusal this route gives, for every way of being refused.
 *
 * A moderator who holds no seat here, a seat id from somebody else's sitting
 * and a debate whose clock is still running are all answered identically and
 * on purpose: the schedule route already answers "not yours", "no such
 * debate" and "already started" with one message rather than confirming what
 * exists.
 */
const REFUSED = 'That microphone cannot be changed right now';

/**
 * PATCH /api/debates/[debateId]/mic — the moderator turns one debater's
 * microphone on or off **while a segment is paused**.
 *
 * This is the override on the pause defaults: a two-person debate opens the
 * floor and the chair can quiet their opponent again; a three-person debate
 * mutes the debaters and the chair can bring one back in. Both defaults are
 * `applyPauseMicPermissions`, which documents the branch.
 *
 * 🔴 **Scoped to a paused segment, deliberately.** Offered on a running clock
 * it would let a moderator break turn-taking silently, which is the one thing
 * the segment schedule exists to prevent — and in a two-person debate the
 * chair is also a debater, so it would be a privileged microphone for the
 * person the design just finished constraining. Widening it later is one
 * condition below and a line of copy, and should not be done without deciding
 * that question again.
 *
 * 🔴 **A grant does not survive the next transition.** Resume calls
 * `applySegmentMicPermissions`, which recomputes from the schedule and
 * overwrites whatever was set here. That is correct — the schedule is the
 * authority once the clock runs — but it is said on the control itself, or a
 * moderator turns someone on, resumes, and watches it undo itself with no
 * explanation.
 *
 * Nothing is written to the database: a LiveKit permission is the whole of
 * this state, and the next transition recomputes it from the schedule.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ debateId: string }> },
) {
  const { debateId } = await params;

  const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
  if (!bearer) return NextResponse.json({ error: 'Missing token' }, { status: 401 });
  let callerUserId: string;
  try {
    callerUserId = (await verifyToken(bearer)).userId;
  } catch {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  const { speakerId, canPublish } = parsed.data;

  // 🔴 Every condition is in this one statement, because `getPool()` connects
  // as `postgres` and bypasses RLS — a gate that lives in a policy is not a
  // gate here. Four of them, and the fourth is not in the design but is in
  // `mic-targets.ts`:
  //
  //   1. the target is a seat ON THIS DEBATE, so a moderator cannot aim this
  //      at a seat in somebody else's sitting;
  //   2. it is a DEBATING seat — the moderator seat's microphone is manual and
  //      off the schedule, and nothing here should reach it;
  //   3. the caller holds the MODERATOR SEAT on this debate. The seat test,
  //      not the `listening_moderator` role, which says only that they may
  //      moderate something;
  //   4. a segment of this debate is `paused`.
  //
  // Plus `user_id IS NOT NULL`: an unclaimed seat has a `livekit_identity`
  // from the moment the debate is created, but LiveKit has never seen it and
  // `updateParticipant` fails for an identity it does not know. There is no
  // microphone there to grant.
  const { rows } = await getPool().query<{ livekit_identity: string; livekit_room_name: string }>(
    `SELECT ds.livekit_identity, d.livekit_room_name
       FROM listening.debate_speakers ds
       JOIN listening.debates d ON d.id = ds.debate_id
      WHERE ds.id = $1
        AND ds.debate_id = $2
        AND ds.role IN ('affirmative', 'negative')
        AND ds.user_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM listening.debate_speakers m
           WHERE m.debate_id = ds.debate_id
             AND m.role = 'moderator'
             AND m.user_id = $3
        )
        AND EXISTS (
          SELECT 1 FROM listening.debate_segments s
           WHERE s.debate_id = ds.debate_id
             AND s.status = 'paused'
        )`,
    [speakerId, debateId, callerUserId],
  );

  if (rows.length === 0) return NextResponse.json({ error: REFUSED }, { status: 409 });

  try {
    await setMicPermission(rows[0].livekit_room_name, rows[0].livekit_identity, canPublish);
  } catch (err) {
    // Unlike a segment transition, nothing else depends on this call, so there
    // is nothing to protect by swallowing a failure — and a control that
    // silently does nothing is the failure this app has already shipped twice.
    console.error('[mic] the moderator could not change a microphone:', err);
    return NextResponse.json({ error: 'LiveKit would not change that microphone' }, { status: 502 });
  }

  return NextResponse.json({ speakerId, canPublish });
}
