import { describe, it, expect } from 'vitest';
import { groupIntoParagraphs, PARAGRAPH_WORD_FLOOR } from './paragraphs';

const row = (text: string, id?: string) => ({ id, text });
/** `n` words, no terminator. */
const words = (n: number, id?: string) => row(Array(n).fill('word').join(' '), id);
/** `n` words, ending a sentence. */
const sentence = (n: number, id?: string) => row(`${Array(n).fill('word').join(' ')}.`, id);
const shape = (groups: { text: string }[][]) => groups.map(g => g.length);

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

  it('takes an explicit floor', () => {
    expect(shape(groupIntoParagraphs([sentence(10), sentence(10)], 10))).toEqual([1, 1]);
  });
});
