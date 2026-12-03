-- ============================================================
-- Pause: a moderator-only stop that costs nobody anything
-- ============================================================
--
-- Until the prep migration, the only way to stop a live clock was to start
-- prep, which paused the speech and charged the time to a debater's own pool.
-- That migration moved prep to where it belongs (before your turn, out of your
-- own budget) and dropped the mid-speech version. This one fills the hole it
-- left: a barking dog or a dead microphone has no answer.
--
-- Prep is thinking time and it costs you. Pause is for interruptions and it
-- costs nobody. A debater who loses ninety seconds to somebody else's audio
-- failure must not pay for it out of their own prep.
--
-- 🔴 `status = 'paused'` means exactly one thing from here on: the moderator
-- pressed Pause. The prep migration stopped producing it for prep.
--
-- 🔴 The PAUSE costs nobody; the speech before it still does. Pause is a
-- clock-stopper, and CLAUDE.md's rule is that anything that stops a segment's
-- clock charges through `listening.charge_segment_overrun`. So pause_segment
-- calls it BEFORE pausing, while the segment is still 'active' and still carries
-- the end_time the overrun is measured from — the shape the dropped
-- start_prep_time had. A paused segment charges 0 by that function's own rule
-- (not active, no end_time, snapshot set), so without this a moderator could
-- pause a speaker already in bonus time and press End, and the bonus seconds
-- already spoken would never be deducted: a pause as an overrun eraser. The
-- seconds returned are ACCUMULATED into bonus_seconds_used (+=, never
-- assignment) so a later repeat_segment refunds the whole of what the take cost.
-- Those seconds were spent whether or not the dog barked. What the pause adds —
-- the silence while it lasts — is charged to nobody: no pool, no counter.
-- resume_segment charges nothing at all.
--
-- Because the overrun is settled at pause time, the snapshot is CLAMPED:
-- `paused_remaining_seconds = GREATEST(0, end_time - NOW())`. A negative
-- remainder would put end_time back in the past on resume and charge the same
-- seconds a second time.
--
-- 🔴 A pause is unbounded. No cap, no timer, no auto-resume: a dead microphone
-- takes as long as it takes.
--
-- 🔴 On ACLs. Both functions are new, and a newly created Postgres function
-- grants EXECUTE to PUBLIC by default. Migration 20260617000000 revoked the
-- existing set after a June 2026 audit found these RPCs callable by `anon`
-- over POST /rest/v1/rpc/<fn> while trusting a caller-supplied user id — an
-- IDOR. Each is revoked from PUBLIC, anon, authenticated and service_role in
-- this same file; the app connects as `postgres`. No GRANT appears here.
--
-- 🔴 On authorisation. The app's route handlers connect as `postgres` through
-- `getPool()`, which bypasses RLS, so the moderator gate is in the function
-- body. A NULL caller matches nothing, because `=` against NULL yields NULL
-- rather than true — deliberate, not incidental.
--
-- 🔴 Resume writes a new `end_time`. Every path that changes a segment's
-- `end_time` has to re-arm the server-side expiry timer; the route does it
-- after this returns.
-- ============================================================

-- ============================================================
-- 1. pause_segment
-- ============================================================

CREATE FUNCTION listening.pause_segment(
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
  v_segment   listening.debate_segments;
  v_remaining integer;
  v_used      integer;
BEGIN
  -- The moderator's alone, matched on the seat's role within THIS debate.
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.role = 'moderator'
      AND ds.user_id = p_caller_user_id
  ) THEN
    RAISE EXCEPTION 'Not authorized: only the moderator may pause a segment';
  END IF;

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  -- Only a running clock can be stopped. A second Pause must not overwrite the
  -- snapshot of the first with a NULL end_time's arithmetic.
  IF v_segment.status <> 'active' OR v_segment.end_time IS NULL THEN
    RAISE EXCEPTION 'Cannot pause: that segment is not running';
  END IF;

  -- Charged before the clock is stopped, while the segment is still 'active'
  -- and still carries the end_time the overrun is measured from. See the header.
  v_used := listening.charge_segment_overrun(p_segment_id);

  -- Clamped: the overrun is settled above, so it must not be carried again.
  v_remaining := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_segment.end_time - NOW())))::integer);

  UPDATE listening.debate_segments
  SET paused_remaining_seconds = v_remaining,
      end_time = NULL,
      status = 'paused',
      -- Accumulated, never assigned.
      bonus_seconds_used = COALESCE(bonus_seconds_used, 0) + v_used
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.pause_segment(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.pause_segment(uuid, uuid, uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 2. resume_segment
-- ============================================================

CREATE FUNCTION listening.resume_segment(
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
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.role = 'moderator'
      AND ds.user_id = p_caller_user_id
  ) THEN
    RAISE EXCEPTION 'Not authorized: only the moderator may resume a segment';
  END IF;

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  IF v_segment.status <> 'paused' OR v_segment.paused_remaining_seconds IS NULL THEN
    RAISE EXCEPTION 'Cannot resume: that segment is not paused';
  END IF;

  UPDATE listening.debate_segments
  SET end_time = NOW() + (v_segment.paused_remaining_seconds || ' seconds')::interval,
      paused_remaining_seconds = NULL,
      status = 'active'
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.resume_segment(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.resume_segment(uuid, uuid, uuid) FROM anon, authenticated, service_role;
