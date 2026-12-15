import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

/**
 * The egress bootstrap's rollback path — issue #99.
 *
 * Starting a segment creates a Mux live stream and then asks LiveKit to
 * composite the room into it. When LiveKit's transcode allowance for the month
 * is spent that second call fails, and the rollback has to put the unused Mux
 * stream back. On the Build tier that is 60 minutes per calendar month, no
 * roll-over, a hard refusal rather than an overage charge — so it is a
 * recurring state, not a date that passes. It happened for real on 2026-12-10
 * and this rollback released the stream correctly.
 *
 * It called `complete()`, which ends a live *session* and leaves the stream
 * object in place as `idle`. A stream that never received a frame has no
 * session to end, so nothing was released — and because the same rollback
 * clears `mux_stream_id`, nothing in the app could find those streams again.
 * A single debate on 2026-11-18 left two behind; they had to be deleted by
 * hand, and every segment start would have left another, because the
 * bootstrap re-runs for as long as `livekit_egress_id` is null.
 *
 * These tests pin the distinction that caused it: the rollback deletes, the
 * end-of-debate teardown completes, and neither runs when egress succeeds.
 */

const query = vi.fn();
const requireUserFromRequest = vi.fn();
const hasModeratorRole = vi.fn();
const startSegment = vi.fn();
const performSegmentEnd = vi.fn();
const cancelSegmentExpiry = vi.fn();
const scheduleSegmentExpiry = vi.fn();
const cancelPrepForceEnd = vi.fn();
const repeatSegment = vi.fn();
const applySegmentMicPermissions = vi.fn();
const notifyDebateChanged = vi.fn();
const sweepOrphanedEgress = vi.fn();

const createMuxLiveStream = vi.fn();
const completeMuxLiveStream = vi.fn();
const deleteMuxLiveStream = vi.fn();
const startDebateEgress = vi.fn();

class FakeModeratorGateError extends Error {
  constructor(public readonly status: 401 | 403, message: string) {
    super(message);
  }
}

vi.mock('@/lib/db/pool', () => ({ getPool: () => ({ query }) }));
vi.mock('@/lib/auth/require-moderator', () => ({
  requireUserFromRequest: (req: unknown) => requireUserFromRequest(req),
  hasModeratorRole: (id: unknown) => hasModeratorRole(id),
  ModeratorGateError: FakeModeratorGateError,
}));
vi.mock('@/lib/debate/transitions', () => ({
  startSegment: (a: unknown) => startSegment(a),
  endSegment: vi.fn(),
  repeatSegment: (a: unknown) => repeatSegment(a),
}));
vi.mock('@/lib/debate/end-segment-flow', () => ({
  performSegmentEnd: (a: unknown) => performSegmentEnd(a),
  revokeSpeakerMics: vi.fn(),
}));
vi.mock('@/lib/debate/expiry-registry', () => ({
  cancelSegmentExpiry: (a: unknown) => cancelSegmentExpiry(a),
  scheduleSegmentExpiry: (...a: unknown[]) => scheduleSegmentExpiry(...a),
  cancelPrepForceEnd: (a: unknown) => cancelPrepForceEnd(a),
}));
vi.mock('@/lib/debate/mic-control', () => ({
  applySegmentMicPermissions: (...a: unknown[]) => applySegmentMicPermissions(...a),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (...a: unknown[]) => notifyDebateChanged(...a),
}));
vi.mock('@/lib/debate/teardown', () => ({
  teardownDebateMedia: vi.fn(),
  sweepOrphanedEgress: () => sweepOrphanedEgress(),
}));
// The worker holds LiveKit's native bindings. Registered as a live Map so the
// route's `activeWorkers.has(...)` guard behaves, and cleared between tests.
const activeWorkers = new Map<string, unknown>();
vi.mock('@/lib/transcription/registry', () => ({ activeWorkers }));
vi.mock('@/lib/transcription/worker', () => ({
  TranscriptionWorker: class {
    async start() {}
    async stop() {}
  },
}));
vi.mock('@/lib/mux/client', () => ({
  createMuxLiveStream: () => createMuxLiveStream(),
  completeMuxLiveStream: (id: string) => completeMuxLiveStream(id),
  deleteMuxLiveStream: (id: string) => deleteMuxLiveStream(id),
}));
vi.mock('@/lib/livekit/egress-service', () => ({
  startDebateEgress: (...a: unknown[]) => startDebateEgress(...a),
}));

