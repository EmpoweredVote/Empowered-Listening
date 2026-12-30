import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listeningSchemaColumns } from '@/test/schema-columns';

// ---------------------------------------------------------------------------
// The ended_at migration, read from source.
//
// 🔴 Two locations, on purpose, the same shape `prep-sql.test.ts` and
// `banking-sql.test.ts` use. Applying to the shared production instance is
// Chris's call, and a migration's filename has to follow the version the apply
// assigns (CLAUDE.md), so the SQL is staged outside `supabase/migrations/`
// until then. The search prefers the applied tree and falls back to staging,
// so nothing here needs editing when the apply moves the file.
//
// ⚠ Staging is `docs/superpowers/specs/`, beside the design document, and not
// `.superpowers/sdd/` as those two siblings used. That directory is ignored in
// its entirety (`.superpowers/sdd/.gitignore: *`), so a file staged there
// reaches no reviewer and no CI runner — the older tests pass today only
// because their apply already happened and moved the SQL into the tree.
//
// 🔴 And the same caveat they carry: this pins what the *file* says, not what
// the database does. Reading the column and the constraint back out of the
// catalogue after the apply is the other half, and belongs to the apply.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');

const SOURCES = [
  path.join(REPO, 'supabase/migrations'),
  path.join(REPO, 'docs/superpowers/specs'),
];

/** The text of the newest file, across both locations, that adds the column. */
function source(): { file: string; sql: string } {
  const adds = /ADD COLUMN IF NOT EXISTS ended_at/i;
  for (const dir of SOURCES) {
    if (!existsSync(dir)) continue;
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => adds.test(readFileSync(path.join(dir, f), 'utf8')));
    if (defining.length > 0) {
      const file = path.join(dir, defining[defining.length - 1]);
      return { file, sql: readFileSync(file, 'utf8') };
    }
  }
  throw new Error(
    `No SQL source adds transcript_entries.ended_at. Looked in:\n  ${SOURCES.join('\n  ')}`,
  );
}

const SQL = source().sql;

/** Whole-line `--` comments removed. */
function stripComments(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

describe('the ended_at migration', () => {
  // Anchored on the column, not on the whole file: the comment prose is free
  // to contain the words "not null" and "default", and a bare /NOT NULL/ would
  // also match the ADD COLUMN IF NOT EXISTS on the same line.
  it('adds a nullable ended_at and nothing else to the table', () => {
    expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS ended_at\s+timestamptz/i);
    expect(SQL).not.toMatch(/ended_at\s+timestamptz[^;]*\bNOT\s+NULL\b/i);
    expect(SQL).not.toMatch(/ended_at\s+timestamptz[^;]*\bDEFAULT\b/i);
    // 471 rows across four sittings, and both readers walk an ordered list.
    expect(SQL).not.toMatch(/CREATE\s+(UNIQUE\s+)?INDEX/i);
  });

  // 🔴 A row that fails to insert is gone from the record: writeUtterance
  // swallows its error, so nothing on any surface says a row was lost. The
  // check must permit the unmeasured case, which is every historical row and
  // every future row Deepgram gave no usable offsets for.
  it('permits a NULL end and refuses one before spoken_at', () => {
    // Comments stripped, like every other rule here: the header describes this
    // constraint in prose, and a rule must not be satisfied by its own
    // description.
    const code = stripComments(SQL);
    expect(code).toMatch(/CHECK\s*\(\s*ended_at IS NULL OR ended_at >= spoken_at\s*\)/i);
    expect(code).toMatch(/transcript_entries_ended_at_not_before_spoken_at/);
  });

  it('documents the column', () => {
    expect(SQL).toMatch(/COMMENT ON COLUMN listening\.transcript_entries\.ended_at/i);
  });

  // 🔴 Applying through the Supabase API transliterates non-ASCII: the
  // deployed start_segment and repeat_segment differ from their migration
  // files only because an em-dash in a comment became `--`. Harmless in prose.
  // Inside a literal it would silently rewrite the text this column is
  // documented by, and the apply would no longer match the file it came from.
  // Comments first: prose is full of apostrophes, and every one of them would
  // otherwise open a "literal" that runs to the next apostrophe.
  it('keeps every string literal ASCII, so an apply cannot rewrite it', () => {
    const literals = stripComments(SQL).match(/'(?:[^']|'')*'/g) ?? [];
    // Not vacuous: a migration whose literals all moved into comments would
    // satisfy the filter below while proving nothing.
    expect(literals.length).toBeGreaterThan(0);
    expect(literals.filter((l) => /[^\x20-\x7E]/.test(l))).toEqual([]);
  });

  // The table is already REPLICA IDENTITY FULL and already in the publication
  // (20260423000000), so the column reaches Realtime with no help. Re-adding a
  // table to a publication raises 42710 and would abort the push.
  it('does not touch the publication or the replica identity', () => {
    // Comments stripped: the header explains *why* it leaves both alone, and
    // a match on the prose would be the rule satisfied by its own description.
    expect(stripComments(SQL)).not.toMatch(/ALTER PUBLICATION|REPLICA IDENTITY/i);
  });

  /**
   * 🔴 The apply has to land before this branch merges, and this is the gate
   * that says so — deliberately RED until it has.
   *
   * Three routes now name `ended_at` in SQL, and `writeUtterance` swallows its
   * insert error: a deploy against a table without the column is a sitting
   * whose transcript is never written, with the live panel looking normal
   * throughout and nothing on any surface saying a word was lost. The two
   * reads 500 outright. CI cannot otherwise see this — the workflow is
   * `npm ci / lint / test / build` with no database — and `schema-columns.ts`,
   * written after the `scheduled_at` production 500, is wired into five test
   * files, none of them a transcript route.
   *
   * It clears itself: `listeningSchemaColumns` reads `supabase/migrations/`
   * only, so this passes once the apply has stamped a version and the staged
   * file has moved under it. Red here means the apply has not happened, never
   * that the SQL is wrong.
   */
  it('is applied: ended_at is declared in supabase/migrations', () => {
    expect(listeningSchemaColumns().get('transcript_entries')).toContain('ended_at');
  });

  // A migration whose version is missing from schema_migrations is re-run, and
  // a bare ADD CONSTRAINT aborts that push on 42710 rather than no-opping.
  it('can be re-run without aborting the push', () => {
    const code = stripComments(SQL);
    expect(code).toMatch(/ADD COLUMN IF NOT EXISTS/i);
    expect(code).toMatch(/pg_constraint/i);
  });
});
