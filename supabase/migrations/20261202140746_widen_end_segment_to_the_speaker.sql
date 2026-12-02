-- Issue #136: a speaker may finish their own segment early.
--
-- Until now `end_segment` accepted only the debate's moderator, so a speaker
-- who had said everything they came to say had to wait out the clock or catch
-- the moderator's eye. This widens the gate to the speaker whose segment it is,
-- and — during a cross-examination, which belongs to no single speaker — to
-- either debater.
--
-- 🔴 This block is the gate that actually binds. The app's route handlers
-- connect as `postgres` through `getPool()`, which bypasses RLS, so a rule that
-- lives only in a policy or only in TypeScript is not a rule. Its mirror is
-- `lib/debate/end-segment-authz.ts` (`canEndSegment`), which decides whether to
-- render the control and lets the route refuse early; if the two ever disagree,
-- this one wins and that file is the bug.
--
-- 🔴 ONLY THE AUTHORISATION BLOCK AND THE THIRD PARAMETER'S NAME CHANGE.
-- Everything from the `SELECT ... FOR UPDATE` down is copied verbatim from
-- 20261122021912_charge_every_path_that_ends_a_segment.sql:142-196 — the row
-- lock, the `charge_segment_overrun` call, the *accumulating*
-- `bonus_seconds_used`, and the flip to `completed` on the last segment. Drift
-- there would silently break the invariant
-- `bonus_time_seconds + SUM(bonus_seconds_used) = 60`.
--
-- The parameter is renamed `p_moderator_user_id` -> `p_caller_user_id`, because
-- it is no longer necessarily a moderator. Postgres refuses to rename an input
-- parameter with CREATE OR REPLACE, so this has to DROP first.

DROP FUNCTION IF EXISTS listening.end_segment(uuid, uuid, uuid);

CREATE FUNCTION listening.end_segment(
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
  --   * the moderator — the clause this function has always had, kept intact so
  --     that widening the rule cannot narrow it;
  --   * the seat the segment belongs to. Matched on `debate_speakers.id`,
  --     because that is what `debate_segments.speaker_id` points at. Matching on
  --     `user_id` would authorise the wrong turn in a debate where one account
  --     holds two seats;
  --   * either debating seat, when the segment belongs to no one. A
  --     cross-examination carries `speaker_id IS NULL` because the floor is
  --     shared, and either side may call it done.
  --
  -- Null safety: `=` against a NULL `p_caller_user_id`, or against an unclaimed
  -- seat's NULL `user_id`, yields NULL rather than true, so neither matches and
  -- an anonymous caller is refused. That is deliberate, not incidental.
  --
  -- If `p_segment_id` names no segment in this debate the scalar subquery is
  -- NULL, which reads as the cross-examination case and lets a debater past
  -- this block. Nothing follows from it: the `SELECT ... FOR UPDATE` below
  -- immediately raises 'Segment not found', so no row is ever touched.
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

  v_used := listening.charge_segment_overrun(p_segment_id);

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

-- 🔴 A DROP takes the ACL with it, and a freshly created function grants
-- EXECUTE to PUBLIC by default. Without this, the drop above would silently
-- re-open the IDOR that migration 20260617000000 closed — `anon` and
-- `authenticated` calling listening RPCs over POST /rest/v1/rpc/<fn> while
-- supplying their own caller id. The function is invoked server-side only,
-- through the `postgres` pool. Restores the ACL the live function had before
-- this migration: {postgres=X/postgres}.
REVOKE ALL ON FUNCTION listening.end_segment(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.end_segment(uuid, uuid, uuid) FROM anon, authenticated, service_role;
