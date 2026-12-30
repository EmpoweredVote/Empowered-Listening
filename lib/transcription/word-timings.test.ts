import { describe, it, expect } from 'vitest';
import { wordTimingsOf } from './word-timings';

/** A `Results` message carrying `words`, the shape Deepgram sends on speech. */
function results(words: Array<{ start: number; end: number }>) {
  return {
    type: 'Results',
    is_final: true,
    channel: { alternatives: [{ transcript: 'x', confidence: 0.9, words }] },
  };
}

describe('wordTimingsOf', () => {
  it('reads the first word start and the last word end', () => {
    expect(wordTimingsOf(results([{ start: 1.2, end: 1.5 }, { start: 1.6, end: 2.4 }])))
      .toEqual({ startSec: 1.2, endSec: 2.4 });
  });

  // The last word is the honest commit point: a final's window can run past
  // its own last word, so start+duration would count silence as speech.
  it('prefers the last word end over the message window', () => {
    const msg = {
      start: 1.0,
      duration: 3.0,
      channel: { alternatives: [{ words: [{ start: 1.2, end: 2.4 }] }] },
    };
    expect(wordTimingsOf(msg).endSec).toBe(2.4);
  });

  it('falls back to the message window when there are no words', () => {
    expect(wordTimingsOf({ start: 1.0, duration: 3.0, channel: { alternatives: [{ words: [] }] } }))
      .toEqual({ startSec: 1.0, endSec: 4.0 });
  });

  it('falls back when the alternative carries no words key at all', () => {
    expect(wordTimingsOf({ start: 2.0, duration: 0.5, channel: { alternatives: [{}] } }))
      .toEqual({ startSec: 2.0, endSec: 2.5 });
  });

  it('reports nulls when neither words nor a window are present', () => {
    expect(wordTimingsOf({ type: 'Results' })).toEqual({ startSec: null, endSec: null });
  });

  it('rejects non-finite offsets', () => {
    expect(wordTimingsOf(results([{ start: NaN, end: Infinity }])))
      .toEqual({ startSec: null, endSec: null });
  });

  it('rejects a non-numeric offset without throwing', () => {
    expect(wordTimingsOf(results([{ start: '1.2' as never, end: null as never }])))
      .toEqual({ startSec: null, endSec: null });
  });
});
