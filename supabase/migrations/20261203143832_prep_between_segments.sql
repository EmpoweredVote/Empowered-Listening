-- ============================================================
-- Prep hangs on the segment it is prep for
-- ============================================================
--
-- Today prep can only be taken *while someone is speaking*:
-- `listening.start_prep_time` refuses any segment that is not 'active', and
-- what it does is pause a live speech. Between segments there is nothing to
-- hang a prep clock on, so the minutes before you speak — the ones that are
-- yours in a real Lincoln-Douglas debate — do not exist here.
--
-- This moves prep onto the segment it is prep *for*. The next segment carries
-- it: who owns it, when it started, and what it cost. "Prep is running"
-- becomes `status = 'upcoming' AND prep_started_at IS NOT NULL`, and the
-- segment begins for real when prep ends.
--
-- 🔴 **Prep no longer produces a 'paused' segment at all.** Nothing here sets
-- that state, and a later migration gives it a new and unrelated meaning — a
-- moderator-pressed Pause that debits nobody. A reader that still tests
-- `status = 'paused'` for prep is reading the old model.
--
-- Two long-standing defects are repaired on the way, because this design makes
-- the prep pool currency and approximate stops being survivable:
--
--   1. Stopping prep early charged nothing. `end_prep_time` carried
--      `-- Early stop — conservative: track 0 to avoid over-decrement` and
--      debited zero, so the 4-minute pool never depleted on an early stop.
--   2. Letting prep run to its natural end debited a meaningless number: the
--      other branch computed `prep_time_end_time - NOW() + paused_remaining_seconds`,
--      which mixes in how much *speech* time was left in the paused segment.
--      It is not prep usage by any reading.
--
-- Both are replaced by the only honest answer: record when prep started, and
-- charge the seconds that actually elapsed, clamped to what is in each pool.
--
-- 🔴 On ACLs. Every function created here is revoked from PUBLIC, anon and
-- authenticated in this same file. A newly created Postgres function grants
-- EXECUTE to PUBLIC by default, and migration 20260617000000 revoked the
-- existing set after a June 2026 audit found these RPCs callable by `anon`
-- over POST /rest/v1/rpc/<fn> while trusting a caller-supplied user id — an
-- IDOR. A new function without a revoke reopens exactly that. `start_segment`
-- is changed with CREATE OR REPLACE, never DROP + CREATE, because a drop takes
-- the revokes with it. No GRANT appears in this file, deliberately.
--
-- 🔴 On authorisation. The app's route handlers connect as `postgres` through
-- `getPool()`, which bypasses RLS, so a rule that lives only in a policy or
-- only in TypeScript is not a rule. Every gate below is in the function body.
-- Seats are matched on `debate_speakers.id`, never `user_id`: one account can
-- hold two seats in a test debate. A NULL caller matches nothing, because `=`
-- against NULL yields NULL rather than true — deliberate, not incidental.
--
-- 🔴 `listening.charge_segment_overrun` is NOT touched. The invariant
-- `bonus_time_seconds + SUM(bonus_seconds_used) = 60` depends on its three
-- callers. What this file adds is a fourth *kind* of debit beside it, with its
-- own counters, so that the two can never be confused for one another:
--
--     bonus_time_seconds + SUM(bonus_seconds_used) + SUM(prep_bonus_seconds_used) = 60
--     prep_time_seconds  + SUM(prep_pool_seconds_used)                            = 240
--
-- 🔴 `listening.repeat_segment` IS amended (section 6), and the distinction
-- that makes it safe is the one to hold on to: it is amended to **charge** a
-- live prep, never to **refund** one. A retake must not refund prep — the
-- thinking happened, and the debater had the benefit of it — and charging an
-- elapsed prep, on a different segment from the one being repeated, gives
-- nothing back to anyone. What repeat_segment refunds is still
-- `bonus_seconds_used` and only that; it does not read or write either prep
-- counter. Keeping the prep spill in its own column is what makes that true by
-- construction rather than by care.
--
-- What it gains is an ending for a clock that otherwise ran through the whole
-- re-do: prep on segment N kept counting while the moderator retook N-1, and
-- the debater paid for every second of somebody else's second take.
-- ============================================================

-- ============================================================
-- 1. The columns
-- ============================================================
--
-- `prep_started_at` is the whole of the accounting. Everything else is
-- derived from it at the moment prep ends, by whichever path ends it, so that
-- correctness never depends on the force-end timer firing.
-- ============================================================

