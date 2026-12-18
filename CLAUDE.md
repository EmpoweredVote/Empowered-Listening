# Empowered Listening — working notes

Load the ev-primer skill before writing code; use ev-designer for any UI work.

Conventions that are not obvious from the code and that are expensive to get wrong. Keep this
short; if something needs a page, put it in `.planning/` and link it here.

Empowered Listening is the **Connect** pillar's debate infrastructure: two speakers and a
moderator run a timed Lincoln-Douglas debate, anyone can watch it live, every word is
transcribed and attributed, and the audience takes notes and votes. Identity, tiers and
location come from **ev-accounts** — this repo owns none of that, it reads it.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 · Zustand · `pg` ·
LiveKit (rooms + egress) · Mux (HLS) · Deepgram (transcription) · `@react-pdf/renderer` ·
`@dnd-kit` · `@empoweredvote/ev-ui`. Node 22 is pinned in `.node-version`.

🔴 **This is a Node web service, not a static site, and that is load-bearing.** The rest of the
platform has been folding its backends into the ev-accounts engine to kill always-on Render
services (Focused Communities, Civic Spaces slice assignment). Listening cannot follow: it holds
LiveKit rooms open, runs server-authoritative timers, keeps a Deepgram worker subscribed to live
audio tracks, and drives Mux egress. Request/reply consolidation does not fit any of that.

## The database is not reachable the way other EV apps reach it

🔴 **PostgREST only exposes the `public` schema, and this app's data is in `listening`.** So
`supabase.from('…')` does not work here. Every read and write goes through a route handler using
`getPool()` (`lib/db/pool.ts`), which connects as `postgres`, or through one of the
`SECURITY DEFINER` RPCs in `supabase/migrations/`.

🔴 **The service-role pool bypasses RLS, so a gate that lives only in a policy is not a gate.**
Put the condition in the SQL. `app/api/debates/[debateId]/stream` and `observer-snapshot` both
carry an explicit `AND status IN ('live','completed')` for exactly this reason — the policy
behind them is real but the pool never consults it.

🔴 **Client EXECUTE on the `listening` RPCs is revoked, on purpose** (migration
`20260617000000`). A June 2026 audit found them callable by `anon`/`authenticated` over
`POST /rest/v1/rpc/<fn>` while trusting a caller-supplied user id — an IDOR. They are invoked
server-side only. The one deliberate exception is
`listening.current_user_is_participant`, which RLS policies call during evaluation and which
must stay callable. Do not "fix" a permission error by granting EXECUTE back.

**Never run an unfiltered aggregate on the big tables in production.** This app shares the
`kxsdzaojfaibhuzmclfq` instance with Treasury Tracker, Essentials and Transparent Motivations,
on a small compute size with a daily Disk IO budget (ev-cto decision 0038).

🔴 **Name a migration after the version the apply assigned, not a round number.** Applying
through the Supabase API or the dashboard stamps the version at apply time, and
`supabase db push` matches local filenames against `supabase_migrations.schema_migrations` —
a file whose version is missing from that list reads as pending and is re-run. So the filename
follows the apply, not the other way round: `20261120150208_backfill_quoted_note_times.sql`.
Three older `listening` migrations still carry round numbers that do not match what is
deployed; all three are safe to re-run, which is why they have been left alone.

🔴 **Applying through the API transliterates non-ASCII, so no string literal may contain
any.** The deployed `start_segment` and `repeat_segment` differ from the files that created
them because an em-dash in a comment arrived as `--`. In prose that is cosmetic — and it is
why a file-against-`prosrc` diff shows changes nobody made. Inside a literal it would
silently rewrite an error message, and a refusal matching none of a route's patterns comes
back as a 500 with raw server text on the rail in a live debate. Keep 🔴 and em-dashes in
comments; keep every `RAISE EXCEPTION` and `COMMENT ON` string ASCII.
`lib/debate/banking-sql.test.ts` enforces this for one migration and is the pattern to copy.

**Make a new function `CREATE OR REPLACE` too.** A migration whose version is missing from
`schema_migrations` is re-run, and a plain `CREATE` aborts that push on `42723` rather than
no-opping. `OR REPLACE` does not spare it the revokes: a function that did not exist before
is still newly created, and a newly created function grants `EXECUTE` to `PUBLIC`.

