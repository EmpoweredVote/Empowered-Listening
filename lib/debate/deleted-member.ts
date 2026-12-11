/**
 * What a seat shows once the member behind it has deleted their account.
 *
 * ev-accounts D40 deletes the account; CA_0463 made the six `listening` links
 * to it `ON DELETE SET NULL`, so the debate record stays and the link empties.
 * The trigger in `supabase/migrations/20261211023845_deleted_member_on_account_delete.sql` then
 * writes this label over `debate_speakers.display_name`, clears `credentials`
 * and stamps `account_deleted_at`. Readers get the label from the column like
 * any other name; nothing falls back to the old name, because it is gone.
 *
 * 🔴 An empty `debate_speakers.user_id` alone does not mean "deleted": a seat
 * nobody has claimed yet looks the same. `account_deleted_at` is the
 * difference, and a seat that carries it can never be claimed again.
 *
 * The label is the one the live privacy page promises (ev-accounts #1791).
 */
export const DELETED_MEMBER_LABEL = 'Deleted member';
