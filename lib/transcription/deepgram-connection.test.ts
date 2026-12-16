import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();

vi.mock('@/lib/env', () => ({ env: { DEEPGRAM_API_KEY: 'test' } }));
vi.mock('@/lib/db/pool', () => ({ pool: { query: (...a: unknown[]) => query(...a) } }));
vi.mock('@/lib/supabase/broadcast', () => ({ sendBroadcast: vi.fn().mockResolvedValue(undefined) }));

/** The options the connection last handed to Deepgram's `listen.v1.connect`. */
let connectOptions: Record<string, unknown> | null = null;

vi.mock('@deepgram/sdk', () => ({
  DefaultDeepgramClient: class {
    listen = {
      v1: {
        connect: async (options: Record<string, unknown>) => {
          connectOptions = options;
          // `on('open')` resolves the connection's own readiness promise.
          return { on: (event: string, cb: () => void) => { if (event === 'open') cb(); } };
        },
      },
    };
  },
}));

import { DeepgramLiveConnection } from './deepgram-connection';

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  connectOptions = null;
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
 * The transcript asks Deepgram for punctuation but not for smart formatting.
 *
 * Both were off until 2026-12-16 so that the record was verbatim. `punctuate`
 * adds punctuation and capitalization and leaves the words alone, which an
 * unpunctuated forty-word block was costing more than it was worth;
 * `smart_format` also rewrites numbers, dates, times and currency — a
 * speaker's own figures — so it stays off. These are pinned because the
 * reasoning for the old setting is written in several places and the next
 * reader is as likely to turn the flag back off as to leave it alone.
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

  it('leaves smart formatting off, so no number or date is rewritten', async () => {
    expect((await capturedConnectOptions()).smart_format).toBe('false');
  });

  it('keeps filler words, which are part of the record', async () => {
    const options = await capturedConnectOptions();
    expect((options.extra as Record<string, unknown>).filler_words).toBe('true');
  });
});
