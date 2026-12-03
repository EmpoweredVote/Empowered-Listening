#!/usr/bin/env node
/**
 * Measure the speaker cockpit's layout in a real browser.
 *
 * 🔴 No test in this repo can see a layout defect — jsdom has no layout
 * engine. The header is gaining content in a page that is exactly one viewport
 * tall, so this script is the only check that the page still fits on one
 * screen. It renders `fixture.html` in headless Edge at a fixed viewport and
 * reads the geometry back out of the DOM.
 *
 * 🔴 It stages BOTH compiled stylesheets, in the order Next serves them on
 * `/join/speaker/[debateId]`: Tailwind first, `@livekit/components-styles`
 * second. That ordering is the whole of PR #155 —
 * `.lk-room-container { height: 100% }` is defined in the LiveKit sheet and
 * beats `h-screen`. A fixture carrying only Tailwind reproduces nothing and
 * would have cleared a page 13812px tall.
 *
 * The sheets come out of `.next/static/chunks`, so run `npm run build` first;
 * there is no checked-in copy to drift from the code it is supposed to be
 * measuring.
 *
 * Usage:
 *   node scripts/measure-cockpit/run.mjs --size 1512x900
 *   node scripts/measure-cockpit/run.mjs --size 1024x768 --state errors
 *   node scripts/measure-cockpit/run.mjs --all            # every state, both sizes
 *   node scripts/measure-cockpit/run.mjs --self-test      # prove the rig sees PR #155
 *   node scripts/measure-cockpit/run.mjs --keep           # leave the staged dir, print its path
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  readFileSync,
  statSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

/** Where Edge lives on the machine this was written for. Override with EDGE_PATH. */
const EDGE =
  process.env.EDGE_PATH ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

/** The states the fixture can render. See `fixture.html`. */
const STATES = ['moderator', 'prep', 'errors', 'ended', 'debater'];
const SIZES = ['1512x900', '1024x768'];

// --- arguments -------------------------------------------------------------

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
}
const flag = name => process.argv.includes(`--${name}`);

const all = flag('all');
const selfTest = flag('self-test');
const keep = flag('keep');
const sizes = all ? SIZES : [arg('size', '1512x900')];
const states = all ? STATES : [arg('state', 'moderator')];
const lines = arg('lines', '200');
/** `--screenshot <dir>` writes one PNG per state per size. */
const shotDir = arg('screenshot') ? resolve(arg('screenshot')) : null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

// --- the sources the fixture stands for ------------------------------------

/**
 * 🔴 **The fixture is a hand-copy, so the rig can measure a page that no longer
 * exists.** Delete `style={{ height: '100dvh' }}` from `DebateRoom.tsx` and,
 * without this check, every run here stays green, self-test included — the
 * fixture carries its own copy of the fix. That is the same shape as the defect
 * this rig exists to catch: a green result about a page nobody ships.
 *
 * So before measuring anything, read the real sources and check that the
 * load-bearing declarations the fixture assumes are still there.
 *
 * 🔴 **Each token is pinned by a count, and matched against the code with the
 * comments stripped out.** Presence alone guards nothing where a class is used
 * more than once: `shrink-0` appears on both the footer and a zone's header
 * row, so deleting it from the footer — exactly the "fixed chrome" this list
 * claims to protect — left a presence check perfectly happy. Comment-stripping
 * closes the other half: `aspect-video`, `max-h-full` and
 * `@livekit/components-styles` all appear in the doc comments that explain
 * them, so a presence check passed on prose after the code had gone.
 *
 * Counts are also the *least* brittle thing available. They do not care about
 * line wrapping, about Prettier, or about the order of classes inside a
 * `className` — all three of which a longer "distinctive fragment" would break
 * on. A guard that trips on formatting gets deleted by the first person it
 * annoys, and then we are back to measuring our own fixture.
 *
 * A count that is *wrong in either direction* fails. Adding a legitimate new
 * `shrink-0` is a real event for this rig: it means the page gained a piece of
 * fixed chrome, which is exactly the kind of change the fixture has to follow.
 * `--tokens` prints the current counts, so updating this list is mechanical
 * once the fixture has been brought across.
 *
 * This is not a substitute for re-copying the fixture when a layout class
 * changes. What it does cover is the set below: the declarations that decide
 * **page height** (the inline room height, the shell's full-height column, the
 * reserved rows, the capped stage) and the two that decide whether a line can
 * *grow* a row rather than sit in reserved space (`truncate`, `min-w-[9rem]`).
 * A change that only moves something sideways, or restyles it, passes here and
 * still needs the fixture updating by hand.
 */
