/**
 * Which seats a debate shows, when one account holds more than one of them.
 *
 * `debate_speakers` has no unique constraint on `(debate_id, user_id)`, and a
 * two-person sitting uses that on purpose: the chair takes a moderator seat
 * *and* a speaking seat (`lib/debate/create.ts`, `moderatorSide`). They then
 * join on the speaking one — they must, because the transcript attributes
 * every line by the publishing identity — so nothing ever connects on the
 * moderator seat's `livekit_identity`.
 *
 * The waiting room therefore listed a row that stayed `Waiting...` for the
 * whole debate, and the stage gave a third of itself to a tile that never
 * showed a face (#214, sitting of 2026-12-29).
 *
 * 🔴 **This is presentation only, and it must stay that way.** It hides a row
 * from two components. It does not change what is written to
 * `debate_speakers.livekit_identity` — the abandon watcher counts identities
 * from that column as an allowlist, and a human it cannot see makes the room
 * read empty and the watcher cancels a live debate. It does not touch
 * authority either: `isModerator` resolves at the *account* level
 * (`DebateRoom.tsx`), so the chair keeps Start, Repeat, Pause and End with
 * their moderator seat off the screen.
 *
 * 🔴 **A seat nobody holds is still shown.** `CockpitStage` is explicit that
 * "a seat that silently vanished from the grid is how a debate ran recording
 * nothing on 2026-12-02", and that rule is right — it is just not about this
 * case. The seat hidden here is not unheld; its holder is on the stage
 * already, one tile along. A null `user_id` is therefore never matched
 * against another null: two empty seats are two different people.
 */

/** A `debate_speakers` row, narrowed to what the decision needs. */
export interface SeatOwner {
  id: string;
  role: 'affirmative' | 'negative' | 'moderator' | 'panelist';
  /** `debate_speakers.user_id` — null while the seat is unclaimed. */
  user_id: string | null;
}

/**
 * The moderator seats to leave out, because their holder is in the room on a
 * speaking seat.
 *
 * Deliberately narrow in both directions. Only a *moderator* seat is ever
 * hidden, because the speaking seat is the one they joined on and the one the
 * transcript names; and the match is on the account, so an account holding
 * two speaking seats — which nothing creates — keeps both rather than losing
 * one to a rule that was not written for it.
 */
export function redundantChairSeatIds(seats: readonly SeatOwner[]): ReadonlySet<string> {
  const speakingAccounts = new Set<string>();
  for (const s of seats) {
    if (s.role !== 'moderator' && s.user_id !== null) speakingAccounts.add(s.user_id);
  }

  const hidden = new Set<string>();
  for (const s of seats) {
    if (s.role === 'moderator' && s.user_id !== null && speakingAccounts.has(s.user_id)) {
      hidden.add(s.id);
    }
  }
  return hidden;
}