const { POST } = await import('./route');

const DEBATE_ID = '80110ad3-e2c5-46f5-aff9-fea260109c86';
const SEGMENT_ID = '1e259fe0-5f74-4f57-bf5e-db10083b27df';
const USER_ID = '4e6dde8f-2bd0-4054-824f-4164744165ea';
const ROOM = `ld-${DEBATE_ID}`;
const MUX_STREAM_ID = 'mux-stream-created-by-bootstrap';

/** Next 16 hands route handlers their params as a promise. */
function ctx() {
  return { params: Promise.resolve({ debateId: DEBATE_ID, segmentId: SEGMENT_ID }) };
}

function request(action: 'start' | 'end' | 'repeat' = 'start') {
  return new Request(
    `https://example.test/api/debates/${DEBATE_ID}/segments/${SEGMENT_ID}`,
    {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    },
  ) as unknown as Parameters<typeof POST>[0];
}

/**
 * Statements are matched on what they touch rather than on call order, so a
 * query added elsewhere in the route does not shift fixtures onto the wrong
 * one. `egressId` decides whether the bootstrap is reached at all.
 */
function poolResponds({ egressId = null as string | null } = {}) {
  query.mockImplementation(async (sql: string) => {
    if (/FROM\s+listening\.debate_segments\b/i.test(sql)) {
      return { rows: [{ allocated_seconds: 360, debate_status: debateStatus }], rowCount: 1 };
    }
    if (/SELECT\s+livekit_room_name,\s*livekit_egress_id/i.test(sql)) {
      return { rows: [{ livekit_room_name: ROOM, livekit_egress_id: egressId }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

/** Every UPDATE the route ran, as raw SQL. */
function statements(): string[] {
  return query.mock.calls.map(c => String(c[0]));
}

/** The status the segment select reports for the debate; reset to live per test. */
let debateStatus = 'live';

const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(() => {
  vi.clearAllMocks();
  debateStatus = 'live';
  activeWorkers.clear();
  requireUserFromRequest.mockResolvedValue(USER_ID);
  hasModeratorRole.mockResolvedValue(true);
  startSegment.mockResolvedValue({ id: SEGMENT_ID, sequence_order: 1 });
  repeatSegment.mockResolvedValue({ id: SEGMENT_ID, sequence_order: 1 });
  performSegmentEnd.mockResolvedValue({ id: SEGMENT_ID, sequence_order: 1 });
  scheduleSegmentExpiry.mockResolvedValue(undefined);
  applySegmentMicPermissions.mockResolvedValue(undefined);
  notifyDebateChanged.mockResolvedValue(undefined);
  sweepOrphanedEgress.mockResolvedValue(undefined);
  createMuxLiveStream.mockResolvedValue({
    muxStreamId: MUX_STREAM_ID,
    muxStreamKey: 'stream-key',
    muxPlaybackId: 'playback-id',
  });
  poolResponds();
});

afterAll(() => {
  errorSpy.mockRestore();
});

describe('POST segments — egress bootstrap rollback (#99)', () => {
  it('deletes the Mux stream when egress fails, rather than completing it', async () => {
    startDebateEgress.mockRejectedValue(new Error('429 resource_exhausted'));

    const res = await POST(request(), ctx());

    expect(res.status).toBe(200);
    expect(deleteMuxLiveStream).toHaveBeenCalledWith(MUX_STREAM_ID);
    // The bug: `complete()` ends a session this stream never had, and leaves
    // the object behind as `idle`.
    expect(completeMuxLiveStream).not.toHaveBeenCalled();
  });

  it('clears the dead playback id so observers get the placeholder, not a frozen player', async () => {
    startDebateEgress.mockRejectedValue(new Error('429 resource_exhausted'));

    await POST(request(), ctx());

    const cleared = statements().find(s => /mux_playback_id\s*=\s*NULL/i.test(s));
    expect(cleared).toBeDefined();
    // Guarded, so a rollback racing a successful bootstrap cannot wipe a live one.
    expect(cleared).toMatch(/livekit_egress_id\s+IS\s+NULL/i);
  });

  it('starts the segment anyway — a debate without video is still a debate', async () => {
    startDebateEgress.mockRejectedValue(new Error('429 resource_exhausted'));

    const res = await POST(request(), ctx());

    expect(res.status).toBe(200);
    expect(startSegment).toHaveBeenCalled();
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE_ID, 'segment-start');
  });

  it('survives a delete that itself fails, and still clears the playback id', async () => {
    startDebateEgress.mockRejectedValue(new Error('429 resource_exhausted'));
    deleteMuxLiveStream.mockRejectedValue(new Error('Mux unreachable'));

    const res = await POST(request(), ctx());

    expect(res.status).toBe(200);
    expect(statements().some(s => /mux_playback_id\s*=\s*NULL/i.test(s))).toBe(true);
  });

  it('releases nothing when egress starts cleanly', async () => {
    startDebateEgress.mockResolvedValue('egress-123');

    const res = await POST(request(), ctx());

    expect(res.status).toBe(200);
    expect(deleteMuxLiveStream).not.toHaveBeenCalled();
    expect(completeMuxLiveStream).not.toHaveBeenCalled();
    expect(statements().some(s => /livekit_egress_id\s*=\s*\$1/i.test(s))).toBe(true);
  });

  it('does not create a second Mux stream once egress is running', async () => {
    poolResponds({ egressId: 'egress-already-running' });

    const res = await POST(request(), ctx());

    expect(res.status).toBe(200);
    expect(createMuxLiveStream).not.toHaveBeenCalled();
    expect(deleteMuxLiveStream).not.toHaveBeenCalled();
  });
});

/**
 * Who the route lets end a segment — issue #136.
 *
 * The gate that binds is `listening.end_segment`; this is the early refusal in
 * front of it, so a speaker gets a 403 rather than a RAISE EXCEPTION surfaced
 * as a 500. What these pin is the *widening*: `end` now admits the segment's
 * own speaker, while `start` and `repeat` stay the moderator's alone.
 */
const SEAT_AFF = 'b0e4a3c2-0000-4000-8000-0000000000a1';
const SEAT_NEG = 'b0e4a3c2-0000-4000-8000-0000000000e2';
const MOD_USER = '9d2b1f44-0000-4000-8000-0000000000d3';

/** The two reads `mayEndSegment` makes, plus the route's own segment lookup. */
function poolRespondsForEnd({
  speakerId = SEAT_AFF as string | null,
  status = 'active',
  // 🔴 Read by the cross-examination rule: a CX has no `speaker_id`, and the
  // type is what says which side is asking the questions and may end it.
  segmentType = 'affirmative_constructive',
} = {}) {
  query.mockImplementation(async (sql: string) => {
    if (/FROM\s+listening\.debate_speakers\b/i.test(sql)) {
      return {
        rows: [
          { id: SEAT_AFF, user_id: USER_ID, role: 'affirmative' },
          { id: SEAT_NEG, user_id: 'someone-else', role: 'negative' },
          { id: 'seat-mod', user_id: MOD_USER, role: 'moderator' },
        ],
        rowCount: 3,
      };
    }
    if (/SELECT\s+speaker_id,\s*status/i.test(sql)) {
      return { rows: [{ speaker_id: speakerId, status, segment_type: segmentType }], rowCount: 1 };
    }
    if (/FROM\s+listening\.debate_segments\b/i.test(sql)) {
      return { rows: [{ allocated_seconds: 360, debate_status: debateStatus }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

describe('POST segments — who may end one (#136)', () => {
  beforeEach(() => {
    poolRespondsForEnd();
  });

  it('lets the speaker whose segment it is end it, with no moderator role', async () => {
    hasModeratorRole.mockResolvedValue(false);

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(200);
    // The caller's own id reaches the RPC — not a moderator's borrowed one.
    expect(performSegmentEnd).toHaveBeenCalledWith({
      debateId: DEBATE_ID,
      segmentId: SEGMENT_ID,
      callerUserId: USER_ID,
    });
  });

  it('refuses the other speaker with 403, not 500', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForEnd({ speakerId: SEAT_NEG });

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: 'Not authorized to end this segment' });
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  /**
   * 🔴 This caller holds the **affirmative** seat, so the second CX is theirs
   * to end and the first is not. Until 2026-12-14 a CX's null `speaker_id`
   * authorised both debaters here, which let the witness cut their own
   * cross-examination short (*Chris*).
   */
  it('lets the questioner end a cross-examination, which has no speaker', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForEnd({ speakerId: null, segmentType: 'cross_examination_by_aff' });

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(200);
    expect(performSegmentEnd).toHaveBeenCalled();
  });

  it('refuses the witness of a cross-examination with 403, not 500', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForEnd({ speakerId: null, segmentType: 'cross_examination_by_neg' });

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: 'Not authorized to end this segment' });
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('still lets the moderator end a cross-examination they are not questioning', async () => {
    hasModeratorRole.mockResolvedValue(true);
    poolRespondsForEnd({ speakerId: null, segmentType: 'cross_examination_by_neg' });

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(200);
    expect(performSegmentEnd).toHaveBeenCalled();
  });

  it('still lets the moderator end a segment that is not their own', async () => {
    hasModeratorRole.mockResolvedValue(true);
    // Not their seat, and paused rather than active — the seat rule refuses
    // both, and the role is what carries the moderator through.
    poolRespondsForEnd({ speakerId: SEAT_NEG, status: 'paused' });

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(200);
    expect(performSegmentEnd).toHaveBeenCalled();
  });

  it('keeps start as the moderator\'s alone', async () => {
    hasModeratorRole.mockResolvedValue(false);

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(403);
    // 🔴 Not "Missing listening_moderator role". Since `I'm ready`, the loser
    // of this race is as often a debater as a stranger — the prep ended a beat
    // before they pressed — and this message renders in a red alert on their
    // rail, telling them something false about their own account. The `end`
    // branch three lines above already says the true thing.
    await expect(res.json()).resolves.toEqual({ error: 'Not authorized to start this segment' });
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('keeps repeat as the moderator\'s alone', async () => {
    hasModeratorRole.mockResolvedValue(false);

    const res = await POST(request('repeat'), ctx());

    expect(res.status).toBe(403);
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('answers 401 for a bad token without reaching the seat rule', async () => {
    requireUserFromRequest.mockRejectedValue(new FakeModeratorGateError(401, 'Missing Authorization header'));

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(401);
    expect(hasModeratorRole).not.toHaveBeenCalled();
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });
});

/**
 * Who the route lets *start* a segment, now that `I'm ready` exists.
 *
 * 🔴 `listening.start_segment` was widened to authorise **the owner of a prep
 * currently running for that segment**, and it charges that prep itself —
 * which is why `I'm ready` is one call and not an `end_prep` followed by a
 * start. The early refusal in front of it has to admit the same caller, or
 * the one button that ends a debater's own prep answers 403 to the only
 * person entitled to press it, and the SQL's widening is unreachable.
 *
 * The moderator clause is unchanged and is still tried first.
 */
function poolRespondsForStart({
  prepSpeakerId = SEAT_AFF as string | null,
  prepOwnerUserId = USER_ID as string | null,
} = {}) {
  query.mockImplementation(async (sql: string, params?: unknown[]) => {
    // The prep check: scoped to this one segment, and matched on the seat the
    // prep belongs to rather than on any seat the caller happens to hold.
    // Matched on `prep_speaker_id`, which is this query's alone — the
    // allocated_seconds read now names `prep_started_at` too, to collect the
    // force-end timers the coming RPC will strand.
    if (/prep_speaker_id/i.test(sql)) {
      const asked = params?.[2] ?? null;
      const ok = prepSpeakerId !== null && prepOwnerUserId !== null && asked === prepOwnerUserId;
      return { rows: [{ ok }], rowCount: 1 };
    }
    if (/FROM\s+listening\.debate_segments\b/i.test(sql)) {
      return { rows: [{ allocated_seconds: 360, debate_status: debateStatus }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

describe('POST segments — who may start one', () => {
  it('lets the owner of a running prep start that segment, with no moderator role', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForStart();

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(200);
    // One call, and it is the start. Ending the prep first would clear
    // `prep_speaker_id` and the start would then refuse the same caller.
    expect(startSegment).toHaveBeenCalledWith({
      debateId: DEBATE_ID,
      segmentId: SEGMENT_ID,
      moderatorUserId: USER_ID,
      durationSeconds: 360,
    });
  });

  it('refuses a debater with no prep running on that segment', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForStart({ prepSpeakerId: null });

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(403);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('refuses a debater whose prep belongs to the other seat', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForStart({ prepSpeakerId: SEAT_NEG, prepOwnerUserId: 'someone-else' });

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(403);
    expect(startSegment).not.toHaveBeenCalled();
  });

  /** The moderator clause first, so widening cannot cost a query in the ordinary case. */
  it('asks nothing about prep when the caller holds the moderator role', async () => {
    hasModeratorRole.mockResolvedValue(true);
    poolRespondsForStart({ prepSpeakerId: null });

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(200);
    expect(query.mock.calls.some(c => /prep_speaker_id/i.test(String(c[0])))).toBe(false);
  });

  /** Repeat is untouched: it is the moderator's, and a running prep buys nothing. */
  it('keeps repeat the moderator\'s alone even for the owner of a running prep', async () => {
    hasModeratorRole.mockResolvedValue(false);
    poolRespondsForStart();

    const res = await POST(request('repeat'), ctx());

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: 'Missing listening_moderator role' });
  });
});

/**
 * The prep force-end timer, and where it is released.
 *
 * `schedulePrepForceEnd` arms one `setTimeout` per running prep, and the prep
 * route cancels it when the moderator ends that prep. Three other things end a
 * prep — `start_segment` charges the prep on the segment it starts, and
 * `repeat_segment` charges every prep in the debate — and neither released the
 * timer. Nothing goes wrong today, because `forceEndPrep` re-reads and returns
 * on a non-`upcoming` status; the timer is still held past the thing it was
 * watching, and it is released where its siblings are.
 */
const PREP_A = '0a8b6ec6-7a37-4c2f-95ab-2f8c31e2d001';
const PREP_B = '0a8b6ec6-7a37-4c2f-95ab-2f8c31e2d002';

function poolRespondsWithPrep(prepping: string[] | null) {
  query.mockImplementation(async (sql: string) => {
    if (/array_agg/i.test(sql)) {
      return { rows: [{ allocated_seconds: 360, prepping, debate_status: debateStatus }], rowCount: 1 };
    }
    if (/SELECT\s+livekit_room_name,\s*livekit_egress_id/i.test(sql)) {
      // Already running, so the egress bootstrap is not reached.
      return { rows: [{ livekit_room_name: ROOM, livekit_egress_id: 'eg-1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

describe('POST segments — releasing the prep force-end timer', () => {
  it('cancels the timer for the prep a start just charged', async () => {
    poolRespondsWithPrep([SEGMENT_ID]);

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(200);
    expect(cancelPrepForceEnd).toHaveBeenCalledWith(SEGMENT_ID);
  });

  it('leaves the timer armed when the start itself fails', async () => {
    // The prep is still running, so the thing that force-ends it must be too.
    poolRespondsWithPrep([SEGMENT_ID]);
    startSegment.mockRejectedValue(new Error('Not authorized'));

    const res = await POST(request('start'), ctx());

    // 403, not 500: an authorisation refusal is the server working. What this
    // test is about is the timer below, which must survive either.
    expect(res.status).toBe(403);
    expect(cancelPrepForceEnd).not.toHaveBeenCalled();
  });

  it('refuses a segment that is not upcoming as a conflict, not a fault', async () => {
    // listening.start_segment's own guard, which exists because the completion
    // loop would otherwise bank the row it is about to restart. A press landing
    // a beat after the row moved is ordinary, and must not tell the moderator
    // the server broke.
    poolRespondsWithPrep([]);
    startSegment.mockRejectedValue(new Error('Cannot start that segment: it is active'));

    const res = await POST(request('start'), ctx());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Cannot start that segment: it is active' });
  });

  it('refuses ending a segment that has not started as a conflict', async () => {
    poolRespondsWithPrep([]);
    performSegmentEnd.mockRejectedValue(new Error('Cannot end that segment: it has not started'));

    const res = await POST(request('end'), ctx());

    expect(res.status).toBe(409);
  });

  it('cancels every timer a repeat stops, on whatever segment it was armed', async () => {
    // The ordinary case: a retake of N-1 while the live prep belongs to N.
    poolRespondsWithPrep([PREP_A, PREP_B]);

    const res = await POST(request('repeat'), ctx());

    expect(res.status).toBe(200);
    expect(cancelPrepForceEnd).toHaveBeenCalledWith(PREP_A);
    expect(cancelPrepForceEnd).toHaveBeenCalledWith(PREP_B);
  });

  it('leaves the timers armed when the repeat itself fails', async () => {
    poolRespondsWithPrep([PREP_A]);
    repeatSegment.mockRejectedValue(new Error('Not authorized'));

    const res = await POST(request('repeat'), ctx());

    expect(res.status).toBe(403);
    expect(cancelPrepForceEnd).not.toHaveBeenCalled();
  });

  it('asks for nothing to cancel when no prep is running', async () => {
    poolRespondsWithPrep(null);

    const res = await POST(request('repeat'), ctx());

    expect(res.status).toBe(200);
    expect(cancelPrepForceEnd).not.toHaveBeenCalled();
  });
});

describe('POST segments — a debate that ended stays ended', () => {
  // 🔴 start_segment ends with an unconditional UPDATE ... SET status = 'live',
  // so a Start in flight when the idle watcher cancels would resurrect a debate
  // whose egress, stream and transcription were just released. The refusal
  // lives in the route, before the action switch.
  for (const status of ['cancelled', 'completed']) {
    it(`refuses to start a segment on a ${status} debate`, async () => {
      debateStatus = status;

      const res = await POST(request('start'), ctx());

      expect(res.status).toBe(409);
      expect(startSegment).not.toHaveBeenCalled();
      // The pre-transition would flip a scheduled row; it must not even run.
      expect(statements().some(s => /UPDATE\s+listening\.debates/i.test(s))).toBe(false);
    });
  }

  for (const status of ['scheduled', 'live']) {
    it(`still starts one on a ${status} debate`, async () => {
      debateStatus = status;

      const res = await POST(request('start'), ctx());

      expect(res.status).toBe(200);
      expect(startSegment).toHaveBeenCalledTimes(1);
    });
  }
});
