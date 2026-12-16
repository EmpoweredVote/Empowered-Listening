import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();
const performSegmentEnd = vi.fn();
const afterServerSegmentStart = vi.fn();

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
  pool: { query: (...args: unknown[]) => query(...args) },
}));
vi.mock('@/lib/debate/end-segment-flow', () => ({
  performSegmentEnd: (args: unknown) => performSegmentEnd(args),
  afterServerSegmentStart: (args: unknown) => afterServerSegmentStart(args),
}));

import {
  EXPIRY_MAX_ATTEMPTS,
  EXPIRY_RETRY_MS,
  shouldRunSegmentExpiry,
  cancelSegmentExpiry,
  pendingExpiryCount,
  rescheduleActiveSegments,
  scheduleSegmentExpiry,
  schedulePrepForceEnd,
  cancelPrepForceEnd,
  pendingPrepCount,
  reschedulePendingPreps,
} from './expiry-registry';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const SEGMENT = '11111111-1111-4111-8111-111111111111';
const SPEAKER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MODERATOR = '33333333-3333-4333-8333-333333333333';
const NOW = 1_700_000_000_000;

/** The row scheduleSegmentExpiry reads, with the fields a test cares about. */
function segmentRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    rows: [{
      end_time: new Date(NOW + 60_000).toISOString(),
      speaker_id: SPEAKER,
      status: 'active',
      paused_remaining_seconds: null,
      bonus_time_seconds: 30,
      ...over,
    }],
  };
}

/** The row expireSegment re-reads when the timer fires. */
function fireRow(over: Partial<Record<string, unknown>> = {}) {
  return { rows: [{ status: 'active', moderator_user_id: MODERATOR, ...over }] };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  query.mockReset();
  performSegmentEnd.mockReset().mockResolvedValue({ id: SEGMENT });
  cancelSegmentExpiry(SEGMENT);
});

afterEach(() => {
  cancelSegmentExpiry(SEGMENT);
  vi.useRealTimers();
});

