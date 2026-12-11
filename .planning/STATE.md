# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-04-19)

**Core value:** Two speakers and a moderator can run a fair, accountable structured debate that any connected observer can watch live, with a permanent and searchable transcript produced automatically.
**Current focus:** The product runs.  A full Lincoln-Douglas debate has been run end to end on production, with the server owning the clocks, the bonus pool and the recording.  Work has moved off the GSD phase cadence and onto spec → plan → PR in `docs/superpowers/`; Phase 5's remaining checks are observer-side and small, and Phase 6 stays deferred on badges.  The live question now is whether a **two-person** debate — the moderator taking a side, shipped 2026-12-10 — survives a real sitting.

## Current Position

Phase: 5 of 6 (Notes) — code complete, verification substantially done, four checks outstanding
Plan: 05-01 … 05-05 all delivered; `05-05-SUMMARY.md` not written
Status: **Two sittings have now run** (2026-11-18 and 2026-12-02, both recorded in `05-UAT.md`).  The 2026-12-02 sitting closed three checks that had never run in the app's history — **B0** the bonus pool depleting in the database, B2 server-side expiry (29ms from `end_time`), B3 the pool not refilling between segments — and confirmed egress → Mux end to end, transcript grouping and quoted-note anchoring.  🔴 **That first one was written here as "B1" until 2026-12-11 and is not B1**: B1 is the bonus-time transition *render* (issue #69), a browser-side check nobody has run.  It is now `B0` in `05-UAT.md`.  What is left of 05-05 Task 3 is **observer-side and small**: a signed-in non-participant's flat notes list (checks 2 and 5's observer half), the rebuttal checklist present for *both* speakers and absent for the moderator (checks 1 and 3 — only one speaker seat was filled), a clean console across three tabs for a whole debate (R2), and Export PDF opened once (never re-run after the grouping fix).  None of it is blocked; all of it needs a third person in the room.

Since then the work has not been phase-shaped.  Between 2026-11-29 and 2026-12-10 the repo took the security audit findings (F6-03, F6-04, F6-05, F6-08), rebuilt the speaker surface as the cockpit, replaced claimed prep with automatic prep plus time banking, added three server-side watchers, shipped a landing page, sign-in and the moderator dashboard/scheduling/lobby, and made two-person debates possible.  Each landed as a spec and plan under `docs/superpowers/`, not as a GSD plan under `.planning/phases/`.  **That is the actual working rhythm now** — a reader coming here for "what is being built" should look at the specs directory and the PR list, and treat the phase table as the record of how the foundation was laid.

Last activity: 2026-12-10 — #177 (two-person debates: the moderator can take a side) merged as `7ce84c7`, deploy `dep-dcd61hvlk1mc73d5uqjg` live 08:21:51Z.  1123 tests passing.  Preceded by #174 (landing, sign-in, moderator dashboard, scheduling, lobby), #175 (the two-person design spec) and #176 (stop tracking the generated `AGENTS.md`).

Progress: [█████████████████████████] Phases 1–4 — [██████████████████████░░░] Phase 5 (four observer-side checks left) — [░░░░░░░░░░] Phase 6 (deferred on badges)

## Performance Metrics

*Never maintained — the counters below have read zero since the project began, through five phases and 177 PRs.  Read the PR list for velocity; do not read this table.*

**Velocity:**
- Total plans completed: 0
- Average duration: —
- Total execution time: 0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| - | - | - | - |

**Recent Trend:**
- Last 5 plans: —
- Trend: —

*Updated after each plan completion*

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Init]: Schema name is `listening` (onboarding doc 2026-04-19 is authoritative over Feb architecture doc)
- [Init]: All writes to `listening` schema use pool.query() or SECURITY DEFINER RPCs — PostgREST does not expose non-public schemas
- [Init]: SSO only via accounts.empowered.vote; JWT verified ES256 via JWKS; never set SUPABASE_JWT_SECRET
- [2026-08-27 / PR #18]: verifyToken accepts two issuers (ev-accounts decision 0002) — Supabase ES256 (aud 'authenticated', userId from sub) and WorkOS AuthKit RS256 (no aud claim, requires role='authenticated', userId from external_id and NEVER the WorkOS sub).  Unset WORKOS_CLIENT_ID disables the WorkOS branch.  WORKOS_ISSUER and WORKOS_JWKS_URL are optional overrides read straight from process.env; they are not in the lib/env.ts Zod schema, so a typo fails at verify time rather than at boot
- [Init]: Speaker/moderator UI is desktop-only in v1; mobile attempts get clean rejection message
- [01-01]: FK references use auth.users(id) per architecture doc v3 (onboarding doc example uses public.users — architecture doc wins for v1)
- [01-01]: fallacy_flags and summary_checks excluded from v1 foundation — deferred to Phase 7/8 feature implementation
- [01-01]: Stub migration files (empty SQL) required for shared-instance CLI history alignment — 116 stubs created for existing EV platform migrations
- [01-01]: Moderator UPDATE RLS policies deferred to Phase 2 SECURITY DEFINER RPCs; service role handles all writes in Phase 1
- [Arch]: Switched from Cloudflare Workers/Stream/R2 to Render/Mux/S3 — empowered.vote DNS is on AWS/GoDaddy, incompatible with Cloudflare Workers custom domains
- [01-02]: Switched from Cloudflare Stream/R2/Workers to Mux/S3/Render — empowered.vote DNS on AWS/GoDaddy is incompatible with Cloudflare Workers custom domains
  - [01-03]: EV-UI fallback tokens used directly in tailwind.config.ts — @empoweredvote/ev-ui preset not imported
  - [01-04]: jose createRemoteJWKSet with algorithms: ['ES256'] enforced — prevents algorithm confusion attacks (still true per branch after decision 0002: the Supabase branch pins ES256 and the WorkOS branch pins RS256; the unverified decodeJwt is used only to pick a branch, and each branch re-checks `iss` strictly)
  - [01-04]: Desktop gate passes x-mobile-gate: 1 header (not redirect) — inline gate on same page per decision
  - [01-04]: assertBypassSafe() called at layout module level — runs at startup, not per-request
  - [01-04]: SessionProvider uses localStorage (ev_token) + cookie-based silent renewal via api.empowered.vote
  - [01-04]: account_standing checked in server components via x-user-id header — not in middleware (avoids per-request outbound API call on every route)
  - [02-02]: LIVEKIT_* env vars are optional() in Zod schema — prevents startup failures in dev environments without LiveKit configured
  - [02-02]: mintToken must await toJwt() — livekit-server-sdk v2 made toJwt() async; unwrapped Promise is rejected as malformed by LiveKit
  - [02-02]: setMicPermission uses updateParticipant (not mutePublishedTrack) — canPublish revocation auto-unpublishes all tracks, no track SID needed
  - [02-01]: paused_remaining_seconds stores main-timer snapshot; end_prep_time restores faithfully (not full reset)
  - [02-01]: start_segment enforces sequence order — target must be 1 (no completed) or max(completed)+1 per DEBATE-04
  - [02-01]: Remote migration timestamp ordering requires --include-all flag when Phase 2 migrations predate new remote stubs
  - [02-03]: JWT role claim extracted from app_metadata.roles first, top-level roles as fallback — Supabase standard is app_metadata.roles
  - [02-03]: Client-side role gate in CreateDebateForm (UX only); API always server-side protected; /moderator/* middleware deferred to follow-up
  - [02-03]: title and topic set to same value in createDebate (v1 known simplification)
  - [02-03]: NEXT_PUBLIC_APP_ORIGIN added to lib/env.ts as optional URL for share-page link generation
  - [02-04]: VideoTrack takes trackRef?: TrackReference; useTracks([Track.Source.Camera]) returns room-wide list, filter by participant.identity per tile
  - [02-04]: @livekit/components-styles imported in DebateRoom.tsx directly — not in globals.css; works because DebateRoom is a client component
  - [02-04]: Slot claim uses conditional UPDATE WHERE user_id IS NULL for atomic race-condition-safe claim
  - [03-01]: MUX_TOKEN_ID + MUX_TOKEN_SECRET required (z.string().min(1)) in env.ts — fail-fast at boot, not at debate start
  - [03-01]: Stream endpoint auth uses inline verifyToken (snapshot/route.ts pattern) — no new auth helper needed
  - [03-01]: Dynamic imports used in segment route for egress path — lazy loading keeps hot path free of egress import cost
  - [03-01]: reconnect_window: 0 on Mux live stream — prevents phantom reconnection after debate ends
  - [03-01]: Belt-and-suspenders idempotency: DB livekit_egress_id null check + listEgress({active:true}) before startRoomCompositeEgress
  - [03-01]: mux_stream_key nulled immediately after egress starts — RTMP ingest credential does not persist in DB
  - [03-01, SUPERSEDED 2026-11-17]: Recorded at the time as "Mux free plan blocks live RTMP ingest — Task 4 verification deferred pending Mux Growth plan upgrade (nonprofit discount request submitted)".  That diagnosis was wrong: the pipeline was verified end to end on the existing plan.  Task 4 had been deferred for seven months on a blocker that did not exist
  - [03-01]: Stream endpoint auth uses inline verifyToken (JWT decode, snapshot/route.ts pattern) — no separate requireUserFromRequest helper needed
  - [03-02]: Stream endpoint made anonymous — verifyToken removed; service-role pool status gate added inline in SQL (not relying on RLS alone)
  - [03-02]: SQL status gate explicit (AND status IN ('live', 'completed')) — service role bypasses RLS, so gate must be in query
  - [03-02]: 404 returns 'Debate not available' for both missing and wrong-status debates — no info leak about scheduled/cancelled debates
  - [03-02]: lowLatencyMode: false in hls.js — Mux 'reduced' latency is standard HLS; lowLatencyMode: true would misinterpret manifests
  - [03-02]: Direct hls.js import (not dynamic import) — 'use client' directive already isolates component to client bundle
  - [03-02]: HlsPlayer parent contract: mount only when src available (status=live AND mux_playback_id non-null) — hls.js does not retry on 404
  - [03-03]: Observer snapshot endpoint gates on SQL WHERE clause (not middleware/RLS) — service-role pool bypasses RLS, so gate must be in query
  - [03-03]: useObserverDebateSync does NOT call setAuth() — migration 20260421000002 confirmed anon role on all three listening tables
  - [03-03]: SegmentTimeline renders LD_SEGMENTS placeholder pills when store is empty — prevents flash of empty layout before first snapshot
  - [03-03]: Observer channel name `observer-debate-${debateId}` distinct from participant `debate-${debateId}` — prevents collision edge case
  - [03-04]: react-resizable-panels v4 renamed exports: Group/Panel/Separator (not PanelGroup/PanelResizeHandle); orientation prop (not direction)
  - [03-04]: autoSaveId prop removed in v4 — useDefaultLayout({ id }) hook replaces it; returns defaultLayout + onLayoutChanged for Group
  - [03-04]: videoContainerRef is a div wrapper; querySelector('video') used to reach HTMLVideoElement for Space key play/pause
  - [03-04]: /debates/[debateId] route is fully anonymous — no auth gate; middleware.ts desktop gate only covers /join/* paths
  - [03-05]: @custom-variant block-form required in Tailwind v4.2.2 — short-form (@custom-variant NAME (@media CONDITION);) rejected by PostCSS with CssSyntaxError
  - [03-05]: CSS portrait:/landscape: classes work after @custom-variant block-form declarations — no JS window.matchMedia fallback needed
  - [03-05]: HlsPlayer is default export (export default function HlsPlayer) — use import HlsPlayer from './HlsPlayer', not named import
  - [04-01]: DEEPGRAM_API_KEY uses z.string().min(1) — same fail-fast pattern as MUX_TOKEN_ID; server refuses to start without it
  - [04-01]: worker role: canPublish=false, canPublishData=false, roomAdmin=false — subscribe-only LiveKit token; identity convention is `transcription-worker:${debateId}`
  - [04-01]: computeDebateTimeMmss uses wall-clock difference NOT Deepgram word.start timestamps — avoids reset-on-reconnect bugs
  - [04-01]: vitest/globals triple-slash reference in test files — preferred over tsconfig types array (avoids restricting Next.js type auto-discovery)
  - [04-03]: TranscriptPanel uses allocated_seconds (not duration_seconds) — matches DebateSegmentRow and DB column; plan interface had wrong field name
  - [04-03]: GET transcript endpoint gates on debate existence only (not status) — transcript is public civic record, accessible regardless of debate status
  - [04-03]: Broadcast-ephemeral pattern: load DB snapshot via GET first, then subscribe — useTranscriptSync handles subscription only, not initial load
  - [04-03]: speakersMap and segmentsArray built inline in each layout from useDebateStore — no prop drilling through ObserverShell needed
  - [04-03]: Segment display name derived from LD_SEGMENTS lookup at module level — not stored in DB
  - [04-02]: Deepgram SDK v5 API: DefaultDeepgramClient (not createClient); listen.v1 is a getter property; connect() is async returning V1Socket; sendMedia() not send(); close() not finish()
  - [04-02]: V5 SDK boolean params require string literals 'true'/'false' for interim_results, smart_format, punctuate; filler_words passed via extra query param
  - [04-02]: export const runtime = 'nodejs' required on routes importing @livekit/rtc-node native bindings
  - [04-02]: RoomOptions requires dynacast: false alongside autoSubscribe: true for subscriber-only worker token
  - [04-04]: SECURITY DEFINER RPC is correct write path into listening schema — PostgREST does not expose non-public schemas; pool.query bypasses RLS
  - [04-04]: original_text set only on first correction via COALESCE(original_text, text) — preserves Deepgram-generated text through repeated human edits
  - [04-04]: Word-level confidence filtering removed from deepgram-connection.ts — full alt.transcript string used for final entries; filtering caused silent truncation
  - [04-04]: Consecutive same-speaker entries merged in TranscriptPanel display layer — DB rows kept intact for auditability via original_text
  - [05-01]: DROP POLICY must precede DROP COLUMN when policy references that column — Postgres error 2BP01 enforces this ordering; migration repaired and re-applied
  - [05-01]: No next.config.ts change for @react-pdf/renderer — already on Next.js serverExternalPackages allowlist; manual addition would be redundant
  - [05-02]: requireConnectedTier(bearer) + mapTierError(err) is the standard pattern for Connected-tier gates; DELETE has no tier check (user can always remove own data)
  - [05-02]: 404 returned for both "not found" and "not yours" on PUT/DELETE — no ownership info leaked
  - [05-02]: Reorder uses ANY($3::uuid[]) ownership count check before opening transaction — fail fast before acquiring pool connection
  - [05-02]: checkedIds in notesStore is ephemeral client state (Record<string, boolean>); no is_checked field on NoteRow, never persisted to DB
  - [05-03]: renderToBuffer type cast (as unknown as ReactElement<DocumentProps>) bridges DebateNotesPdf component props to react-pdf's narrower DocumentProps constraint — runtime correct, TS-only workaround
  - [05-03]: alignNotesToTranscript sorts transcript copy once, binary-searches per note — preserves original indices via originalIndex field; inputs not mutated
  - [05-03]: Separate speaker-by-id query in export route resolves transcript_entries.speaker_id (UUID) to role/display_name; parallel fetch kept clean
  - [05-04]: Custom event 'notes:focus-input' from DesktopLayout's N handler → NotesPanel opens input — decouples without prop drilling through ObserverShell
  - [05-04]: useUserRole fetches tier inline (not via SessionProvider) to keep SessionProvider lightweight; brief null tier is acceptable
  - [05-04]: Export PDF via fetch → blob → object URL → anchor click (not plain <a href>) because route requires Authorization header
  - [05-04]: isAnonymous = !token && !loading (not just !token) — avoids flash of upgrade message during session load
  - [05-04]: NoteInput uses getState() (not reactive subscription) to read active segment at save time — avoids re-render churn
  - [2026-11-15 / PR #70]: Client identity resolves through `userIdFromToken` in lib/auth/user-id.ts (`external_id` first, then `sub`), not `decodeJwt(token).sub`.  useUserRole compared a raw WorkOS sub against `debate_speakers.user_id`, which is the internal UUID — a guaranteed miss that silently demoted every WorkOS-issued speaker and moderator to observer with no auth error anywhere.  Latent until now only because useUserRole's single consumer destructured `{ token, tier, loading }` and ignored `userRole`; 05-05 makes `userRole` load-bearing in five files.  Server side (`verifyToken` → `userId`) was already correct
  - [2026-11-15]: The browser Supabase client stays anon-key only (`persistSession: false`, nothing calls `realtime.setAuth()`), so `auth.uid()` is null in the browser and the `auth.uid()`-based RLS policies are dormant **by design** — recorded in a comment in lib/supabase/client.ts so the next reader does not "fix" it
  - [05-05]: Transcript entries arriving over the broadcast channel get a synthetic `${speakerId}-${spokenAt}` id (TranscriptPanel.tsx), but `source_transcript_entry_id` is a uuid FK and the POST schema validates `.uuid()`.  TranscriptEntry guards with a UUID regex and emits `data-transcript-entry-id` only for real ids; a selection on a not-yet-persisted line still becomes a note, just without an anchor.  The plan's instruction to tag every entry unconditionally would have returned 400 on live lines
  - [05-05]: promote and demote both roll back the optimistic store write when the PUT fails, rather than refetching.  Cheaper, but a failed write leaves no visible error — only a console line.  Revisit if speakers report notes "jumping back"
  - [05-05]: Rebuttal checkbox state is deliberately never persisted — "addressed" is a within-segment working state, not a fact about the debate, so a reload clears it
  - [2026-11-20 / PR #114]: A debate whose LiveKit room has been empty of speakers and moderator for two minutes is cancelled server-side by `lib/debate/abandon-watch.ts`, polling presence from the web process.  The participant count is an **allowlist** of `debate_speakers.livekit_identity` values, because the room also holds the transcription worker and the egress recorder — counting those meant no room was ever empty.  A new way for a human to join must write that column, or the watcher reads the room as empty and cancels a debate with people in it
  - [2026-11-22 / PR #75]: The bonus pool is charged inside `listening.end_segment`, not in the route, because it has to be atomic with the status transition — two things can end a segment (the moderator's tab and the expiry timer) and the charge must happen exactly once however they race.  `repeat_segment` refunds, because a discarded take should not cost the speaker anything.  `consume_bonus_time` and its TypeScript wrapper existed since Phase 2 and were never called by anything
  - [2026-11-22 / PR #76]: Segment expiry is server-side (`lib/debate/expiry-registry.ts`), one `setTimeout` per active segment in module scope, re-armed at boot from `instrumentation.ts` because a deploy drops them all.  In memory on a single instance, the same caveat as the abandon watcher.  The client hook that drove this is deleted
  - [2026-11-22 / PR #115]: Every path that stops a segment's clock charges through `listening.charge_segment_overrun` — `end_segment`, `start_segment` (which completes a still-active segment inline) and `start_prep_time`.  Prep taken after the buzzer was the worst leak: it snapshotted a remaining time of 0 and handed the pool back unspent, giving a second full bonus window.  `bonus_seconds_used` now accumulates rather than being assigned, so a take charged twice still refunds in full on repeat
  - [2026-11-22]: An overrun larger than the pool **empties the pool and charges no further** — `LEAST(overrun, pool)`.  The code review suggested charging nothing in that case, reading an overrun past the pool as not the speaker's to pay for.  Kept as-is by decision: the pool is the whole of the grace a speaker gets, so charging nothing beyond it would reward a longer overrun and put a cliff at the boundary, where 60s costs everything and 61s costs nothing.  A large overrun instead raises a `WARNING`, because what it really indicates is that nothing stopped the segment
  - [2026-11-22 / PR #117]: A viewer's role in a debate is resolved by **precedence** over every seat they hold — moderator, then affirmative/negative, then observer — in `lib/debate/user-role.ts`.  It used to be `find()`, the first matching row, and neither snapshot query sorted, so "first" was Postgres heap order: an unrelated UPDATE moved a tuple and silently changed someone's role.  A `panelist` row ahead of a speaking row also made a real speaker an observer.  Both snapshot queries now sort too, but that is defence in depth: `upsertSpeaker` re-orders the keyed store at runtime, so query order cannot be the fix
  - [2026-11-22 / PR #118]: `/moderator/*` is gated in its layout, not in middleware, because the token is in localStorage and middleware cannot see it.  The gate is for rendering — the real check runs per API route.  Also fixed a gate that lied: `CreateDebateForm` reported "You need the moderator role" whenever `/api/account/me` failed for any reason, having never checked the role at all
  - [2026-11-22]: `SEGMENT_EXPIRY` gates the expiry timers the way `ABANDON_WATCH` gates the watcher (`1` on anywhere, `0` off in production, unset = production only), and the gate matters more here: the watcher fails safe without LiveKit credentials, while expiry needs nothing but the database — which a local checkout against the shared instance already has
  - [2026-11-29 / PR #123, audit F6-04]: The access token lives in **page memory only** (`lib/auth/client-session.ts`), never in localStorage or sessionStorage; it comes from the accounts API's httpOnly cookie.  Start-up deletes the `ev_token` key older builds wrote.  Only a 401 from the session check signs anyone out — a 5xx or a network failure keeps the token, because the alternative is signing a moderator out mid-debate over a blip
  - [2026-12-01 / PR #127, audit F6-05]: A `#access_token=` in the address is stripped and never used.  It would have signed the visitor into whoever made the link — a link, pasted anywhere, that hands over an account
  - [2026-12-01 / PRs #130, #131, audit F6-03]: A script CSP with a per-request nonce, report-only first and then enforced behind `SCRIPT_CSP_ENFORCED` (`lib/security/script-csp.ts`).  **Every page therefore renders per request** — the root layout calls `connection()` — because Next stamps the nonce on its inline scripts only while rendering a request, and a page prerendered at build time would carry no nonce and would not run under the enforced policy.  A new origin the browser calls has to be added to those lists
  - [2026-12-02 / PR #153]: The speaker surface is **one page per seat** (the cockpit), not a shared room with a role switch, and a speaker can end their own segment.  Decided at the 2026-12-02 sitting: **end only** — the moderator still starts the next one.  Auto-advance is a possible later direction, so the build was kept cheap to extend rather than cheap to write
  - [2026-12-02 / PR #157]: The controls live on the rail, not in a tabbed panel.  The morning sitting of 2026-12-01 produced **zero transcript rows for the moderator**, because the mic control was somewhere nobody found; that is what motivated the rework, and the 2026-12-02 sitting produced 60 and 98 moderator rows across two debates
  - [2026-12-03 / PRs #160, #161, then REVERSED by #162]: Prep is **no longer claimed**.  It starts automatically in the gap before a speaker's segment and cascades into that segment.  Prep and bonus are two separate pools and the clock pivots between them; `listening.charge_prep` is the one place either prep pool is debited, as `charge_segment_overrun` is for the bonus pool
  - [2026-12-03 / PR #164]: **Half of a speaker's unused segment time, floored, joins their bonus pool** (`listening.bank_unused_segment_time`).  Only the two paths that *complete* a segment bank — `end_segment` and `start_segment`'s completion loop.  `pause_segment` deliberately does not, which is the whole reason banking is a sibling function rather than a branch inside `charge_segment_overrun`: pause stores the entire remainder in `paused_remaining_seconds` and `resume_segment` hands it back, so banking half of it as well would pay the speaker twice per pause, without limit.  **A bonus pool above 60 is now normal**, and it extends how long the server lets a segment run
  - [2026-12-03]: The invariant `bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60 + SUM(banked_seconds)` is an **accounting check, not a fraud detector**.  It proves every second a debater holds was granted or recorded; it does not prove the banking should have happened.  A moderator repeating a segment whose bank has already been spent mints thinking time without bound and the equality stays exact at every step.  A debater cannot reach it, and a moderator who wants to can already repeat a segment forever — revisit only if anything about a debate becomes judged
  - [2026-12-03 / PR #165]: `sweepOrphanedEgress` runs on a five-minute timer as well as at segment start, because the segment-start trigger fires at the one moment it is least needed and could otherwise wait days.  Switch: `EGRESS_SWEEP`
  - [2026-12-03 / PR #167]: An idle clock warns a debate with no clock running for ten minutes and ends it two minutes later if nobody answers; an already-answered stretch of quiet is asked again after **fifteen minutes of continuous quiet**, not ten, because a press is evidence and it must never escalate.  🔴 It runs *inside* the abandon watcher's pass, so `ABANDON_WATCH=0` — the mid-sitting escape hatch — silently stops the idle clock too.  Turn off the narrower switch, `IDLE_WATCH`
  - [2026-12-04 / PRs #168, and the reverted `20261204070551`]: `start_segment`'s trailing write is now `WHERE id = $1 AND status IN ('scheduled','live')` with `IF NOT FOUND THEN RAISE`, so a Start landing after a debate finished cannot put it back to `live` with its room, stream and worker already torn down.  🔴 The first attempt took `SELECT … FOR UPDATE` on the debates row and **deadlocked**: `end_segment` locks the *segment* and then updates `debates` in the same transaction, so the established lock order is **segments → speakers → debates** and the debate row goes last.  When checking a claim like this, grep for `UPDATE listening.debates`, not just `FOR UPDATE` — that is exactly how it got written
  - [2026-12-09 / PR #174]: The moderator's surface is a dashboard → lobby → room, with scheduling, and the app has a landing page and a `/sign-in` page of its own.  The share page was rewritten around derived `mine` booleans rather than account ids
  - [2026-12-10 / PR #177, spec #175]: **A debate no longer needs three humans.** The creator may claim `affirmative` or `negative` in addition to the moderator seat — no migration, because `debate_speakers` is one row per seat with no unique constraint on `(debate_id, user_id)`.  Four decisions: one merged surface with the speaking seat primary (`isModerator` now comes from *holding* the moderator seat, not from having joined on it); the creator is still the default moderator; **no privileged microphone** — while a segment runs the chair is scheduled exactly as their opponent, so they are silent through the opponent's speech *and the gap after it*, on purpose; and pause is carved out, its default branching on who is in the room, with a per-debater override at `PATCH /api/debates/[debateId]/mic` scoped to a paused segment only
  - [2026-12-10]: Two gaps the #175 spec did not contain, both found in the build.  (1) `shouldPublishMic` returned false for any status but `active`, so a paused segment switched every debating seat's mic off whatever LiveKit had been told — **while the clock is stopped the schedule has no opinion and the server's grant decides**.  (2) The lobby's and dashboard's join links both pointed at `/join/moderator?s=<moderator seat>`; for a chair who is also debating that is the wrong identity, and `lib/transcription/worker.ts` attributes every line by the publishing identity, so their own constructive would have been filed under the chair with the egress composite following it there

### Pending Todos

- **Verify a two-person debate in a real room** (spec `2026-12-09-moderator-as-debater-design.md` §10.13–16).  Four things no unit test reaches: all seven segments run by a chair who is also debating; the transcript crediting their constructive to their *side* rather than the moderator seat; the debate surviving the chair closing their tab mid-sitting without being cancelled; and both leaving, with the abandon watcher ending it.  **Do the transcript check first** — it is the one the join-link fix was for, and the failure is invisible until someone reads the transcript afterwards.  Expect to feel the mute through the opponent's speech and the gap after it; that is decision 3, not a bug.
- **Close the four observer-side checks and write `05-05-SUMMARY.md`.** Checks 2 and 5's observer half (a signed-in non-participant), checks 1 and 3 (checklist for both speakers, none for the moderator), R2 (clean console across three tabs), and Export PDF opened once since the grouping fix.  All four fit in the same sitting as the two-person run if a third person joins as an observer.
- **Register `EGRESS_SWEEP` and `IDLE_WATCH` in ev-infra** with `sync: false`, as `SEGMENT_EXPIRY` was in ev-infra#12.  🔴 Until that lands, the mid-sitting escape hatch for the two watchers exists only in `CLAUDE.md` — and `IDLE_WATCH` is the one to reach for, because `ABANDON_WATCH=0` stops the idle clock as well.
- 🔴 **Issue #69 cannot be closed, and this entry used to say it probably could.**  The reasoning was that "B1 passed at the 2026-12-02 sitting".  It did not.  What passed was `B0`, the first non-zero charge ever recorded in a real debate — a *database* fact, briefly filed under B1's name.  #69 asks for a **two-browser** check of PR #58: exactly one `{"action":"end"}` POST when bonus runs out, the timeline bar still filling, no hydration warning on the observer layout, debate creation working.  None of it has been observed.  It needs no third person and **no video**, so the empty LiveKit transcode allowance does not block it.
- **Open question from 03-01**, still not blocking: `latency_mode` `reduced` vs `low` on the Mux live stream.
- **Open, filed, not started:** #163 (the moderator cannot pause a running prep), #154 (a speaker on the inform tier loses their rebuttal checklist), #151 (the transcript runs ahead of the video for observers), #138 (`endpointing: 500` groups rows into clauses, not utterances).  Those four are the whole open issue list.

### Blockers/Concerns

- [Pre-Phase 4]: Deepgram vs AssemblyAI transcription provider decision deferred; A/B test on real debate audio recommended before Phase 4 commit.
- [01-01]: 116 stub migration files were created to align local Supabase history with existing remote EV platform migrations — these stubs will appear in future migration lists.  This is expected; the listening migrations are 20260420000000 and 20260420000001.
- [RESOLVED - 02-02]: Moderator role question resolved — mintToken uses role='moderator' for roomAdmin grant; listening_host/listening_moderator slugs are the role identifiers.
- [RESOLVED - 02-02]: LD segment schedule definitive — 7 segments, 1920 total speaking seconds (32 min), LD_SEGMENTS in lib/debate/segments.ts is canonical.
- [RESOLVED - 2026-11-22 / PR #118]: The /moderator/* gate carried an "add the middleware before production" note from 02-03.  **A middleware gate cannot be built here** — the JWT lives in localStorage (`ev_token`), never a cookie, and middleware sees only cookies and headers.  What the note was protecting against had already been closed separately: the share and transcript pages were rewritten to render no debate data server-side.  The gate is now in `app/moderator/layout.tsx` and is a rendering decision, labelled as such in all three files, so nobody mistakes it for the security boundary — which is `requireModeratorFromRequest` on each API route.
- [RESOLVED - 2026-11-17]: Live pipeline verification (03-01 Task 4) passed — LiveKit egress → RTMP → Mux → HLS, Mux reported `active` and the playback manifest served four renditions up to 720p.  **The free plan was never the blocker**, contrary to this entry's earlier claim and the April 2026 nonprofit-discount request it was waiting on.  Still open as a question, not a blocker: `reduced` vs `low` for `latency_mode`.
- [RESOLVED IN PART - 2026-12-02]: 05-05 Task 3 was listed here as entirely outstanding.  Most of it has now run.  Promote/demote, drag and keyboard reorder surviving a reload, ephemeral checkboxes, and the selection popup writing a real `source_transcript_entry_id` all passed on 2026-11-18; B0, B2 and B3 passed on 2026-12-02 (this line said "B1, B2 and B3" until 2026-12-11).  **Five checks remain** — the four below plus B1 and they are listed under Pending Todos, not here, because nothing about them is blocking: each needs a third person in the room, which is a scheduling matter.
- [RESOLVED - 2026-12-07]: Dependabot alert 52 (minimatch) is closed, along with the rest — **no open Dependabot alerts**, cleared by #170, #171, #172 and #173.  The CI hazard it taught is permanent and lives in `CLAUDE.md`: a `package-lock.json` regenerated on Windows drops the hoisted `@emnapi/runtime` and fails the Linux runner, while a local `npm ci` passes.  Take bumps from Dependabot PRs, which are generated on Linux.
- [#69 open]: The two-browser live check of PR #58 (bonus-time render side effect) was never formally run — PR #58 merged before manual verification.  Assigned to chrisandrewsedu.  ~~Probably satisfied by B1 on 2026-12-02~~ — 🔴 **it is not**, see Pending Todos: the 2026-12-02 pass was `B0`, the database half, mislabelled B1 for nine days.  Still genuinely open.
- [2026-12-10, unverified]: **Two-person debates have never been sat.** Everything about them is verified by unit test (1123 passing) and by nothing else.  The four things a sitting would settle are under Pending Todos; the transcript-attribution one is the only path where a silent failure writes bad data into the permanent record.
- [2026-12-03, by decision, not a bug]: The transcript is **unpunctuated**.  `punctuate` and `smart_format` are off deliberately — it is a verbatim civic record and nothing rewrites a speaker's words (`utterance-buffer.ts`).  The consequence is 40-word unpunctuated blocks.  That is a product trade between verbatim-and-hard-to-read and punctuated-and-slightly-rewritten.  `endpointing: 500` is not the cause; the boundaries fall in sensible places (#138).
- [2026-11-15 decision]: **Phase 6 (Voting and Badges) is deferred, not planned.**  Badges do not exist yet in ev-accounts, and the badge check is the premise of the vote gate rather than a detail of it — voting that ships without it contradicts its own purpose.  Geographic restriction is wanted eventually but has no column on `debates` and nothing to set.  Badges are the *only* prerequisite — the vote flows do not need the Mux pipeline, because the observer page degrades to "Stream unavailable." and keeps its timeline, transcript and notes panels working.  Scope is unchanged in ROADMAP.md; revisit when badges ship in ev-accounts.

## Session Continuity

Last session: 2026-12-10
Stopped at: #177 merged as `7ce84c7` and live on production (deploy `dep-dcd61hvlk1mc73d5uqjg`, 08:21:51Z).  `master` clean, CI green, 1123 tests passing.  The branch `landing-redesign` still exists locally and on origin after #174's squash merge and can be deleted.
Resume file: None.  Phase 6 remains deferred by decision (see Blockers) and nothing is queued in code.  **What is queued is a sitting**, and one sitting now settles everything outstanding at once: two people to run a two-person debate end to end (§10.13–16 of the moderator-as-debater spec), plus a third signed in as an observer to close the four Phase 5 checks.  After it passes, `05-05-SUMMARY.md` closes Phase 5 and the only thing between here and the end of the roadmap is badges in ev-accounts.
