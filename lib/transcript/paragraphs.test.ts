import { describe, it, expect } from 'vitest';
import { groupIntoParagraphs, PARAGRAPH_WORD_FLOOR } from './paragraphs';

const row = (text: string, id?: string) => ({ id, text });
/** `n` words, no terminator. */
const words = (n: number, id?: string) => row(Array(n).fill('word').join(' '), id);
/** `n` words, ending a sentence. */
const sentence = (n: number, id?: string) => row(`${Array(n).fill('word').join(' ')}.`, id);
const shape = (groups: { text: string }[][]) => groups.map(g => g.length);
const wordsOf = (group: { text: string }[]) =>
  group.reduce((n, r) => n + (r.text.trim() === '' ? 0 : r.text.trim().split(/\s+/).length), 0);

describe('groupIntoParagraphs', () => {
  it('uses a word floor of 45', () => {
    expect(PARAGRAPH_WORD_FLOOR).toBe(45);
  });

  it('keeps a card under the floor as one paragraph', () => {
    expect(shape(groupIntoParagraphs([sentence(10), sentence(10)]))).toEqual([2]);
  });

  it('breaks after the row that reaches the floor and ends a sentence', () => {
    expect(shape(groupIntoParagraphs([sentence(20), sentence(30), sentence(30)])))
      .toEqual([2, 1]);
  });

  it('waits past the floor for a row that ends a sentence', () => {
    expect(shape(groupIntoParagraphs([words(50), sentence(10), sentence(30)])))
      .toEqual([2, 1]);
  });

  it('never splits a single row, however long', () => {
    expect(shape(groupIntoParagraphs([sentence(200)]))).toEqual([1]);
  });

  it('breaks on the floor alone when the card has no terminator anywhere', () => {
    expect(shape(groupIntoParagraphs([words(30), words(30), words(30)]))).toEqual([2, 1]);
  });

  it('folds a tail under half the floor back into the paragraph before it', () => {
    expect(shape(groupIntoParagraphs([sentence(50), sentence(10)]))).toEqual([2]);
  });

  it('leaves a tail at half the floor or more as its own paragraph', () => {
    expect(shape(groupIntoParagraphs([sentence(50), sentence(23)]))).toEqual([1, 1]);
  });

  it('returns no paragraphs for no rows', () => {
    expect(groupIntoParagraphs([])).toEqual([]);
  });

  it('keeps an empty or whitespace-only row without making a paragraph of it', () => {
    const groups = groupIntoParagraphs([row('   ', 'a'), sentence(50, 'b'), row('', 'c')]);
    expect(shape(groups)).toEqual([3]);
  });

  it('keeps every row, in order, exactly once', () => {
    const rows = Array.from({ length: 12 }, (_, i) => sentence(20, `row-${i}`));
    const flat = groupIntoParagraphs(rows).flat();
    expect(flat.map(r => r.id)).toEqual(rows.map(r => r.id));
  });

  /**
   * The case neither pure case covers. Deciding the fallback once for the
   * whole card means a single stray terminator turns the strict rule on for
   * every row of it — so a mostly-unpunctuated 600-word card came back as two
   * paragraphs of 45 and 555 words. That is the #217 wall, handed back by the
   * change meant to remove it, and it is worst on exactly the long
   * constructives the feature exists for.
   */
  it('still breaks a card that is only partly punctuated', () => {
    const ROW_WORDS = 15;
    const rows = Array.from({ length: 40 }, (_, i) =>
      i === 3 ? sentence(ROW_WORDS, `row-${i}`) : words(ROW_WORDS, `row-${i}`),
    );
    const sizes = groupIntoParagraphs(rows).map(wordsOf);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2 * PARAGRAPH_WORD_FLOOR + ROW_WORDS);
  });

  /**
   * The ceiling is not a hard maximum and cannot be: a break falls only at a
   * row boundary, so the row that carries a paragraph past the ceiling is
   * still part of it. The bound is the ceiling plus one row.
   */
  it('overshoots the ceiling by at most the row that crosses it', () => {
    const ROW_WORDS = 20;
    const rows = [
      sentence(10),
      ...Array.from({ length: 10 }, () => words(ROW_WORDS)),
      sentence(10),
    ];
    expect(Math.max(...groupIntoParagraphs(rows).map(wordsOf)))
      .toBeLessThanOrEqual(2 * PARAGRAPH_WORD_FLOOR + ROW_WORDS);
  });

  it('takes an explicit floor', () => {
    expect(shape(groupIntoParagraphs([sentence(10), sentence(10)], 10))).toEqual([1, 1]);
  });
});