## Identity: two issuers, and the wrong one fails silently

🔴 **A member's id is NOT the token's `sub`.** Since the WorkOS AuthKit cutover (ev-accounts
decision 0002) two issuers are accepted. Supabase `sub` is the internal UUID; **WorkOS `sub` is a
WorkOS id (`user_01…`) and the internal UUID travels in `external_id`.** Every `listening` row is
keyed on the internal UUID.

| layer | what to use |
|---|---|
| route handlers | `verifyToken(bearer)` → `userId` (`lib/auth/jwks.ts`) — never read `sub` off the payload |
| client | `userIdFromToken(token)` (`lib/auth/user-id.ts`) — `external_id` first, then `sub` |

**A mismatch surfaces as missing data, not as an auth error.** `useUserRole` compares the client
id against `debate_speakers.user_id`; get it wrong and a speaker is silently classified as an
observer, loses their rebuttal checklist, and sees no error anywhere — while the server would
still accept their writes. That bug shipped once and is fixed; keep the two layers in step.

**The browser Supabase client is anon-key only** (`persistSession: false`, nothing calls
`realtime.setAuth()`), so `auth.uid()` is always null in the browser and the `auth.uid()`-based
RLS policies are dormant by design. If you ever hand that client a user token, those policies
need to resolve identity the issuer-aware way first, or they will match nothing.

🔴 **The access token lives in page memory only — never in localStorage or sessionStorage**
(security audit F6-04). `lib/auth/client-session.ts` holds it; it comes from the accounts API's
httpOnly cookie (`/auth/session`) only. A `#access_token=` in the address is stripped and never
used (audit F6-05: it would sign the visitor into whoever made the link). Start-up deletes the
`ev_token` key older builds stored. Read it with `useSession()` and call APIs with `authFetch`,
which renews on a 401 and retries once. Only a 401 from the session check
signs anyone out; a 5xx or network failure keeps the token. Do not add a storage read back.

**Local sign-in needs no setup.** Under `next dev`, "Log in" opens `/dev-sign-in` (ev-ui
`DevSignIn`) and the browser reaches the accounts API through `/dev-accounts-api`, a dev-only
proxy that stores the sign-in cookie for localhost. Both are `*.dev.ts(x)` files, which
`pageExtensions` in `next.config.ts` makes routes only on the dev server — a production build
does not contain them. The browser's accounts-API base is `lib/auth/accounts-api.ts`; do not
name the host anywhere else.

## Debate rules that are fixed

**`lib/debate/segments.ts` is canonical.** Seven Lincoln-Douglas segments, 1920 speaking seconds
(32 min), plus `LD_PREP_TIME_SECONDS` of 4 minutes. Do not re-derive the schedule anywhere else;
display names are looked up from `LD_SEGMENTS`, not stored per row.

🔴 **A cross-examination ends on the questioner's word.** The first CX is Negative's to end
early, the second is Affirmative's, and the moderator may end either; the witness's control is
**absent**, not present and refusing. The rule is keyed on `segment_type` through
`cxQuestionerRole` (`lib/debate/segments.ts`), **never on `speaker_id IS NULL`** — that is what
it used to key on, and reading the shared floor as "either debater" let the witness cut their
own cross-examination short (found in the sitting of 2026-12-14). The gate is
`listening.end_segment` (migration `20261215015042`); `lib/debate/end-segment-authz.ts` is the
rendering copy and `app/api/debates/[debateId]/segments/[segmentId]/route.ts` the early refusal.
All three change together, and if they disagree the SQL wins.

🔴 **The moderator clause is checked first, and in a two-person debate that gives the chair the
button during their own cross-examination.** A chair who also debates holds two seats —
`debate_speakers` has no unique constraint on `(debate_id, user_id)` — so the moderator clause
matches and returns before the questioner clause is reached. The witness-chair can end a CX in
which they are being questioned, which is the shape the rule above exists to prevent. **It is
left that way on purpose** (*Chris*, 2026-12-15): a two-person sitting has exactly one chair, so
a rule that stripped their control mid-CX would leave a stuck debate with nobody able to end it.
Final say outranks the narrowing. Ranking the seats so the questioner rule wins was considered
and rejected for that reason. `end-segment-authz.test.ts` pins the behaviour, so a future
"fix" has to be a decision rather than a tidy-up.

