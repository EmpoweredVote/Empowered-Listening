-- ============================================================
-- Take the debate row last
-- ============================================================
--
-- Supersedes 20261204070551, which closed the right race and opened a
-- deadlock doing it.
--
-- The race: `listening.start_segment` ended with an unconditional
--
--     UPDATE listening.debates
--     SET status = 'live', actual_start = COALESCE(actual_start, NOW())
--     WHERE id = p_debate_id;
--
-- so a Start landing after the idle watcher, `endDebate` or the expiry timer
-- had finished a debate put it back into `live` -- with its LiveKit room, Mux
-- stream and Deepgram worker already torn down. That is the billing leak the
-- watchers exist to prevent, arriving from the direction they cannot see. The
-- 409 the segment route raises in front of this RPC narrows the window and
-- cannot close it: `d.status` is read on one statement and the RPC runs on a
-- later one, under a later snapshot. The pool bypasses RLS, so the gate has to
-- be in the SQL (CLAUDE.md).
--
-- 🔴 **Why the fix is a guarded write and not a lock.** 20261204070551 read the
-- debate row `FOR UPDATE` near the top. That inverts an ordering that already
-- existed: `listening.end_segment` takes `FOR UPDATE` on the segment and then,
-- in the same transaction, runs `UPDATE listening.debates SET status =
-- 'completed'` when the last segment ends. An UPDATE takes a row lock exactly
-- as FOR UPDATE does, so end_segment is **segments -> debates**.
--
-- With a debates-first lock here the cycle is reachable in an ordinary sitting:
--
--   * the moderator's Start on segment A takes the debate row, then wants
--     segment B through the completion loop below (which charges and banks the
--     previously active segment);
--   * the expiry timer ending segment B holds B, and wants the debate row.
--
-- Postgres aborts one after `deadlock_timeout` with SQLSTATE 40P01. Its message
-- is `deadlock detected`, which matches neither of the route's patterns -- so it
-- surfaces as a 500 with raw server text on the moderator's rail, mid-debate,
-- which is the exact failure this whole line of work set out to prevent. And if
-- the victim is the timer, a legitimate segment end is rolled back instead.
--
-- 🔴 **So the debate row is touched last, as end_segment touches it**, and the
-- guard is the WHERE clause on the write:
--
--     UPDATE listening.debates SET ... WHERE id = $1 AND status IN (...)
--     IF NOT FOUND THEN RAISE
--
-- Under READ COMMITTED an UPDATE that blocks on a concurrently-updated row
-- re-evaluates its WHERE against the new version (EvalPlanQual), so a debate
-- cancelled between the cheap check at the top and this statement matches
-- nothing, `FOUND` is false, and the RAISE aborts the transaction -- rolling
-- back the charging, banking and activation above with it. Nothing is left
-- half-done, which is what made the "no-op the write" version of this fix
-- wrong. It is also the idiom the rest of the app already uses: `endDebate`'s
-- `status IN ('scheduled','live')` write and the idle watcher's guarded cancel
-- are the same shape.
--
-- The unlocked read near the top stays, because it is cheap and it means an
-- ordinary Start on a debate that is plainly over charges nothing before it
-- refuses. `listening.start_prep` reads the debate the same unlocked way.
--
-- 🔴 **The wording of both refusals is load-bearing.** The route maps RPC
-- exceptions by regex:
--
--     /not authorized/i                                            -> 403
--     /cannot (end|start) that segment|invalid sequence|not found/i -> 409
--     anything else                                                 -> 500
--
-- `Cannot start that segment: the debate is cancelled` and `Debate % not found`
-- both match, so no route change is needed. This is also why every literal here
-- is ASCII: applying through the Supabase API transliterates, which is harmless
-- in prose and would silently rewrite a message into one nothing matches.
--
-- No REVOKE block. `start_segment` already exists, so `CREATE OR REPLACE` does
-- not re-grant EXECUTE to PUBLIC, and a DROP would take the revokes of
-- 20260617000000 with it.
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
  v_debate_status text;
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

  -- The cheap refusal, before anything is charged or banked.
  --
  -- After the authorization check, so a caller who is neither the moderator
  -- nor the speaker whose prep is running gets a 403 rather than a 409 that
  -- would tell them whether the debate had ended.
  --
  -- 🔴 No FOR UPDATE, and deliberately so -- see the header. This is a
  -- snapshot read, so it does not close the race by itself. It makes the
  -- ordinary refusal cost nothing; the guarded UPDATE at the bottom is what
  -- makes it correct. listening.start_prep reads the debate the same way.
  SELECT status INTO v_debate_status
  FROM listening.debates
  WHERE id = p_debate_id;

  -- 🔴 `SELECT ... INTO` on no rows leaves the variable NULL, and
  -- `NULL NOT IN (...)` is NULL rather than true -- so without this branch a
  -- missing debate would pass the guard below in silence. Defensive: the
  -- authorization check already fails first for a debate with no speakers.
  IF v_debate_status IS NULL THEN
    RAISE EXCEPTION 'Debate % not found', p_debate_id;
  END IF;

  -- `scheduled` is the first Start of the sitting; `live` is every one after.
  -- `completed` and `cancelled` are the two this exists to refuse.
  IF v_debate_status NOT IN ('scheduled', 'live') THEN
    RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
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
  WHERE id = p_debate_id AND status IN ('scheduled', 'live');

  IF NOT FOUND THEN
    SELECT status INTO v_debate_status
    FROM listening.debates
    WHERE id = p_debate_id;

    IF v_debate_status IS NULL THEN
      RAISE EXCEPTION 'Debate % not found', p_debate_id;
    END IF;

    RAISE EXCEPTION 'Cannot start that segment: the debate is %', v_debate_status;
  END IF;

  RETURN v_segment;
END;
$$;