const SOURCE_INVARIANTS = [
  {
    file: 'components/debate/DebateRoom.tsx',
    tokens: [
      { re: /height:\s*['"]100dvh['"]/g, count: 1, is: 'the inline height on the room element' },
      // The import, not the word: it is also named in the comment above it,
      // which is why the match is anchored to an import statement.
      { re: /^\s*import\s+['"]@livekit\/components-styles['"];?\s*$/gm, count: 1, is: "the LiveKit stylesheet import" },
    ],
    why:
      "The room element's inline height is the PR #155 fix — the one declaration no stylesheet can reach. " +
      'The fixture hard-codes it, so without it here the rig would clear a page that grows with the transcript. ' +
      'The import is what puts the LiveKit sheet in the served order the fixture reproduces.',
  },
  {
    file: 'components/debate/cockpit/CockpitShell.tsx',
    tokens: [
      { re: /\bh-full\b/g, count: 1, is: "the frame's full height" },
      { re: /\bflex-col\b/g, count: 3, is: "the frame, each zone, and a folded zone's rail" },
      { re: /\bmin-h-0\b/g, count: 3, is: 'the frame, the middle grid and each zone body' },
      { re: /\bflex-1\b/g, count: 3, is: "the middle grid, a folded zone's rail and an open zone's body" },
      { re: /\bshrink-0\b/g, count: 2, is: "the footer and a zone's header row" },
    ],
    why:
      'The shell is a full-height column: `h-full min-h-0 flex-col`, a `flex-1` middle that may shrink, ' +
      'and `shrink-0` chrome. Lose any one and the page stops being exactly one viewport tall — which is the ' +
      'one thing every number here is about.',
  },
  {
    file: 'components/debate/cockpit/CockpitHeader.tsx',
    tokens: [
      { re: /\bshrink-0\b/g, count: 2, is: 'the header itself, and the clock group beside the topic' },
      { re: /\bmin-w-0\b/g, count: 1, is: 'the rail giving up width before the slot does' },
    ],
    why:
      'The header is `shrink-0` chrome above the stage: it takes its own height and the stage absorbs the ' +
      'difference. If it could shrink instead, the measured stage heights would mean nothing. `min-w-0` on the ' +
      'rail is why the rail boxes narrow at 1024 and the slot does not.',
  },
  {
    file: 'components/debate/cockpit/SegmentRail.tsx',
    tokens: [{ re: /\bh-4\b/g, count: 1, is: 'the reserved elapsed line under every box' }],
    why:
      'Every rail box reserves the height of its elapsed line, filled or not, so a segment completing ' +
      'mid-debate does not add a line and shove the whole header down.',
  },
  {
    file: 'components/debate/cockpit/AdvanceSlot.tsx',
    tokens: [
      { re: /min-w-\[9rem\]/g, count: 1, is: "the slot's reserved width" },
      { re: /\bshrink-0\b/g, count: 1, is: 'the slot refusing to give width back to the rail' },
    ],
    why:
      'The slot reserves its own width beside the rail rather than collapsing, which is what every measured ' +
      'rail-box width assumes.',
  },
  {
    file: 'components/debate/cockpit/BonusPools.tsx',
    tokens: [
      { re: /\bflex-1\b/g, count: 1, is: 'the two pools sharing the row evenly' },
      { re: /\bshrink-0\b/g, count: 1, is: 'the prep + bonus numbers keeping their width, so the name truncates first' },
    ],
    why:
      'The pools row is two equal columns under the rail. Its height is what the `errors` state measures ' +
      "the draining line against, and the stage absorbs whatever this row's height is. Each box carries two " +
      'readings — the prep pool and the bonus pool — on one baseline; lose the `shrink-0` on that pair and a ' +
      'long name pushes a number onto a second line, growing the row and moving everything under it.',
  },
  {
    file: 'components/debate/cockpit/EndDebateControl.tsx',
    tokens: [{ re: /\btruncate\b/g, count: 1, is: 'the status line clipping rather than wrapping' }],
    why:
      'The status line is truncated, not wrapped, so a long server reason cannot add a line to the footer. ' +
      'The measured footer heights (43px and 33px) hold only while that is true.',
  },
  {
    file: 'components/debate/cockpit/CockpitStage.tsx',
    tokens: [
      { re: /minmax\(0,/g, count: 5, is: "every stage row and column as a fraction of the zone" },
      { re: /\baspect-video\b/g, count: 1, is: 'the tile box' },
      { re: /\bmax-h-full\b/g, count: 1, is: 'the tile capped against its cell' },
    ],
    why:
      'Every row is a `minmax(0, …)` fraction of the box this component was given and every tile is capped ' +
      'against its cell, which is the whole reason no arrangement of seats can overflow the stage. The ' +
      '"stage overflows: false" column is this rule, measured.',
  },
];

/** Every file the fixture is a copy of — also the staleness check's input. */
const FIXTURE_SOURCES = SOURCE_INVARIANTS.map(i => i.file);

/**
 * The code with its comments removed.
 *
 * 🔴 Without this, a token matches the prose that explains it. These files are
 * heavily commented on purpose, and three of the tokens below are named in
 * their own doc comments — so a class could be deleted from the JSX and still
 * "found" in the paragraph mourning it.
 *
 * Block comments go first, which covers the JSX comment form as well, then
 * a double slash to end of line, skipped when it falls inside a string or
 * template literal.
 */
function stripComments(source) {
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlocks
    .split('\n')
    .map(line => {
      let quote = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
          if (c === '\\') i++;
          else if (c === quote) quote = null;
        } else if (c === "'" || c === '"' || c === '`') {
          quote = c;
        } else if (c === '/' && line[i + 1] === '/') {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function countIn(text, re) {
  return (text.match(re) ?? []).length;
}

/** `--tokens`: what the counts are right now, for updating the list above. */
function reportTokens() {
  for (const { file, tokens } of SOURCE_INVARIANTS) {
    console.log(file);
    const text = stripComments(readFileSync(join(REPO, file), 'utf8'));
    for (const t of tokens) {
      const n = countIn(text, t.re);
      console.log(`  ${String(t.re).padEnd(46)} ${n}${n === t.count ? '' : `  (list says ${t.count})`}  — ${t.is}`);
    }
  }
}

function checkSourceInvariants() {
  const broken = [];
  for (const { file, tokens, why } of SOURCE_INVARIANTS) {
    const path = join(REPO, file);
    if (!existsSync(path)) {
      broken.push(`${file} — gone. The fixture is a copy of it.`);
      continue;
    }
    const text = stripComments(readFileSync(path, 'utf8'));
    const wrong = tokens
      .map(t => ({ t, found: countIn(text, t.re) }))
      .filter(x => x.found !== x.t.count);
    if (wrong.length) {
      broken.push(
        `${file}\n` +
          wrong
            .map(
              x =>
                `    ${String(x.t.re)} — found ${x.found}, expected ${x.t.count} (${x.t.is})`,
            )
            .join('\n') +
          `\n    ${why}`,
      );
    }
  }
  if (broken.length) {
    throw new Error(
      'The fixture no longer matches the app:\n\n  ' +
        broken.join('\n\n  ') +
        '\n\nEvery number this rig prints is about `fixture.html`, not about the page. ' +
        'Either the change is wrong, or the fixture and this list have to follow it — in the same commit. ' +
        '`--tokens` prints the counts as they are now.\n' +
        'Counts are matched against the code with comments stripped, so a class named only in a comment does not count.',
    );
  }
}

/**
 * 🔴 **Tailwind compiles only the classes it saw at build time.** A component
 * that gains a class after the last build renders unstyled in the fixture
 * against the old sheet, and the measurement is silently wrong in whichever
 * direction the missing rule happened to point. So the build has to be newer
 * than every source the fixture stands for.
 */
function checkBuildIsFresh(tailwindSheet) {
  const built = statSync(tailwindSheet).mtimeMs;
  const stale = FIXTURE_SOURCES.map(f => ({ f, m: statSync(join(REPO, f)).mtimeMs }))
    .filter(x => x.m > built)
    .sort((a, b) => b.m - a.m);
  if (stale.length) {
    throw new Error(
      `The compiled Tailwind sheet is older than ${stale.length} of the files the fixture copies:\n\n  ` +
        stale.map(x => `${x.f}  (${new Date(x.m).toISOString()})`).join('\n  ') +
        `\n\n  built: ${new Date(built).toISOString()}\n\n` +
        'Tailwind compiles only the classes it saw, so a class added since that build has no rule in the sheet ' +
        'and the fixture would be measured unstyled in that one respect.\nRun `npm run build` and try again.',
    );
  }
}

// --- the two stylesheets, in serving order ---------------------------------

/**
 * Next lists a route's CSS chunks in the order it injects them, in the route's
 * `page_client-reference-manifest.js`. Reading that rather than guessing from
 * filenames is what keeps the fixture honest about source order — which is the
 * only thing that decides whether `h-screen` or `.lk-room-container` wins.
 */
function compiledStylesheets() {
  const manifest = join(
    REPO,
    '.next/server/app/join/speaker/[debateId]/page_client-reference-manifest.js',
  );
  if (!existsSync(manifest)) {
    throw new Error(
      `No build found at ${manifest}.\nRun \`npm run build\` first — the fixture measures the stylesheets the app actually serves.`,
    );
  }
  const text = readFileSync(manifest, 'utf8');
  const ordered = [];
  // `[\w-]`, not `[a-z0-9]`: the chunk name is a content hash and can carry
  // `_` and `-`. It did on 2026-12-03 (`1v_deyru7m_-l.css`), and the narrower
  // class silently matched one sheet of two — which reads here as "a third
  // sheet is served", the one message that cannot be true.
  for (const m of text.matchAll(/static\/chunks\/[\w-]+\.css/g)) {
    if (!ordered.includes(m[0])) ordered.push(m[0]);
  }
  if (ordered.length !== 2) {
    throw new Error(
      `Expected exactly two CSS chunks on /join/speaker/[debateId], found ${ordered.length}: ${ordered.join(', ')}.\n` +
        'If a third sheet is now served, the fixture has to link it too, in the same order.',
    );
  }
  const paths = ordered.map(p => join(REPO, '.next', p));
  // Sanity: the LiveKit sheet is the one that defines the rule at the heart of
  // PR #155. If it is not second, the fixture would prove nothing.
  const second = readFileSync(paths[1], 'utf8');
  if (!second.includes('.lk-room-container')) {
    throw new Error(
      'The second stylesheet does not define `.lk-room-container`. ' +
        'Serving order has changed; re-read `components/debate/DebateRoom.tsx` before trusting any number from this rig.',
    );
  }
  return { tailwind: paths[0], livekit: paths[1], names: ordered };
}

// --- staging ---------------------------------------------------------------

// 🔴 Both guards run before anything is staged or launched: a number printed
// against a fixture that has drifted from the app is worse than no number.
if (flag('tokens')) {
  reportTokens();
  process.exit(0);
}

checkSourceInvariants();

const sheets = compiledStylesheets();
checkBuildIsFresh(sheets.tailwind);

const stage = mkdtempSync(join(tmpdir(), 'measure-cockpit-'));
copyFileSync(sheets.tailwind, join(stage, 'tailwind.css'));
copyFileSync(sheets.livekit, join(stage, 'livekit.css'));
copyFileSync(join(HERE, 'fixture.html'), join(stage, 'fixture.html'));

const profile = join(stage, 'profile');
mkdirSync(profile, { recursive: true });

// --- one run ---------------------------------------------------------------

/**
 * 🔴 `--window-size` is the *window*, not the viewport. Headless Edge still
 * subtracts its own chrome (here 24px of width and 92px of height), so asking
 * for 1512x900 and believing it gets you a page measured at 1488x808 — and
 * 1024x768 is exactly the size the design doc names, so being 92px out is the
 * difference between a page that fits and one that does not. The delta is
 * measured once from the first launch and added to every window size after it.
 */
let chromeDelta = { w: 0, h: 0 };

function launch({ size, state, broken = false }) {
  const [w, h] = size.split('x').map(Number);
  const query = new URLSearchParams({ state, lines });
  if (broken) query.set('broken', '1');
  const url = `${pathToFileURL(join(stage, 'fixture.html')).href}?${query}`;

  const dom = execFileSync(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars=false',
      `--user-data-dir=${profile}`,
      `--window-size=${w + chromeDelta.w},${h + chromeDelta.h}`,
      '--virtual-time-budget=2000',
      // A number says the page fits; a picture says whether it reads. For the
      // judgements geometry cannot make — is the abbreviation legible in a
      // 105px box, do "End prep" and "End segment" read as two things.
      ...(shotDir ? [`--screenshot=${join(shotDir, `${state}-${size}${broken ? '-broken' : ''}.png`)}`] : []),
      '--dump-dom',
      url,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
  );

  const m = dom.match(/<pre id="RESULT"[^>]*>([\s\S]*?)<\/pre>/);
  if (!m) throw new Error(`No measurement written for ${state} @ ${size}. Did the page error?`);
  const json = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  return JSON.parse(json);
}

/** One launch, then a second if the viewport came back the wrong size. */
function run(opts) {
  const [want, wantH] = opts.size.split('x').map(Number);
  let r = launch(opts);
  if (r.viewport.width !== want || r.viewport.height !== wantH) {
    chromeDelta = {
      w: chromeDelta.w + (want - r.viewport.width),
      h: chromeDelta.h + (wantH - r.viewport.height),
    };
    r = launch(opts);
  }
  if (r.viewport.width !== want || r.viewport.height !== wantH) {
    throw new Error(
      `Asked for a ${opts.size} viewport and got ${r.viewport.width}x${r.viewport.height}. ` +
        'Every number below would be measured against the wrong screen.',
    );
  }
  return r;
}

// --- report ----------------------------------------------------------------

function headline(r) {
  const railWidths = r.rail.boxWidths;
  return [
    `${r.state} @ ${r.viewport.width}x${r.viewport.height}${r.broken ? '  [SELF-TEST: PR #155 defect reinstated]' : ''}`,
    `  PAGE_SCROLLS: ${r.PAGE_SCROLLS}   doc ${r.docScrollHeight}px vs viewport ${r.viewport.height}px`,
    `  footer bottom ${r.footerBottom}px   offscreen: ${r.FOOTER_OFFSCREEN}   footer height ${r.footerHeight}px`,
    `  header ${r.headerHeight}px   stage ${r.stage.height}px (scroll ${r.stage.scrollHeight}) overflows: ${r.stage.OVERFLOWS}`,
    `  rail boxes ${Math.min(...railWidths)}–${Math.max(...railWidths)}px   slot ${r.advanceSlotWidth}px   abbreviation clipped: ${r.rail.abbreviationClipped.some(Boolean)}`,
    r.endStatus ? `  end status ${r.endStatus.clientWidth}/${r.endStatus.scrollWidth}px truncated: ${r.endStatus.TRUNCATED}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

let failures = 0;
const results = [];

try {
  if (selfTest) {
    const r = run({ size: sizes[0], state: 'moderator', broken: true });
    results.push(r);
    console.log(headline(r));
    if (!r.PAGE_SCROLLS) {
      console.error(
        '\nSELF-TEST FAILED: with `h-screen` instead of the inline height the page did NOT scroll.\n' +
          'The rig is blind — most likely the LiveKit stylesheet is no longer being linked, or no longer second.',
      );
      failures++;
    } else {
      console.log('\nSELF-TEST PASSED: the rig still sees the PR #155 defect.');
    }
  } else {
    for (const size of sizes) {
      for (const state of states) {
        const r = run({ size, state });
        results.push(r);
        console.log(headline(r));
        console.log('');
        if (r.PAGE_SCROLLS || r.FOOTER_OFFSCREEN || r.stage.OVERFLOWS) failures++;
      }
    }
    console.log(
      failures === 0
        ? 'OK — no page scroll, no stage overflow, footer on screen, in every state measured.'
        : `${failures} state(s) scrolled, overflowed or pushed the footer off screen. Report it; do not patch it from here.`,
    );
    // Last, so `… | sed -n '/^\[/,$p'` gets the whole array and nothing else.
    if (flag('json')) console.log(JSON.stringify(results, null, 2));
  }
} finally {
  if (keep) {
    console.log(`\nStaged fixture kept at: ${stage}`);
    writeFileSync(join(stage, 'README.txt'), `Stylesheets: ${sheets.names.join(' then ')}\n`);
  } else {
    rmSync(stage, { recursive: true, force: true });
  }
}

process.exit(failures === 0 ? 0 : 1);
