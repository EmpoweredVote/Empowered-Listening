import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const endSegment = vi.fn();
const teardownDebateMedia = vi.fn();
const notifyDebateChanged = vi.fn();
const setMicPermission = vi.fn();
const startSegment = vi.fn();
const applySegmentMicPermissions = vi.fn();
const scheduleSegmentExpiry = vi.fn();
const newWorker = vi.fn();
const workerStart = vi.fn();

// `vi.hoisted` because this one is read *inside* the mocked module's exports
// rather than from a call, so the arrow-wrapping the others use cannot defer
// it past the hoist.
const { activeWorkers } = vi.hoisted(() => ({ activeWorkers: new Map<string, unknown>() }));

// Wrapped in arrows, not passed by reference: a vi.mock factory is hoisted
// above these declarations, so anything it evaluates eagerly reads an
// uninitialised binding.
vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
  pool: { query: (...args: unknown[]) => query(...args) },
}));
vi.mock('@/lib/debate/transitions', () => ({
  endSegment: (args: unknown) => endSegment(args),
  startSegment: (args: unknown) => startSegment(args),
}));
vi.mock('@/lib/debate/mic-control', () => ({
  applySegmentMicPermissions: (d: string, s: string) => applySegmentMicPermissions(d, s),
}));
vi.mock('@/lib/debate/expiry-registry', () => ({
  scheduleSegmentExpiry: (d: string, s: string) => scheduleSegmentExpiry(d, s),
}));
vi.mock('@/lib/debate/teardown', () => ({
  teardownDebateMedia: (id: string) => teardownDebateMedia(id),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (id: string, reason: string) => notifyDebateChanged(id, reason),
}));
vi.mock('@/lib/livekit/room-service', () => ({
  setMicPermission: (room: string, identity: string, canPublish: boolean) =>
    setMicPermission(room, identity, canPublish),
}));
vi.mock('@/lib/transcription/registry', () => ({ activeWorkers }));
vi.mock('@/lib/transcription/worker', () => ({
  TranscriptionWorker: class {
    constructor(debateId: string, room: string) {
      newWorker(debateId, room);
    }
    start() {
      return workerStart();
    }
  },
}));

import { performSegmentEnd, revokeSpeakerMics } from './end-segment-flow';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEGMENT = '11111111-1111-4111-8111-111111111111';
const MODERATOR = '33333333-3333-4333-8333-333333333333';
const ROOM = `ld-${DEBATE}`;
const AFF = `${DEBATE}:aff:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const NEG = `${DEBATE}:neg:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
const NEXT = '22222222-2222-4222-8222-222222222222';
const SEGMENT_ROW = { id: SEGMENT, status: 'completed', sequence_order: 2 };

/**
 * The three queries performSegmentEnd issues, in order: the debate's status,
 * then the two speakers, then the room name.
 */
function answerQueries(debateStatus: string, opts: { room?: string | null } = {}) {
  const room = opts.room === undefined ? ROOM : opts.room;
  query
    .mockResolvedValueOnce({ rows: [{ status: debateStatus }] })
    .mockResolvedValueOnce({
      rows: [
        { role: 'affirmative', livekit_identity: AFF },
        { role: 'negative', livekit_identity: NEG },
      ],
    })
    .mockResolvedValueOnce({ rows: [{ livekit_room_name: room }] });
}

beforeEach(() => {
  query.mockReset();
  endSegment.mockReset().mockResolvedValue(SEGMENT_ROW);
  teardownDebateMedia.mockReset().mockResolvedValue({});
  notifyDebateChanged.mockReset().mockResolvedValue(undefined);
  setMicPermission.mockReset().mockResolvedValue(undefined);
  startSegment.mockReset().mockResolvedValue({ id: NEXT });
  applySegmentMicPermissions.mockReset().mockResolvedValue(undefined);
  scheduleSegmentExpiry.mockReset().mockResolvedValue(undefined);
  newWorker.mockReset();
  workerStart.mockReset().mockResolvedValue(undefined);
  activeWorkers.clear();
});