**The gap between segments is a per-debate setting**, `listening.debates.between_segments`,
typed as `BetweenSegments` in the same module. `none` — the server starts the next segment the
moment one ends (`advanceToNextSegment`, `lib/debate/end-segment-flow.ts`). `moderator` — the gap
lasts as long as the moderator takes. `prep` — the speaker whose turn is next may first claim
prep from their own pool. The moderator's Start is available under all three, so the advance
under `none` is a convenience and never the only way forward.

**Timers are server-authoritative.** Clients render, they never enforce. The target is under
200ms variance across connected clients, and the 4-state visual (normal / warning / red_mode /
expired) must look identical on every surface.

🔴 **A path that writes `listening.debates.status` guards it in the `WHERE` clause, and takes
that row last.** `start_segment`'s trailing `UPDATE … SET status = 'live'` was unconditional, so
a Start landing after the idle watcher, `endDebate` or the expiry timer had finished a debate put
it back to `live` — with its LiveKit room, Mux stream and Deepgram worker already torn down,
which is the billing leak the watchers exist to prevent arriving from the one direction they
cannot see. The 409 the segment route raises in front of it narrows that race and cannot close
it: `d.status` is read on one statement and the RPC runs on a later one, under a later snapshot —
and the pool bypasses RLS, so the gate has to be in the SQL. It is now
`WHERE id = $1 AND status IN ('scheduled','live')` with `IF NOT FOUND THEN RAISE`
(migration `20261204072016`), the same shape as `endDebate`'s guarded write and the idle
watcher's guarded cancel. Under READ COMMITTED an UPDATE that blocks on a concurrently-updated
row re-evaluates its `WHERE` against the new version, and the `RAISE` rolls back everything the
function did before it.

🔴 **Do not reach for `SELECT … FOR UPDATE` on the debates row instead.** `20261204070551` did,
and it deadlocks: `end_segment` takes `FOR UPDATE` on the *segment* and then runs
`UPDATE listening.debates SET status = 'completed'` in the same transaction — an `UPDATE` takes a
row lock exactly as `FOR UPDATE` does — so **the established order is segments → speakers →
debates**, and the debate row goes last. A debates-first lock closes a cycle with it in an
ordinary sitting: a Start on segment A holds the debate row and then wants segment B through the
completion loop, while the expiry timer ending B holds B and wants the debate row. `endDebate` is
not a counter-example and does not set the order either way — its two statements are separate
`pool.query` calls, so it never holds both at once. 🔴 **When checking a claim like this, grep for
`UPDATE listening.debates`, not just `FOR UPDATE`.** That is exactly how the deadlock got written.

🔴 **Every `RAISE EXCEPTION` in that family has to match one of the segment route's patterns** —
`/not authorized/i` → 403, `/cannot (end|start) that segment|invalid sequence|not found/i` → 409.
Anything else reaches the moderator as a 500 carrying raw server text, mid-debate — and that
includes Postgres's own `deadlock detected`, which is the other reason the lock order above
matters. This is the same hazard as the ASCII rule earlier, from the other end: that one is about
an apply rewriting a message, this one about producing an unmatched message in the first place.
`lib/debate/start-segment-debate-lock.test.ts` checks every message the function can raise.

🔴 **Every `RAISE EXCEPTION` in that family has to match one of the segment route's patterns** —
`/not authorized/i` → 403, `/cannot (end|start) that segment|invalid sequence|not found/i` → 409.
Anything else reaches the moderator as a 500 carrying raw server text, mid-debate. This is the
same hazard as the ASCII rule above, from the other end: that one is about an apply rewriting a
message, this one about writing an unmatched message in the first place.
`lib/debate/start-segment-debate-lock.test.ts` checks every message the function can raise.

**Speaker and moderator UIs are desktop-only in v1.** On `/join/(speaker|moderator)/…`,
`middleware.ts` sets an `x-mobile-gate: 1` header for a phone or tablet — it does not redirect,
the gate renders inline on the same page. Observers are not gated; `/debates/[debateId]` is fully
anonymous and has no auth at all.

