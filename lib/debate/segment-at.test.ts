import { describe, expect, it } from 'vitest';
import {
  segmentAtPlayhead,
  segmentStatusAtPlayhead,
  type SegmentWindow,
} from './segment-at';

const T = Date.UTC(2026, 11, 16, 19, 0, 0);
const iso = (offsetMs: number) => new Date(T + offsetMs).toISOString();

function seg(id: string, startMs: number | null, endMs: number | null): SegmentWindow {
  return {
    id,
    actual_start: startMs === null ? null : iso(startMs),
    actual_end: endMs === null ? null : iso(endMs),
  };
}

describe('segmentAtPlayhead', () => {
  it('finds the segment the moment falls inside', () => {
    const segments = [seg('a', 0, 60_000), seg('b', 60_000, 120_000), seg('c', 120_000, null)];
    expect(segmentAtPlayhead(segments, T + 90_000)?.id).toBe('b');
  });

  it('counts the first instant of a segment as inside it', () => {
    const segments = [seg('a', 0, 60_000), seg('b', 60_000, null)];
    expect(segmentAtPlayhead(segments, T + 60_000)?.id).toBe('b');
  });

  // The running segment has no end yet. So does a paused one, which is still
  // the segment the debate is in — pause stores the remainder and the row
  // stays open (see store/debateStore.ts).
  it('treats a segment with no end as running to now', () => {
    expect(segmentAtPlayhead([seg('a', 0, null)], T + 10 * 60_000)?.id).toBe('a');
  });

  it('ignores a segment that has not started', () => {
    expect(segmentAtPlayhead([seg('a', null, null)], T)).toBeNull();
  });

  it('is null before the debate started', () => {
    expect(segmentAtPlayhead([seg('a', 10_000, null)], T)).toBeNull();
  });

  // 🔑 This is the gap between segments: one has ended and the next has not
  // begun. The timeline shows no active pill there, and a note taken then
  // belongs to no segment — the same answer the live path gives.
  it('is null in the gap between two segments', () => {
    const segments = [seg('a', 0, 60_000), seg('b', 90_000, null)];
    expect(segmentAtPlayhead(segments, T + 75_000)).toBeNull();
  });

  it('counts the closing instant as outside, so a boundary belongs to one segment only', () => {
    const segments = [seg('a', 0, 60_000), seg('b', 60_000, null)];
    expect(segmentAtPlayhead(segments, T + 59_999)?.id).toBe('a');
    expect(segmentAtPlayhead(segments, T + 60_000)?.id).toBe('b');
  });

  // 🔴 A repeated segment is re-run against the same row, and a moderator may
  // repeat one that already has an end written. Reading in array order would
  // return whichever came first; the latest start is the take being watched.
  it('prefers the latest start when two windows cover the moment', () => {
    const segments = [seg('a', 0, null), seg('b', 30_000, null)];
    expect(segmentAtPlayhead(segments, T + 45_000)?.id).toBe('b');
  });

  it('is null for an empty list', () => {
    expect(segmentAtPlayhead([], T)).toBeNull();
  });

  it('ignores a start that is not a readable timestamp', () => {
    const segments = [{ id: 'a', actual_start: 'not a date', actual_end: null }];
    expect(segmentAtPlayhead(segments, T)).toBeNull();
  });
});

describe('segmentStatusAtPlayhead', () => {
  const segments = [seg('a', 0, 60_000), seg('b', 60_000, null), seg('c', null, null)];
  const at = (id: string, atMs: number, liveStatus: 'active' | 'paused' | 'completed' | 'upcoming' = 'active') =>
    segmentStatusAtPlayhead(segments.find((s) => s.id === id)!, segments, T + atMs, liveStatus);

  it('calls a segment that has not started upcoming', () => {
    expect(at('c', 90_000)).toBe('upcoming');
  });

  // 🔴 The whole point. At the observer's playhead, segment b has not begun;
  // the live store already calls it active, which is what puts the wrong pill
  // under the highlight and the wrong name in the status line.
  it('calls a segment that has not started yet at the playhead upcoming, not active', () => {
    expect(at('b', 30_000)).toBe('upcoming');
  });

  it('calls the segment covering the playhead active', () => {
    expect(at('b', 90_000)).toBe('active');
  });

  it('calls a segment the playhead has passed completed', () => {
    expect(at('a', 90_000)).toBe('completed');
  });

  it('calls the earlier segment active while the playhead is still inside it', () => {
    expect(at('a', 30_000)).toBe('active');
  });

  // A segment's pause history is not on the row — only the current
  // `paused_remaining_seconds` is — so a pause cannot be replayed at an
  // arbitrary moment. The live flag is carried over for the one segment the
  // playhead is actually in, which is the case a viewer can see.
  it('carries a live pause over to the segment the playhead is in', () => {
    expect(at('b', 90_000, 'paused')).toBe('paused');
  });

  it('does not carry a live pause over to a segment the playhead has left', () => {
    expect(at('a', 90_000, 'paused')).toBe('completed');
  });
});
