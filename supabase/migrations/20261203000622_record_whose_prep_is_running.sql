-- Prep gets an owner.
--
-- The bug: `listening.start_prep_time` writes `paused_remaining_seconds`,
-- `prep_time_end_time` and `status = 'paused'`, and throws `p_speaker_id`
-- away. Nothing in the database records whose prep is running. The only copy
-- of that fact lives in `ModeratorPanel`'s React state, and `end_prep_time`
-- debits whichever speaker id the client then names. So a moderator who
-- reloads mid-prep debits the wrong speaker's prep pool, and no other seat —
-- the cockpit header included — can learn whose prep it is at all.
--
-- The fix: one nullable column on the segment, written at prep start, read at
-- prep end, cleared on the way out. The caller-supplied `p_speaker_id` stays
-- in both signatures because the authorisation check uses it ("the moderator
-- or the target speaker"), but it no longer decides which pool moves.
--
-- 🔴 CREATE OR REPLACE, never DROP + CREATE. Neither signature changes, so
-- replacement is available, and it preserves the ACL. A DROP would take the
-- revokes of 20260617000000 with it and re-grant EXECUTE to PUBLIC — the June
-- 2026 IDOR, reopened. No GRANT appears in this file, deliberately.

-- ============================================================
-- 1. The column
-- ============================================================

ALTER TABLE listening.debate_segments
  ADD COLUMN IF NOT EXISTS prep_speaker_id uuid REFERENCES listening.debate_speakers(id);

COMMENT ON COLUMN listening.debate_segments.prep_speaker_id IS
  'The debate_speakers.id whose prep clock is running on this segment. Set by listening.start_prep_time, cleared by listening.end_prep_time. NULL whenever no prep is running. This, not the caller-supplied id, decides whose prep pool is debited.';

-- ============================================================
-- 2. start_prep_time — record whose prep this is
-- ============================================================
--
-- The body below is 20261122021912_charge_every_path_that_ends_a_segment.sql
-- verbatim, with exactly one line added: `prep_speaker_id = p_speaker_id` in
-- the UPDATE.
--
-- 🔴 The `listening.charge_segment_overrun(p_segment_id)` call has NOT moved.
-- It stays before the clock is paused, while the segment is still 'active' and
-- still carries the end_time the overrun is measured from. Prep taken after
-- the buzzer is one of the three paths that stop a clock; that call is what
-- holds `bonus_time_seconds + SUM(bonus_seconds_used) = 60`.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.start_prep_time(
  p_debate_id uuid,
  p_segment_id uuid,
  p_speaker_id uuid,
  p_caller_user_id uuid,
  p_prep_seconds integer
)
RETURNS TABLE(segment listening.debate_segments, prep_remaining integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_segment           listening.debate_segments;
  v_pool              integer;
  v_remaining_seconds integer;
  v_prep_end          timestamptz;
  v_used              integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM listening.debate_speakers
    WHERE debate_id = p_debate_id AND user_id = p_caller_user_id
      AND (role = 'moderator' OR id = p_speaker_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized: caller is not the moderator or the target speaker';
  END IF;

  SELECT prep_time_seconds INTO v_pool
  FROM listening.debate_speakers WHERE id = p_speaker_id;

  IF v_pool IS NULL OR v_pool <= 0 THEN
    RAISE EXCEPTION 'Speaker has no prep time remaining';
  END IF;

  SELECT * INTO v_segment FROM listening.debate_segments WHERE id = p_segment_id;
  IF v_segment IS NULL THEN
    RAISE EXCEPTION 'Segment % not found', p_segment_id;
  END IF;
  IF v_segment.status != 'active' OR v_segment.end_time IS NULL THEN
    RAISE EXCEPTION 'Cannot start prep: segment is not currently active';
  END IF;

  -- Charged before the clock is paused, while the segment is still 'active'
  -- and still carries the end_time the overrun is measured from.
  v_used := listening.charge_segment_overrun(p_segment_id);

  v_remaining_seconds := GREATEST(0, EXTRACT(EPOCH FROM (v_segment.end_time - NOW()))::integer);
  v_prep_end := NOW() + (LEAST(p_prep_seconds, v_pool) || ' seconds')::interval;

  UPDATE listening.debate_segments
  SET paused_remaining_seconds = v_remaining_seconds,
      end_time = NULL,
      prep_time_end_time = v_prep_end,
      prep_speaker_id = p_speaker_id,
      status = 'paused',
      bonus_seconds_used = COALESCE(bonus_seconds_used, 0) + v_used
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN QUERY SELECT v_segment, v_pool;
END;
$$;

-- ============================================================
-- 3. end_prep_time — debit the speaker the segment names
-- ============================================================
--
-- The body below is 20260421000001_speaker_room_rpcs.sql verbatim, with three
-- changes and nothing else:
--
--   a. `v_prep_owner` is declared and resolved to
--      COALESCE(v_segment.prep_speaker_id, p_speaker_id). The COALESCE covers
--      a prep that was already running when this migration deployed: that row
--      has no prep_speaker_id and the caller's id is the only one there is.
--   b. The speaker debit targets `v_prep_owner` instead of `p_speaker_id`.
--   c. The segment UPDATE clears `prep_speaker_id`.
--
-- 🔴 (a) is resolved BEFORE the segment UPDATE on purpose. That UPDATE ends
-- with `RETURNING * INTO v_segment`, so after it runs `v_segment.prep_speaker_id`
-- is the NULL that (c) just wrote. Reading the COALESCE after the UPDATE would
-- fall through to p_speaker_id every time and leave the bug exactly where it
-- was, with a migration in the tree claiming it was fixed.
--
-- The approximate `v_prep_seconds_used` arithmetic is untouched. It is
-- conservative to the point of usually being 0, which is a known v1
-- shortcoming and not this migration's business.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.end_prep_time(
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
  v_segment listening.debate_segments;
  v_new_end timestamptz;
  v_prep_seconds_used integer;
  v_prep_owner uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM listening.debate_speakers
    WHERE debate_id = p_debate_id AND user_id = p_caller_user_id
      AND (role = 'moderator' OR id = p_speaker_id)
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT * INTO v_segment FROM listening.debate_segments WHERE id = p_segment_id;
  IF v_segment.status != 'paused' OR v_segment.prep_time_end_time IS NULL THEN
    RAISE EXCEPTION 'Segment is not currently in prep-pause state';
  END IF;
  IF v_segment.paused_remaining_seconds IS NULL THEN
    RAISE EXCEPTION 'Segment has no paused_remaining_seconds snapshot — cannot resume';
  END IF;

  -- Whose prep this is was decided at prep start and written on the segment.
  -- The caller's p_speaker_id is a fallback for prep already running when this
  -- deployed, never an override.
  v_prep_owner := COALESCE(v_segment.prep_speaker_id, p_speaker_id);

  -- Faithful restore: use snapshot, NOT allocated_seconds
  v_new_end := NOW() + (v_segment.paused_remaining_seconds || ' seconds')::interval;

  -- Approximate prep seconds used (v1: bounded by pool, safe side)
  IF NOW() >= v_segment.prep_time_end_time THEN
    -- Prep ran to natural end — estimate used as pool consumed
    v_prep_seconds_used := GREATEST(0,
      EXTRACT(EPOCH FROM (v_segment.prep_time_end_time - NOW() + (v_segment.paused_remaining_seconds || ' seconds')::interval))::integer
    );
  ELSE
    -- Early stop — conservative: track 0 to avoid over-decrement
    v_prep_seconds_used := 0;
  END IF;

  UPDATE listening.debate_segments
  SET end_time = v_new_end,
      prep_time_end_time = NULL,
      paused_remaining_seconds = NULL,
      prep_speaker_id = NULL,
      status = 'active'
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  UPDATE listening.debate_speakers
  SET prep_time_seconds = GREATEST(0, prep_time_seconds - v_prep_seconds_used)
  WHERE id = v_prep_owner;

  RETURN v_segment;
END;
$$;

-- No GRANT. Client EXECUTE on both functions stays revoked (20260617000000);
-- CREATE OR REPLACE leaves that ACL exactly as it found it. Verify after apply:
--   SELECT proname, proacl FROM pg_proc
--    WHERE proname IN ('start_prep_time','end_prep_time');
-- Expect no anon, authenticated or PUBLIC entry on either.