🔴 **Every page renders per request, on purpose (audit F6-03).** `middleware.ts` runs on every page
(not `/api`, not static files) and sends a script CSP with a fresh nonce; Next stamps that nonce on
its inline scripts only while rendering a request, so the root layout calls `connection()`. A page
prerendered at build time would carry no nonce and, once the policy is enforced, would not run.
The policy and the report-only → enforced switch (`SCRIPT_CSP_ENFORCED`) are in
`lib/security/script-csp.ts`. A new origin the browser calls must be added to its lists.

## Routes and runtime

**`export const runtime = 'nodejs'` is required** on any route importing `@livekit/rtc-node`
(native bindings), `pg`, or `@react-pdf/renderer`. Seven routes carry it today. Omitting it on a
new route that touches those gets you an edge-runtime failure at build or first request.

**`lib/env.ts` is fail-fast Zod** — a missing `MUX_TOKEN_ID` or `DEEPGRAM_API_KEY` refuses to
boot the server rather than failing at debate start. `WORKOS_ISSUER` and `WORKOS_JWKS_URL` are
deliberately *not* in that schema; they are read straight from `process.env`, so a typo in one
fails at verify time, not at boot.

## Known gaps — do not mistake these for bugs

- 🔴 **LiveKit is on a free year of Scale, and the free year is a billing cliff.** The Startup
  Program was redeemed in mid-December 2026: $17,000 of credits across LiveKit Cloud and
  Inference, and the $500/mo plan fee waived for twelve months. 🔴 **This removed the only hard
  protection the account had.** On the free Build tier, exceeding the allowance failed closed
  with a 429 and no charge was possible; Scale makes every limit a soft threshold, and
  LiveKit's own approval email says the card on file "keeps your agents running if you exceed
  your credits." **The risk is a date, not a volume.** One debate is about $0.68 of recording
  at Scale rates, and even an egress wedged 24/7 for a year lands under the credit pool — but
  twelve months after redemption the credits expire and the plan renews at **$500/mo plus
  metered usage** unless somebody cancels. **Cancel by ~2027-11-12**, a month before the
  earliest possible cliff of ~2027-12-11. ⚠ **The exact redemption date is unconfirmed** —
  read it off the LiveKit billing page and pin it here, in `.planning/STATE.md`, and on the
  tracking issue. Do not let the promo code into this repo or any commit. Two questions still
  open with LiveKit: whether the subscription auto-renews at $500, and whether a spend cap can
  be set at all.
- ✅ **The live Mux pipeline is verified** (2026-11-17). LiveKit egress → RTMP → Mux → HLS
  works end to end: Mux reported `active`, and `stream.mux.com/<playback_id>.m3u8` served four
  renditions up to 720p. The free plan was never the blocker — this note previously claimed it
  was. Still open: whether `latency_mode` should be `reduced` or `low`.
- 🔴 **An egress outlives its debate unless something stops it.** LiveKit will happily keep
  compositing an empty room and billing for it; one ran 6h18m here. `teardownDebateMedia`
  (`lib/debate/teardown.ts`) is the only correct way to release egress, the Mux stream and the
  transcription worker — call it from any new path that ends a debate, rather than stopping one
  of the three inline. `sweepOrphanedEgress` is the backstop. It runs whenever a segment
  starts, and — since `lib/debate/egress-sweep-watch.ts` — every five minutes on a timer,
  because the segment-start trigger fires at the one moment it is least needed and could
  otherwise wait days. `EGRESS_SWEEP` is its switch (`1` on anywhere, `0` off in production);
  unset means production only, the same shape as `SEGMENT_EXPIRY`. It **is** registered in
  ev-infra with `sync: false` (verified 2026-12-11), so the escape hatch is real: set the
  value in the Render dashboard.
  An abandoned debate is now ended server-side: `lib/debate/abandon-watch.ts` polls
  LiveKit presence and cancels a `live` debate whose room has been empty of speakers
  and moderator for two minutes. Observers hold no LiveKit seat and so never keep a
  debate alive, by design. `sweepOrphanedEgress` remains the backstop for the case
  that watcher cannot see — an egress whose debate row never said `live`.
  🔴 **A new way for a person to join a debate room must write a
  `debate_speakers.livekit_identity` row.** The watcher counts only identities from
  that column, because a room also holds the transcription worker and the egress
  recorder, and counting those meant no room was ever empty and nothing was ever
  ended. The count is therefore an allowlist, and a human who joins without a row
  is invisible to it — the room reads empty and the watcher cancels a debate with
  people still in it. Today this is closed by construction: `mintToken` has exactly
  two call sites, and the one that serves people reads `identity` straight out of
  that column. Keep it that way, or widen the allowlist in the same commit.
