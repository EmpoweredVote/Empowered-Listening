import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();

vi.mock('@/lib/env', () => ({ env: { DEEPGRAM_API_KEY: 'test' } }));
vi.mock('@/lib/db/pool', () => ({ pool: { query: (...a: unknown[]) => query(...a) } }));
vi.mock('@/lib/supabase/broadcast', () => ({ sendBroadcast: vi.fn().mockResolvedValue(undefined) }));

/** The options the connection last handed to Deepgram's `listen.v1.connect`. */
let connectOptions: Record<string, unknown> | null = null;

/**
 * One fake socket per `connect`, kept in order.
 *
 * Reconnect bugs are about what the *previous* socket can still do, so a
 * single shared handler map cannot express them — each generation keeps its
 * own handlers and its own `close` spy.
 */
interface FakeSocket {
  handlers: Map<string, (...args: never[]) => void>;
  close: ReturnType<typeof vi.fn>;
  fire(event: string, arg?: unknown): Promise<void>;
}
const sockets: FakeSocket[] = [];

/** Set to make the next socket never reach `open`, as a refused connect does. */
let failNextOpen = false;

vi.mock('@deepgram/sdk', () => ({
  DefaultDeepgramClient: class {
    listen = {
      v1: {
        connect: async (options: Record<string, unknown>) => {
          connectOptions = options;
          const handlers = new Map<string, (...args: never[]) => void>();
          const refuse = failNextOpen;
          failNextOpen = false;
          const socket: FakeSocket = {
            handlers,
            close: vi.fn(),
            fire: async (event, arg) => {
              await (handlers.get(event) as unknown as (a?: unknown) => Promise<void> | void)?.(arg);
            },
          };
          sockets.push(socket);
          return {
            on: (event: string, cb: (...args: never[]) => void) => {
              handlers.set(event, cb);
              // The connection's readiness promise settles on one of these.
              if (event === 'open' && !refuse) (cb as () => void)();
              if (event === 'error' && refuse) (cb as unknown as (e: Error) => void)(new Error('refused'));
            },
            close: socket.close,
            sendMedia: () => {},
          };
        },
      },
    };
  },
}));

import { DeepgramLiveConnection } from './deepgram-connection';
import { MAX_UTTERANCE_MS } from './utterance-buffer';
import { sendBroadcast } from '@/lib/supabase/broadcast';

/** The payload of the one `final` message broadcast so far. */
function finalPayload(): Record<string, unknown> {
  const messages = vi.mocked(sendBroadcast).mock.calls.flatMap(([msgs]) => msgs);
  const finals = messages.filter((m) => m.event === 'final');
  expect(finals).toHaveLength(1);
  return finals[0].payload as Record<string, unknown>;
}

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  vi.mocked(sendBroadcast).mockClear();
  connectOptions = null;
  sockets.length = 0;
  failNextOpen = false;
});

describe('DeepgramLiveConnection transcript attribution', () => {
  /**
   * 🔴 'paused' was in this list so that mid-speech prep kept transcribing.
   * That prep is gone; `paused` now means only that the moderator stopped the
   * debate for an interruption, and what is said while it is stopped is not
   * part of the debate.
   */
  it('attributes an utterance to an active segment only, never a paused one', async () => {
    const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
    await (conn as unknown as {
      writeUtterance(u: { text: string; confidence: number; startedAt: Date }): Promise<void>;
    }).writeUtterance({ text: 'hello', confidence: 0.9, startedAt: new Date() });

    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toMatch(/status\s*=\s*'active'/);
    expect(sql).not.toMatch(/paused/);
    expect(sql).not.toMatch(/status\s+IN/i);
  });
});

/**
 * The transcript asks Deepgram to punctuate.
 *
 * Punctuation was off until 2026-12-16 so that the record was verbatim.
 * `punctuate` adds punctuation and capitalization and leaves the words alone,
 * which an unpunctuated forty-word block was costing more than it was worth.
 * It is pinned because the reasoning for the old setting is written in several
 * places and the next reader is as likely to turn the flag back off as to
 * leave it alone.
 *
 * `smart_format` is deliberately *not* pinned. It also rewrites numbers,
 * dates, times and currency — a speaker's own figures — and #193 turned it on
 * as a trial with the revert written down (Chris, 2026-12-16). A test holding
 * it to `'true'` would make that revert a two-file change, which is friction
 * against a decision left easy to undo. Pin it once the trial settles.
 */
