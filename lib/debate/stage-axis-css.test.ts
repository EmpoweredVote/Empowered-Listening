import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE_WIDE_ASPECT_RATIO } from './stage-axis';

// ---------------------------------------------------------------------------
// The stage's axis rule, read from the stylesheet.
//
// 🔴 Nothing else in this suite can see it. jsdom has no layout engine and
// evaluates no container query, so the arrangement the stage actually paints
// is invisible to every component test. What is checkable is the *text*: that
// the threshold in `app/globals.css` is the one `stage-axis.ts` names, and
// that each stage class sets both axes in both rule sets.
//
// 🔴 The number was never the thing most likely to be wrong — the axis
// pairing was. An earlier draft of the design document had equal mode exactly
// inverted, reusing the featured arrangement's pairing; a guard that checked
// only `16/9` would have passed it. The featured arrangement's small tiles
// divide the *complement* of the featured region, so their axis is the
// inverse of the box's; equal tiles divide the whole box and follow it
// directly. That inversion is pinned below.
//
// Same shape as `banking-sql.test.ts`, which guards a migration's text
// because no mock can see the SQL.
// ---------------------------------------------------------------------------

const CSS_PATH = path.resolve(__dirname, '../../app/globals.css');
const CSS = readFileSync(CSS_PATH, 'utf8');

/** The text between the braces that follow `head`, brace-matched. */
function blockOf(css: string, head: string): string {
  const start = css.indexOf(head);
  if (start === -1) throw new Error(`app/globals.css carries no \`${head}\``);
  // From `start`, not past the head: a head may itself end with the brace.
  const open = css.indexOf('{', start);
  if (open === -1) throw new Error(`\`${head}\` is not followed by a block`);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`Unterminated block for \`${head}\``);
}

/** A class's rule set, split into the two the design calls for. */
function ruleSets(selector: string): { narrow: string; wide: string } {
  const block = blockOf(CSS, `\n${selector} {`);
  const wide = blockOf(block, '@variant stage-wide');
  const narrow = block.replace(`@variant stage-wide {${wide}}`, '');
  return { narrow, wide };
}

const narrowOf = (selector: string) => ruleSets(selector).narrow;
const wideOf = (selector: string) => ruleSets(selector).wide;

/** Every class the stage puts on a grid container. */
const STAGE_CLASSES = [
  '.stage-featured-after',
  '.stage-featured-before',
  '.stage-featured-rest',
  '.stage-equal',
];

describe('the stage axis in app/globals.css', () => {
  it('declares the threshold once, and it is the one stage-axis.ts names', () => {
    expect(blockOf(CSS, '@custom-variant stage-wide')).toContain(
      `min-aspect-ratio: ${STAGE_WIDE_ASPECT_RATIO}`,
    );
    // Once: a second copy is a second place for the rule to drift.
    expect(CSS.match(/min-aspect-ratio/g)).toHaveLength(1);
  });

  it.each(STAGE_CLASSES)('%s carries two complete rule sets', selector => {
    const { narrow, wide } = ruleSets(selector);
    expect(narrow.trim()).not.toBe('');
    expect(wide.trim()).not.toBe('');
  });

  /**
   * 🔴 Both templates in both rule sets, so neither axis can inherit a stale
   * one from the other. A half-edited stylesheet that sets only the new axis
   * is the failure this catches, and it is the only thing in the suite that
   * can.
   */
  it.each([
    [
      '.stage-featured-after',
      'grid-template-rows: minmax(0, 2fr) minmax(0, 1fr)',
      'grid-template-columns: minmax(0, 1fr)',
      'grid-template-columns: minmax(0, 2fr) minmax(0, 1fr)',
      'grid-template-rows: minmax(0, 1fr)',
    ],
    [
      '.stage-featured-before',
      'grid-template-rows: minmax(0, 1fr) minmax(0, 2fr)',
      'grid-template-columns: minmax(0, 1fr)',
      'grid-template-columns: minmax(0, 1fr) minmax(0, 2fr)',
      'grid-template-rows: minmax(0, 1fr)',
    ],
  ])('%s sets both axes narrow and wide', (selector, nRows, nCols, wCols, wRows) => {
    const { narrow, wide } = ruleSets(selector);
    expect(narrow).toContain(nRows);
    expect(narrow).toContain(nCols);
    expect(wide).toContain(wCols);
    expect(wide).toContain(wRows);
  });

  /**
   * The pairing an earlier draft of the design got backwards. The featured
   * arrangement's small tiles divide the complement of the featured region,
   * so they run across a wide box and down a narrow one; equal tiles divide
   * the whole box and do the opposite. Three tiles side by side in the
   * open-panel box is a 200x112 face, which is the failure this prevents.
   */
  it('runs the rest row and equal tiles in opposite directions', () => {
    expect(narrowOf('.stage-featured-rest')).toContain('grid-auto-flow: column');
    expect(wideOf('.stage-featured-rest')).toContain('grid-auto-flow: row');
    expect(narrowOf('.stage-equal')).toContain('grid-auto-flow: row');
    expect(wideOf('.stage-equal')).toContain('grid-auto-flow: column');
  });

  it('sets both implicit track sizes in both rule sets, so neither inherits a stale one', () => {
    for (const selector of ['.stage-featured-rest', '.stage-equal']) {
      for (const set of [narrowOf(selector), wideOf(selector)]) {
        expect(set).toContain('grid-auto-columns: minmax(0, 1fr)');
        expect(set).toContain('grid-auto-rows: minmax(0, 1fr)');
      }
    }
  });

  /**
   * The tile count never reaches the stylesheet: the rest row and the equal
   * grid flow into implicit tracks, so two debaters, a separate moderator and
   * a panelist later are all the same CSS.
   */
  it('names no tile count', () => {
    for (const selector of STAGE_CLASSES) {
      const { narrow, wide } = ruleSets(selector);
      expect(narrow + wide).not.toContain('repeat(');
    }
  });
});