describe('scheduleSegmentExpiry', () => {
  it('arms a timer for an active segment', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(1);
  });

  it('fires at end_time plus what is left of the bonus pool', async () => {
    // A speaker whose allocated time runs out keeps talking on bonus until
    // that is gone too, so the deadline is 60s + 30s here.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());

    await vi.advanceTimersByTimeAsync(89_999);
    expect(performSegmentEnd).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(performSegmentEnd).toHaveBeenCalledOnce();
  });

  it('fires at end_time exactly for a segment with no speaker', async () => {
    // CX and moderator-run segments have no pool to draw on.
    query.mockResolvedValueOnce(segmentRow({ speaker_id: null, bonus_time_seconds: 0 }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());

    await vi.advanceTimersByTimeAsync(60_000);
    expect(performSegmentEnd).toHaveBeenCalledOnce();
  });

  it('arms nothing for a segment that is not active', async () => {
    query.mockResolvedValueOnce(segmentRow({ status: 'upcoming' }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('arms nothing for a segment paused for prep', async () => {
    // During prep end_time is not a live deadline. A timer left running here
    // would end the segment while a speaker is still preparing.
    query.mockResolvedValueOnce(segmentRow({ paused_remaining_seconds: 120 }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('arms nothing when the segment has no end_time', async () => {
    query.mockResolvedValueOnce(segmentRow({ end_time: null }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('arms nothing when the segment row is gone', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('arms nothing when end_time cannot be parsed', async () => {
    query.mockResolvedValueOnce(segmentRow({ end_time: 'not-a-date' }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('fires immediately when the deadline has already passed', async () => {
    // A process that was down past the deadline must not schedule into the
    // past, which setTimeout would treat as "now" anyway — this pins it.
    query.mockResolvedValueOnce(segmentRow({
      end_time: new Date(NOW - 600_000).toISOString(),
      bonus_time_seconds: 0,
    }));
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());

    await vi.advanceTimersByTimeAsync(0);
    expect(performSegmentEnd).toHaveBeenCalledOnce();
  });

  it('replaces a pending timer rather than stacking a second one', async () => {
    // Every path that changes end_time re-arms: repeat, end of prep, restart.
    // Two live timers on one segment would end it twice.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);

    expect(pendingExpiryCount()).toBe(1);

    query.mockResolvedValue(fireRow());
    await vi.advanceTimersByTimeAsync(90_000);
    expect(performSegmentEnd).toHaveBeenCalledOnce();
  });

  it('forgets the segment once its timer has fired', async () => {
    // This map lives in a process that runs for weeks; an entry per segment
    // ever scheduled is a leak.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());

    await vi.advanceTimersByTimeAsync(90_000);
    expect(pendingExpiryCount()).toBe(0);
  });
});

describe('cancelSegmentExpiry', () => {
  it('drops a pending timer so it never fires', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);

    cancelSegmentExpiry(SEGMENT);
    expect(pendingExpiryCount()).toBe(0);

    query.mockResolvedValue(fireRow());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('is safe to call when nothing is pending', () => {
    expect(() => cancelSegmentExpiry(SEGMENT)).not.toThrow();
  });
});

describe('when the timer fires', () => {
  async function armAndFire(fire: ReturnType<typeof fireRow> | { rows: [] }) {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fire);
    await vi.advanceTimersByTimeAsync(90_000);
  }

  it('ends the segment as the debate moderator', async () => {
    // end_segment authorises its caller, so the server acts for the moderator
    // rather than bypassing the check. #136 widened that gate to the segment's
    // speaker; the expiry path still acts as the moderator, and the argument
    // name follows the SQL's renamed `p_caller_user_id`.
    await armAndFire(fireRow());
    expect(performSegmentEnd).toHaveBeenCalledWith({
      debateId: DEBATE, segmentId: SEGMENT, callerUserId: MODERATOR,
    });
  });

  it('does nothing if the moderator already ended the segment', async () => {
    // The state is re-read rather than trusted from when the timer was set.
    await armAndFire(fireRow({ status: 'completed' }));
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('does nothing if the segment has gone', async () => {
    await armAndFire({ rows: [] });
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('bails rather than throwing when the debate has no moderator', async () => {
    await armAndFire(fireRow({ moderator_user_id: null }));
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('absorbs a failure instead of taking the process down', async () => {
    // An unhandled rejection out of a bare setTimeout callback is fatal in
    // Node. The moderator's End button is still there; the process must be.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());
    performSegmentEnd.mockRejectedValueOnce(new Error('livekit unreachable'));

    await expect(vi.advanceTimersByTimeAsync(90_000)).resolves.not.toThrow();
    expect(performSegmentEnd).toHaveBeenCalledOnce();
  });

  it('absorbs a database failure on the re-read', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockRejectedValue(new Error('connection terminated'));

    await expect(vi.advanceTimersByTimeAsync(90_000)).resolves.not.toThrow();
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });
});

describe('rescheduleActiveSegments', () => {
  it('re-arms one timer per segment still running', async () => {
    // A deploy drops every in-memory timer. Without this a debate that was
    // mid-segment when the service restarted never advances again.
    query
      .mockResolvedValueOnce({ rows: [{ id: SEGMENT, debate_id: DEBATE }] })
      .mockResolvedValueOnce(segmentRow());

    await expect(rescheduleActiveSegments()).resolves.toBe(1);
    expect(pendingExpiryCount()).toBe(1);
  });

  it('asks only for segments of live debates, never the whole table', async () => {
    // This instance is shared and on a daily Disk IO budget (CLAUDE.md).
    query.mockResolvedValueOnce({ rows: [] });
    await rescheduleActiveSegments();

    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain("s.status = 'active'");
    expect(sql).toContain("d.status = 'live'");
  });

  it('returns 0 rather than throwing when the lookup fails', async () => {
    // This runs inside instrumentation.register(). A rejection here would
    // refuse to boot the server.
    query.mockRejectedValueOnce(new Error('connection terminated'));
    await expect(rescheduleActiveSegments()).resolves.toBe(0);
  });
});

describe('review findings', () => {
  it('does not arm timers in a process that should not be acting', async () => {
    // Same hazard as the abandon watcher, and worse in one way: a local
    // checkout pointed at the shared database would end segments in a real
    // debate. Unset credentials do not save us here — this path needs only
    // the database, which a local checkout has.
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'development' })).toBe(false);
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'production' })).toBe(true);
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'development', SEGMENT_EXPIRY: '1' })).toBe(true);
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'production', SEGMENT_EXPIRY: '0' })).toBe(false);
  });

  it('leaves no orphaned timer when two schedules overlap', async () => {
    // cancel runs at the top, the arm runs after an await. Two concurrent
    // calls both cancel nothing, then both arm — and the second overwrites
    // the map entry, leaving the first armed and unreachable. It fires later
    // on a deadline nobody holds and ends the segment early.
    let release: (v: unknown) => void = () => {};
    const gate = new Promise(r => { release = r; });

    // The first call reads a 90s deadline and arms it. The second reads a
    // 630s one and arms that, overwriting the map entry. The first timer is
    // then unreachable: every cancel path works through the map.
    query.mockResolvedValueOnce(segmentRow());
    const first = scheduleSegmentExpiry(DEBATE, SEGMENT);

    query.mockImplementationOnce(async () => {
      await gate;
      return segmentRow({ end_time: new Date(NOW + 600_000).toISOString() });
    });
    const second = scheduleSegmentExpiry(DEBATE, SEGMENT);

    await first;
    release(undefined);
    await second;

    expect(pendingExpiryCount()).toBe(1);

    // Only the 630s deadline survives, so nothing may fire inside 120s. An
    // orphan from the first call would end the segment here, nine minutes
    // early, on a deadline the moderator has already replaced.
    query.mockResolvedValue(fireRow());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(performSegmentEnd).not.toHaveBeenCalled();
  });

  it('tries again after a transient failure instead of dropping the deadline', async () => {
    // The timer removes itself before expireSegment runs, and the catch only
    // logged. One failed LiveKit call therefore disabled expiry for that
    // segment permanently — back to depending on the moderator's tab.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());
    performSegmentEnd.mockRejectedValueOnce(new Error('livekit unreachable'));

    await vi.advanceTimersByTimeAsync(90_000);
    expect(performSegmentEnd).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS);
    expect(performSegmentEnd).toHaveBeenCalledTimes(2);
  });

  it('gives up loudly rather than retrying for ever', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());
    performSegmentEnd.mockRejectedValue(new Error('livekit unreachable'));

    await vi.advanceTimersByTimeAsync(90_000);
    for (let i = 0; i < EXPIRY_MAX_ATTEMPTS + 2; i++) {
      await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS);
    }

    expect(performSegmentEnd).toHaveBeenCalledTimes(EXPIRY_MAX_ATTEMPTS);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('stops retrying once an attempt succeeds', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow());
    performSegmentEnd.mockRejectedValueOnce(new Error('transient'));

    await vi.advanceTimersByTimeAsync(90_000);
    await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS);
    expect(performSegmentEnd).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS * 5);
    expect(performSegmentEnd).toHaveBeenCalledTimes(2);
    expect(pendingExpiryCount()).toBe(0);
  });

  it('does not retry when the segment simply is not active any more', async () => {
    // Not a failure — the moderator got there first. Retrying would be noise.
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValue(fireRow({ status: 'completed' }));

    await vi.advanceTimersByTimeAsync(90_000);
    await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS * 3);
    expect(performSegmentEnd).not.toHaveBeenCalled();
    expect(pendingExpiryCount()).toBe(0);
  });
});

// --- Prep force-end -------------------------------------------------------

const startSegment = vi.fn();
vi.mock('@/lib/debate/notify', () => ({ notifyDebateChanged: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/debate/transitions', () => ({
  startSegment: (a: unknown) => startSegment(a),
}));

/** What schedulePrepForceEnd reads: a running prep is upcoming with prep_started_at set. */
function prepRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    rows: [{
      status: 'upcoming',
      prep_started_at: new Date(NOW).toISOString(),
      prep_time_end_time: new Date(NOW + 300_000).toISOString(),
      ...over,
    }],
  };
}

