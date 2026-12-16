-- ============================================================
-- Pause a running prep: the moderator's stop for the gap between segments
-- ============================================================
--
-- Issue #163. Automatic prep (#162) put a prep clock in every gap from AC
-- onward under `between_segments = 'prep'`, and `listening.pause_segment` acts
-- only on an `active` segment. So an interruption between segments -- a dead
-- microphone, a dropped connection -- billed to whichever debater owned that
-- window, which is the exact thing §6 of the between-segment-prep design split
-- Pause from prep to prevent:
--
--   a debater who loses ninety seconds to somebody else's audio failure should
--   not pay for it out of their own prep
--
-- 🔴 `pause_segment` and `resume_segment` are NOT touched. The issue offered
-- teaching them to act on an `upcoming` row as one route; this takes the other
-- -- two sibling functions -- so that segment pause stays byte-for-byte what is
-- deployed, and so that "paused" keeps meaning one thing on a segment row:
-- `status = 'paused'` is still only ever the moderator's Pause of a speech.
-- A paused PREP leaves the row `upcoming`.
--
-- The model:
--
--   prep running = status = 'upcoming' AND prep_started_at IS NOT NULL
--   prep paused  = the above AND prep_paused_at IS NOT NULL
--
-- A paused prep is still a prep, for every reader that asks "is there a prep
-- on this row": `start_prep` still refuses a second one, `repeat_segment`,
-- `start_segment`, `end_prep` and `endDebate` still find it and charge it.
-- That is deliberate: every one of those paths already goes through
-- `charge_prep`, so teaching that one function about the pause makes all four
-- right at once, rather than leaving a fifth path to discover.
--
-- Resume shifts `prep_started_at` forward by the length of the pause -- the
-- issue's "resume rewriting prep_started_at to NOW() - elapsed_so_far" -- so
-- the charge arithmetic after a resume is untouched, and every client clock
-- that counts from `prep_started_at` keeps working. `prep_time_end_time`, the
-- force-end floor, shifts by the same interval.
--
-- 🔴 On ACLs. `pause_prep` and `resume_prep` are new, and a newly created
-- Postgres function grants EXECUTE to PUBLIC by default -- `CREATE OR REPLACE`
-- does not spare a function that did not exist before. Each is revoked from
-- PUBLIC, anon, authenticated and service_role in this file, as every sibling
-- is (20260617000000 and the June 2026 IDOR audit). `charge_prep` is replaced
-- with CREATE OR REPLACE, never DROP + CREATE, so it keeps its revokes; the
-- revoke is repeated anyway because re-running it is free and a re-run of this
-- file on a database where it was somehow dropped would otherwise re-grant.
-- No GRANT appears in this file.
--
-- 🔴 On authorisation. The app connects as `postgres` through `getPool()`,
-- which bypasses RLS, so the moderator gate is in each function body. A NULL
-- caller matches nothing.
--
-- 🔴 Every RAISE below matches the pause route's patterns --
-- /not authorized/i -> 403, /cannot pause|cannot resume|not found/i -> 409 --
-- and is ASCII, because an API apply transliterates non-ASCII inside literals.
--
-- 🔴 Locks. Each new function locks exactly one row: the segment. charge_prep
-- keeps its segment -> speaker order. Nothing here touches listening.debates.
-- ============================================================

-- ============================================================
-- 1. The column
-- ============================================================

ALTER TABLE listening.debate_segments
  ADD COLUMN IF NOT EXISTS prep_paused_at timestamptz;

COMMENT ON COLUMN listening.debate_segments.prep_paused_at IS
  'When the moderator paused the prep running before this segment, on the server''s clock. NULL unless a prep is running AND paused. Only meaningful while prep_started_at is set. Set by listening.pause_prep; cleared by listening.resume_prep, which shifts prep_started_at forward by the pause, and by listening.charge_prep, which charges only up to this moment. Paused time is charged to nobody.';

