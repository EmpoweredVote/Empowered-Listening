// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onTranscriptReveal, requestTranscriptReveal } from './reveal';

const ENTRY_ID = '1e259fe0-5f74-4f57-bf5e-db10083b27df';
const OTHER_ID = '2e259fe0-5f74-4f57-bf5e-db10083b27df';

const unsubscribes: (() => void)[] = [];

/** Subscribe, and make sure the listener is torn down after the test. */
function listen() {
  const fn = vi.fn();
  unsubscribes.push(onTranscriptReveal(fn));
  return fn;
}

afterEach(() => {
  while (unsubscribes.length) unsubscribes.pop()!();
});

describe('transcript reveal', () => {
  it('delivers an emitted id to a subscriber', () => {
    const fn = listen();

    requestTranscriptReveal(ENTRY_ID);

    expect(fn).toHaveBeenCalledWith({ entryId: ENTRY_ID });
  });

  it('delivers to every subscriber', () => {
    const first = listen();
    const second = listen();

    requestTranscriptReveal(ENTRY_ID);

    expect(first).toHaveBeenCalledWith({ entryId: ENTRY_ID });
    expect(second).toHaveBeenCalledWith({ entryId: ENTRY_ID });
  });

  it('stops delivering after unsubscribe', () => {
    const fn = vi.fn();
    const off = onTranscriptReveal(fn);

    off();
    requestTranscriptReveal(ENTRY_ID);

    expect(fn).not.toHaveBeenCalled();
  });

  /**
   * A row that arrived over the broadcast channel carries a synthetic
   * `${speakerId}-${spokenAt}` id. It is not a row anyone can link to — no
   * `data-transcript-entry-id` is written for it — and it is not a safe
   * attribute-selector value either.
   */
  it('refuses a synthetic broadcast id and emits nothing', () => {
    const fn = listen();

    requestTranscriptReveal('speaker-aff-2026-12-31T19:00:00.000Z');

    expect(fn).not.toHaveBeenCalled();
  });

  it('refuses an empty string', () => {
    const fn = listen();

    requestTranscriptReveal('');

    expect(fn).not.toHaveBeenCalled();
  });

  it('accepts an uppercase uuid', () => {
    const fn = listen();

    requestTranscriptReveal(OTHER_ID.toUpperCase());

    expect(fn).toHaveBeenCalledWith({ entryId: OTHER_ID.toUpperCase() });
  });
});
