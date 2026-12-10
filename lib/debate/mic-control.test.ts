import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const setMicPermission = vi.fn();

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query: (...a: unknown[]) => query(...a) }) }));
vi.mock('@/lib/livekit/room-service', () => ({
  setMicPermission: (...a: unknown[]) => setMicPermission(...a),
}));

import { applyPauseMicPermissions } from './mic-control';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEGMENT = '11111111-1111-4111-8111-111111111111';
const ROOM = 'room-1';

const AFF = { role: 'affirmative', livekit_identity: 'id-aff', user_id: 'u-aff' };
const NEG = { role: 'negative', livekit_identity: 'id-neg', user_id: 'u-neg' };
const UNCLAIMED_NEG = { ...NEG, user_id: null };
const MOD = { role: 'moderator', livekit_identity: 'id-mod', user_id: 'u-mod' };

function seed(segmentType: string, seats: unknown[]) {
  query.mockImplementation(async (sql: string) => {
    if (/FROM listening\.debate_segments/.test(sql)) return { rows: [{ segment_type: segmentType }] };
    if (/FROM listening\.debate_speakers/.test(sql)) return { rows: seats };
    if (/FROM listening\.debates/.test(sql)) return { rows: [{ livekit_room_name: ROOM }] };
    throw new Error('unexpected query: ' + sql);
  });
}

/** identity -> canPublish, from what was sent to LiveKit. */
function sent(): Record<string, boolean> {
  return Object.fromEntries(
    setMicPermission.mock.calls.map(([, identity, can]) => [identity as string, can as boolean]),
  );
}

beforeEach(() => {
  query.mockReset();
  setMicPermission.mockReset().mockResolvedValue(undefined);
});

describe('applyPauseMicPermissions', () => {
  /**
   * A cross-examination carries speaker_id NULL and both mics live. Revoking
   * only "the active speaker" would revoke nobody, or one side.
   */
  it('pause revokes both speakers during a cross-examination', async () => {
    seed('cross_examination_by_neg', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': false, 'id-neg': false });
  });

  it('pause revokes both speakers during a single-speaker segment too', async () => {
    seed('affirmative_constructive', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': false, 'id-neg': false });
  });

  /** Resume restores what the segment's own rule says, which for a CX is both. */
  it('resume restores both speakers during a cross-examination', async () => {
    seed('cross_examination_by_aff', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, false);
    expect(sent()).toEqual({ 'id-aff': true, 'id-neg': true });
  });

  it('resume restores only the speaker whose segment it is otherwise', async () => {
    seed('negative_rebuttal', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, false);
    expect(sent()).toEqual({ 'id-aff': false, 'id-neg': true });
  });

  /** They publish by design, and a pause is not silence: the one explaining can still be heard. */
  it('pause never touches the moderator, who publishes by design', async () => {
    seed('cross_examination_by_neg', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    await applyPauseMicPermissions(DEBATE, SEGMENT, false);
    expect(Object.keys(sent())).not.toContain('id-mod');
  });

  /** An unclaimed seat's identity is one LiveKit has never seen; failing on it once took down the whole start. */
  it('pause skips a seat nobody holds', async () => {
    seed('cross_examination_by_neg', [AFF, UNCLAIMED_NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': false });
  });

  it('a speaker who is not connected right now does not fail the pause', async () => {
    seed('cross_examination_by_neg', [AFF, NEG]);
    setMicPermission.mockImplementation(async (_room: string, identity: string) => {
      if (identity === 'id-neg') throw new Error('Not Found: participant does not exist');
    });
    await expect(applyPauseMicPermissions(DEBATE, SEGMENT, true)).resolves.toBeUndefined();
  });

  it('a real LiveKit failure still surfaces', async () => {
    seed('cross_examination_by_neg', [AFF, NEG]);
    setMicPermission.mockRejectedValue(new Error('unauthorized'));
    await expect(applyPauseMicPermissions(DEBATE, SEGMENT, true)).rejects.toThrow(/unauthorized/);
  });

  it('refuses a segment that is not in the debate', async () => {
    query.mockResolvedValue({ rows: [] });
    await expect(applyPauseMicPermissions(DEBATE, SEGMENT, true)).rejects.toThrow(/Segment not found/);
    expect(setMicPermission).not.toHaveBeenCalled();
  });
});

describe('applyPauseMicPermissions, and who is in the room', () => {
  /** The chair's id on the moderator seat AND on a debating one: two people. */
  const CHAIR_AFF = { role: 'affirmative', livekit_identity: 'id-aff', user_id: 'u-mod' };

  /**
   * 🔴 The failure this branch exists to prevent. With the chair's voice on a
   * debating seat, revoking both debaters silences the person who just pressed
   * Pause — and leaves them no way back to a microphone except Resume, which
   * undoes the thing they stopped the debate to do.
   */
  it('opens the floor when the chair also debates, so Pause cannot silence them', async () => {
    seed('affirmative_constructive', [CHAIR_AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': true, 'id-neg': true });
  });

  it('opens the floor during a cross-examination too', async () => {
    seed('cross_examination_by_neg', [CHAIR_AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': true, 'id-neg': true });
  });

  it('opens the floor whichever side the chair took', async () => {
    seed('affirmative_constructive', [AFF, { ...NEG, user_id: 'u-mod' }, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': true, 'id-neg': true });
  });

  /**
   * 🔴 The regression guard that matters most here. Every debate scheduled
   * before this feature existed has a chair who only chairs, and all of them
   * must pause exactly as they did: debaters muted, the one person who should
   * be explaining still audible. An earlier draft of the design opened the
   * floor unconditionally and would have changed all of them.
   */
  it('still mutes both debaters when the chair only chairs', async () => {
    seed('affirmative_constructive', [AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': false, 'id-neg': false });
  });

  /** An unclaimed seat is nobody's; the chair's own seat is still scheduled. */
  it('leaves an unclaimed opponent out of it', async () => {
    seed('affirmative_constructive', [CHAIR_AFF, UNCLAIMED_NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(sent()).toEqual({ 'id-aff': true });
  });

  /** The moderator seat is exempt from this function, held by a debater or not. */
  it('never targets the moderator seat', async () => {
    seed('affirmative_constructive', [CHAIR_AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, true);
    expect(Object.keys(sent())).not.toContain('id-mod');
  });

  /**
   * Resume hands the room back to the schedule in both shapes — it calls
   * `applySegmentMicPermissions` rather than copying it, so the chair's seat
   * is scheduled like any debater's the moment the clock runs again.
   */
  it('resume restores the segment’s own rule when the chair debates', async () => {
    seed('negative_constructive', [CHAIR_AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, false);
    expect(sent()).toEqual({ 'id-aff': false, 'id-neg': true });
  });

  it('resume leaves both live when a cross-examination is what was paused', async () => {
    seed('cross_examination_by_aff', [CHAIR_AFF, NEG, MOD]);
    await applyPauseMicPermissions(DEBATE, SEGMENT, false);
    expect(sent()).toEqual({ 'id-aff': true, 'id-neg': true });
  });
});