ALTER TABLE listening.debate_segments
  ADD COLUMN IF NOT EXISTS prep_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS prep_pool_seconds_used integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS prep_bonus_seconds_used integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN listening.debate_segments.prep_started_at IS
  'When the prep before this segment started, on the server''s clock. NULL whenever no prep is running. Together with status = ''upcoming'' this is the reader rule for "prep is running"; status = ''paused'' no longer means prep. Set by listening.start_prep, cleared by listening.charge_prep.';

COMMENT ON COLUMN listening.debate_segments.prep_pool_seconds_used IS
  'Seconds of prep taken before this segment that came out of the speaker''s 4-minute pool (debate_speakers.prep_time_seconds). Accumulates across takes. Deliberately separate from bonus_seconds_used, which repeat_segment refunds: a retake must not refund prep.';

-- `prep_speaker_id` is not new, but its comment names two functions that
-- section 7 drops. Corrected here so the column does not document a schema
-- this very migration removes.
COMMENT ON COLUMN listening.debate_segments.prep_speaker_id IS
  'The debate_speakers.id whose prep clock is running on this segment. Set by listening.start_prep, cleared by listening.charge_prep, which every path that stops a prep clock goes through. NULL whenever no prep is running. This, not a caller-supplied id, decides whose pools are debited.';

COMMENT ON COLUMN listening.debate_segments.prep_bonus_seconds_used IS
  'Seconds of prep taken before this segment that spilled into the speaker''s 60-second bonus pool (debate_speakers.bonus_time_seconds) once the prep pool was empty. Accumulates across takes, and is never refunded by repeat_segment.';

-- ============================================================
-- 2. charge_prep — the prep charge, in one place
-- ============================================================
--
-- The shape `charge_segment_overrun` established: one function owns the rule,
-- and every path that stops that kind of clock calls it. Three do — `end_prep`
-- (the debater says they are ready), `start_segment` (the moderator takes the
-- gavel back, or `I'm ready` starts the turn) and `repeat_segment` (a retake
-- elsewhere in the debate ends the gap this prep was filling). A fourth that
-- stopped a prep clock without charging would be a bug waiting for a sitting.
--
-- It is idempotent. A segment with no `prep_started_at` is charged nothing and
-- returns, so a duplicate or retried call is free, exactly as a duplicate
-- `charge_segment_overrun` on a non-active segment is.
--
-- The arithmetic is `lib/debate/prep-charge.ts`, which is the executable
-- statement of it and is tested directly:
--
--     fromPool  = min(elapsed, max(pool, 0))
--     fromBonus = min(elapsed - fromPool, max(bonus, 0))
--
-- 🔴 Elapsed seconds are not the charge. A prep that outlived a deploy arrives
-- here with hours of them and 240 + 60 seconds to take, so each debit is
-- clamped against its own pool and the overspend is forgiven rather than
-- recorded. That is what keeps the two invariants above equalities rather than
-- inequalities.
--
-- 🔴 The owner is read into `v_prep_owner` BEFORE the UPDATE that clears
-- `prep_speaker_id`. This exact mistake was specified into
-- 20261203000622_record_whose_prep_is_running.sql and caught in review: an
-- inline read placed after the UPDATE sees the NULL it just wrote. Here the
-- consequence is worse than it was there — there it fell through to the
-- caller's id, and here there is nothing to fall through to, so the prep would
-- be charged to nobody and both pools would stay full.
-- ============================================================