- ✅ **Segments expire on the server** (`lib/debate/expiry-registry.ts`), not in the
  moderator's tab. One `setTimeout` per active segment, re-armed at boot from
  `instrumentation.ts` because a deploy drops them all. A segment ends at `end_time`
  plus whatever is left of the speaker's bonus pool; one with no speaker ends at
  `end_time`. The client hook that drove this is gone — clients render, they never
  enforce.
  🔴 **Every path that changes a segment's `end_time` has to re-arm the timer.**
  Today that is segment start, repeat, and the end of prep (prep start cancels).
  Miss one and the segment either never expires or expires on a deadline that no
  longer applies — and neither failure is visible until a sitting. The timers are
  in memory on a single instance, the same caveat as the abandon watcher, and
  gated by `shouldRunSegmentExpiry` for the same reason — except that this one
  needs nothing but the database, which a local checkout against the shared
  instance already has, so it would end segments in a real debate. `SEGMENT_EXPIRY`
  is its switch (`1` on anywhere, `0` off in production); unset means production only.
  🔴 **The idle clock** (warn a debate with no clock running for ten minutes, end it two minutes
  later if nobody answers; a stretch of quiet that has already been answered is asked again after
  fifteen minutes of *continuous* quiet, not ten — a press is evidence, and it never escalates)
  has its own switch, `IDLE_WATCH`, same three states — and it is **not
  `ABANDON_WATCH`**: that one fails safe without LiveKit credentials, this one needs only the
  database, so `ABANDON_WATCH=1` on a staging box must never cancel real sittings. 🔴 **The two
  are not independent, though.** The idle clock runs *inside* the abandon watcher's pass, so
  `IDLE_WATCH` is necessary and not sufficient: `ABANDON_WATCH=0` — the mid-sitting escape hatch —
  silently stops the idle clock as well, i.e. the half that has twice cost a month's media budget.
  Turn off the narrower one. Neither switch gates the boot-time clear of stale deadlines, which
  runs unconditionally. Registered in ev-infra with `sync: false` (verified 2026-12-11).
