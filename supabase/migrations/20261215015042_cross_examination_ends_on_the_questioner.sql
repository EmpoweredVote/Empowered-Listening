-- A cross-examination ends on the questioner's word, not the witness's.
--
-- `end_segment` has authorised three kinds of caller since #136: the
-- moderator, the seat the segment belongs to, and -- during a
-- cross-examination, which carries `speaker_id IS NULL` because the floor is
-- shared -- either debating seat.
--
-- 🔴 That third clause was too wide. The floor is shared; the questioning is
-- not. Ending a cross-examination is a decision only the side asking the
-- questions can make, because only they know whether they have another one,
-- and reading `speaker_id IS NULL` as "either debater" handed the witness a
-- button that cuts their own cross-examination short. It was found in the
-- sitting on 2026-12-14 (Chris).
--
-- So the clause is keyed on the segment TYPE instead:
--
--   cross_examination_by_neg  -- Negative questions Affirmative  -> Negative ends it
--   cross_examination_by_aff  -- Affirmative questions Negative  -> Affirmative ends it
--
-- The moderator keeps both, through the clause above it, unchanged.
--
-- 🔴 One further narrowing, deliberate. A segment that is NOT a
-- cross-examination and somehow has no `speaker_id` used to fall to both
-- debaters through the same null test. The CASE below returns NULL for every
-- type but the two, and `ds.role = NULL` is NULL rather than true, so such a
-- row now reaches only the moderator. A constructive with no owning seat is a
-- broken debate, not a shared floor, and the moderator can still clear it.
--
-- `lib/debate/end-segment-authz.ts` is the rendering copy of this rule and
-- changes in the same commit. If the two ever disagree, this one wins.
--
-- Nothing below the authorisation block is changed; it is restated only
-- because CREATE OR REPLACE takes the whole function.

CREATE OR REPLACE FUNCTION listening.end_segment(
  p_debate_id uuid,
  p_segment_id uuid,
  p_caller_user_id uuid
)
RETURNS listening.debate_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_segment listening.debate_segments;
  v_prior   listening.debate_segments;
  v_used    integer := 0;
BEGIN
  -- The caller must hold a seat in THIS debate, and that seat must be one of:
  --   * the moderator -- the clause this function has always had, kept intact
  --     so that narrowing the cross-examination rule cannot narrow this one;
  --   * the seat the segment belongs to. Matched on `debate_speakers.id`,
  --     because that is what `debate_segments.speaker_id` points at. Matching
  --     on `user_id` would authorise the wrong turn in a debate where one
  --     account holds two seats;
  --   * the seat on the side asking the questions, when the segment is a
  --     cross-examination. See this migration's header: a CX has no owning
  --     seat, but it is not ownerless, and the witness does not end it.
  --
  -- Null safety: `=` against a NULL `p_caller_user_id`, against an unclaimed
  -- seat's NULL `user_id`, or against the NULL the CASE yields for a segment
  -- that is not a cross-examination, yields NULL rather than true. So none of
  -- the three matches, and an anonymous caller is refused. Deliberate, not
  -- incidental.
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
        OR ds.role = (
          SELECT CASE seg.segment_type
                   WHEN 'cross_examination_by_neg' THEN 'negative'
                   WHEN 'cross_examination_by_aff' THEN 'affirmative'
                 END
          FROM listening.debate_segments seg
          WHERE seg.id = p_segment_id AND seg.debate_id = p_debate_id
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

-- No REVOKE: CREATE OR REPLACE preserves the ACL 20260617000000 left here --
-- the same note 20261203215435 carries over its own replacement of this
-- function. Client EXECUTE stays revoked and nothing below grants it back.

COMMENT ON FUNCTION listening.end_segment(uuid, uuid, uuid) IS
  'Ends a segment. Authorized for the moderator, the seat the segment belongs to, and - during a cross-examination - the seat on the side asking the questions, which is Negative in the first CX and Affirmative in the second. The witness cannot end their own cross-examination.';
