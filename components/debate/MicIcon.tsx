/**
 * The microphone, drawn as a state rather than an instruction.
 *
 * 🔴 The control this replaced read "Mute" on green and "Unmute" on grey: the
 * word described the ACTION while the colour described the STATE, so reading
 * it meant reconciling two vocabularies mid-debate. Reported 2026-12-02.
 *
 * The slash is the whole difference between the two states, so it is drawn
 * thicker than the microphone itself and never carries the meaning alone —
 * every caller also puts the state in an accessible name.
 *
 * Shared by the control on your own tile and the read-only badge on everyone
 * else's, so one fact has one picture across the grid. 🔴 What separates them
 * is the button affordances — ring, hover, cursor, caret — and nothing else.
 * An icon on a coloured pill is exactly the shape that read as a status badge
 * and cost a moderator their entire transcript on 2026-12-01, so a badge must
 * never acquire those affordances and the control must never lose them.
 */
export function MicIcon({ live, className }: { live: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-mic-live={live ? 'true' : 'false'}
      className={className ?? 'h-4 w-4'}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
      <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
      <path d="M12 18v4" />
      {!live && <path d="M3 3l18 18" strokeWidth={2.5} />}
    </svg>
  );
}