describe('DeepgramLiveConnection transcription options', () => {
  async function capturedConnectOptions(): Promise<Record<string, unknown>> {
    const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
    await (conn as unknown as { connectDeepgram(): Promise<void> }).connectDeepgram();
    return connectOptions!;
  }

  it('asks Deepgram to punctuate and capitalize', async () => {
    expect((await capturedConnectOptions()).punctuate).toBe('true');
  });

  it('asks Deepgram for utterance-end messages', async () => {
    expect((await capturedConnectOptions()).utterance_end_ms).toBe(1000);
  });

  it('asks for the voice-activity events the docs tie UtteranceEnd to', async () => {
    expect((await capturedConnectOptions()).vad_events).toBe('true');
  });

  it('keeps filler words, which are part of the record', async () => {
    const options = await capturedConnectOptions();
    expect((options.extra as Record<string, unknown>).filler_words).toBe('true');
  });
});


/**
 * `UtteranceEnd` is the row boundary, replacing `speech_final`.
 *
 * Deepgram's own recommended logic treats `speech_final` as the boundary and
 * ignores any `UtteranceEnd` after it. That is backwards here: rows broke at
 * clauses *because* endpointing fires eagerly (#138). The inversion is
 * deliberate — see the 2026-12-16 design doc.
 */
const RESULTS = { type: 'Results', is_final: true, speech_final: false };

/** One committed result. `words` left off means Deepgram sent no word timings. */
interface TestChunk {
  text: string;
  confidence?: number;
  words?: Array<{ start: number; end: number }>;
}

/** A connection with its socket handlers registered and `chunks` buffered. */
async function connectionHolding(...chunks: TestChunk[]) {
  const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
  await (conn as unknown as { connectDeepgram(): Promise<void> }).connectDeepgram();
  const onMessage = (d: unknown) => sockets[sockets.length - 1].fire('message', d);
  const results = (c: TestChunk) =>
    onMessage({
      ...RESULTS,
      channel: {
        alternatives: [
          // `words` is omitted rather than empty when the caller gives none:
          // an empty array is a different Deepgram shape with its own
          // fallback, and it has its own test in word-timings.test.ts.
          { transcript: c.text, confidence: c.confidence ?? 0.9, ...(c.words ? { words: c.words } : {}) },
        ],
      },
    });
  for (const c of chunks) await results(c);
  return {
    conn,
    results,
    utteranceEnd: () => onMessage({ type: 'UtteranceEnd', channel: [0, 1], last_word_end: 3.1 }),
  };
}

describe('DeepgramLiveConnection UtteranceEnd handling', () => {

  it('writes the buffered utterance as one row when UtteranceEnd arrives', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'the other screen' }, { text: "you're showing" });
    await utteranceEnd();

    expect(query).toHaveBeenCalledTimes(1);
    // params: debateId, speakerId, spokenAt, debate_time_mmss, text, confidence
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params[4]).toBe("the other screen you're showing");
  });

  /**
   * The span #217 and #223 both read.
   *
   * 🔴 `ended_at` is appended as the insert's LAST parameter on purpose. The
   * assertions above and below index `params` positionally, and inserting the
   * column anywhere earlier would move `text` out from under every one of them.
   */
  it('writes the measured end on the row', async () => {
    const { utteranceEnd } = await connectionHolding(
      { text: 'the other screen', words: [{ start: 5.0, end: 5.8 }] },
      { text: 'you are showing', words: [{ start: 5.9, end: 7.0 }] },
    );
    await utteranceEnd();

    const [, params] = query.mock.calls[0] as [string, unknown[]];
    const spokenAt = params[2] as Date;
    const endedAt = params[6] as Date;
    expect(endedAt.getTime() - spokenAt.getTime()).toBe(2000);
  });

  it('writes a null end when Deepgram gave no offsets', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'no timings' });
    await utteranceEnd();

    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params[6]).toBeNull();
  });

  it('broadcasts the end alongside the text', async () => {
    const { utteranceEnd } = await connectionHolding({
      text: 'hello', words: [{ start: 1.0, end: 2.0 }],
    });
    await utteranceEnd();

    expect(finalPayload().endedAt).toBe((query.mock.calls[0][1] as Date[])[6].toISOString());
  });

  /**
   * Null, not absent. A live row and a fetched row must carry the same keys,
   * or a renderer reading the broadcast gets `undefined` where the database
   * gives it `null` and has two unmeasured cases to tell apart instead of one.
   */
  it('broadcasts a null end rather than omitting it', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'hello' });
    await utteranceEnd();

    const payload = finalPayload();
    expect(payload.endedAt).toBeNull();
    expect('endedAt' in payload).toBe(true);
  });

  it('writes nothing when UtteranceEnd arrives with an empty buffer', async () => {
    const { utteranceEnd } = await connectionHolding();
    await utteranceEnd();
    expect(query).not.toHaveBeenCalled();
  });

  it('writes nothing when every buffered chunk was below the confidence floor', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'hiss', confidence: 0.01 });
    await utteranceEnd();
    expect(query).not.toHaveBeenCalled();
  });

  /**
   * A chunk arriving after `stop()` must not be buffered.
   *
   * `stop()` has already flushed, so anything buffered after it has no
   * boundary left to release it: `UtteranceEnd` is suppressed and the object
   * is discarded. Asserting only "no row was written" would pass with the
   * guard deleted, because an empty buffer writes nothing either way — so the
   * assertion is on the buffer, which is the thing that changes.
   */
  it('does not buffer a chunk that arrives after stop()', async () => {
    const { conn, results } = await connectionHolding({ text: 'closing words' });
    await conn.stop();

    await results({ text: 'a late frame' });

    const buffer = (conn as unknown as { buffer: { hasPending: boolean } }).buffer;
    expect(buffer.hasPending).toBe(false);
  });
});

