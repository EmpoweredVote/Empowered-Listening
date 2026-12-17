import { describe, expect, it } from 'vitest';
import { enqueueDelayed, drainDue, type Delayed } from './delay-line';

const T = 1_000_000;

/** Readable shorthand for what a queue is holding. */
function payloads<T>(queue: Delayed<T>[]): T[] {
  return queue.map((q) => q.payload);
}

describe('enqueueDelayed', () => {
  it('holds a message for the delay', () => {
    const queue = enqueueDelayed([], 'a', T, 9_000);
    expect(queue).toEqual([{ payload: 'a', releaseAtMs: T + 9_000 }]);
  });

  it('releases immediately when there is no delay', () => {
    const queue = enqueueDelayed([], 'a', T, 0);
    expect(drainDue(queue, T).released).toEqual(['a']);
  });

  // 🔴 The delay is re-measured about once a second and can fall — a stream
  // that was 10s behind recovers to 3s. Without this, a line that arrived
  // later but under the shorter delay would come due first and overtake the
  // one still waiting, so the transcript would read out of order.
  it('never schedules a message ahead of one already waiting', () => {
    let queue = enqueueDelayed([], 'first', T, 10_000);
    queue = enqueueDelayed(queue, 'second', T + 1_000, 2_000);

    expect(queue.map((q) => q.releaseAtMs)).toEqual([T + 10_000, T + 10_000]);
    expect(payloads(queue)).toEqual(['first', 'second']);
  });

  it('lets the delay grow freely', () => {
    let queue = enqueueDelayed([], 'first', T, 2_000);
    queue = enqueueDelayed(queue, 'second', T + 100, 10_000);

    expect(queue.map((q) => q.releaseAtMs)).toEqual([T + 2_000, T + 10_100]);
  });

  it('does not re-anchor to a message that has already been released', () => {
    let queue = enqueueDelayed([], 'first', T, 10_000);
    const { remaining } = drainDue(queue, T + 10_000);
    queue = enqueueDelayed(remaining, 'second', T + 10_001, 1_000);

    expect(queue[0].releaseAtMs).toBe(T + 11_001);
  });
});

describe('drainDue', () => {
  it('gives back nothing while everything is still held', () => {
    const queue = enqueueDelayed([], 'a', T, 9_000);
    const { released, remaining } = drainDue(queue, T + 8_999);

    expect(released).toEqual([]);
    expect(payloads(remaining)).toEqual(['a']);
  });

  it('releases on the tick the message comes due', () => {
    const queue = enqueueDelayed([], 'a', T, 9_000);
    const { released, remaining } = drainDue(queue, T + 9_000);

    expect(released).toEqual(['a']);
    expect(remaining).toEqual([]);
  });

  // The tick is coarser than the stream of messages, so one tick routinely
  // covers several — and they have to come out in the order they went in.
  it('releases everything due, oldest first, and keeps the rest', () => {
    let queue = enqueueDelayed([], 'a', T, 5_000);
    queue = enqueueDelayed(queue, 'b', T + 1_000, 5_000);
    queue = enqueueDelayed(queue, 'c', T + 4_000, 5_000);

    const { released, remaining } = drainDue(queue, T + 6_500);

    expect(released).toEqual(['a', 'b']);
    expect(payloads(remaining)).toEqual(['c']);
  });

  it('returns the same queue when nothing is due, so a caller can skip a render', () => {
    const queue = enqueueDelayed([], 'a', T, 9_000);
    expect(drainDue(queue, T).remaining).toBe(queue);
  });

  it('is harmless on an empty queue', () => {
    const { released, remaining } = drainDue<string>([], T);
    expect(released).toEqual([]);
    expect(remaining).toEqual([]);
  });
});
