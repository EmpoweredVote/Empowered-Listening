# The transcript panel loads the whole debate (#236)

*Short design. Decided with Chris, 2026-12-30.*

## Intent

`TranscriptPanel` has only ever shown the **oldest fifty rows** of a debate.
The route defaults to `limit = 50` with `ORDER BY te.spoken_at ASC`, the panel
calls it once with no query string at all, and nothing in the app has ever sent
the `before` cursor the route provides. A reload of the 2026-12-29 sitting shows
rows 1 to 50 — roughly the first constructive — then whatever arrives live over
the broadcast after the reload, with a hole in between that nothing ever fills.

Row counts for the four sittings in production: **189, 151, 66, 65**. For the
two long ones, most of the transcript has never been readable on a reload. That
includes the 17:13 cross-examination crosstalk #223 is about, most of what #217
has just broken into paragraphs, and the source row of any quoted note past row
50 when a reader comes back to check it.

After this change the panel shows every row of a completed debate.

## Goals

- Every transcript row of a debate is in the panel on a reload, with no hole.
- The fix does not move the cliff — it removes it. Raising `DEFAULT_LIMIT` is
  ruled out on the issue: `MAX_LIMIT` is 200 and a full sitting already makes
  189, so a larger default buys eleven rows.
- The route keeps serving any caller that passes `limit` or `before`.

## Non-goals

- **Paragraph rendering (#217).** PR #235 is open and unmerged by Chris's call;
  this branch does not touch it and does not depend on it.
- **Crosstalk interleaving (#223).** Designed, not approved, not started. This
  issue is sequenced in front of it because #223's whole value lands on the
  surface this breaks, but the two share no code here.
- **The broadcast path, the delay line (#151), or the interim handling (#220).**
  Read path only.
- **Any migration.** Nothing about the schema changes.
- **The moderator review page and the PDF export.** Both already load the whole
  transcript — see Constraints.

## Anti-goals

- Shipping something that still has a row count at which the transcript
  silently truncates. A cap that is merely larger is the failure this is meant
  to end, not a smaller version of it.
- Growing the panel's scroll behaviour. It already juggles auto-scroll, a
  "Back to live" threshold, selection-held suppression (`lib/transcript/auto-scroll.ts`)
  and quoted-note anchoring. Adding a fourth claim on scroll position would be
  a worse outcome than the bug.

## Constraints

- **Two sibling readers of this table already load the whole thing, in
  production.** `app/api/moderator/debates/[debateId]/transcript/route.ts` and
  the PDF export in `app/api/debates/[debateId]/notes/export/route.ts` both run
  `WHERE te.debate_id = $1 ORDER BY te.spoken_at ASC` with **no `LIMIT` at
  all**. The public route's cap is the only one of the three. Serving the whole
  debate is therefore the established pattern here, not a new risk.
- **The route is anonymous by design** — the transcript is a public civic
  record, gated only on the debate existing. The query stays filtered by
  `debate_id`, so it is bounded by the Lincoln-Douglas format: 1920 speaking
  seconds plus banked and bonus time. This is not an unfiltered aggregate on a
  big table.
- **The service-role pool bypasses RLS**, so any gate stays in the SQL. This
  change adds no gate and removes none.
- **`export const runtime = 'nodejs'`** is already on the route and stays —
  `pg` requires it.

## Approaches

**1. Serve the whole debate when no `limit` is given.** ← chosen

The route returns every row for the debate when the caller sends no `limit`,
matching its two siblings exactly. `limit` and `before` keep working for anyone
who passes them, and `MAX_LIMIT` 200 still applies to an explicit `limit`. The
panel's single `fetch` keeps its shape: one request, one response, then
broadcast rows append as they do today.

**2. Page backwards on the `before` cursor.** Rejected, and not on taste — **the
cursor could not have paged backwards as written.** The query is
`WHERE spoken_at < $2 ORDER BY spoken_at ASC LIMIT $3`, which returns the
*oldest* N rows before the cursor, not the N immediately before it. A backwards
pager would fetch rows 1–50, set its cursor to row 1, and get rows 1–50 again,
forever. Making it work needs `DESC` plus a reverse in the client — a route
change either way — and then scroll-anchoring in the panel, against the
anti-goal above, for a transcript bounded at a few hundred rows.

**3. Raise `DEFAULT_LIMIT`.** Rejected on the issue. Moves the cliff eleven
rows.

## The design

- `app/api/debates/[debateId]/transcript/route.ts`: when `limit` is absent, the
  SQL runs without a `LIMIT` clause and returns the debate's rows in full.
  When `limit` is present it behaves exactly as it does today, clamped to
  `MAX_LIMIT`. `before` is unchanged in both cases. `DEFAULT_LIMIT` goes, since
  nothing defaults any more; the doc comment at the top of the file is rewritten
  to say what the route now does, and to say why — a reader who finds an
  uncapped query wants the reason in the file.
- `components/transcript/TranscriptPanel.tsx`: the snapshot **merges with
  whatever has already arrived** instead of replacing it. Today it is
  `setEntries(data.entries)`, so a broadcast row landing between mount and the
  response is dropped; the response is larger now, so the window is wider.
  Rows stay ordered by `spoken_at`. This is my call, not Chris's — flagged as
  such in review.
- 🔴 **The merge key is `(speaker_id, spoken_at)`, never `id`.** A broadcast row
  gets the synthetic id `speakerId-spokenAt` from `finalEntryToRow`, while the
  database row carries a uuid, so the same utterance has two different ids
  depending on how it arrived. Keying on `id` would keep both and render the
  line twice — a duplicated row in place of a dropped one. `final-entry.ts`
  already names that pair as the unique one: one speaker cannot begin two
  utterances at once. Where both exist the database row wins, because it has
  the real id and `confidence_score`.

## What is left to the builder

- Whether the "no `limit`" branch is two query strings or one built
  conditionally. Either is fine; keep the parameter list honest.
- The merge helper's home: inline in the panel, or beside the other transcript
  helpers in `lib/transcript/`. Prefer `lib/transcript/` if it needs a test of
  its own.

## Verification

- A route test — **the first for this route**, which has none today: no `limit`
  returns every row; an explicit `limit` still caps at `MAX_LIMIT`; `before`
  still filters; and an unusable `limit` (`0`, or not a number) falls back to
  all rather than to one row, which is where `parseInt(...) || DEFAULT_LIMIT`
  used to land it.
- A panel-side test that a row arriving between mount and the snapshot response
  survives, rather than being replaced away.
- `npm run lint`, `npm test`, `npm run build` all green, per `.github/workflows/ci.yml`.