-- ============================================================
-- 2. charge_prep -- measure to the pause, not to NOW()
-- ============================================================
--
-- One change from 20261203143832, and one cleared column:
--
--   v_elapsed is measured to COALESCE(prep_paused_at, NOW()). A prep that is
--   paused when something ends it -- the moderator's Start, `I'm ready`, a
--   retake, the debate ending -- is charged for the thinking before the pause
--   and nothing for the pause itself.
--
--   prep_paused_at is cleared with the other prep columns, so a later prep on
--   the same row (after a retake) does not inherit a stale pause.
--
-- Everything else is the deployed function verbatim, including reading the
-- owner before the UPDATE that clears prep_speaker_id.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.charge_prep(p_segment_id uuid)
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
  -- Segment first, then speaker: the order charge_segment_overrun and all of
  -- its callers use.
  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id
  FOR UPDATE;

  IF NOT FOUND OR v_segment.prep_started_at IS NULL THEN
    RETURN;
  END IF;

  -- Above the UPDATE that nulls the column.
  v_prep_owner := v_segment.prep_speaker_id;

  -- 🔴 To the pause, if there is one. The pause is charged to nobody.
  v_elapsed := GREATEST(0, CEIL(EXTRACT(EPOCH FROM (
    COALESCE(v_segment.prep_paused_at, NOW()) - v_segment.prep_started_at
  )))::integer);

  SELECT prep_time_seconds, bonus_time_seconds
    INTO v_pool, v_bonus
  FROM listening.debate_speakers
  WHERE id = v_prep_owner
  FOR UPDATE;

  v_from_pool  := LEAST(v_elapsed, GREATEST(COALESCE(v_pool, 0), 0));
  v_from_bonus := LEAST(v_elapsed - v_from_pool, GREATEST(COALESCE(v_bonus, 0), 0));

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

  UPDATE listening.debate_segments
  SET prep_pool_seconds_used  = COALESCE(prep_pool_seconds_used, 0) + v_from_pool,
      prep_bonus_seconds_used = COALESCE(prep_bonus_seconds_used, 0) + v_from_bonus,
      prep_started_at    = NULL,
      prep_speaker_id    = NULL,
      prep_time_end_time = NULL,
      prep_paused_at     = NULL
  WHERE id = p_segment_id;
END;
$$;

REVOKE ALL ON FUNCTION listening.charge_prep(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.charge_prep(uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 3. pause_prep
-- ============================================================
--
-- Charges nothing. The thinking before the pause is still owed, and is paid
-- by whichever path ends the prep, measured to prep_paused_at.
--
-- 🔴 A pause is unbounded, like a segment pause: no cap, no auto-resume. The
-- route cancels the force-end timer, because a paused prep has no deadline.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.pause_prep(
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
    RAISE EXCEPTION 'Not authorized: only the moderator may pause prep';
  END IF;

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  IF v_segment.status <> 'upcoming' OR v_segment.prep_started_at IS NULL THEN
    RAISE EXCEPTION 'Cannot pause: no prep is running for that segment';
  END IF;

  -- A second Pause must not move the stamp: that would forgive the seconds
  -- between the two presses as well as the pause, or -- read the other way --
  -- charge them twice on resume.
  IF v_segment.prep_paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot pause: that prep is already paused';
  END IF;

  UPDATE listening.debate_segments
  SET prep_paused_at = NOW()
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.pause_prep(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.pause_prep(uuid, uuid, uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- 4. resume_prep
-- ============================================================
--
-- Shifts the start and the force-end floor forward by the length of the pause
-- and clears the stamp. After this the row is indistinguishable from a prep
-- that started `elapsed-before-pause` seconds ago, which is exactly what
-- charge_prep and every client clock already know how to read.
--
-- 🔴 The route re-arms the force-end timer after this returns: the floor
-- moved, and every path that changes a deadline re-arms its timer.
-- ============================================================

CREATE OR REPLACE FUNCTION listening.resume_prep(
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
  v_paused  interval;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM listening.debate_speakers ds
    WHERE ds.debate_id = p_debate_id
      AND ds.role = 'moderator'
      AND ds.user_id = p_caller_user_id
  ) THEN
    RAISE EXCEPTION 'Not authorized: only the moderator may resume prep';
  END IF;

  SELECT * INTO v_segment
  FROM listening.debate_segments
  WHERE id = p_segment_id AND debate_id = p_debate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Segment not found for debate %', p_debate_id;
  END IF;

  IF v_segment.status <> 'upcoming'
     OR v_segment.prep_started_at IS NULL
     OR v_segment.prep_paused_at IS NULL THEN
    RAISE EXCEPTION 'Cannot resume: no prep is paused for that segment';
  END IF;

  -- GREATEST: a clock that reads backwards must not move the start earlier,
  -- which would charge the debater for time that never ran.
  v_paused := GREATEST(interval '0', NOW() - v_segment.prep_paused_at);

  UPDATE listening.debate_segments
  SET prep_started_at    = prep_started_at + v_paused,
      prep_time_end_time = prep_time_end_time + v_paused,
      prep_paused_at     = NULL
  WHERE id = p_segment_id
  RETURNING * INTO v_segment;

  RETURN v_segment;
END;
$$;

REVOKE ALL ON FUNCTION listening.resume_prep(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION listening.resume_prep(uuid, uuid, uuid) FROM anon, authenticated, service_role;

-- ============================================================
-- Verify after apply (the apply's half, not the repo's):
--
--   SELECT proname, proacl FROM pg_proc p
--     JOIN pg_namespace n ON n.oid = p.pronamespace
--    WHERE n.nspname = 'listening'
--      AND proname IN ('charge_prep','pause_prep','resume_prep');
--
-- Expect {postgres=X/postgres} on each: no anon, no authenticated, no bare =X.
-- ============================================================
