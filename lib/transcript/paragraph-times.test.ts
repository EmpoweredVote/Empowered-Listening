import { describe, it, expect } from 'vitest';
import { paragraphTimeMarks, PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS } from './paragraph-times';

/** One paragraph: the rows in it, each carrying only the time this module reads. */
const p = (...times: string[]) => times.map(t => ({ debateTimeMmss: t }));

describe('paragraphTimeMarks', () => {
  it('exports a gap of 60 seconds', () => {
    expect(PARAGRAPH_TIME_MARK_MIN_GAP_SECONDS).toBe(60);
  });

  it('never marks the first paragraph, whose time is the heading', () => {
    expect(paragraphTimeMarks([p('00:05')], '00:05')).toEqual([null]);
  });

  it('marks a paragraph a full minute after the heading', () => {
    expect(paragraphTimeMarks([p('00:05'), p('01:05')], '00:05')).toEqual([null, '01:05']);
  });

  it('does not mark a paragraph under the gap', () => {
    expect(paragraphTimeMarks([p('00:05'), p('00:50')], '00:05')).toEqual([null, null]);
  });

  it('measures the next gap from the last mark, not from the heading', () => {
    // 00:05 heading; 01:05 marks; 01:50 is 105s from the heading but only 45s
    // from the mark, so it stays quiet; 02:05 is 60s from the mark and marks.
    expect(
      paragraphTimeMarks([p('00:05'), p('01:05'), p('01:50'), p('02:05')], '00:05'),
    ).toEqual([null, '01:05', null, '02:05']);
  });

  it('reads the gap from the first row of a paragraph', () => {
    expect(paragraphTimeMarks([p('00:05'), p('01:05', '01:30')], '00:05')).toEqual([
      null,
      '01:05',
    ]);
  });

  it('handles minutes past 99', () => {
    expect(paragraphTimeMarks([p('99:30'), p('100:35')], '99:30')).toEqual([null, '100:35']);
  });

  it('marks nothing when every row shares a time', () => {
    expect(paragraphTimeMarks([p('00:05'), p('00:05')], '00:05')).toEqual([null, null]);
  });

  it('skips an unparseable time without moving the comparison point', () => {
    // 'x' shows nothing and does not become the new baseline, so 01:05 is
    // still measured against the 00:05 heading and marks.
    expect(paragraphTimeMarks([p('00:05'), p('x'), p('01:05')], '00:05')).toEqual([
      null,
      null,
      '01:05',
    ]);
  });

  it('marks nothing when a time goes backwards', () => {
    expect(paragraphTimeMarks([p('01:05'), p('00:30')], '01:05')).toEqual([null, null]);
  });

  it('accepts an overridden gap', () => {
    expect(paragraphTimeMarks([p('00:05'), p('00:35')], '00:05', 30)).toEqual([null, '00:35']);
  });

  it('returns one entry per paragraph', () => {
    const card = [p('00:05'), p('01:05'), p('02:05'), p('03:05'), p('04:05')];
    expect(paragraphTimeMarks(card, '00:05')).toHaveLength(5);
  });

  it('returns an empty array for no paragraphs', () => {
    expect(paragraphTimeMarks([], '00:05')).toEqual([]);
  });
});
