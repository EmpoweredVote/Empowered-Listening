import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Who may end a cross-examination, read from the SQL that decides it.
//
// 🔴 `listening.end_segment` is the gate. The app connects as `postgres`
// through `getPool()` and bypasses RLS, so `lib/debate/end-segment-authz.ts`
// is a mirror for rendering and early refusal and nothing more. The rule
// `end-segment-authz.test.ts` pins is therefore only half of this change; this
// file pins the half that binds.
//
// The same two-location search as `banking-sql.test.ts` and `prep-sql.test.ts`:
// applying to the shared production instance is Chris's call, a migration's
// filename has to follow the version the apply assigns (CLAUDE.md), and so the
// SQL may be staged outside `supabase/migrations/` until then.
//
// 🔴 And the same caveat: this pins what the *file* says, not what the database
// does. `prosrc` read back after the apply is the other half, and belongs to
// the apply.
// ---------------------------------------------------------------------------

const REPO = path.resolve(__dirname, '../..');

const SOURCES = [
  path.join(REPO, 'supabase/migrations'),
  path.join(REPO, '.superpowers/sdd/2026-12-14-cross-examination-end-early'),
];

/** A CREATE (OR REPLACE) of `fn` — a GRANT, REVOKE or DROP naming it is not a definition. */
function definitionOf(fn: string): RegExp {
  return new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+listening\\.${fn}\\s*\\(`, 'gi');
}

/** The text of the newest file, across both locations, that defines `fn`. */
function sourceDefining(fn: string): { file: string; sql: string } {
  for (const dir of SOURCES) {
    if (!existsSync(dir)) continue;
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => definitionOf(fn).test(readFileSync(path.join(dir, f), 'utf8')));
    if (defining.length > 0) {
      const file = path.join(dir, defining[defining.length - 1]);
      return { file, sql: readFileSync(file, 'utf8') };
    }
  }
  throw new Error(`No SQL source defines listening.${fn}. Looked in:\n  ${SOURCES.join('\n  ')}`);
}

/** The newest definition of `end_segment`, whichever file carries it. */
const SOURCE = sourceDefining('end_segment');

/** Its body, from the CREATE to the `$$;` that closes it. */
const BODY = (() => {
  const m = definitionOf('end_segment').exec(SOURCE.sql);
  if (!m) throw new Error('unreachable: sourceDefining already matched');
  const rest = SOURCE.sql.slice(m.index);
  const end = rest.indexOf('$$;');
  return end === -1 ? rest : rest.slice(0, end + 3);
})();

/** Everything inside `IF NOT EXISTS ( … ) THEN` at the top: the authz test. */
const AUTHZ = (() => {
  const start = BODY.indexOf('IF NOT EXISTS');
  const end = BODY.indexOf('RAISE EXCEPTION', start);
  if (start === -1 || end === -1) throw new Error('end_segment has no authorisation block');
  return BODY.slice(start, end);
})();

describe('listening.end_segment authorises a cross-examination by its questioner', () => {
  it('ends the first CX on Negative and the second on Affirmative', () => {
    // Read as one expression so an accidental swap of the two is a failure
    // and not a pair of tests that both pass against a mirrored rule.
    const mapping = AUTHZ.replace(/\s+/g, ' ');
    expect(mapping).toMatch(
      /WHEN 'cross_examination_by_neg' THEN 'negative' WHEN 'cross_examination_by_aff' THEN 'affirmative'/,
    );
  });

  it('compares that against the role of the seat the caller holds', () => {
    expect(AUTHZ.replace(/\s+/g, ' ')).toMatch(/ds\.role = \( SELECT CASE seg\.segment_type/);
  });

  /**
   * 🔴 The clause this replaces. `speaker_id IS NULL` meant "a CX, so either
   * debater" — which is what let the witness end their own cross-examination.
   * If it comes back, the questioner rule above is dead code sitting beside a
   * live `OR` that still says yes to both.
   */
  it('no longer lets a null speaker_id authorise either debater', () => {
    const flat = AUTHZ.replace(/\s+/g, ' ');
    expect(flat).not.toMatch(/ds\.role IN \('affirmative', ?'negative'\)/);
    expect(flat).not.toMatch(/IS NULL/);
  });

  it('still lets the moderator end any segment', () => {
    expect(AUTHZ).toMatch(/ds\.role = 'moderator'/);
  });

  it('still matches the owning seat on debate_speakers.id, never on user_id', () => {
    expect(AUTHZ.replace(/\s+/g, ' ')).toMatch(/ds\.id = \( SELECT seg\.speaker_id/);
  });

  /**
   * Every refusal this function can raise has to match one of the segment
   * route's patterns — `/not authorized/i` → 403, the rest → 409 — or it
   * reaches the moderator as a 500 carrying raw server text, mid-debate
   * (CLAUDE.md). The authz refusal is the one this change touches.
   */
  it('refuses in words the segment route maps to a 403', () => {
    const raises = [...BODY.matchAll(/RAISE EXCEPTION '([^']*)'/g)].map((m) => m[1]);
    expect(raises.length).toBeGreaterThan(0);
    for (const message of raises) {
      expect(message).toMatch(
        /not authorized|cannot (end|start) that segment|invalid sequence|not found/i,
      );
    }
  });

  /**
   * Applying through the Supabase API transliterates non-ASCII. In a comment
   * that is cosmetic; inside a literal it silently rewrites an error message,
   * and a refusal matching none of the route's patterns reaches the moderator
   * as a 500 carrying raw server text, mid-debate (CLAUDE.md).
   *
   * Comments are stripped first — prose is full of apostrophes, and each one
   * would otherwise open a "literal" running to the next one.
   */
  it('keeps every string literal ASCII, so an apply cannot rewrite a message', () => {
    const code = SOURCE.sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const literals = code.match(/'(?:[^']|'')*'/g) ?? [];
    expect(literals.filter((l) => /[^\x20-\x7E]/.test(l))).toEqual([]);
  });
});
