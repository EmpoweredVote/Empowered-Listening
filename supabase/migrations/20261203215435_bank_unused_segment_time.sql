-- ============================================================
-- Banking Time — half of what you did not use is yours to keep
-- ============================================================
--
-- When a segment completes with time left on its clock, half of what was left
-- joins that speaker's bonus pool.
--
--   banked = FLOOR(GREATEST(0, end_time - NOW()) / 2)
--
-- Half rather than all, so debates get shorter, which is intended. Chris,
-- 2026-12-03. The house keeps the odd second, which runs the same way.
--
-- What a banked second is worth was already settled by the previous project:
-- the bonus pool backs prep once the prep pool is gone, so banked seconds buy
-- thinking time. There is no cap on the pool and no cap on what a banked
-- second may be spent on. A consequence recorded rather than guarded against:
-- `expiryTimestamp` is `end_time + bonus`, so a speaker carrying a 450-second
-- pool into 2AR will not be stopped by the server until seven and a half
-- minutes past the clock. Read `banked_seconds` before looking for a bug.
--
-- 🔴 A cross-examination banks nothing, because it has no pool relationship in
-- either direction. `speaker_id IS NULL` on a CX because the floor is shared:
-- `expiryTimestamp` gives it no bonus extension, `charge_segment_overrun`
-- returns 0 for it, and `bonus-pools.ts` shows no drain during one. There is
-- no honest answer to *whose* the unused time would be.
--
-- Three things ride along, all of them in the same file on purpose:
--
--   * `repeat_segment` claws the bank back, because `end_segment` banking
--     without that is a time printing press — end early, bank, repeat, end
--     early again — and the two must never be separately deployable.
--   * `start_segment` banks in the loop that completes a still-active segment,
--     because starting the next segment stops this one's clock just as surely
--     as ending it does, and that path already charges for exactly that reason.
--   * `end_segment` gains a status guard and charges a running prep: the rest
--     of issue #159, folded in because this migration replaces that function
--     anyway.
--
-- 🔴 CREATE OR REPLACE throughout, never DROP. A drop takes the revokes of
-- 20260617000000 with it and re-grants EXECUTE to PUBLIC — the June 2026 IDOR,
-- reopened. No signature below changes.
--
-- 🔴 Every string literal in this file is ASCII. Applying through the Supabase
-- API transliterates non-ASCII: the deployed `start_segment` and
-- `repeat_segment` differ from the files that created them only because an
-- em-dash in a comment became `--`. That is harmless in prose. Inside a
-- literal it would silently rewrite an error message, and a refusal matching
-- none of a route's patterns comes back as a 500 with raw server text on the
-- rail in a live debate.
-- ============================================================

-- ============================================================
-- 0. Apply into a quiet window
-- ============================================================
--
-- 🔴 Check first, and expect no rows:
--
--     SELECT id, title FROM listening.debates WHERE status = 'live';
--
-- Two reasons, and the second is the one that bites. `ALTER TABLE ... ADD
-- COLUMN ... NOT NULL DEFAULT 0` is a catalog-only change on PG11+ and rewrites
-- nothing, but it still takes ACCESS EXCLUSIVE on `listening.debate_segments`
-- and will queue behind any open transaction on that table — and every tick of
-- a live debate is one. And this replaces three functions a live debate is
-- actively calling: a moderator pressing Start or End during the apply gets
-- the old body or the new one, never a mixture, but a lock wait is a lock wait
-- and the rail will sit there.
--
-- Nothing here is destructive, so a debate caught mid-apply loses no data.
-- It is the waiting that is worth avoiding.
-- ============================================================

-- ============================================================
-- 1. Where a take's saving is recorded
-- ============================================================
--
-- Writing it on the row, rather than only crediting the pool, is what makes
-- the feature legible afterwards and what gives `repeat_segment` something
-- exact to take back. Same argument the two prep counters already make.
--
-- Existing rows take the default, which is true: nothing has banked.
-- ============================================================

ALTER TABLE listening.debate_segments
  ADD COLUMN IF NOT EXISTS banked_seconds integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN listening.debate_segments.banked_seconds IS
  'Seconds this take of this segment added to its speaker bonus pool: half of '
  'the time left on the clock when it completed, floored. Accumulates, never '
  'assigned. listening.repeat_segment claws back what is still in the pool and '
  'reduces this by exactly what it recovered, so a benefit already spent is '
  'not taken twice. Zero for a cross-examination, which has no speaker.';

