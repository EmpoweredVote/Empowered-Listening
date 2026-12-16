import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();
const countParticipants = vi.fn();
const endDebate = vi.fn();
const notifyDebateChanged = vi.fn();

vi.mock('@/lib/db/pool', () => ({
  getPool: () => ({ query: (...args: unknown[]) => query(...args) }),
  pool: { query: (...args: unknown[]) => query(...args) },
}));
vi.mock('@/lib/livekit/room-service', () => ({
  countParticipants: (room: string, identities: ReadonlySet<string>) =>
    countParticipants(room, identities),
}));
vi.mock('@/lib/debate/end-debate', () => ({
  endDebate: (id: string, outcome: string) => endDebate(id, outcome),
}));
vi.mock('@/lib/debate/notify', () => ({
  notifyDebateChanged: (id: string, reason: string) => notifyDebateChanged(id, reason),
}));

import { ABANDON_GRACE_MS } from './abandon-rules';
import { IDLE_GRACE_AFTER_ANSWER_MS, IDLE_GRACE_MS, IDLE_WARNING_MS } from './idle-rules';
import { LD_PREP_TIME_SECONDS } from './segments';
import {
  clearStaleIdleWarnings,
  pendingAbandonClocks,
  pendingIdleClocks,
  shouldRunIdleWatch,
  shouldStartAbandonWatch,
  stopAbandonWatch,
  sweepAbandonedDebates,
} from './abandon-watch';

const DEBATE = 'd008dcf0-4430-4537-a901-94d8719c0673';
const ROOM = `ld-${DEBATE}`;
const T0 = 1_700_000_000_000;
const AFF = `${DEBATE}:aff:11111111-1111-4111-8111-111111111111`;
const MOD = `${DEBATE}:mod:33333333-3333-4333-8333-333333333333`;

/** The watcher's query answers with one live debate and its two seats. */
function oneLiveDebate() {
  query.mockResolvedValue({
    rows: [{ id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF, MOD] }],
  });
}

beforeEach(() => {
  query.mockReset();
  countParticipants.mockReset();
  endDebate.mockReset().mockResolvedValue({ status: 'cancelled', teardown: {} });
  notifyDebateChanged.mockReset().mockResolvedValue(undefined);
  // The idle clock has its own switch, off under test like anywhere undeployed.
  vi.stubEnv('IDLE_WATCH', '1');
  stopAbandonWatch();
});

afterEach(() => {
  stopAbandonWatch();
  vi.unstubAllEnvs();
});

