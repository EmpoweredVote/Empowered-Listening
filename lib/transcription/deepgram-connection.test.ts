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

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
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
describe('DeepgramLiveConnection UtteranceEnd handling', () => {
  const RESULTS = { type: 'Results', is_final: true, speech_final: false };

  /** A connection with its socket handlers registered and `chunks` buffered. */
  async function connectionHolding(...chunks: { text: string; confidence?: number }[]) {
    const conn = new DeepgramLiveConnection('debate', 'speaker', {} as never, new Date());
    await (conn as unknown as { connectDeepgram(): Promise<void> }).connectDeepgram();
    const onMessage = (d: unknown) => sockets[sockets.length - 1].fire('message', d);
    for (const c of chunks) {
      await onMessage({
        ...RESULTS,
        channel: { alternatives: [{ transcript: c.text, confidence: c.confidence ?? 0.9 }] },
      });
    }
    const results = (c: { text: string; confidence?: number }) =>
      onMessage({
        ...RESULTS,
        channel: { alternatives: [{ transcript: c.text, confidence: c.confidence ?? 0.9 }] },
      });
    return {
      conn,
      results,
      utteranceEnd: () => onMessage({ type: 'UtteranceEnd', channel: [0, 1], last_word_end: 3.1 }),
    };
  }

  it('writes the buffered utterance as one row when UtteranceEnd arrives', async () => {
    const { utteranceEnd } = await connectionHolding({ text: 'the other screen' }, { text: "you're showing" });
    await utteranceEnd();

    expect(query).toHaveBeenCalledTimes(1);
    // params: debateId, speakerId, spokenAt, debate_time_mmss, text, confidence
    const [, params] = query.mock.calls[0] as [string, unknown[]];
    expect(params[4]).toBe("the other screen you're showing");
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

  it('writes nothing when UtteranceEnd arrives after stop()', async () => {
    const { conn, utteranceEnd } = await connectionHolding({ text: 'closing words' });
    await conn.stop();
    query.mockClear();

    await utteranceEnd();
    expect(query).not.toHaveBeenCalled();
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
