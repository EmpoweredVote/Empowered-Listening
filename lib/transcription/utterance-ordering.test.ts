import { describe, it, expect } from 'vitest';
import { UtteranceOrderingProbe } from './utterance-ordering';

/** A final `Results` message whose words run from `from` to `to`. */
const finalWords = (from: number, to: number) => ({
  start: from,
  duration: to - from,
  channel: { alternatives: [{ words: [{ start: from, end: to }] }] },
});

/** A final with no word list — a silent span, or a provider that omits them. */
const finalWindow = (from: number, to: number) => ({
  start: from,
  duration: to - from,
  channel: { alternatives: [{ transcript: '' }] },
});

describe('UtteranceOrderingProbe', () => {

  it('treats a boundary at the last committed word as in order', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 3.1));

    const seen = probe.noteUtteranceEnd(3.1);

    expect(seen.early).toBe(false);
    expect(seen.lagSec).toBeCloseTo(0, 5);
    expect(seen.committedToSec).toBeCloseTo(3.1, 5);
  });

  it('flags a boundary that runs past the last committed word', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 2.4));

    const seen = probe.noteUtteranceEnd(3.1);

    expect(seen.early).toBe(true);
    expect(seen.lagSec).toBeCloseTo(0.7, 5);
  });

  /**
   * The commit point is the last *word*, not the end of the message window.
   *
   * A final's `start + duration` can run well past its last word, so reading
   * the window would report words as committed that no `is_final` has
   * carried — a false negative on exactly the defect #209 is looking for, and
   * the quiet kind, because the measurement would come back clean.
   */
  it('measures the commit point from the last word, not the message window', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal({
      start: 0,
      duration: 5,
      channel: { alternatives: [{ words: [{ start: 0, end: 2 }] }] },
    });

    const seen = probe.noteUtteranceEnd(3.1);

    expect(seen.early).toBe(true);
    expect(seen.committedToSec).toBeCloseTo(2, 5);
  });

  it('falls back to the message window when a final carries no words', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWindow(0, 3.1));

    expect(probe.noteUtteranceEnd(3.1).early).toBe(false);
  });

  it('ignores a final that carries no usable timing at all', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 3.1));
    probe.noteFinal({ channel: { alternatives: [{ transcript: 'no timings' }] } });

    expect(probe.noteUtteranceEnd(3.1).committedToSec).toBeCloseTo(3.1, 5);
  });

  it('never moves the commit point backwards', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 3.1));
    probe.noteFinal(finalWords(0, 1));

    expect(probe.noteUtteranceEnd(3.1).early).toBe(false);
  });

  /**
   * Word times carry a few milliseconds of slack — `last_word_end` is
   * computed from interim timings and the final's own word end is recomputed.
   * A missing word is worth at least a tenth of a second, so the tolerance
   * sits well below that and well above the rounding.
   */
  it('ignores a gap inside the timing tolerance', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 3.09));

    expect(probe.noteUtteranceEnd(3.1).early).toBe(false);
  });

  it('counts the boundaries, the early ones, and the largest gap', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 2.4));
    probe.noteUtteranceEnd(3.1);   // early by 0.7
    probe.noteFinal(finalWords(2.4, 6));
    probe.noteUtteranceEnd(6);     // in order
    probe.noteFinal(finalWords(6, 8));
    probe.noteUtteranceEnd(9);     // early by 1.0

    const summary = probe.summary();

    expect(summary.utteranceEnds).toBe(3);
    expect(summary.early).toBe(2);
    expect(summary.maxLagSec).toBeCloseTo(1, 5);
  });

  it('reports no largest gap before any boundary has arrived', () => {
    expect(new UtteranceOrderingProbe().summary()).toEqual({
      utteranceEnds: 0,
      early: 0,
      maxLagSec: null,
    });
  });

  /**
   * A reconnect restarts Deepgram's stream clock at zero.
   *
   * Carrying the old commit point across would leave it tens of seconds ahead
   * of every timing on the new socket, so every boundary would measure as
   * comfortably in order and the probe would report a clean run it never
   * observed.
   */
  it('forgets the commit point when the stream restarts', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 30));

    probe.reset();

    expect(probe.noteUtteranceEnd(0.5).early).toBe(true);
  });

  it('keeps counting across a restart', () => {
    const probe = new UtteranceOrderingProbe();
    probe.noteFinal(finalWords(0, 3.1));
    probe.noteUtteranceEnd(3.1);
    probe.reset();
    probe.noteFinal(finalWords(0, 1));
    probe.noteUtteranceEnd(1);

    expect(probe.summary().utteranceEnds).toBe(2);
  });
});