- ✅ **The observer transcript is deliberately late, and that is the fix, not the bug**
  (#151). An observer's picture arrives by HLS five to thirty seconds behind the room
  while the transcript broadcast arrives in under a second, so the page used to show a
  rebuttal before the viewer watched it delivered. `/debates/[debateId]` now holds every
  broadcast message for exactly as far behind as the picture is — measured from Mux's
  `EXT-X-PROGRAM-DATE-TIME`, not guessed — and the segment timeline and a new note's
  timestamp read the same playhead.
  🔴 **The hold is `usePlaybackOffsetMs`, a context whose default is 0, and that default
  is the whole reason the speaker cockpit still works.** `DebateRoom` mounts no provider,
  so the delay line is a pass-through there; speakers and the moderator are on WebRTC and
  hear the words as they are said, and delaying their transcript would cost the rebuttal
  checklist its point. Do not give the context a non-zero default, and do not "simplify"
  the offset into a module-level value like `serverNow()` — it is per-surface on purpose.
  🔴 **A message is held from when it ARRIVED, never from its `spoken_at`.** Since #138 a
  row is stamped when its utterance *started* but broadcast when it *ended*, up to fifteen
  seconds later; releasing on `spoken_at` puts a whole paragraph on screen as its first
  word is heard, which is the same spoiler in smaller type.
- ✅ **A debate that was scheduled and never run is given up on after a day**
  (`lib/debate/stale-scheduled-watch.ts`, hourly, plus one pass at boot). It goes through
  `endDebate(id, 'cancelled')` — there is one ending, and a never-started debate is the case
  where writing a second one looks harmless, because it holds no egress, no Mux stream and no
  worker for as long as that stays true. `STALE_SCHEDULED_SWEEP` is its switch, the usual three
  states; it needs nothing but the database, so an undeployed checkout would cancel real
  debates. 🔴 **Its day is not the landing page's three hours**, and the two must not be
  collapsed: `splitForLanding` stops *advertising* a debate nobody started, which is reversible
  and costs a late moderator nothing, while this ends the row. Cancelling at three hours would
  take a sitting away from people who are merely running late.
- ✅ **The bonus pool actually depletes.** `debate_speakers.bonus_time_seconds` is the
  pool; `listening.end_segment` charges a segment's overrun against it under a row
  lock, and `repeat_segment` hands the charge back when a take is discarded. Before
  that it was never written at all — `consume_bonus_time` existed and nothing called
  it — so a speaker who burned all 60 seconds in segment 1 started segment 2 with a
  fresh 60.
  🔴 **A path that touches a segment's clock has to answer two questions, and
  they have different answers.**

  **Does it stop a clock?** Then it charges through
  `listening.charge_segment_overrun`. Four things do: `end_segment`,
  `start_segment` (which completes any still-active segment inline),
  `pause_segment`, and `endDebate` (`lib/debate/end-debate.ts`, which closes
  whatever was running when a debate is ended or abandoned). The third slot used
  to name `start_prep_time`, which no longer exists; `pause_segment` took it
  because a reviewer caught it stopping a clock for free, and `endDebate` was
  caught the same way — both are the "next path" this note warns about, found in
  the wild, twice.

  **Does it *complete* a segment?** Then it also banks through
  `listening.bank_unused_segment_time` — half of whatever was left on the clock,
  floored, to that speaker's pool. Only two do: `end_segment` and
  `start_segment`'s completion loop. 🔴 **`pause_segment` deliberately does
  not**, and that asymmetry is the whole reason banking is a sibling function
  rather than a branch inside `charge_segment_overrun`: pause stores the entire
  unused remainder in `paused_remaining_seconds` and `resume_segment` hands it
  back, so crediting half of it as well pays the speaker twice per pause,
  without limit.

  `repeat_segment` is the inverse of both: it refunds `bonus_seconds_used` in
  full, and claws back banked time with `LEAST` against what is still in the
  pool — never `GREATEST(0, pool - banked)`, which forgives the unpayable
  remainder while zeroing the counter and breaks the equality permanently.
  `resume_segment` charges nothing, because the pause already settled it.

  The charge is on the transition out of `active`, and both counters accumulate
  rather than being assigned, so one take can be charged twice and a repeat
  still reverses the whole of what it cost. Per debater:

      bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used)
          = 60 + SUM(banked_seconds)
      prep_time_seconds  + SUM(prep_pool_seconds_used)
          = 240

  🔴 **That equality is an accounting check, not a fraud detector**, and it is
  worth knowing which before reaching for it. It proves every second a debater
  holds was either granted at the start or recorded as banked. It does *not*
  prove the banking should have happened: a moderator repeating a segment the
  debater has already spent the bank from mints thinking time without bound, and
  the equality stays exact at every step. A debater cannot reach it, and a
  moderator who wants to can already repeat a segment forever. See
  `docs/superpowers/specs/2026-12-03-automatic-prep-and-banking-design.md` §2.7
  for the worked cycle and the condition to revisit it — anything judged.

  🔴 **A bonus pool above 60 is normal now.** It extends how long the server
  lets a segment run, because `expiryTimestamp` is `end_time + bonus`, so a
  seven-minute overrun on a 2AR means reading `banked_seconds` before looking
  for a bug.

  `listening.charge_prep` is to prep what `charge_segment_overrun` is to a
  segment: the one place either pool is debited. Prep is taken *between*
  segments and never mid-speech, so it stops no running clock; what ends it is
  `end_prep`, `start_segment` (`I'm ready`), `repeat_segment` and `endDebate`,
  and all four charge through it.
  🔴 **The moderator can pause a prep** (`pause_prep` / `resume_prep`, #163),
  and the pause is charged to nobody. A paused prep is still a prep — the row
  stays `upcoming` with `prep_started_at` set — so all four of those paths
  still find it; `charge_prep` measures to `COALESCE(prep_paused_at, NOW())`,
  which is why none of them needed changing. Resume shifts `prep_started_at`
  and the force-end floor forward by the pause and re-arms the force-end timer;
  pause cancels it. A client clock reads elapsed prep through `prepElapsedMs`
  (`lib/debate/prep-charge.ts`), never `now - prep_started_at`.
- ✅ **`/moderator/*` is gated in the layout — not in middleware, and it cannot be.** This app
  holds its JWT in page memory and sends it as a bearer header, and the sign-in cookie belongs
  to the accounts API's domain, so `middleware.ts`, which sees only this app's cookies and
  headers, never learns who is asking. `app/moderator/layout.tsx` wraps
  every moderator page in `ModeratorGate`, which asks `GET /api/moderator/me`.
  🔴 **That gate is a rendering decision, not a security boundary.** The real one is
  `requireModeratorFromRequest` on each API route. The moderator pages render no debate data
  server-side on purpose: they used to, and because the observer route is anonymous by design a
  debate id is effectively public, which bought anyone a full transcript with every
  pre-correction original, or every speaker slot id — and a slot id *is* the capability to claim
  that seat. A real server-side gate would mean moving the token to a cookie, which brings CSRF
  into scope. That is an architectural change, and nothing's safety depends on it.

## Planning

This repo uses the GSD workflow in `.planning/` — `ROADMAP.md` at the top, then
`phases/NN-name/` with `NN-RESEARCH.md`, `NN-MM-PLAN.md`, `NN-MM-SUMMARY.md` and
`NN-VERIFICATION.md`. **`STATE.md` is the accurate record of where things are**; the progress
table in `ROADMAP.md` has drifted before. Read the relevant phase's research and context docs
before changing an area — they record *why*, which is the expensive part to re-derive.

## Real data, current code

Volunteers and designers: build on live public data, never on invented data. Invented data in a
component becomes rework for whoever merges the PR.

- **Fetch through the existing hooks and route handlers.** Never type real-looking names,
  numbers, dates, quotes or IDs into a component, not even as placeholders. Interface copy is
  fine.
- **If a request fails, say so and stop.** Report the URL and status. Do not swap in invented
  data.
- **Data no API serves yet** goes in one module under `mocks/`, shaped like the response,
  starting with `// Stands in for: GET /api/<route> — not yet served by the API`. List it in the
  PR under "Data this needs from the API".
- Account and user data is off-limits for design work; mock signed-in states.
- **Start from current `master`:** `git fetch origin && git switch -c <branch> origin/master`.
  **The default branch is `master`; there is no `main`**, so `origin/main` fails. Work lands by
  PR, never by a direct push.
- Use `@empoweredvote/ev-ui` components instead of copying or restyling them.

🔴 **A local clone goes stale fast, and a stale snapshot is the most expensive mistake available
here.** Committing an old working directory onto current `master` produces no conflicts and
silently reverts other people's fixes. Branch from `origin/master` every time; if you have been
away, rebase and handle conflicts *as conflicts*.

## CI

One workflow, `.github/workflows/ci.yml`, job name `build`: `npm ci`, `npm run lint`,
`npm test`, `npm run build`. All four must pass. Dependabot patch and minor updates auto-merge.

🔴 **A `package-lock.json` regenerated on Windows fails CI.** `npm install` and `npm update`
here drop the hoisted `@emnapi/runtime` that `@img/sharp-wasm32` needs — Windows never selects
that optional sharp binary — and the Linux runner then refuses the tree with `Missing:
@emnapi/runtime@… from lock file`. A local `npm ci` passes, being the same platform, so the
lockfile looks clean right up until the push. Take dependency bumps from Dependabot PRs, which
are generated on Linux; by hand, generate the lockfile in WSL or a container. Hit on
2026-11-20 clearing Dependabot alert 52.

## Render settings live in ev-infra

This repo's Render service is managed by the Render Blueprint in
[`EmpoweredVote/ev-infra`](https://github.com/EmpoweredVote/ev-infra) (`render.yaml`).

- Build and start commands, rewrites, headers, custom domains, plans, cron
  schedules and build filters change **only through a PR to ev-infra**. Render
  syncs its `main` branch automatically.
- A setting changed in the Render dashboard is **undone on the next sync**.
- Env var **values** are the exception: set them in the Render dashboard. Add a
  new variable's name to ev-infra (with `sync: false`) so the record stays complete.
- Do not add a `render.yaml` to this repo. Render does not read it.