describe('sweepAbandonedDebates', () => {
  it('ends a live debate after two continuous minutes of an empty room', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);

    const first = await sweepAbandonedDebates(T0);
    expect(first).toEqual({ checked: 1, ended: [], warned: [], idleEnded: [] });

    const later = await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);
    expect(later).toEqual({ checked: 1, ended: [DEBATE], warned: [], idleEnded: [] });
    expect(endDebate).toHaveBeenCalledTimes(1);
  });

  it('does not end one that is still inside the grace window', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);

    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS - 1);

    expect(endDebate).not.toHaveBeenCalled();
  });

  it('does not end one somebody rejoined before the window elapsed', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValueOnce(0);
    await sweepAbandonedDebates(T0);

    // The moderator's tab comes back — a refresh, or wifi returning.
    countParticipants.mockResolvedValueOnce(1);
    await sweepAbandonedDebates(T0 + 60_000);

    // And leaves again. The clock restarts; it does not resume.
    countParticipants.mockResolvedValue(0);
    await sweepAbandonedDebates(T0 + 90_000);
    await sweepAbandonedDebates(T0 + 90_000 + ABANDON_GRACE_MS - 1);

    expect(endDebate).not.toHaveBeenCalled();
  });

  it('ends it as cancelled, never completed', async () => {
    // A debate that reached the end of segment 7 is already `completed` and
    // torn down there. Anything still live did not finish.
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);

    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);

    expect(endDebate).toHaveBeenCalledWith(DEBATE, 'cancelled');
  });

  it('keeps waiting rather than ending when LiveKit cannot be reached', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValueOnce(0);
    await sweepAbandonedDebates(T0);

    // An outage lasting longer than the grace window must not cancel the
    // debate: an unanswerable question is not an empty room.
    countParticipants.mockResolvedValue(null);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS * 3);

    expect(endDebate).not.toHaveBeenCalled();
  });

  it('never starts a clock from a failed lookup alone', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(null);

    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS * 3);

    expect(endDebate).not.toHaveBeenCalled();
    expect(pendingAbandonClocks()).toBe(0);
  });

  it('runs one pass at a time when a tick outlasts the interval', async () => {
    oneLiveDebate();
    let release: (n: number) => void = () => {};
    countParticipants.mockReturnValue(new Promise<number>(res => { release = res; }));

    const inFlight = sweepAbandonedDebates(T0);
    // The interval fires again before the first pass has answered.
    const overlapping = await sweepAbandonedDebates(T0 + 30_000);

    expect(overlapping).toEqual({ checked: 0, ended: [], warned: [], idleEnded: [] });
    expect(countParticipants).toHaveBeenCalledTimes(1);

    release(0);
    await inFlight;
  });

  it('forgets the clock for a debate that is no longer live', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);
    await sweepAbandonedDebates(T0);
    expect(pendingAbandonClocks()).toBe(1);

    // The moderator ended it by hand; it drops out of the live query.
    query.mockResolvedValue({ rows: [] });
    await sweepAbandonedDebates(T0 + 30_000);

    expect(pendingAbandonClocks()).toBe(0);
  });

  it('forgets the clock for a debate it has just ended', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);
    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);

    expect(pendingAbandonClocks()).toBe(0);
  });

  it('survives a boot with no LiveKit credentials', async () => {
    // getRoomService() throws when they are unset, which is the normal state
    // in a local checkout. The pass must resolve, not reject, or the interval
    // dies on its first tick.
    oneLiveDebate();
    countParticipants.mockRejectedValue(new Error('LiveKit credentials are not configured'));

    await expect(sweepAbandonedDebates(T0)).resolves.toEqual({ checked: 1, ended: [], warned: [], idleEnded: [] });
    expect(endDebate).not.toHaveBeenCalled();
  });

  it('keeps going when one debate fails', async () => {
    const OTHER = 'aaaaaaaa-0000-4000-8000-000000000000';
    query.mockResolvedValue({
      rows: [
        { id: DEBATE, status: 'live', livekit_room_name: ROOM },
        { id: OTHER, status: 'live', livekit_room_name: `ld-${OTHER}` },
      ],
    });
    countParticipants
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(0);

    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);

    expect(endDebate).toHaveBeenCalledWith(OTHER, 'cancelled');
    expect(endDebate).not.toHaveBeenCalledWith(DEBATE, 'cancelled');
  });

  it('resolves rather than throwing when the database is unreachable', async () => {
    query.mockRejectedValue(new Error('connection refused'));
    await expect(sweepAbandonedDebates(T0)).resolves.toEqual({ checked: 0, ended: [], warned: [], idleEnded: [] });
  });

  it('asks only for live debates, never scanning the table', async () => {
    oneLiveDebate();
    countParticipants.mockResolvedValue(1);
    await sweepAbandonedDebates(T0);

    expect(String(query.mock.calls[0][0])).toContain("status = 'live'");
  });

  it('counts only the debate’s own seats, not everything in the room', async () => {
    // The transcription worker sits in every live debate's room until
    // teardown — which is what this watcher is trying to reach. If the count
    // included it, no room would ever read empty and nothing would ever end.
    oneLiveDebate();
    countParticipants.mockResolvedValue(0);
    await sweepAbandonedDebates(T0);

    const allowlist = countParticipants.mock.calls[0][1] as Set<string>;
    expect(allowlist).toBeInstanceOf(Set);
    expect([...allowlist].sort()).toEqual([AFF, MOD].sort());
  });

  it('skips a debate with no room name rather than asking about one', async () => {
    // `livekit_room_name` is nullable in the schema. A null reaching
    // listParticipants would come back not-found, read as an empty room, and
    // cancel a debate on the strength of a missing column.
    query.mockResolvedValue({
      rows: [{ id: DEBATE, status: 'live', livekit_room_name: null, identities: [AFF] }],
    });
    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + ABANDON_GRACE_MS);

    expect(countParticipants).not.toHaveBeenCalled();
    expect(endDebate).not.toHaveBeenCalled();
  });
});