/**
 * What the force-end re-reads when it fires. It starts the segment rather than
 * merely ending the prep, so it needs the duration and the room as well.
 */
function prepFireRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    rows: [{
      status: 'upcoming',
      debate_status: 'live',
      prep_started_at: new Date(NOW).toISOString(),
      moderator_user_id: MODERATOR,
      allocated_seconds: 420,
      livekit_room_name: `ld-${DEBATE}`,
      ...over,
    }],
  };
}

describe('prep force-end', () => {
  beforeEach(() => {
    startSegment.mockReset().mockResolvedValue({ id: SEGMENT });
    afterServerSegmentStart.mockReset().mockResolvedValue(undefined);
    cancelPrepForceEnd(SEGMENT);
  });
  afterEach(() => cancelPrepForceEnd(SEGMENT));

  it('is armed when prep starts and cancelled when it ends', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    expect(pendingPrepCount()).toBe(1);

    cancelPrepForceEnd(SEGMENT);
    expect(pendingPrepCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('starts the segment as the moderator at the floor, and not before', async () => {
    // 🔴 Not `endPrep`. A prep that has spent both pools is over, and stopping
    // the clock to wait for a press is the stall the cascade exists to remove.
    // `listening.start_segment` charges the prep itself through `charge_prep`,
    // so this is one call and nothing is spent for free — exactly what
    // `I'm ready` does.
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());

    await vi.advanceTimersByTimeAsync(299_999);
    expect(startSegment).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(startSegment).toHaveBeenCalledWith({
      debateId: DEBATE,
      segmentId: SEGMENT,
      moderatorUserId: MODERATOR,
      durationSeconds: 420,
    });
  });

  it('runs the after-start sequence once the segment has started', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());

    await vi.advanceTimersByTimeAsync(300_000);

    expect(afterServerSegmentStart).toHaveBeenCalledWith({
      debateId: DEBATE,
      segmentId: SEGMENT,
      roomName: `ld-${DEBATE}`,
    });
    expect(afterServerSegmentStart.mock.invocationCallOrder[0]).toBeGreaterThan(
      startSegment.mock.invocationCallOrder[0],
    );
  });

  it('does not run the after-start sequence when the start failed', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());
    startSegment.mockRejectedValue(new Error('start_segment blew up'));

    await vi.advanceTimersByTimeAsync(300_000);

    expect(afterServerSegmentStart).not.toHaveBeenCalled();
    err.mockRestore();
  });

  /**
   * 🔴 The force-end is the one path to `start_segment` that is NOT behind
   * `gapPlan`'s debate-status test, and `listening.start_segment` ends with an
   * unconditional `UPDATE listening.debates SET status = 'live'`. A prep
   * running when the moderator ends the debate — or when `abandon-watch`
   * cancels it — leaves this timer armed for up to five more minutes, and
   * firing it would set the debate back to live, start a segment nobody is in,
   * arm the next expiry and re-subscribe Deepgram to an empty room. It then
   * cascades: each expiry runs the gap, which reads `live`, and the debate
   * replays itself to segment 7 alone.
   */
  it.each(['cancelled', 'completed', 'scheduled'])(
    'does not start the segment when the debate is %s rather than live',
    async (debateStatus) => {
      query.mockResolvedValueOnce(prepRow());
      await schedulePrepForceEnd(DEBATE, SEGMENT);
      query.mockResolvedValue(prepFireRow({ debate_status: debateStatus }));

      await vi.advanceTimersByTimeAsync(300_000);

      expect(startSegment).not.toHaveBeenCalled();
      expect(afterServerSegmentStart).not.toHaveBeenCalled();
      // An outcome, not a failure: nothing to retry.
      expect(pendingPrepCount()).toBe(0);
    },
  );

  it('reads the debate status in the same query as the segment', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());

    await vi.advanceTimersByTimeAsync(300_000);

    const reread = query.mock.calls.map((c) => String(c[0])).find((q) => /moderator_user_id/.test(q));
    expect(reread).toMatch(/debate_status/);
  });

  it('bails rather than starting when the debate has no moderator to act as', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow({ moderator_user_id: null }));

    await vi.advanceTimersByTimeAsync(300_000);

    expect(startSegment).not.toHaveBeenCalled();
    expect(pendingPrepCount()).toBe(0);
    err.mockRestore();
  });

  it('a prep whose floor is already past fires immediately rather than scheduling into the past', async () => {
    query.mockResolvedValueOnce(prepRow({ prep_time_end_time: new Date(NOW - 3_600_000).toISOString() }));
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());

    await vi.advanceTimersByTimeAsync(0);
    expect(startSegment).toHaveBeenCalledOnce();
  });

  it('does nothing when the prep was already ended by the time it fires', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow({ prep_started_at: null }));

    await vi.advanceTimersByTimeAsync(300_000);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('arms nothing for a segment with no prep running', async () => {
    query.mockResolvedValueOnce(prepRow({ prep_started_at: null }));
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    expect(pendingPrepCount()).toBe(0);
  });

  it('keeps its timers apart from the segment expiry timer of the same segment', async () => {
    query.mockResolvedValueOnce(segmentRow());
    await scheduleSegmentExpiry(DEBATE, SEGMENT);
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    expect(pendingExpiryCount()).toBe(1);
    expect(pendingPrepCount()).toBe(1);

    cancelPrepForceEnd(SEGMENT);
    expect(pendingExpiryCount()).toBe(1);
    cancelSegmentExpiry(SEGMENT);
  });

  it('leaves no orphaned timer when two prep schedules overlap', async () => {
    // The first call reads a 300s floor and arms it; the second reads 900s and
    // arms that, after the first has already armed. Without the cancel
    // immediately before arming, the second set overwrites the map entry and
    // the first timer is live but unreachable: it fires at 300s on a floor
    // that no longer applies.
    let release: (v: unknown) => void = () => {};
    const gate = new Promise(r => { release = r; });

    query.mockResolvedValueOnce(prepRow());
    const first = schedulePrepForceEnd(DEBATE, SEGMENT);

    query.mockImplementationOnce(async () => {
      await gate;
      return prepRow({ prep_time_end_time: new Date(NOW + 900_000).toISOString() });
    });
    const second = schedulePrepForceEnd(DEBATE, SEGMENT);

    await first;
    release(undefined);
    await second;

    expect(pendingPrepCount()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    query.mockResolvedValue(prepFireRow());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('retries a failed force-end, then gives up after the same four attempts as expiry', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow());
    startSegment.mockRejectedValue(new Error('db down'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    await vi.advanceTimersByTimeAsync(300_000);
    for (let i = 1; i < EXPIRY_MAX_ATTEMPTS; i++) {
      expect(pendingPrepCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(EXPIRY_RETRY_MS);
    }
    expect(startSegment).toHaveBeenCalledTimes(EXPIRY_MAX_ATTEMPTS);
    expect(pendingPrepCount()).toBe(0);
    err.mockRestore();
  });

  // #163: a paused prep has no deadline.
  it('arms nothing for a prep the moderator has paused', async () => {
    query.mockResolvedValueOnce(prepRow({ prep_paused_at: new Date(NOW).toISOString() }));
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    expect(pendingPrepCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(startSegment).not.toHaveBeenCalled();
  });

  it('does not start the segment if the prep was paused after the timer was armed', async () => {
    query.mockResolvedValueOnce(prepRow());
    await schedulePrepForceEnd(DEBATE, SEGMENT);
    query.mockResolvedValue(prepFireRow({ prep_paused_at: new Date(NOW + 100_000).toISOString() }));

    await vi.advanceTimersByTimeAsync(300_000);
    expect(startSegment).not.toHaveBeenCalled();
    expect(afterServerSegmentStart).not.toHaveBeenCalled();
  });

  it('reschedulePendingPreps re-arms upcoming segments with a prep_started_at, on live debates only', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: SEGMENT, debate_id: DEBATE }] });
    query.mockResolvedValueOnce(prepRow());
    const n = await reschedulePendingPreps();
    expect(n).toBe(1);
    expect(pendingPrepCount()).toBe(1);

    const sql = String(query.mock.calls[0][0]);
    expect(sql).toMatch(/d\.status\s*=\s*'live'/);
    expect(sql).toMatch(/s\.status\s*=\s*'upcoming'/);
    expect(sql).toMatch(/prep_started_at IS NOT NULL/);
    // A paused prep is not re-armed at boot (#163).
    expect(sql).toMatch(/prep_paused_at IS NULL/);
  });

  it('nothing is armed when shouldRunSegmentExpiry is false: the boot path is what is gated', () => {
    // The registry arms whatever it is asked to; instrumentation.ts only calls
    // reschedulePendingPreps behind this gate, exactly as for segment expiry.
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'development' })).toBe(false);
    expect(shouldRunSegmentExpiry({ NODE_ENV: 'production' })).toBe(true);
  });
});