/**
 * The 15-second cap has to be a clock, not a check run on arrival.
 *
 * `UtteranceEnd` and `speech_final` are both computed from audio Deepgram is
 * still receiving, so the case the cap exists to cover — no boundary ever
 * arrives — is the same case in which no further chunk arrives either. A cap
 * evaluated inside `add()` therefore cannot fire in it. A speaker who mutes
 * mid-segment leaves words buffered: LiveKit keeps the publication up, so the
 * worker sees no `TrackUnsubscribed` and nothing calls `stop()`. When they
 * unmute, `add()` finally trips the cap and joins both sides of the silence
 * into one row stamped at the pre-mute time — and `spoken_at` is what a quoted
 * note anchors to.
 */
describe('DeepgramLiveConnection utterance cap', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('releases the buffer 15s after the first chunk when nothing else arrives', async () => {
    await connectionHolding({ text: 'closing words' });
    expect(query).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(MAX_UTTERANCE_MS);

    expect(query).toHaveBeenCalledTimes(1);
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params[4]).toBe('closing words');
  });

  /**
   * Armed on the first chunk, never re-armed by a later one.
   *
   * The cap bounds how long a row may be; it is not an idle timer. Re-arming
   * on each chunk would let continuous speech postpone it for ever, which is
   * the unbounded row the cap exists to prevent. Asserting on a written row
   * would not catch it — a re-armed timer orphans its predecessor rather than
   * cancelling it, and the orphan still fires on time — so the assertion is on
   * how many are armed.
   */
  it('arms one release for the whole utterance, not one per chunk', async () => {
    const { results } = await connectionHolding({ text: 'a long' });
    await results({ text: 'unbroken stretch' });

    expect(vi.getTimerCount()).toBe(1);
  });

  /**
   * A row that has already been written must take its release with it.
   *
   * Left armed, the previous utterance's clock would cut the next one short —
   * a speaker who pauses at 14s would have their following sentence released
   * one second in, mid-word.
   */
  it('disarms the release once UtteranceEnd has written the row', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'closing words' });
    await utteranceEnd();

    expect(vi.getTimerCount()).toBe(0);
  });

  /**
   * 🔑 The fired timer has to drop its own handle, or the guard against
   * re-arming refuses every release after the first and the cap fires exactly
   * once per connection. This is the same trap as the reconnect timer in #196.
   */
  it('arms a fresh release for the utterance after a timed one', async () => {
    const { results } = await connectionHolding({ text: 'first stretch' });
    await vi.advanceTimersByTimeAsync(MAX_UTTERANCE_MS);
    query.mockClear();

    await results({ text: 'second stretch' });
    await vi.advanceTimersByTimeAsync(MAX_UTTERANCE_MS);

    expect(query).toHaveBeenCalledTimes(1);
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params[4]).toBe('second stretch');
  });

  it('leaves no release armed after stop()', async () => {
    const { conn } = await connectionHolding({ text: 'closing words' });
    await conn.stop();

    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * Reconnect: issue #195.
 *
 * The three failures are one chain — a doubled timer makes two sockets, a
 * stale socket keeps writing into the shared buffer, and a backoff that never
 * resets makes the window longer every time round.
 */
describe('DeepgramLiveConnection reconnect', () => {
  async function connected() {
    const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
    await (conn as unknown as { connectDeepgram(): Promise<void> }).connectDeepgram();
    return conn;
  }

  const results = (text: string) => ({
    type: 'Results', is_final: true, speech_final: false,
    channel: { alternatives: [{ transcript: text, confidence: 0.9 }] },
  });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /**
   * 🔴 A new socket restarts Deepgram's stream clock at zero, so the word
   * offsets either side of a reconnect are on different clocks and a span
   * taken across them is meaningless. The whole measurement rests on an
   * utterance never spanning a socket.
   *
   * `scheduleReconnect` flushes, but it flushes at the START of the backoff
   * and the dying socket's handlers stay live through it: the generation is
   * bumped inside `connectDeepgram`, which has not run yet, and `stopped` is
   * false. So a trailing `is_final` lands in a buffer that is about to meet a
   * fresh stream clock. The clamp hides the usual direction — a large old
   * start minus a small new end is negative, so `ended_at` is simply NULL —
   * but a socket that flapped after a second or two gives a small old start
   * and a plausible, wrong span.
   */
  it('does not measure an utterance across two stream clocks', async () => {
    const conn = await connected();
    const timed = (text: string, start: number, end: number) => ({
      type: 'Results', is_final: true, speech_final: false,
      channel: { alternatives: [{ transcript: text, confidence: 0.9, words: [{ start, end }] }] },
    });

    await sockets[0].fire('message', timed('flapping', 0.3, 0.5));
    await sockets[0].fire('error', Object.assign(new Error('boom'), { status: 500 }));
    // Still on the old socket, after its flush, before the replacement opens.
    await sockets[0].fire('message', timed('a trailing final', 0.6, 0.9));

    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);

    // The replacement's clock starts at zero; these offsets are its own.
    await sockets[1].fire('message', timed('new socket speech', 2.0, 3.0));
    await sockets[1].fire('message', { type: 'UtteranceEnd', channel: [0, 1], last_word_end: 3.0 });

    const [, params] = query.mock.calls[query.mock.calls.length - 1] as [string, unknown[]];
    const spokenAt = params[2] as Date;
    const endedAt = params[6] as Date;
    // 1.0s of the new socket's audio, not 3.0 - 0.6 across both clocks.
    expect(endedAt.getTime() - spokenAt.getTime()).toBe(1000);
  });

  it('arms one reconnect when a socket errors and then closes', async () => {
    await connected();

    // A socket error is normally followed by a close. Both handlers call
    // scheduleReconnect, and the second assignment used to orphan the first
    // timer handle — which still fired, opening a second socket.
    await sockets[0].fire('error', Object.assign(new Error('boom'), { status: 500 }));
    await sockets[0].fire('close');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sockets).toHaveLength(2);
  });

  it('waits the backoff before reconnecting', async () => {
    await connected();
    await sockets[0].fire('close');

    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
  });

  it('starts the backoff over after a connection that stayed up', async () => {
    await connected();
    await sockets[0].fire('close');
    await vi.advanceTimersByTimeAsync(1000);

    // The replacement serves a long stretch of the debate, then drops.
    await vi.advanceTimersByTimeAsync(120_000);
    await sockets[1].fire('close');

    // A healthy connection that drops is the first attempt again, not the
    // second: the delay should reflect current trouble, not lifetime trouble.
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(3);
  });

  it('keeps backing off when a socket drops straight after opening', async () => {
    await connected();
    await sockets[0].fire('close');
    await vi.advanceTimersByTimeAsync(1000);

    // Flapping, not healthy: no credit for opening.
    await sockets[1].fire('close');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(3);
  });

  it('ignores a replaced socket that is still delivering transcripts', async () => {
    await connected();
    await sockets[0].fire('close');
    await vi.advanceTimersByTimeAsync(1000);
    query.mockClear();

    await sockets[0].fire('message', results('words from a dead socket'));
    await sockets[0].fire('message', { type: 'UtteranceEnd', channel: [0, 1], last_word_end: 1 });

    expect(query).not.toHaveBeenCalled();
  });

  it('closes the replaced socket instead of leaving it streaming', async () => {
    await connected();
    await sockets[0].fire('close');
    await vi.advanceTimersByTimeAsync(1000);

    expect(sockets[0].close).toHaveBeenCalled();
  });

  it('closes a socket that never reaches open', async () => {
    const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
    failNextOpen = true;

    await expect(
      (conn as unknown as { connectDeepgram(): Promise<void> }).connectDeepgram(),
    ).rejects.toThrow();

    // Nobody holds a reference to it, so nothing else will ever close it —
    // and an unclosed Deepgram stream is billed.
    expect(sockets[0].close).toHaveBeenCalled();
  });
});