describe('shouldStartAbandonWatch', () => {
  it('runs on the deployed service', () => {
    expect(shouldStartAbandonWatch({ NODE_ENV: 'production' })).toBe(true);
  });

  it('stays out of a local checkout by default', () => {
    // A dev server pointed at the shared database but at a different LiveKit
    // project sees not_found for every room, reads every live debate as
    // empty, and cancels a real one two minutes later. Unset credentials fail
    // safe; wrong ones do not, and nothing can tell them apart from here.
    expect(shouldStartAbandonWatch({ NODE_ENV: 'development' })).toBe(false);
    expect(shouldStartAbandonWatch({})).toBe(false);
  });

  it('can be turned on deliberately, for a staging box', () => {
    expect(shouldStartAbandonWatch({ NODE_ENV: 'development', ABANDON_WATCH: '1' })).toBe(true);
  });

  it('can be turned off deliberately, as an escape hatch in production', () => {
    expect(shouldStartAbandonWatch({ NODE_ENV: 'production', ABANDON_WATCH: '0' })).toBe(false);
  });
});

describe('the idle clock', () => {
  /** One live debate with somebody in the room, so only the idle rules act. */
  function sit(busy: boolean | null, idleWarningExpiresAt: Date | null = null) {
    query.mockImplementation(async (sql: string) => {
      if (/^\s*UPDATE/i.test(sql)) return { rows: [], rowCount: 1 };
      return {
        rows: [{
          id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF, MOD],
          busy, idle_warning_expires_at: idleWarningExpiresAt,
        }],
      };
    });
    countParticipants.mockResolvedValue(2);
  }
  const updates = () =>
    query.mock.calls.filter(c => /^\s*UPDATE/i.test(String(c[0])));

  /** Collapse whitespace so the predicate is compared as written, not as laid out. */
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const SEGMENT_ARM =
    "(s.status = 'active' AND s.paused_remaining_seconds IS NULL AND now() < s.actual_start + (s.allocated_seconds * 2) * interval '1 second')";
  // 🔴 Derived, never typed: lib/debate/segments.ts is canonical and the
  // schedule is not re-derived anywhere (CLAUDE.md). A literal here would pin
  // the number the query happens to carry instead of the one the format says.
  const PREP_ARM =
    "(s.status = 'upcoming' AND s.prep_started_at IS NOT NULL AND s.prep_paused_at IS NULL AND now() < s.prep_started_at + " +
    `${LD_PREP_TIME_SECONDS * 2} * interval '1 second')`;

  it('asks whether a clock is running in the same query as the seats', async () => {
    sit(true);
    await sweepAbandonedDebates(T0);

    const selects = query.mock.calls.filter(c => /^\s*SELECT/i.test(String(c[0])));
    expect(selects).toHaveLength(1);
    const sql = flat(String(selects[0][0]));
    expect(sql).toContain("WHERE d.status = 'live'");
    expect(sql).toContain('d.idle_warning_expires_at');
    // The whole predicate, both arms and both bounds. A fragment match passes a
    // prep arm with no overdue bound, which keeps a debate busy for ever.
    expect(sql).toContain(
      `EXISTS ( SELECT 1 FROM listening.debate_segments s WHERE s.debate_id = d.id AND ( ${SEGMENT_ARM} OR ${PREP_ARM} ) ) AS busy`,
    );
  });

  it('reads a prep under way as busy and one past twice the prep pool as quiet', async () => {
    // Both halves are the SQL's decision; this pins the bound the rows rely on.
    sit(true);
    await sweepAbandonedDebates(T0);
    const sql = flat(String(query.mock.calls[0][0]));
    expect(sql).toContain(PREP_ARM);
    // busy comes back true: no clock, no warning.
    expect(pendingIdleClocks()).toBe(0);

    sit(false);
    await sweepAbandonedDebates(T0 + 1);
    // quiet comes back false (an overdue prep): the clock starts.
    expect(pendingIdleClocks()).toBe(1);
  });

  it('the segment arm carries the twice-its-length bound too', async () => {
    sit(true);
    await sweepAbandonedDebates(T0);
    expect(flat(String(query.mock.calls[0][0]))).toContain(SEGMENT_ARM);
  });

  it('idle writes for every row are made before any room is asked about', async () => {
    const OTHER = 'aaaaaaaa-0000-4000-8000-000000000000';
    const order: string[] = [];
    query.mockImplementation(async (sql: string) => {
      if (/^\s*UPDATE/i.test(sql)) { order.push('update'); return { rows: [], rowCount: 1 }; }
      return {
        rows: [
          { id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF], busy: false, idle_warning_expires_at: null },
          { id: OTHER, status: 'live', livekit_room_name: `ld-${OTHER}`, identities: [], busy: false, idle_warning_expires_at: null },
        ],
      };
    });
    countParticipants.mockImplementation(async () => { order.push('room'); return 2; });
    await sweepAbandonedDebates(T0);
    order.length = 0;
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);
    // Both warnings are written before either room is asked about. The query
    // sequence alone cannot tell this from an interleaved loop (countParticipants
    // is not a query call), so both kinds of event go in one list.
    expect(order).toEqual(['update', 'update', 'room', 'room']);
  });

  it('leaves a busy debate alone', async () => {
    sit(true);
    await sweepAbandonedDebates(T0);
    const r = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS * 3);

    expect(r.warned).toEqual([]);
    expect(updates()).toHaveLength(0);
    expect(pendingIdleClocks()).toBe(0);
  });

  it('warns once the debate has been quiet for the grace window', async () => {
    sit(false);
    const first = await sweepAbandonedDebates(T0);
    expect(first.warned).toEqual([]);

    const just = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS - 1);
    expect(just.warned).toEqual([]);

    const later = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);
    expect(later.warned).toEqual([DEBATE]);
  });

  it('writes a deadline IDLE_WARNING_MS ahead and nudges clients', async () => {
    sit(false);
    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);

    const ups = updates();
    expect(ups).toHaveLength(1);
    const [sql, params] = ups[0] as [string, unknown[]];
    expect(sql).toContain('idle_warning_expires_at');
    expect(sql).toContain("status = 'live'");
    expect(params[0]).toBe(DEBATE);
    expect(params[1]).toEqual(new Date(T0 + IDLE_GRACE_MS + IDLE_WARNING_MS));
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'idle-warning');
  });

  it('does not warn twice while a warning stands', async () => {
    sit(false, new Date(T0 + IDLE_GRACE_MS + IDLE_WARNING_MS));
    await sweepAbandonedDebates(T0);
    const r = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS + 30_000);

    expect(r.warned).toEqual([]);
    expect(updates()).toHaveLength(0);
  });

  // 🔴 The press is the only out a room with nothing to start has, and it must
  // buy a whole fresh window -- and a longer one than silence earns. The
  // still-here route clears the column and cannot reach this module's maps, so
  // without a memo of what it warned, the next tick reads "quiet, nothing
  // standing", re-warns from the original silence and cancels the debate about
  // two and a half minutes after somebody said they were in the room.
  it('gives a debate that answered the check-in the longer window, continuously quiet', async () => {
    sit(false);
    await sweepAbandonedDebates(T0);
    const warnAt = T0 + IDLE_GRACE_MS;
    expect((await sweepAbandonedDebates(warnAt)).warned).toEqual([DEBATE]);

    // "We're still here" lands between ticks: the route nulls the column, and
    // that is the whole of the answer this module ever sees.
    sit(false, null);
    query.mockClear();
    const answeredAt = warnAt + 30_000;
    await sweepAbandonedDebates(answeredAt);

    // The moment the original deadline would have cancelled it; the moment the
    // *unanswered* window would have asked again; and the last tick before the
    // answered one is up.
    await sweepAbandonedDebates(answeredAt + IDLE_WARNING_MS);
    await sweepAbandonedDebates(answeredAt + IDLE_GRACE_MS);
    await sweepAbandonedDebates(answeredAt + IDLE_GRACE_AFTER_ANSWER_MS - 1);

    expect(updates()).toHaveLength(0);
    expect(notifyDebateChanged).toHaveBeenCalledTimes(1); // only the first warning
    expect(endDebate).not.toHaveBeenCalled();

    // ...and it is a fresh window, not an exemption.
    const again = await sweepAbandonedDebates(answeredAt + IDLE_GRACE_AFTER_ANSWER_MS);
    expect(again.warned).toEqual([DEBATE]);
  });

  it('asks a second time on the same longer window, never a longer one still', async () => {
    // Flat, not escalating. Somebody pressing over and over is a person making
    // a choice, which this feature says plainly it does not guard against.
    sit(false);
    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);

    const firstAnswer = T0 + IDLE_GRACE_MS + 30_000;
    sit(false, null);
    await sweepAbandonedDebates(firstAnswer);
    const secondWarn = firstAnswer + IDLE_GRACE_AFTER_ANSWER_MS;
    expect((await sweepAbandonedDebates(secondWarn)).warned).toEqual([DEBATE]);

    const secondAnswer = secondWarn + 30_000;
    sit(false, null);
    query.mockClear();
    await sweepAbandonedDebates(secondAnswer);
    await sweepAbandonedDebates(secondAnswer + IDLE_GRACE_AFTER_ANSWER_MS - 1);
    expect(updates()).toHaveLength(0);

    const third = await sweepAbandonedDebates(secondAnswer + IDLE_GRACE_AFTER_ANSWER_MS);
    expect(third.warned).toEqual([DEBATE]);
  });

  it('is back to the shorter window once the debate has run again', async () => {
    // 🔴 The longer window belongs to the quiet stretch that was answered. A
    // segment starting ends that stretch, so the next silence is somebody
    // walking away afresh -- the case the ten minutes exist for.
    sit(false);
    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);

    const answeredAt = T0 + IDLE_GRACE_MS + 30_000;
    sit(false, null);
    await sweepAbandonedDebates(answeredAt);

    // The moderator gets on with it, then stops again.
    const busyAt = answeredAt + 60_000;
    sit(true, null);
    await sweepAbandonedDebates(busyAt);

    const quietAgain = busyAt + 30_000;
    sit(false, null);
    query.mockClear();
    await sweepAbandonedDebates(quietAgain);
    await sweepAbandonedDebates(quietAgain + IDLE_GRACE_MS - 1);
    expect(updates()).toHaveLength(0);

    const asked = await sweepAbandonedDebates(quietAgain + IDLE_GRACE_MS);
    expect(asked.warned).toEqual([DEBATE]);
  });

  it('is back to the shorter window when the answer and the segment land in one tick', async () => {
    // 🔴 The moderator dismisses the nag and gets going, both inside one
    // 30-second window: the route nulls the column, then a segment starts. The
    // next tick is the only one this module sees, and it reads busy with
    // nothing standing -- so it produces no 'clear' action at all. The memo of
    // the warning has to be dropped here too, or the *next* silence is read as
    // an answered stretch and given fifteen minutes.
    //
    // Distinct from 'is back to the shorter window once the debate has run
    // again', whose busy tick follows a tick that already emptied `warned`:
    // that one passes either way, which is how this gap stayed hidden.
    sit(false);
    await sweepAbandonedDebates(T0);
    expect((await sweepAbandonedDebates(T0 + IDLE_GRACE_MS)).warned).toEqual([DEBATE]);

    // One tick later: pressed *and* started. Busy, and nothing on the row.
    const busyAt = T0 + IDLE_GRACE_MS + 30_000;
    sit(true, null);
    await sweepAbandonedDebates(busyAt);

    // It stops again. This is a fresh stretch, so the ask is at ten minutes.
    const quietAgain = busyAt + 30_000;
    sit(false, null);
    query.mockClear();
    await sweepAbandonedDebates(quietAgain);
    await sweepAbandonedDebates(quietAgain + IDLE_GRACE_MS - 1);
    expect(updates()).toHaveLength(0);

    const asked = await sweepAbandonedDebates(quietAgain + IDLE_GRACE_MS);
    expect(asked.warned).toEqual([DEBATE]);
  });

  it('asks a debate that has never answered on the shorter window', async () => {
    // The first ask is the one that catches a walked-away moderator, and it is
    // unaffected by any of the above.
    sit(false);
    await sweepAbandonedDebates(T0);
    expect((await sweepAbandonedDebates(T0 + IDLE_GRACE_MS - 1)).warned).toEqual([]);
    expect((await sweepAbandonedDebates(T0 + IDLE_GRACE_MS)).warned).toEqual([DEBATE]);
  });

  it('does not treat its own cancel-clear as an answer', async () => {
    // 🔴 endDebate throws after the guarded UPDATE has already nulled the
    // column. The next tick must retry from the clock it had, not hand the
    // debate another ten minutes on the strength of the watcher's own write.
    const db: { warning: Date | null } = { warning: null };
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT/i.test(sql)) {
        return {
          rows: [{
            id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF, MOD],
            busy: false, idle_warning_expires_at: db.warning,
          }],
        };
      }
      if (/SET\s+idle_warning_expires_at\s*=\s*NULL/i.test(sql)) {
        const had = db.warning !== null;
        db.warning = null;
        return { rows: had ? [{ id: DEBATE }] : [], rowCount: had ? 1 : 0 };
      }
      db.warning = params![1] as Date;
      return { rows: [], rowCount: 1 };
    });
    countParticipants.mockResolvedValue(2);
    endDebate.mockRejectedValue(new Error('teardown timed out'));

    await sweepAbandonedDebates(T0);
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS);
    const lapsed = T0 + IDLE_GRACE_MS + IDLE_WARNING_MS;
    await sweepAbandonedDebates(lapsed);

    expect(endDebate).toHaveBeenCalledTimes(1);
    expect(db.warning).toBeNull();

    // The retry is on the next tick, not ten minutes later.
    const retry = await sweepAbandonedDebates(lapsed + 30_000);
    expect(retry.warned).toEqual([DEBATE]);
  });

  it('clears the warning and the clock the moment a segment starts', async () => {
    sit(false);
    await sweepAbandonedDebates(T0);
    expect(pendingIdleClocks()).toBe(1);

    sit(true, new Date(T0 + IDLE_GRACE_MS + IDLE_WARNING_MS));
    await sweepAbandonedDebates(T0 + IDLE_GRACE_MS + 30_000);

    expect(pendingIdleClocks()).toBe(0);
    const ups = updates();
    expect(ups).toHaveLength(1);
    expect(String(ups[0][0])).toMatch(/idle_warning_expires_at\s*=\s*NULL/i);
    expect(notifyDebateChanged).toHaveBeenCalledWith(DEBATE, 'idle-warning-cleared');
  });

  it('starts no clock when the query fails', async () => {
    sit(null);
    await sweepAbandonedDebates(T0);
    const r = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS * 3);

    expect(pendingIdleClocks()).toBe(0);
    expect(r.warned).toEqual([]);
    expect(updates()).toHaveLength(0);
  });

  it('cannot warn on a null reading even with a clock already running', async () => {
    sit(false);
    await sweepAbandonedDebates(T0);

    // The reading is lost for longer than the grace window. Activity may have
    // resumed; stale evidence must not warn.
    sit(null);
    const r = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS * 2);

    expect(r.warned).toEqual([]);
    expect(updates()).toHaveLength(0);
    expect(pendingIdleClocks()).toBe(1);
  });

  it('forgets the clock for a debate that is no longer live', async () => {
    sit(false);
    await sweepAbandonedDebates(T0);
    expect(pendingIdleClocks()).toBe(1);

    query.mockResolvedValue({ rows: [] });
    await sweepAbandonedDebates(T0 + 30_000);
    expect(pendingIdleClocks()).toBe(0);
  });
});

