import { describe, it, expect } from 'vitest';
import {
  UtteranceBuffer,
  CONFIDENCE_FLOOR,
  MAX_UTTERANCE_MS,
  type FinalChunk,
} from './utterance-buffer';

const T0 = new Date('2026-11-18T22:00:00.000Z');

/** A committed chunk `offsetMs` after T0. */
function chunk(
  text: string,
  offsetMs: number,
  overrides: Partial<FinalChunk> = {},
): FinalChunk {
  return {
    text,
    confidence: 0.9,
    speechFinal: false,
    receivedAt: new Date(T0.getTime() + offsetMs),
    ...overrides,
  };
}

describe('UtteranceBuffer', () => {
  it('holds committed chunks until the boundary arrives', () => {
    const buffer = new UtteranceBuffer();

    expect(buffer.add(chunk('since', 0))).toBeNull();
    expect(buffer.add(chunk("you're", 400))).toBeNull();
    expect(buffer.add(chunk('home', 800))).toBeNull();
    expect(buffer.add(chunk('you can add', 1200))).toBeNull();

    // The connection calls flush() on Deepgram's UtteranceEnd.
    expect(buffer.flush()?.text).toBe("since you're home you can add");
  });

  it('is the fix for the one-word-per-row transcript', () => {
    // The real shape of the Jackson sitting on 2026-11-18: Deepgram committed
    // a word or two at a time, and every one became its own row with its own
    // speaker heading. These same chunks must now produce one row.
    const buffer = new UtteranceBuffer();
    const words = ['now', 'i', 'me', 'alright', 'so'];

    const rows = words
      .map((word, i) => buffer.add(chunk(word, i * 900)))
      .filter((u) => u !== null);
    expect(rows).toHaveLength(0);

    expect(buffer.flush()?.text).toBe('now i me alright so');
  });

  /**
   * #138's own evidence: `the other screen you're showing` arrived as two rows,
   * split where endpointing heard a pause mid-sentence.
   */
  it('does not release on speech_final, which breaks rows at clauses', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(chunk('the other screen', 0, { speechFinal: true }));
    expect(buffer.add(chunk("you're showing", 500, { speechFinal: true }))).toBeNull();
    expect(buffer.flush()?.text).toBe("the other screen you're showing");
  });

  it('starts a fresh utterance after releasing one', () => {
    const buffer = new UtteranceBuffer();

    buffer.add(chunk('first', 0));
    buffer.add(chunk('thought', 500));
    expect(buffer.flush()?.text).toBe('first thought');

    expect(buffer.hasPending).toBe(false);
    buffer.add(chunk('second', 2000));
    expect(buffer.flush()?.text).toBe('second');
  });

  it('stamps the utterance with when the speaker started, not when they stopped', () => {
    // This becomes `spoken_at` and `debate_time_mmss`, which is what a quoted
    // note anchors to. The flush time would put every quote at the end of the
    // sentence it quotes.
    const buffer = new UtteranceBuffer();

    buffer.add(chunk('the', 0));
    buffer.add(chunk('whole', 3000));
    buffer.add(chunk('sentence', 6000));

    expect(buffer.flush()?.startedAt).toEqual(T0);
  });

  it('reports the lowest chunk confidence, not an average', () => {
    const buffer = new UtteranceBuffer();

    buffer.add(chunk('clear', 0, { confidence: 0.99 }));
    buffer.add(chunk('garbled', 500, { confidence: 0.33 }));
    buffer.add(chunk('again', 1000, { confidence: 0.97 }));

    expect(buffer.flush()?.confidence).toBe(0.33);
  });

  describe('noise', () => {
    it('drops chunks below the confidence floor', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('real', 0));
      buffer.add(chunk('breath', 300, { confidence: CONFIDENCE_FLOOR - 0.01 }));
      buffer.add(chunk('words', 600));

      expect(buffer.flush()?.text).toBe('real words');
    });

    it('keeps a chunk exactly at the floor', () => {
      const buffer = new UtteranceBuffer();
      buffer.add(chunk('borderline', 0, { confidence: CONFIDENCE_FLOOR }));
      expect(buffer.flush()?.text).toBe('borderline');
    });

    it('drops empty and whitespace-only chunks', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('kept', 0));
      buffer.add(chunk('', 100));
      buffer.add(chunk('   ', 200));

      expect(buffer.flush()?.text).toBe('kept');
    });

    it('trims each chunk so joining never doubles a space', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk(' padded ', 0));
      buffer.add(chunk('  text  ', 100));

      expect(buffer.flush()?.text).toBe('padded text');
    });

    it('releases nothing when every chunk was noise', () => {
      const buffer = new UtteranceBuffer();

      const released = buffer.add(chunk('hiss', 0, { confidence: 0.01, speechFinal: true }));

      expect(released).toBeNull();
      expect(buffer.hasPending).toBe(false);
    });

    it('still releases the utterance when the last chunk before it is noise', () => {
      // The chunk arriving just before the boundary can be the one that fails
      // the floor. Dropping its text must not swallow the words already held.
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('real words', 0));
      buffer.add(chunk('hiss', 500, { confidence: 0.01 }));

      expect(buffer.flush()?.text).toBe('real words');
    });
  });

  describe('the safety release', () => {
    it('releases a speaker who never pauses', () => {
      const buffer = new UtteranceBuffer();

      expect(buffer.add(chunk('still', 0))).toBeNull();
      expect(buffer.add(chunk('going', MAX_UTTERANCE_MS - 1))).toBeNull();

      const utterance = buffer.add(chunk('and going', MAX_UTTERANCE_MS));
      expect(utterance?.text).toBe('still going and going');
    });

    it('measures from the first chunk of the current utterance, not the stream', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('first', 0));
      buffer.flush();
      // Well past MAX_UTTERANCE_MS on the stream clock, but this utterance is
      // one chunk old.
      expect(buffer.add(chunk('second', MAX_UTTERANCE_MS * 3))).toBeNull();
    });

    /**
     * `elapsed` is measured from `chunk.receivedAt` whether or not that chunk
     * survived the confidence floor. A speaker who never pauses in a noisy
     * room may send nothing *but* sub-floor chunks for a stretch, and the cap
     * is the only automatic release left — so it has to trip on one.
     */
    it('trips on a chunk that was itself dropped as noise', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('still going', 0));
      const utterance = buffer.add(chunk('hiss', MAX_UTTERANCE_MS, { confidence: 0.01 }));

      expect(utterance?.text).toBe('still going');
    });

    /**
     * Not "is configurable" — it no longer is, on purpose. The cap is one
     * module constant because the connection's wall-clock release reads that
     * same constant; see the class comment in utterance-buffer.ts. This pins
     * the synchronous half to the constant, and
     * `deepgram-connection.test.ts` pins the timer half to it, so the pair
     * cannot drift apart without one of the two going red.
     */
    it('trips on the shared constant, not on a value of its own', () => {
      const buffer = new UtteranceBuffer();

      buffer.add(chunk('a', 0));
      expect(buffer.add(chunk('b', MAX_UTTERANCE_MS - 1))).toBeNull();
      expect(buffer.add(chunk('c', MAX_UTTERANCE_MS))?.text).toBe('a b c');
    });
  });

  describe('flush', () => {
    it('returns null when nothing is buffered', () => {
      expect(new UtteranceBuffer().flush()).toBeNull();
    });

    it('is idempotent', () => {
      const buffer = new UtteranceBuffer();
      buffer.add(chunk('once', 0));

      expect(buffer.flush()?.text).toBe('once');
      expect(buffer.flush()).toBeNull();
    });
  });

  it('tracks whether a flush would produce anything', () => {
    const buffer = new UtteranceBuffer();

    expect(buffer.hasPending).toBe(false);
    buffer.add(chunk('pending', 0));
    expect(buffer.hasPending).toBe(true);
    buffer.add(chunk('done', 100));
    buffer.flush();
    expect(buffer.hasPending).toBe(false);
  });
});