describe('performSegmentEnd', () => {
  it('releases the media once the last segment has completed the debate', async () => {
    // end_segment flips the debate to 'completed' when the segment it just
    // ended was the last one. That is the moment the egress, the Mux stream
    // and the transcription worker stop being needed.
    answerQueries('completed');

    const result = await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(result).toBe(SEGMENT_ROW);
    expect(teardownDebateMedia).toHaveBeenCalledWith(DEBATE);
  });

  it('leaves the media alone between segments', async () => {
    // A debate still reading 'live' has more segments to run. Tearing down
    // here would kill the egress and the transcription worker mid-debate.
    answerQueries('live');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(teardownDebateMedia).not.toHaveBeenCalled();
  });

  it('goes through teardownDebateMedia rather than releasing the three itself', async () => {
    // The rule this pins is CLAUDE.md's: teardownDebateMedia is the only
    // correct way to release egress, Mux and the worker, and the way that rule
    // gets broken is a second ending growing its own copy of the sequence.
    // This path grew one once, which is what the test exists to catch.
    answerQueries('completed');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    const sql = query.mock.calls.map(c => String(c[0])).join('\n');
    expect(sql).not.toMatch(/livekit_egress_id\s*=\s*NULL/i);
    expect(sql).not.toMatch(/mux_stream_id/i);
  });

  it('takes both speakers off the air', async () => {
    // No segment is active after an end, so neither speaker should hold a live
    // microphone while the moderator decides what happens next.
    answerQueries('live');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(setMicPermission).toHaveBeenCalledWith(ROOM, AFF, false);
    expect(setMicPermission).toHaveBeenCalledWith(ROOM, NEG, false);
  });

  it('tells every connected client the segment is over', async () => {
    // The whole point of server-side expiry: a segment that ends with no
    // moderator tab open must still reach the people watching it.
    answerQueries('live');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'segment-end');
  });

  it('notifies last, after the media is released and the mics are down', async () => {
    // Clients answer the notification by re-reading the snapshot. Sent first,
    // they would read a state that is still changing underneath them.
    answerQueries('completed');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(notifyDebateChanged.mock.invocationCallOrder[0]).toBeGreaterThan(
      teardownDebateMedia.mock.invocationCallOrder[0],
    );
    expect(notifyDebateChanged.mock.invocationCallOrder[0]).toBeGreaterThan(
      setMicPermission.mock.invocationCallOrder[0],
    );
  });

  it('ends the segment before anything else happens', async () => {
    answerQueries('completed');

    await performSegmentEnd({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });

    expect(endSegment).toHaveBeenCalledWith({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });
    expect(endSegment.mock.invocationCallOrder[0]).toBeLessThan(
      teardownDebateMedia.mock.invocationCallOrder[0],
    );
  });
});

/**
 * Answers by SQL text rather than by order, because the advance adds a query
 * whose position relative to the others is not what these tests are about.
 */
function answerAdvance(opts: {
  debateStatus?: string;
  betweenSegments: string | null;
  next?: Record<string, unknown> | null;
}) {
  const next = opts.next === undefined
    ? {
        id: NEXT,
        allocated_seconds: 240,
        prep_started_at: null,
        moderator_user_id: MODERATOR,
        livekit_room_name: ROOM,
      }
    : opts.next;
  query.mockImplementation(async (sql: string) => {
    if (/between_segments/.test(sql)) {
      return { rows: [{ status: opts.debateStatus ?? 'live', between_segments: opts.betweenSegments }] };
    }
    // Before the speakers check: the advance query reads the moderator from
    // debate_speakers in a subselect.
    if (/FROM listening\.debate_segments/.test(sql)) return { rows: next ? [next] : [] };
    if (/FROM listening\.debate_speakers/.test(sql)) return { rows: [] };
    if (/livekit_room_name/.test(sql)) return { rows: [{ livekit_room_name: ROOM }] };
    throw new Error(`unexpected query: ${sql}`);
  });
}

const run = () => performSegmentEnd({ debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR });

describe('performSegmentEnd under No downtime', () => {
  it('a debate set to none starts the next segment when one ends', async () => {
    answerAdvance({ betweenSegments: 'none' });

    await run();

    expect(startSegment).toHaveBeenCalledWith({
      debateId: DEBATE, segmentId: NEXT, moderatorUserId: MODERATOR, durationSeconds: 240,
    });
    expect(applySegmentMicPermissions).toHaveBeenCalledWith(DEBATE, NEXT);
    expect(scheduleSegmentExpiry).toHaveBeenCalledWith(DEBATE, NEXT);
    expect(notifyDebateChanged).toHaveBeenLastCalledWith(DEBATE, 'segment-start');
  });

  it('brings the transcription worker back with the segment', async () => {
    // The route's own `start` bootstraps a worker when the registry has none,
    // because the registry is module-scope memory that a deploy empties. Under
    // `none` nobody presses Start, so this path has to do it too — otherwise
    // the rest of the debate goes untranscribed with nothing in the log.
    answerAdvance({ betweenSegments: 'none' });

    await run();

    expect(newWorker).toHaveBeenCalledWith(DEBATE, ROOM);
    expect(workerStart).toHaveBeenCalled();
    expect(activeWorkers.get(DEBATE)).toBeDefined();
  });

  it('leaves a worker that is already running alone', async () => {
    answerAdvance({ betweenSegments: 'none' });
    activeWorkers.set(DEBATE, { already: true });

    await run();

    expect(newWorker).not.toHaveBeenCalled();
    expect(activeWorkers.get(DEBATE)).toEqual({ already: true });
  });

  it('starts the segment even when the worker cannot be built', async () => {
    // Transcription is not the debate. A worker that refuses to start must
    // cost the sitting a transcript, not the segment.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({
      betweenSegments: 'none',
      next: {
        id: NEXT, allocated_seconds: 240, prep_started_at: null,
        moderator_user_id: MODERATOR, livekit_room_name: null,
      },
    });

    await run();

    expect(startSegment).toHaveBeenCalledTimes(1);
    expect(newWorker).not.toHaveBeenCalled();
    expect(notifyDebateChanged).toHaveBeenLastCalledWith(DEBATE, 'segment-start');
    err.mockRestore();
  });

  it('does not bring a cancelled debate back to life', async () => {
    // The abandon watcher cancels a debate whose room emptied. `start_segment`
    // sets status = 'live' unconditionally, so an end arriving afterwards —
    // the expiry timer, or a tab that was still open — would resurrect it with
    // no egress, no worker and nobody in the room. `listening.start_prep`
    // already refuses on exactly this reasoning.
    answerAdvance({ debateStatus: 'cancelled', betweenSegments: 'none' });

    await run();

    expect(startSegment).not.toHaveBeenCalled();
  });

  it('never auto-starts segment 1 — a debate is only ever begun by a person', async () => {
    // The property, not the implementation: this path is reachable only from a
    // segment that has ended, and it looks strictly *past* that segment. The
    // lowest sequence_order an end can carry is 1, so nothing here can select
    // segment 1 — which is what stops the server beginning a debate nobody
    // started.
    const TABLE = [
      { id: 'seg-1', sequence_order: 1, allocated_seconds: 360, prep_started_at: null, moderator_user_id: MODERATOR, livekit_room_name: ROOM },
      { id: NEXT, sequence_order: 3, allocated_seconds: 240, prep_started_at: null, moderator_user_id: MODERATOR, livekit_room_name: ROOM },
    ];
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (/between_segments/.test(sql)) {
        return { rows: [{ status: 'live', between_segments: 'none' }] };
      }
      if (/FROM listening\.debate_segments/.test(sql)) {
        const after = params[1] as number;
        return { rows: TABLE.filter(s => s.sequence_order > after) };
      }
      if (/FROM listening\.debate_speakers/.test(sql)) return { rows: [] };
      if (/livekit_room_name/.test(sql)) return { rows: [{ livekit_room_name: ROOM }] };
      throw new Error(`unexpected query: ${sql}`);
    });

    await run();

    const advance = query.mock.calls.find(
      c => /FROM listening\.debate_segments/.test(String(c[0])) && /prep_started_at/.test(String(c[0])),
    )!;
    expect(String(advance[0])).toMatch(/sequence_order > \$2/);
    expect(advance[1]).toEqual([DEBATE, SEGMENT_ROW.sequence_order]);
    expect(startSegment).toHaveBeenCalledWith(expect.objectContaining({ segmentId: NEXT }));
    expect(startSegment).not.toHaveBeenCalledWith(expect.objectContaining({ segmentId: 'seg-1' }));
  });

  it.each(['moderator', 'prep', null])('a debate set to %s does not', async setting => {
    answerAdvance({ betweenSegments: setting });

    await run();

    expect(startSegment).not.toHaveBeenCalled();
    expect(scheduleSegmentExpiry).not.toHaveBeenCalled();
  });

  it('the last segment ends the debate rather than advancing', async () => {
    answerAdvance({ debateStatus: 'completed', betweenSegments: 'none' });

    await run();

    expect(teardownDebateMedia).toHaveBeenCalledWith(DEBATE);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('does nothing when no segment is waiting to start', async () => {
    answerAdvance({ betweenSegments: 'none', next: null });

    await run();

    expect(startSegment).not.toHaveBeenCalled();
  });

  it('leaves a segment whose prep is running to the people in it', async () => {
    answerAdvance({
      betweenSegments: 'none',
      next: { id: NEXT, allocated_seconds: 240, prep_started_at: '2026-12-03T10:00:00Z', moderator_user_id: MODERATOR },
    });

    await run();

    expect(startSegment).not.toHaveBeenCalled();
  });

  it('stops when there is no moderator to act as', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({
      betweenSegments: 'none',
      next: { id: NEXT, allocated_seconds: 240, prep_started_at: null, moderator_user_id: null },
    });

    await run();

    expect(startSegment).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('only looks at segments of this debate, and never while another is running', async () => {
    // Guards the double end: a client End and the expiry timer can both reach
    // here, and the second must not start segment N+2 over a running N+1.
    answerAdvance({ betweenSegments: 'none' });

    await run();

    const sql = query.mock.calls
      .map(c => String(c[0]))
      .find(q => /FROM listening\.debate_segments/.test(q) && /prep_started_at/.test(q));
    expect(sql).toMatch(/debate_id = \$1/);
    expect(sql).toMatch(/NOT EXISTS/);
    expect(sql).toMatch(/'active'/);
    expect(sql).toMatch(/LIMIT 1/);
  });

  it('a failed auto-advance leaves the end intact, reports it, and does not retry', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({ betweenSegments: 'none' });
    startSegment.mockRejectedValue(new Error('start_segment blew up'));

    await expect(run()).resolves.toBe(SEGMENT_ROW);

    expect(startSegment).toHaveBeenCalledTimes(1);
    expect(scheduleSegmentExpiry).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('a failed notify after a successful start is not retried as a failed start', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({ betweenSegments: 'none' });
    notifyDebateChanged.mockImplementation(async (_d: string, reason: string) => {
      if (reason === 'segment-start') throw new Error('realtime down');
    });

    await expect(run()).resolves.toBe(SEGMENT_ROW);

    expect(startSegment).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it('names the step that failed rather than blaming the start', async () => {
    // Under `none` this log is the only record there is, because nobody is
    // watching. "could not start the next segment" after a start that
    // succeeded sends whoever reads it to the wrong repair — the segment is
    // live and it is the timer that is missing.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({ betweenSegments: 'none' });
    scheduleSegmentExpiry.mockRejectedValue(new Error('timer refused'));

    await run();

    expect(startSegment).toHaveBeenCalledTimes(1);
    // Joined, because the step is a `%s` argument rather than part of the
    // format string — the reader sees one line either way.
    const messages = err.mock.calls.map(c => c.map(String).join(' '));
    expect(messages.some(m => /could not start the next segment/.test(m))).toBe(false);
    expect(
      messages.some(m => /started, but/.test(m) && /arming the expiry timer/.test(m)),
    ).toBe(true);
    err.mockRestore();
  });

  it('carries on through the remaining steps when one of them fails', async () => {
    // Each after-start step is independent, and the clients being told is the
    // one that cannot be skipped: a segment running behind a page that still
    // shows the gap is worse than a segment with no timer.
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    answerAdvance({ betweenSegments: 'none' });
    applySegmentMicPermissions.mockRejectedValue(new Error('livekit down'));

    await run();

    expect(scheduleSegmentExpiry).toHaveBeenCalledWith(DEBATE, NEXT);
    expect(notifyDebateChanged).toHaveBeenLastCalledWith(DEBATE, 'segment-start');
    err.mockRestore();
  });
});

describe('revokeSpeakerMics', () => {
  it('does nothing when the debate has no LiveKit room', async () => {
    // livekit_room_name is nullable. A null handed to setMicPermission would
    // be an error thrown out of a path whose job is only to be safe.
    query
      .mockResolvedValueOnce({ rows: [{ role: 'affirmative', livekit_identity: AFF }] })
      .mockResolvedValueOnce({ rows: [{ livekit_room_name: null }] });

    await revokeSpeakerMics(DEBATE);

    expect(setMicPermission).not.toHaveBeenCalled();
  });

  it('does nothing when the debate row is gone', async () => {
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await revokeSpeakerMics(DEBATE);

    expect(setMicPermission).not.toHaveBeenCalled();
  });

  it('skips a speaker who holds no LiveKit seat', async () => {
    query
      .mockResolvedValueOnce({
        rows: [
          { role: 'affirmative', livekit_identity: AFF },
          { role: 'negative', livekit_identity: null },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ livekit_room_name: ROOM }] });

    await revokeSpeakerMics(DEBATE);

    expect(setMicPermission).toHaveBeenCalledTimes(1);
    expect(setMicPermission).toHaveBeenCalledWith(ROOM, AFF, false);
  });

  it('still mutes the other speaker when one revoke fails', async () => {
    // allSettled, not all: a seat LiveKit no longer knows about must not leave
    // the other speaker's microphone live.
    query
      .mockResolvedValueOnce({
        rows: [
          { role: 'affirmative', livekit_identity: AFF },
          { role: 'negative', livekit_identity: NEG },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ livekit_room_name: ROOM }] });
    setMicPermission.mockRejectedValueOnce(new Error('participant does not exist'));

    await expect(revokeSpeakerMics(DEBATE)).resolves.toBeUndefined();
    expect(setMicPermission).toHaveBeenCalledTimes(2);
  });
});