CREATE FUNCTION listening.charge_prep(p_segment_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_segment    listening.debate_segments;
  v_prep_owner uuid;
  v_elapsed    integer;
  v_pool       integer;
  v_bonus      integer;
  v_from_pool  integer;
  v_from_bonus integer;
BEGIN
  -- Segment first, then speaker. charge_segment_overrun and all of its callers
  -- take the locks in that order, so a prep charge and an overrun charge
  -- racing inside one debate cannot deadlock.
  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id
  FOR UPDATE;

  -- No prep running: nothing to charge, nothing to clear.
  IF NOT FOUND OR v_segment.prep_started_at IS NULL THEN
    RETURN;
  END IF;

  -- 🔴 Above the UPDATE that nulls the column. See the header.
  v_prep_owner := v_segment.prep_speaker_id;

  -- GREATEST(0, …) because a charge is money: a clock that reads backwards
  -- would otherwise *credit* a pool.
  v_elapsed := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (NOW() - v_segment.prep_started_at)))::integer);

  SELECT prep_time_seconds, bonus_time_seconds
    INTO v_pool, v_bonus
  FROM listening.debate_speakers
  WHERE id = v_prep_owner
  FOR UPDATE;

  -- lib/debate/prep-charge.ts, in SQL. The pool pays first; the bonus pays
  -- only what the pool could not; neither pays more than it holds.
  v_from_pool  := LEAST(v_elapsed, GREATEST(COALESCE(v_pool, 0), 0));
  v_from_bonus := LEAST(v_elapsed - v_from_pool, GREATEST(COALESCE(v_bonus, 0), 0));

  -- Each column is left alone unless it is actually being charged.
  -- `debate_speakers.bonus_time_seconds` is nullable (20260420000000), and a
  -- blanket `GREATEST(0, bonus_time_seconds - 0)` would quietly write 0 over a
  -- NULL on every prep that never reached the bonus pool. Charging nothing
  -- must change nothing, the way a no-op charge_segment_overrun does.
  IF v_prep_owner IS NOT NULL AND (v_from_pool > 0 OR v_from_bonus > 0) THEN
    UPDATE listening.debate_speakers
    SET prep_time_seconds = CASE WHEN v_from_pool > 0
          THEN GREATEST(0, COALESCE(prep_time_seconds, 0) - v_from_pool)
          ELSE prep_time_seconds END,
        bonus_time_seconds = CASE WHEN v_from_bonus > 0
          THEN GREATEST(0, COALESCE(bonus_time_seconds, 0) - v_from_bonus)
          ELSE bonus_time_seconds END
    WHERE id = v_prep_owner;
  END IF;

  -- Accumulated, never assigned: a second prep before one segment adds to what
  -- the first cost. The counters are what makes prep legible after the debate,
  -- rather than dissolving into "her pool is at 2:10" with no record of where
  -- the rest went.
  --
  -- The segment is left exactly as upcoming as it was. Starting it is a
  -- separate act with a separate authorisation.
  UPDATE listening.debate_segments
  SET prep_pool_seconds_used  = COALESCE(prep_pool_seconds_used, 0) + v_from_pool,
      prep_bonus_seconds_used = COALESCE(prep_bonus_seconds_used, 0) + v_from_bonus,
      prep_started_at    = NULL,
      prep_speaker_id    = NULL,
      prep_time_end_time = NULL
  WHERE id = p_segment_id;
END;
$$;

