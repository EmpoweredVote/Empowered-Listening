-- A seat whose member deleted their account shows "Deleted member", and nobody can claim it again.
--
-- APPLIED to production 2026-12-11 as version 20261211023845, which is why that is this file's name — a
-- migration's filename follows the version the apply assigns (CLAUDE.md). It was applied BEFORE the code that
-- reads `account_deleted_at` deployed, which is the order this one needs: the token route selects that column,
-- and until it exists every seat claim fails. The gap is safe in that direction and only that direction — the
-- trigger is inert for an ordinary claim, where the old user_id is NULL and no marker is set.
--
-- WHY: ev-accounts D40 deletes accounts. ev-accounts CA_0463 (applied to production 2026-12-04) made six
--   listening links to auth.users ON DELETE SET NULL, so the debate record stays and the link empties:
--     debate_speakers.user_id, debates.created_by, speaker_performance.user_id, topic_proposals.proposed_by,
--     transcript_entries.edited_by, votes.voter_id.
--   Two gaps were left, both on debate_speakers:
--   1. The person's name is a copy in debate_speakers.display_name (and credentials), not a lookup. Emptying
--      user_id leaves the name showing. The live privacy page (ev-accounts #1791) promises "Deleted member".
--   2. An empty user_id is also how a seat nobody has claimed looks. The token route claims any seat whose
--      user_id is NULL, so the seat of a member who deleted their account, in a debate that has not finished,
--      could be taken by anyone holding its share link — including the moderator's seat.
--
-- WHAT:
--   - debate_speakers.account_deleted_at (timestamptz, NULL for every existing row): the marker that separates
--     "deleted" from "never claimed".
--   - A BEFORE UPDATE OF user_id trigger. When a set user_id becomes NULL — which only an account deletion does;
--     no app code empties it — it writes 'Deleted member' over display_name, clears credentials and stamps
--     account_deleted_at. Postgres runs a foreign key's SET NULL as an UPDATE, so the trigger fires for it.
--   - The same trigger refuses to put a user_id on a seat that carries the marker. The token route already
--     refuses first; this is the floor under it, since the app's pool connects as postgres and bypasses RLS.
--
-- OLD VALUES: none overwritten by this file. It adds a NULL column and a trigger; it changes no existing row,
--   and the apply bore that out — 0 rows marked, 0 rows renamed. (Measured in ev-accounts on 2026-12-04: 6
--   people linked to listening rows, 5 of them staff, and no deletion had yet emptied a debate_speakers link.
--   None had by 2026-12-11 either, so the hand repair this note used to describe was not needed. If a future
--   deletion lands before a fix like this one, find the seat with `user_id IS NULL AND role = 'moderator'` —
--   the one role always created with an account.)
--
-- NOT CHANGED: the other five links. Nothing in this app names a person from them: created_by is only an
--   ownership check (share links), edited_by is stored but never displayed, and votes, topic_proposals and
--   speaker_performance have no reader. A NULL in any of them matches nobody, which is the right answer.
--   livekit_identity is not touched: current rows are '<debate>:<role>:<seat id>', which names no one.

ALTER TABLE listening.debate_speakers ADD COLUMN IF NOT EXISTS account_deleted_at timestamptz;

COMMENT ON COLUMN listening.debate_speakers.account_deleted_at IS
  'Set when the member who held this seat deleted their account (user_id emptied by ON DELETE SET NULL). '
  'display_name then reads ''Deleted member''. A seat with this set can never be claimed again.';

CREATE OR REPLACE FUNCTION listening.mark_deleted_member()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- An account deletion: the link was set and is now empty.
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS NULL THEN
    NEW.display_name := 'Deleted member';
    NEW.credentials := NULL;
    NEW.account_deleted_at := COALESCE(NEW.account_deleted_at, now());
  END IF;

  -- Nobody inherits a deleted member's seat.
  IF NEW.account_deleted_at IS NOT NULL AND NEW.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'debate seat % belonged to a deleted member and cannot be claimed', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- A trigger function cannot be called directly, but keep it off the client roles all the same
-- (migration 20260617000000 revoked client EXECUTE on listening functions).
REVOKE ALL ON FUNCTION listening.mark_deleted_member() FROM PUBLIC;

DROP TRIGGER IF EXISTS debate_speakers_mark_deleted_member ON listening.debate_speakers;
CREATE TRIGGER debate_speakers_mark_deleted_member
  BEFORE UPDATE OF user_id ON listening.debate_speakers
  FOR EACH ROW EXECUTE FUNCTION listening.mark_deleted_member();
