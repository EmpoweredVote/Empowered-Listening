/**
 * Both debaters' bonus pools, as everyone on the cockpit sees them.
 *
 * Pure: `nowMs` is a parameter, never read here. The caller passes `serverNow()`
 * (lib/debate/clock.ts) because `end_time` is the server's clock, and a skewed
 * browser clock would show a pool draining early or late. Keeping the read out
 * of this module also lets one shared tick feed every component on the screen,
 * so no two of them disagree about what time it is.
 *
 * Display only. "Clients render, they never enforce": the server ends the
 * segment when the pool is spent (lib/debate/expiry-registry.ts) and charges it
 * in `listening.end_segment`. `debate_speakers.bonus_time_seconds` is the
 * pool as it stood when the segment began; the server does not tick it. Live
 * remaining is therefore derived: the stored pool minus the time elapsed past
 * the segment's `end_time`. Nothing drains while the main clock is still running.
 *
 * Why cross-examination drains nothing: a CX segment has `speaker_id = NULL`,
 * and `listening.charge_segment_overrun` deliberately returns 0 for a segment
 * with no speaker. The server charges no pool for CX, so showing one drain
 * would put a figure on screen that the server never subtracts. Only a segment
 * whose `speaker_id` names a debater drains that debater's pool.
 *
 * The moderator (and any panelist) holds no pool and is filtered out. An
 * unclaimed seat is still a seat with a pool, so it is included.
 */

export interface BonusPool {
  speakerId: string;
  role: 'affirmative' | 'negative';
  displayName: string;
  /** debate_speakers.bonus_time_seconds */
  poolSeconds: number;
  /** Live, clamped to [0, poolSeconds]. */
  remainingSeconds: number;
  /** This pool is the one the clock is eating. */
  draining: boolean;
  /**
   * `debate_speakers.prep_time_seconds` — what is left of this debater's prep
   * budget, straight off the row.
   *
   * Not derived and never drained here: the server debits the pool when the
   * prep ends (`listening.charge_prep`), not while it runs, so the stored
   * number *is* what is left until then. The countdown during a running prep
   * is `CockpitShell`'s, and it counts the pool and the bonus together as one
   * budget, which is a different question from how much pool remains.
   */
  prepSeconds: number;
}

interface SpeakerInput {
  id: string;
  role: string;
  display_name: string;
  bonus_time_seconds: number;
  prep_time_seconds: number;
}

interface ActiveSegmentInput {
  speaker_id: string | null;
  status: string;
  end_time: string | null;
}

const ORDER: BonusPool['role'][] = ['affirmative', 'negative'];

export function bonusPools(input: {
  speakers: SpeakerInput[];
  activeSegment: ActiveSegmentInput | null;
  nowMs: number;
}): BonusPool[] {
  const { speakers, activeSegment, nowMs } = input;

  const endMs =
    activeSegment && activeSegment.status === 'active' && activeSegment.end_time
      ? Date.parse(activeSegment.end_time)
      : NaN;
  const overrunSeconds = Number.isNaN(endMs) ? 0 : (nowMs - endMs) / 1000;

  const pools: BonusPool[] = [];
  for (const role of ORDER) {
    const speaker = speakers.find(s => s.role === role);
    if (!speaker) continue;

    const poolSeconds = speaker.bonus_time_seconds;
    const draining =
      overrunSeconds > 0 &&
      activeSegment?.speaker_id != null &&
      activeSegment.speaker_id === speaker.id;
    const remainingSeconds = draining
      ? Math.min(poolSeconds, Math.max(0, poolSeconds - overrunSeconds))
      : poolSeconds;

    pools.push({
      speakerId: speaker.id,
      role,
      displayName: speaker.display_name,
      poolSeconds,
      remainingSeconds,
      draining,
      prepSeconds: speaker.prep_time_seconds,
    });
  }
  return pools;
}