-- service_role included: a default-privileges grant in this schema hands it
-- EXECUTE on a newly created function, and every sibling RPC here is revoked
-- from it. The app connects as `postgres`, not service_role.
REVOKE ALL ON FUNCTION listening.charge_prep(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.charge_prep(uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 3. start_prep — claim the gap before your own turn
-- ============================================================
--
-- Every refusal below is a rule the UI also enforces, and the UI's copy of it
-- is a rendering decision. This one is the gate.
--
-- 🔴 `none` and `moderator` have no prep on any path. The setting *is* the
-- question "what happens between segments", and "nothing" is a legitimate
-- answer to it, so a debate on either of those settings is refused here even
-- when the caller is a valid moderator.
-- ============================================================

CREATE FUNCTION listening.start_prep(
  p_debate_id uuid,
  p_segment_id uuid,
  p_speaker_id uuid,
  p_caller_user_id uuid
)
RETURNS listening.debate_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_between       text;
  v_debate_status text;
  v_segment       listening.debate_segments;
  v_owner_role    text;
  v_pool          integer;
  v_bonus         integer;
  v_prep_floor    timestamptz;
BEGIN
  -- Authorisation first, as every sibling RPC does, so that a caller with no
  -- seat learns nothing about the debate's state from which error they get.
  -- The moderator may grant a prep: speaker seats are created with user_id
  -- NULL and claimed later, so an unclaimed or disconnected seat would
  -- otherwise mean nobody on any screen could start that prep.
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.user_id = p_caller_user_id
      AND (ds.role = 'moderator' OR ds.id = p_speaker_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller is not the moderator or the prep owner';
  END IF;

  SELECT between_segments, status INTO v_between, v_debate_status
  FROM listening.debates
  WHERE id = p_debate_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debate % not found', p_debate_id;
  END IF;

  -- A cancelled debate keeps its `upcoming` rows, so without this a seat could
  -- still spend a prep pool on a debate that is over. Same pair of statuses
  -- advanceSlot gates the client controls on.
  IF v_debate_status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'Cannot take prep: this debate is %', v_debate_status;
  END IF;

  IF v_between IS DISTINCT FROM 'prep' THEN
    RAISE EXCEPTION 'Cannot take prep: this debate''s between-segments setting is %',
      COALESCE(v_between, '(unset)');
  END IF;

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  IF v_segment.status <> 'upcoming' THEN
    RAISE EXCEPTION 'Cannot take prep: that segment is not upcoming';
  END IF;

  -- Restarting would reset prep_started_at and forgive everything already
  -- spent, which is a free second window rather than a no-op.
  IF v_segment.prep_started_at IS NOT NULL THEN
    RAISE EXCEPTION 'Prep is already running for that segment';
  END IF;

  -- Prep is for the gap BETWEEN segments. Without this, the owner of the next
  -- segment's window could start prep while the current speaker is still
  -- talking — mid-speech prep through the back door, which this change exists
  -- to remove. An interruption is the moderator's Pause, not someone's prep.
  IF EXISTS (
    SELECT 1 FROM listening.debate_segments
    WHERE debate_id = p_debate_id AND status IN ('active', 'paused')
  ) THEN
    RAISE EXCEPTION 'Cannot take prep while a segment is running';
  END IF;

  -- Only the next segment's window is open, never a later one's.
  IF v_segment.sequence_order IS DISTINCT FROM (
    SELECT MIN(sequence_order)
    FROM listening.debate_segments
    WHERE debate_id = p_debate_id AND status = 'upcoming'
  ) THEN
    RAISE EXCEPTION 'Cannot take prep: that segment is not the next one';
  END IF;

  -- Whose window this is. Mirrors LD_SEGMENTS[].prepOwnerRole in
  -- lib/debate/segments.ts, and is deliberately a second copy: the pool
  -- bypasses RLS, so the TypeScript copy decides what is rendered and this one
  -- decides what is allowed. A cross-examination's prep belongs to the side
  -- asking the questions, not to the side that spoke last, which is why this
  -- cannot be derived from the segment's active speaker role.
  v_owner_role := CASE v_segment.segment_type
    WHEN 'affirmative_constructive' THEN NULL   -- the debate has not started
    WHEN 'cross_examination_by_neg' THEN 'negative'
    WHEN 'negative_constructive'    THEN 'negative'
    WHEN 'cross_examination_by_aff' THEN 'affirmative'
    WHEN 'affirmative_rebuttal_1'   THEN 'affirmative'
    WHEN 'negative_rebuttal'        THEN 'negative'
    WHEN 'affirmative_rebuttal_2'   THEN 'affirmative'
  END;

  IF v_owner_role IS NULL THEN
    RAISE EXCEPTION 'There is no prep window before that segment';
  END IF;

  -- The named seat has to be that owner — matched on debate_speakers.id, and
  -- scoped to this debate so a seat id from another debate cannot be spent
  -- here.
  SELECT prep_time_seconds, bonus_time_seconds
    INTO v_pool, v_bonus
  FROM listening.debate_speakers
  WHERE id = p_speaker_id AND debate_id = p_debate_id AND role = v_owner_role;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'That seat does not own the prep before this segment';
  END IF;

  v_pool  := GREATEST(COALESCE(v_pool, 0), 0);
  v_bonus := GREATEST(COALESCE(v_bonus, 0), 0);

  -- Starting a prep with nothing to spend would arm a force-end for NOW() and
  -- show a clock that is already over. Say so instead.
  IF v_pool + v_bonus <= 0 THEN
    RAISE EXCEPTION 'That speaker has no prep time and no bonus time left';
  END IF;

  -- The hard floor the force-end timer reads: both pools, and nothing beyond
  -- them. It is a backstop for a forgotten clock, not the accounting — the
  -- charge is computed from prep_started_at by whichever path ends the prep.
  v_prep_floor := NOW() + ((v_pool + v_bonus) || ' seconds')::interval;

  UPDATE listening.debate_segments
  SET prep_started_at    = NOW(),
      prep_speaker_id    = p_speaker_id,
      prep_time_end_time = v_prep_floor
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.start_prep(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.start_prep(uuid, uuid, uuid, uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 4. end_prep — stop the clock, pay for what was used
-- ============================================================
--
-- The segment stays `upcoming`. Ending prep and starting the segment are two
-- acts with two authorisations; `I'm ready` performs both, in that order.
--
-- There is no `p_speaker_id` parameter, and that is the lesson of
-- 20261203000622: whose prep this is was decided at prep start and written on
-- the segment, so there is nothing for a caller to name and nothing for a
-- caller to steer. A moderator who reloads mid-prep cannot debit the wrong
-- seat because there is no longer a way to express it.
-- ============================================================

CREATE FUNCTION listening.end_prep(
  p_debate_id uuid,
  p_segment_id uuid,
  p_caller_user_id uuid
)
RETURNS listening.debate_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_segment    listening.debate_segments;
  v_prep_owner uuid;
BEGIN
  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  IF v_segment.prep_started_at IS NULL THEN
    RAISE EXCEPTION 'No prep is running for that segment';
  END IF;

  v_prep_owner := v_segment.prep_speaker_id;

  -- The moderator, or the seat whose prep is actually running. Matched on
  -- debate_speakers.id: matching the account would let one person end the
  -- other seat's prep in a debate where one account holds two seats.
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.user_id = p_caller_user_id
      AND (ds.role = 'moderator' OR ds.id = v_prep_owner)
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller is not the moderator or the prep owner';
  END IF;

  PERFORM listening.charge_prep(p_segment_id);

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.end_prep(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.end_prep(uuid, uuid, uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 5. start_segment — `I'm ready`, and the charge it owes
-- ============================================================
--
-- Two changes, and nothing else. Everything from `SELECT sequence_order INTO
-- v_target_order` downward is 20261122021912_charge_every_path_that_ends_a_segment.sql
-- verbatim apart from the single PERFORM noted below — the sequence
-- enforcement, the loop that completes and charges any still-active segment,
-- and the debate transition to 'live'.
--
--   a. The authorisation block widens to the owner of a prep currently running
--      for this segment, so that `I'm ready` — which ends a prep and starts the
--      segment in one press — does not need the moderator. The moderator clause
--      is kept first and verbatim, so widening the rule cannot narrow it. This
--      is the same shape #136 used to widen `end_segment` to its speaker.
--
--      Not "any speaker", and not unconditional: the subquery yields NULL
--      unless a prep is running on this very segment, and `ds.id = NULL` is
--      NULL rather than true.
--
--      🔴 `I'm ready` is therefore ONE call to this function, not `end_prep`
--      followed by `start_segment`. Ending the prep first clears
--      prep_speaker_id, and the clause above would then refuse the very person
--      who pressed the button. Charging is (b)'s job precisely so that the two
--      acts can be one press.
--
--   b. `PERFORM listening.charge_prep(p_segment_id)` — starting the segment
--      stops the prep clock just as surely as `I'm ready` does, and before this
--      it would have done so for free. It runs before the UPDATE that activates
--      the segment, so the row returned to the caller is already prep-cleared
--      rather than carrying a stale prep_started_at.
--
-- 🔴 CREATE OR REPLACE, never DROP + CREATE. A drop takes the revokes of
-- 20260617000000 with it and re-grants EXECUTE to PUBLIC. That also fixes the
-- third parameter's name as `p_moderator_user_id` — Postgres refuses to rename
-- an input parameter in a replacement — so the name now understates what it
-- holds: it is the caller's user id, who may be the prep's owner.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.start_segment(
  p_debate_id uuid,
  p_segment_id uuid,
  p_moderator_user_id uuid,
  p_duration_seconds integer
)
RETURNS listening.debate_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_segment       listening.debate_segments;
  v_end_time      timestamptz;
  v_target_order  integer;
  v_max_completed integer;
  v_active        record;
  v_used          integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.user_id = p_moderator_user_id
      AND (
        ds.role = 'moderator'
        OR ds.id = (
          SELECT seg.prep_speaker_id
          FROM listening.debate_segments seg
          WHERE seg.id = p_segment_id
            AND seg.debate_id = p_debate_id
            AND seg.prep_started_at IS NOT NULL
        )
      )
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller may not start this segment';
  END IF;

  SELECT sequence_order INTO v_target_order
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id;

  IF v_target_order IS NULL THEN
    RAISE EXCEPTION 'Segment % not found for debate %', p_segment_id, p_debate_id;
  END IF;

  SELECT COALESCE(MAX(sequence_order), 0) INTO v_max_completed
  FROM listening.debate_segments
  WHERE debate_id = p_debate_id AND status = 'completed';

  IF NOT (
    (v_target_order = 1 AND v_max_completed = 0)
    OR (v_target_order = v_max_completed + 1)
  ) THEN
    RAISE EXCEPTION 'Invalid sequence: cannot start segment % out of order (max completed = %)',
      v_target_order, v_max_completed;
  END IF;

  v_end_time := NOW() + (p_duration_seconds || ' seconds')::interval;

  -- Mark any currently active segment completed — and charge it. Starting the
  -- next segment stops the previous one's clock just as surely as ending it
  -- does, and before this it did so for free.
  FOR v_active IN
    SELECT id FROM listening.debate_segments
    WHERE debate_id = p_debate_id AND status = 'active'
    ORDER BY sequence_order
  LOOP
    v_used := listening.charge_segment_overrun(v_active.id);
    UPDATE listening.debate_segments
    SET status = 'completed',
        actual_end = NOW(),
        bonus_seconds_used = COALESCE(bonus_seconds_used, 0) + v_used
    WHERE id = v_active.id;
  END LOOP;

  -- (b) Pay for the thinking before the talking starts. Free if no prep was
  -- running, which is the moderator's ordinary Start.
  PERFORM listening.charge_prep(p_segment_id);

  UPDATE listening.debate_segments
  SET status = 'active', actual_start = NOW(), end_time = v_end_time,
      prep_time_end_time = NULL, paused_remaining_seconds = NULL
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  UPDATE listening.debates
  SET status = 'live', actual_start = COALESCE(actual_start, NOW())
  WHERE id = p_debate_id;

  RETURN v_segment;
END;
$$;

-- No REVOKE needed: CREATE OR REPLACE preserves the ACL that 20260617000000
-- left on this function. Verify after apply alongside the new ones.

-- ============================================================
-- 6. repeat_segment — a retake stops a prep, but refunds none of it
-- ============================================================
--
-- The hole this closes: prep runs on segment N while N is `upcoming`, and the
-- moderator decides segment N-1 needs another take. `repeat_segment(N-1)` puts
-- N-1 back to 'active' and says nothing about N, so the prep clock on N keeps
-- running through the entire re-do. The debater is charged for every second of
-- somebody else's second take — up to their whole 240-second pool and 60
-- seconds of bonus — and there is no path by which they get it back.
--
-- A narrower variant lives in the same gap: this function has no status guard,
-- so calling it on an `upcoming` segment that has a live prep sets
-- status = 'active' while leaving `prep_started_at` and `prep_speaker_id` set
-- and charging nothing. Free prep, plus exactly the stale owner that
-- store/debateStore.ts now says cannot happen.
--
-- 🔴 This does NOT refund prep, and the Anti-goal it would otherwise trip is
-- worth stating: `repeat_segment` hands back `bonus_seconds_used` so a
-- discarded take costs nothing, and prep must never ride along in that, because
-- the thinking happened and the debater had the benefit of it. What is added
-- here *charges* an elapsed prep — on a different segment from the one being
-- repeated, in the ordinary case — which gives nothing back to anyone. The two
-- prep counters are not read or written here at all.
--
-- 🔴 The charge runs before the refund, and before anything else that takes a
-- lock. What that buys is narrower than "no deadlock": **within a single
-- charge** the locks are still taken segment-then-speaker, which is the order
-- `charge_segment_overrun` and every one of its callers uses. It does not hold
-- *across* two charges in one call, and it cannot — `start_segment` locks the
-- active segment and then the prep segment, while `repeat_segment` charges the
-- prep segment first and then locks its own target. A Start on N+1 racing a
-- Repeat on N can therefore take N → N+1 against N+1 → N, and Postgres aborts
-- one of them with a deadlock error. That is remote (two moderator presses in
-- the same instant), recoverable (the loser's whole call rolls back, charging
-- nothing and refunding nothing) and bounded (the moderator presses again),
-- which is why the ordering is left as it is rather than restructured.
--
-- 🔴 CREATE OR REPLACE, never DROP + CREATE: a drop takes the revokes of
-- 20260617000000 with it and re-grants EXECUTE to PUBLIC. The ACL is preserved,
-- so no REVOKE is needed or wanted here. Everything below the loop is the
-- deployed `pg_proc.prosrc` verbatim.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.repeat_segment(
  p_debate_id uuid,
  p_segment_id uuid,
  p_moderator_user_id uuid,
  p_duration_seconds integer
)
RETURNS listening.debate_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_segment    listening.debate_segments;
  v_end_time   timestamptz;
  v_refund     integer;
  v_speaker_id uuid;
  v_prepping   record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM listening.debate_speakers
    WHERE debate_id = p_debate_id AND user_id = p_moderator_user_id AND role = 'moderator'
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller is not the debate moderator';
  END IF;

  -- Any prep running anywhere in this debate stops here and is paid for up to
  -- this moment. Scoped to the debate rather than to p_segment_id because the
  -- ordinary case is a retake of N-1 while the prep for N is the live one.
  FOR v_prepping IN
    SELECT id FROM listening.debate_segments
    WHERE debate_id = p_debate_id AND prep_started_at IS NOT NULL
    ORDER BY sequence_order
  LOOP
    PERFORM listening.charge_prep(v_prepping.id);
  END LOOP;

  -- Same lock order as end_segment — segment first, then speaker — so a
  -- repeat and an end racing on one segment cannot deadlock.
  SELECT bonus_seconds_used, speaker_id INTO v_refund, v_speaker_id
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF COALESCE(v_refund, 0) > 0 AND v_speaker_id IS NOT NULL THEN
    UPDATE listening.debate_speakers
    SET bonus_time_seconds = bonus_time_seconds + v_refund
    WHERE id = v_speaker_id;
  END IF;

  v_end_time := NOW() + (p_duration_seconds || ' seconds')::interval;

  UPDATE listening.debate_segments
  SET status = 'active', actual_start = NOW(), end_time = v_end_time,
      prep_time_end_time = NULL, paused_remaining_seconds = NULL, bonus_seconds_used = 0
  WHERE id = p_segment_id AND debate_id = p_debate_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

-- No REVOKE: CREATE OR REPLACE preserves the ACL 20260617000000 left here.

-- ============================================================
-- 7. The old prep functions go
-- ============================================================
--
-- Mid-speech prep is removed. It was the only way anyone could stop a live
-- clock, and a later migration replaces that job properly: Pause is the
-- moderator's, it is for interruptions, and it debits nobody. A debater who
-- loses ninety seconds to somebody else's audio failure should not pay for it
-- out of their own prep.
--
-- Dropping is safe here in a way that dropping `start_segment` would not be:
-- these two are not recreated, so there is no ACL to preserve and nothing to
-- re-grant to PUBLIC.
-- ============================================================

DROP FUNCTION IF EXISTS listening.start_prep_time(uuid, uuid, uuid, uuid, integer);
DROP FUNCTION IF EXISTS listening.end_prep_time(uuid, uuid, uuid, uuid);

-- ============================================================
-- 🔴 Apply into a quiet window.
--
-- This migration is safe against an idle database and awkward against a debate
-- in flight. A debate caught mid-prep under the OLD model has a segment sitting
-- at status = 'paused' with a prep_time_end_time, and the only function that
-- could resume it — end_prep_time — no longer exists once section 7 runs. The
-- prep route will 500 for that debate for the rest of the sitting.
--
-- It is recoverable without a database edit: the moderator can still end the
-- paused segment and start the next one, because end_segment and start_segment
-- both accept a paused segment. So this costs a moderator one confusing
-- minute, not a debate — but there is no reason to spend even that. Before
-- applying:
--
--   SELECT id, status FROM listening.debates WHERE status = 'live';
--
-- Expect no rows. If there are any, wait.
-- ============================================================

-- ============================================================
-- Verify after apply (the apply's half, not the repo's):
--
--   SELECT proname, proacl FROM pg_proc p
--     JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'listening'
--      AND proname IN ('charge_prep','start_prep','end_prep',
--                      'start_segment','repeat_segment');
--
-- Expect {postgres=X/postgres} on each: no anon, no authenticated, no bare =X.
--
--   SELECT proname FROM pg_proc p
--     JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'listening'
--      AND proname IN ('start_prep_time','end_prep_time');
--
-- Expect no rows.
-- ============================================================