describe('shouldRunIdleWatch', () => {
  it('runs on the deployed service', () => {
    expect(shouldRunIdleWatch({ NODE_ENV: 'production' })).toBe(true);
  });

  it('stays out of a local checkout by default', () => {
    expect(shouldRunIdleWatch({ NODE_ENV: 'development' })).toBe(false);
    expect(shouldRunIdleWatch({})).toBe(false);
  });

  it('can be turned on deliberately, for a staging box', () => {
    expect(shouldRunIdleWatch({ NODE_ENV: 'development', IDLE_WATCH: '1' })).toBe(true);
  });

  it('can be turned off deliberately, as an escape hatch', () => {
    expect(shouldRunIdleWatch({ NODE_ENV: 'production', IDLE_WATCH: '0' })).toBe(false);
  });

  it('is not ABANDON_WATCH', () => {
    // ABANDON_WATCH=1 on a staging box is exactly what its docs invite.
    expect(shouldRunIdleWatch({ NODE_ENV: 'development', ABANDON_WATCH: '1' } as never)).toBe(false);
    expect(shouldRunIdleWatch({ NODE_ENV: 'production', ABANDON_WATCH: '0' } as never)).toBe(true);
  });

  it('keeps the whole idle clock off when the switch is off', async () => {
    vi.stubEnv('IDLE_WATCH', '0');
    query.mockImplementation(async (sql: string) => {
      if (/^\s*UPDATE/i.test(sql)) return { rows: [{ id: DEBATE }], rowCount: 1 };
      return {
        rows: [{
          id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF],
          busy: false, idle_warning_expires_at: new Date(T0 - 1),
        }],
      };
    });
    countParticipants.mockResolvedValue(2);
    await sweepAbandonedDebates(T0);
    const r = await sweepAbandonedDebates(T0 + IDLE_GRACE_MS * 2);

    expect(r.idleEnded).toEqual([]);
    expect(r.warned).toEqual([]);
    expect(endDebate).not.toHaveBeenCalled();
    expect(pendingIdleClocks()).toBe(0);
    expect(query.mock.calls.filter(c => /^\s*UPDATE/i.test(String(c[0])))).toHaveLength(0);
  });
});