-- ============================================================
-- 2. bank_unused_segment_time — the sibling of charge_segment_overrun
-- ============================================================
--
-- One column, one direction, its own guards. It is deliberately NOT a branch
-- inside `charge_segment_overrun`, and `pause_segment` is the reason: that
-- function calls the charge and then stores the whole unused remainder in
-- `paused_remaining_seconds`, which `resume_segment` hands back as a fresh
-- `end_time`. Banking inside the charge would credit half the remaining time
-- *and* return all of it, so pause, resume, pause, resume would mint bonus
-- seconds without limit. Banking's callers are a subset of charging's, and a
-- different set of callers is honestly expressed as a different function.
--
-- 🔴 The guard set is `charge_segment_overrun`'s, copied rather than
-- re-derived, with the final comparison mirrored. The two are therefore
-- mutually exclusive: a segment is either past its deadline or short of it, so
-- exactly one of the pair ever returns a non-zero number for one stop of one
-- clock.
--
-- 🔴 `status = 'active'` and `paused_remaining_seconds IS NULL` together mean
-- a segment ended out of a pause banks nothing. A paused segment has a NULL
-- `end_time` and holds its remainder elsewhere, so banking from there would
-- need a second arithmetic path — for a repair case (the moderator ending a
-- segment they had stopped) rather than for a speaker deciding they are done.
-- One guard set, and no second way to compute the same number.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.bank_unused_segment_time(p_segment_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prior     listening.debate_segments;
  v_remaining numeric;
  v_banked    integer := 0;
BEGIN
  -- Segment first, then speaker. Every caller of charge_segment_overrun and
  -- charge_prep takes the locks in this order, so a bank racing a charge
  -- inside one debate cannot deadlock.
  SELECT * INTO v_prior
  FROM listening.debate_segments
  WHERE id = p_segment_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_prior.status <> 'active'
     OR v_prior.speaker_id IS NULL
     OR v_prior.end_time IS NULL
     OR v_prior.paused_remaining_seconds IS NOT NULL
     OR NOW() >= v_prior.end_time
  THEN
    RETURN 0;
  END IF;

  v_remaining := EXTRACT(EPOCH FROM (v_prior.end_time - NOW()));

  -- Half, never all, and the odd second stays with the house. GREATEST(0, ...)
  -- because a credit is money: a clock that read backwards would otherwise
  -- *debit* a pool, and the guard above already excludes the ordinary case.
  v_banked := GREATEST(0, FLOOR(v_remaining / 2))::integer;

  IF v_banked = 0 THEN
    RETURN 0;
  END IF;

  -- debate_speakers.bonus_time_seconds is nullable (20260420000000), so the
  -- credit coalesces rather than writing NULL + n.
  UPDATE listening.debate_speakers
  SET bonus_time_seconds = COALESCE(bonus_time_seconds, 0) + v_banked
  WHERE id = v_prior.speaker_id;

  -- Accumulated, never assigned, for the reason the prep counters accumulate:
  -- a counter a retake reverses has to hold the whole of what this take made.
  UPDATE listening.debate_segments
  SET banked_seconds = COALESCE(banked_seconds, 0) + v_banked
  WHERE id = p_segment_id;

  RETURN v_banked;
END;
$$;

-- service_role included: a default-privileges grant in this schema hands it
-- EXECUTE on a newly created function, and every sibling RPC here is revoked
-- from it. The app connects as `postgres`, not service_role.
REVOKE ALL ON FUNCTION listening.bank_unused_segment_time(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.bank_unused_segment_time(uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 3. end_segment — banks, charges a prep, and gains a status guard
-- ============================================================
--
-- Three changes. Everything else is the deployed `pg_proc.prosrc` verbatim,
-- read back from the instance on 2026-12-03 rather than copied from
-- 20261202140746 — the two differ, in comments only, because the apply
-- transliterated an em-dash.
--
--   a. `PERFORM listening.charge_prep(p_segment_id)`. The rest of issue #159:
--      this was the last RPC that could take a segment out of prep for free.
--      In every reachable state it is a no-op — `listening.start_prep` refuses
--      while any segment is `active` or `paused`, and `start_segment` and
--      `repeat_segment` both charge any prep they interrupt, so a prep running
--      alongside an active segment has no path to exist. It is defence in
--      depth against the path nobody has thought of, it costs a lock this
--      function already holds, and charge_prep returns immediately when
--      `prep_started_at` is NULL.
--
--   b. A status guard, also #159. 🔴 It cannot simply raise on anything that
--      is not `active`: `performSegmentEnd` documents itself as safe to run
--      twice and has to be, because a client End and the server expiry timer
--      can both reach it.
--        * `active`, `paused` proceed. A moderator ending a segment they
--          paused is a supported path; advance-slot.ts renders End for it.
--        * `completed` returns the row untouched. Today a second end rewrites
--          actual_end to NOW(); a no-op is both idempotent and more truthful
--          about when the segment actually ended.
--        * `upcoming` raises. This is the hole: ending an upcoming segment
--          marked it completed, left prep_started_at, prep_speaker_id and
--          prep_time_end_time set, and charged nothing. Free prep, plus
--          exactly the stale owner store/debateStore.ts says cannot happen.
--
--   c. `PERFORM listening.bank_unused_segment_time(p_segment_id)`, after the
--      charge and before the UPDATE that completes the row, because both read
--      `status = 'active'`. The two are mutually exclusive, so the order
--      between them is for determinism rather than correctness.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.end_segment(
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
  v_segment listening.debate_segments;
  v_prior   listening.debate_segments;
  v_used    integer := 0;
BEGIN
  -- The caller must hold a seat in THIS debate, and that seat must be one of:
  --   * the moderator -- the clause this function has always had, kept intact
  --     so that widening the rule cannot narrow it;
  --   * the seat the segment belongs to. Matched on `debate_speakers.id`,
  --     because that is what `debate_segments.speaker_id` points at. Matching
  --     on `user_id` would authorise the wrong turn in a debate where one
  --     account holds two seats;
  --   * either debating seat, when the segment belongs to no one. A
  --     cross-examination carries `speaker_id IS NULL` because the floor is
  --     shared, and either side may call it done.
  --
  -- Null safety: `=` against a NULL `p_caller_user_id`, or against an
  -- unclaimed seat's NULL `user_id`, yields NULL rather than true, so neither
  -- matches and an anonymous caller is refused. Deliberate, not incidental.
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.user_id = p_caller_user_id
      AND (
        ds.role = 'moderator'
        OR ds.id = (
          SELECT seg.speaker_id
          FROM listening.debate_segments seg
          WHERE seg.id = p_segment_id AND seg.debate_id = p_debate_id
        )
        OR (
          ds.role IN ('affirmative', 'negative')
          AND (
            SELECT seg.speaker_id
            FROM listening.debate_segments seg
            WHERE seg.id = p_segment_id AND seg.debate_id = p_debate_id
          ) IS NULL
        )
      )
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller may not end this segment';
  END IF;

  SELECT * INTO v_prior
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  -- (b) A segment that has not started cannot be ended. This is the #159 hole:
  -- without it, an upcoming row with a live prep went to 'completed' carrying
  -- every prep field, and nothing was charged.
  IF v_prior.status = 'upcoming' THEN
    RAISE EXCEPTION 'Cannot end that segment: it has not started';
  END IF;

  -- (b) Idempotent, because two callers legitimately race here.
  --
  -- 🔴 It still reconciles the debate row before returning. `performSegmentEnd`
  -- releases the egress, the Mux stream and the transcription worker only when
  -- it reads `debates.status = 'completed'`, so pressing End again on the final
  -- segment is a repair path for a debate whose teardown did not happen -- and
  -- a bare early return would have killed it. `end_time` is COALESCEd rather
  -- than rewritten, because the first end is when the debate actually ended.
  IF v_prior.status = 'completed' THEN
    IF v_prior.sequence_order = (
      SELECT MAX(sequence_order) FROM listening.debate_segments WHERE debate_id = p_debate_id
    ) THEN
      UPDATE listening.debates
      SET status = 'completed', end_time = COALESCE(end_time, NOW())
      WHERE id = p_debate_id AND status NOT IN ('completed', 'cancelled');
    END IF;
    RETURN v_prior;
  END IF;

  -- (a) Pay for any thinking still on the clock. A no-op in every reachable
  -- state; see the header.
  PERFORM listening.charge_prep(p_segment_id);

  v_used := listening.charge_segment_overrun(p_segment_id);

  -- (c) The other side of the same question: a clock stopped short of its
  -- deadline hands half of what is left to the speaker who did not use it.
  PERFORM listening.bank_unused_segment_time(p_segment_id);

  UPDATE listening.debate_segments
  SET status = 'completed',
      actual_end = NOW(),
      -- Accumulated, not assigned: a segment can be charged once when prep
      -- starts and again when it ends, and the counter is what a repeat
      -- refunds, so it has to hold the whole of what this take cost.
      bonus_seconds_used =
        CASE WHEN v_prior.status = 'active'
             THEN COALESCE(bonus_seconds_used, 0) + v_used
             ELSE bonus_seconds_used END
  WHERE id = p_segment_id AND debate_id = p_debate_id
  RETURNING * INTO v_segment;

  -- If this was the last segment, mark debate completed
  IF v_segment.sequence_order = (
    SELECT MAX(sequence_order) FROM listening.debate_segments WHERE debate_id = p_debate_id
  ) THEN
    UPDATE listening.debates SET status = 'completed', end_time = NOW() WHERE id = p_debate_id;
  END IF;

  RETURN v_segment;
END;
$$;

-- No REVOKE: CREATE OR REPLACE preserves the ACL 20261202140746 restored.
-- Verify after apply.

-- ============================================================
-- 4. start_segment — the completion loop banks too
-- ============================================================
--
-- One change: `PERFORM listening.bank_unused_segment_time(v_active.id)` beside
-- the charge, inside the loop that completes a still-active segment.
--
-- The moderator starting the next segment stops this one's clock just as
-- surely as ending it does, and this path already charges for exactly that
-- reason. A speaker gaining bonus seconds because the moderator cut them off
-- reads oddly, and it is still right: the time was not used, and the
-- alternative is two different rules for two paths that do the same thing to
-- the clock.
--
-- 🔴 Everything else is the deployed prosrc verbatim, read back on 2026-12-03.
-- It differs from 20261203143832 in two comments only: an em-dash became `--`
-- and a `(b) ` marker was dropped by the apply. The deployed text is what is
-- reproduced here, so this replacement reverts nothing.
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
  v_target_status text;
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

  -- 🔴 FOR UPDATE, and that is the whole of why this guard works.
  --
  -- Under READ COMMITTED every statement takes a fresh snapshot, so an
  -- unlocked read does not serialize two callers: both would see 'upcoming',
  -- both would pass the test below, and the second's loop -- a later
  -- statement, so a later snapshot -- would find the row the first made active
  -- and bank half its clock. The reachable pair is the prep force-end racing a
  -- moderator's Start. Every sibling in this family re-checks status under its
  -- own FOR UPDATE for exactly this reason.
  SELECT sequence_order, status INTO v_target_order, v_target_status
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF v_target_order IS NULL THEN
    RAISE EXCEPTION 'Segment % not found for debate %', p_segment_id, p_debate_id;
  END IF;

  -- 🔴 Without this, banking is mintable by pressing Start twice.
  --
  -- The loop below sweeps *every* active segment, including this one, and the
  -- sequence check does not stop it: an active segment is not completed, so
  -- `v_max_completed + 1` is still itself. A second start would therefore bank
  -- half the remaining clock, complete the row, and the UPDATE at the bottom
  -- would re-activate it with a fresh full clock. A seven-minute NC restarted
  -- at zero banks 210 seconds, and another 210 on the next press.
  --
  -- The rail never offers it, because advanceSlot shows `start` only when
  -- nothing is running. The route takes any moderator's token, and the prep
  -- force-end racing a moderator's Start reaches it too. Restarting a running
  -- take is what `repeat_segment` is for, and that one refunds what the take
  -- cost rather than paying for it twice.
  -- 🔴 `<> 'upcoming'`, not `= 'active'`. A *paused* target passes an
  -- active-only test and passes the sequence check (paused is not completed),
  -- banks nothing in the loop, and then the UPDATE at the bottom throws away
  -- `paused_remaining_seconds` and writes a whole fresh allocation. So 400
  -- seconds spoken, paused, restarted and ended at once banks half of 420.
  -- A 'completed' target already fails the sequence check below, so this is
  -- reachable-equivalent and says something truer when it refuses.
  IF v_target_status <> 'upcoming' THEN
    RAISE EXCEPTION 'Cannot start that segment: it is %', v_target_status;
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

  -- Mark any currently active segment completed -- and charge it. Starting the
  -- next segment stops the previous one's clock just as surely as ending it
  -- does, and before this it did so for free.
  -- `id <> p_segment_id` is the brace to the guard's belt, and is right on its
  -- own terms: this loop exists to finish the *previous* segment, which is
  -- never the one being started.
  FOR v_active IN
    SELECT id FROM listening.debate_segments
    WHERE debate_id = p_debate_id AND status = 'active' AND id <> p_segment_id
    ORDER BY sequence_order
  LOOP
    v_used := listening.charge_segment_overrun(v_active.id);
    -- And bank what it did not use. The charge and the bank are the two
    -- branches of one question, and exactly one of them can be non-zero.
    PERFORM listening.bank_unused_segment_time(v_active.id);
    UPDATE listening.debate_segments
    SET status = 'completed',
        actual_end = NOW(),
        bonus_seconds_used = COALESCE(bonus_seconds_used, 0) + v_used
    WHERE id = v_active.id;
  END LOOP;

  -- Pay for the thinking before the talking starts. Free if no prep was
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

-- No REVOKE: CREATE OR REPLACE preserves the ACL 20260617000000 left here.

-- ============================================================
-- 5. repeat_segment — a retake takes back the bank it can still reach
-- ============================================================
--
-- 🔴 Without this, a retake is a time printing press. End AC two minutes
-- early, bank 60; repeat AC, end two minutes early, bank 60 again. The pool
-- grows without limit, and since the bonus pool backs prep, the mint is on
-- thinking time too. This is why the claw-back and the banking are one
-- migration: `end_segment` banking without this, live, between two applies, is
-- that press running in production.
--
-- 🔴 It claws back with LEAST, never `GREATEST(0, pool - banked)`. Banked
-- seconds can leave the pool before the retake -- as overrun, or as prep spill
-- in a later gap the same debater owns -- and a clamped subtraction then
-- forgives the unpayable remainder while zeroing the counter, so the left-hand
-- side of the invariant keeps a term the right-hand side has thrown away:
--
--   NC ends 90s early -> bank 45, pool 105. NR overruns by 105 -> pool 0,
--   bonus_seconds_used(NR) = 105. Repeat NC -> GREATEST(0, 0 - 45) recovers
--   nothing and banked_seconds(NC) := 0. The equality is now
--   0 + 105 + 0 = 60 + 0: off by 45, permanently, with nothing on any row
--   saying so.
--
-- With LEAST the same run ends 0 + 105 + 0 = 60 + 45. The rule it follows is
-- already in the project: a benefit already taken is not refunded, which is
-- why a retake does not refund the prep counters either. What a retake can
-- take back is the banked time still sitting in the pool, and no more.
--
-- 🔴 The refund runs before the claw-back, and that is deliberate: the refund
-- restores what this take spent and the claw-back removes what this take
-- earned, so netting them within the take is correct and lets a take that both
-- overran and ended early settle to exactly the 60 it started from.
--
-- 🔴 Everything else is the deployed prosrc verbatim, read back on 2026-12-03.
-- It differs from 20261203143832 in one comment only, where two em-dashes
-- became `--` during the apply.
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
  v_banked     integer;
  v_recovered  integer := 0;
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

  -- Same lock order as end_segment -- segment first, then speaker -- so a
  -- repeat and an end racing on one segment cannot deadlock.
  SELECT bonus_seconds_used, banked_seconds, speaker_id
    INTO v_refund, v_banked, v_speaker_id
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF COALESCE(v_refund, 0) > 0 AND v_speaker_id IS NOT NULL THEN
    UPDATE listening.debate_speakers
    SET bonus_time_seconds = bonus_time_seconds + v_refund
    WHERE id = v_speaker_id;
  END IF;

  -- Take back what this take earned, but only what is still there to take.
  IF COALESCE(v_banked, 0) > 0 AND v_speaker_id IS NOT NULL THEN
    SELECT LEAST(v_banked, GREATEST(COALESCE(bonus_time_seconds, 0), 0))
      INTO v_recovered
    FROM listening.debate_speakers
    WHERE id = v_speaker_id
    FOR UPDATE;

    IF v_recovered > 0 THEN
      UPDATE listening.debate_speakers
      SET bonus_time_seconds = COALESCE(bonus_time_seconds, 0) - v_recovered
      WHERE id = v_speaker_id;
    END IF;
  END IF;

  v_end_time := NOW() + (p_duration_seconds || ' seconds')::interval;

  UPDATE listening.debate_segments
  SET status = 'active', actual_start = NOW(), end_time = v_end_time,
      prep_time_end_time = NULL, paused_remaining_seconds = NULL, bonus_seconds_used = 0,
      -- Reduced by what was actually recovered, never zeroed: what could not
      -- be taken back is a benefit the debater already spent, and the
      -- right-hand side of the invariant has to keep carrying it.
      banked_seconds = COALESCE(v_banked, 0) - v_recovered
  WHERE id = p_segment_id AND debate_id = p_debate_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

-- No REVOKE: CREATE OR REPLACE preserves the ACL 20260617000000 left here.