const flatSql = (s: unknown) => String(s).replace(/\s+/g, ' ');

/**
 * Does this UPDATE guard on *this row's* segments? A NOT EXISTS over
 * debate_segments, correlated to the updated row's alias. The keyword alone is
 * not enough: a subquery that does not correlate (or correlates on the wrong
 * column) would be vacuous, and the fake must then let the cancel through.
 */
function correlatesThisDebate(sql: string): boolean {
  const s = flatSql(sql);
  const alias = /^\s*UPDATE listening\.debates (\w+) /i.exec(s)?.[1];
  if (!alias) return false;
  return new RegExp(
    'NOT EXISTS \\( SELECT 1 FROM listening\\.debate_segments s WHERE s\\.debate_id = ' +
      alias + '\\.id\\b',
    'i',
  ).test(s);
}

describe('ending an idle debate', () => {
  const NOW = T0 + IDLE_GRACE_MS + IDLE_WARNING_MS;

  /**
   * A fake of the one row the cancel's WHERE clause is the authority over.
   * `db.warning` is the database's truth; the SELECT hands the pass a snapshot.
   */
  function fakeDb(opts: {
    warning: number | null;
    busy?: boolean;
    afterSelect?: () => void;
  }) {
    // `running` is the database's truth about a clock; the SELECT's busy is a snapshot.
    const db = { warning: opts.warning, status: 'live', running: false };
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT/i.test(sql)) {
        const snapshot = {
          id: DEBATE, status: 'live', livekit_room_name: ROOM, identities: [AFF, MOD],
          busy: opts.busy ?? false,
          idle_warning_expires_at: db.warning === null ? null : new Date(db.warning),
        };
        opts.afterSelect?.();
        return { rows: [snapshot] };
      }
      if (/SET\s+idle_warning_expires_at\s*=\s*NULL/i.test(sql) && /<=\s*NOW\(\)/i.test(sql)) {
        // The cancel. Evaluates its own WHERE against the row, as Postgres would.
        const lapsed = db.warning !== null && db.warning <= NOW;
        if (db.status === 'live' && lapsed && !(db.running && correlatesThisDebate(sql)) && params?.[0] === DEBATE) {
          db.warning = null;
          return { rows: [{ id: DEBATE }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (/SET\s+idle_warning_expires_at\s*=\s*NULL/i.test(sql)) {
        db.warning = null;
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    countParticipants.mockResolvedValue(2);
    return db;
  }

  it('ends it once the countdown has run out', async () => {
    fakeDb({ warning: NOW - 1 });
    const r = await sweepAbandonedDebates(NOW);
    expect(r.idleEnded).toEqual([DEBATE]);
    expect(endDebate).toHaveBeenCalledTimes(1);
  });

  it('does not end it while the countdown is still running', async () => {
    fakeDb({ warning: NOW + 1 });
    const r = await sweepAbandonedDebates(NOW);
    expect(r.idleEnded).toEqual([]);
    expect(endDebate).not.toHaveBeenCalled();
  });

  it('does not end one that is busy again, even with a lapsed deadline on the row', async () => {
    fakeDb({ warning: NOW - 1, busy: true });
    const r = await sweepAbandonedDebates(NOW);
    expect(r.idleEnded).toEqual([]);
    expect(endDebate).not.toHaveBeenCalled();
  });

  // Review Focus 1
  it('does not end one whose warning was cleared after the pass read it', async () => {
    // "We're still here" lands after the SELECT and before the cancel. The pass
    // holds a snapshot saying the deadline has lapsed; the row says otherwise.
    const db = fakeDb({
      warning: NOW - 1,
      afterSelect: () => { db.warning = null; },
    });
    const r = await sweepAbandonedDebates(NOW);

    expect(r.idleEnded).toEqual([]);
    expect(endDebate).not.toHaveBeenCalled();
  });

  it('does not end one whose warning is cleared while an earlier row is being worked', async () => {
    // Row 1 awaits; row 2 is decided afterwards from a snapshot taken before
    // row 1 started, and the answer arrives in between.
    const OTHER = 'aaaaaaaa-0000-4000-8000-000000000000';
    const db = { warning: NOW - 1 as number | null };
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT/i.test(sql)) {
        return {
          rows: [
            { id: OTHER, status: 'live', livekit_room_name: null, identities: [], busy: true,
              idle_warning_expires_at: new Date(NOW - 1) },
            { id: DEBATE, status: 'live', livekit_room_name: null, identities: [], busy: false,
              idle_warning_expires_at: new Date(NOW - 1) },
          ],
        };
      }
      if (params?.[0] === OTHER) {
        db.warning = null; // row 1's clear is in flight when the answer lands
        return { rows: [], rowCount: 1 };
      }
      if (/<=\s*NOW\(\)/i.test(sql)) {
        return db.warning !== null && db.warning <= NOW
          ? { rows: [{ id: DEBATE }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    });
    const r = await sweepAbandonedDebates(NOW);

    expect(r.idleEnded).toEqual([]);
    expect(endDebate).not.toHaveBeenCalledWith(DEBATE, 'cancelled');
  });

  it('does not end one whose segment started after the pass read it', async () => {
    // The moderator presses Start between the SELECT (busy = false, deadline
    // lapsed) and the cancel. Starting is a documented way to answer the
    // check-in, and nothing in the start path clears the warning.
    const db = fakeDb({
      warning: NOW - 1,
      afterSelect: () => { db.running = true; },
    });
    const r = await sweepAbandonedDebates(NOW);

    expect(r.idleEnded).toEqual([]);
    expect(endDebate).not.toHaveBeenCalled();
  });

  it('asks the row about the clock with the very predicate the pass SELECT uses', async () => {
    fakeDb({ warning: NOW - 1 });
    await sweepAbandonedDebates(NOW);

    const cancel = flatSql(query.mock.calls.find(c => /<=\s*NOW\(\)/i.test(String(c[0])))![0]);
    const select = flatSql(query.mock.calls.find(c => /^\s*SELECT/i.test(String(c[0])))![0]);
    const inner = /EXISTS \( (SELECT 1 FROM listening\.debate_segments .*?) \) AS busy/.exec(select)![1];
    expect(cancel).toContain(`AND NOT EXISTS ( ${inner} ) RETURNING d.id`);
  });

  it('ends through endDebate as cancelled, not by its own UPDATE', async () => {
    fakeDb({ warning: NOW - 1 });
    await sweepAbandonedDebates(NOW);

    expect(endDebate).toHaveBeenCalledWith(DEBATE, 'cancelled');
    const writes = query.mock.calls.filter(c => /^\s*UPDATE/i.test(String(c[0])));
    expect(writes).toHaveLength(1);
    expect(String(writes[0][0])).not.toMatch(/status\s*=\s*'(cancelled|completed)'/i);
    expect(String(writes[0][0])).toMatch(/RETURNING d\.id/i);
  });

  it('decides from the row: the cancel carries the whole guard in its WHERE', async () => {
    fakeDb({ warning: NOW - 1 });
    await sweepAbandonedDebates(NOW);

    const cancel = query.mock.calls.find(c => /<=\s*NOW\(\)/i.test(String(c[0])));
    expect(cancel).toBeDefined();
    expect(String(cancel![0]).replace(/\s+/g, ' ')).toContain(
      "WHERE d.id = $1 AND d.status = 'live' AND d.idle_warning_expires_at IS NOT NULL AND d.idle_warning_expires_at <= NOW() AND NOT EXISTS (",
    );
  });

  it('leaves the quiet clock empty for a debate it ended', async () => {
    fakeDb({ warning: NOW - 1 });
    await sweepAbandonedDebates(NOW);

    expect(pendingIdleClocks()).toBe(0);
    expect(pendingAbandonClocks()).toBe(0);
  });

  it('does not hand a debate it ended to the presence loop', async () => {
    fakeDb({ warning: NOW - 1 });
    countParticipants.mockResolvedValue(0);
    await sweepAbandonedDebates(NOW);

    expect(countParticipants).not.toHaveBeenCalled();
    expect(endDebate).toHaveBeenCalledTimes(1);
  });
});

describe('clearStaleIdleWarnings', () => {
  // Review Focus 2
  it('nulls a deadline left on a live debate by a previous process', async () => {
    query.mockResolvedValue({ rows: [{ id: DEBATE }], rowCount: 1 });
    const n = await clearStaleIdleWarnings();

    expect(n).toBe(1);
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toMatch(/SET\s+idle_warning_expires_at\s*=\s*NULL/i);
    expect(sql).toMatch(/idle_warning_expires_at IS NOT NULL/i);
  });

  it('leaves a debate that is not live alone', async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    await clearStaleIdleWarnings();

    expect(String(query.mock.calls[0][0])).toContain("status = 'live'");
  });
});
