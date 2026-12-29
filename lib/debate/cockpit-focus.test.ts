import { describe, expect, it } from 'vitest';
import { overrideScope, resolveCockpitPanels } from './cockpit-focus';

const base = {
  segmentStatus: 'active' as 'upcoming' | 'active' | 'completed' | 'paused' | null,
  override: null,
};

const BOTH_OPEN = { transcript: true, notes: true };

/**
 * #221, the sitting of 2026-12-29. Chris Andrews's panels collapsed when he
 * started speaking and he did not like it; he had touched nothing, so there
 * was no choice of his to carry forward — the fold was the default doing it.
 * The default is retired. What the speaker is looking at stays on screen
 * until they change it, or until the clock stops.
 */
describe('resolveCockpitPanels', () => {
  it('leaves both panels open while the floor is yours', () => {
    expect(resolveCockpitPanels({ ...base })).toEqual(BOTH_OPEN);
  });

  it('leaves both open while the other side speaks', () => {
    expect(resolveCockpitPanels({ ...base })).toEqual(BOTH_OPEN);
  });

  /**
   * Cross-examination used to fold the notes for both sides. It is a segment
   * change like any other, and folding there is the same surprise in a
   * different costume.
   */
  it('leaves both open during cross-examination', () => {
    expect(resolveCockpitPanels({ ...base })).toEqual(BOTH_OPEN);
  });

  it('leaves both open when no segment is running', () => {
    expect(resolveCockpitPanels({ ...base, segmentStatus: null })).toEqual(BOTH_OPEN);
  });

  it('honours a fold the speaker made in this phase', () => {
    expect(
      resolveCockpitPanels({
        ...base,
        override: { scope: overrideScope('active'), transcript: null, notes: false },
      }),
    ).toEqual({ transcript: true, notes: false });
  });

  /** The ask: what you left open at the end of a section is still open in the next. */
  it('carries a fold across a change of segment', () => {
    const folded = { scope: overrideScope('active'), transcript: false, notes: false };
    // Same status, a different segment — the only thing that moved is which
    // segment is running, and that no longer discards anything.
    expect(resolveCockpitPanels({ ...base, override: folded })).toEqual({
      transcript: false,
      notes: false,
    });
  });

  /**
   * 🔴 And across the gap between them. A segment completes, the floor is
   * briefly nobody's — prep, or the moderator taking their time — and the
   * next one starts. Three phases, one opinion, which has to survive all of
   * it or the carry-forward does nothing in a `prep` debate.
   */
  it('carries a fold through the gap between two segments', () => {
    const folded = { scope: overrideScope('active'), transcript: false, notes: false };
    for (const segmentStatus of ['completed', null, 'upcoming', 'active'] as const) {
      expect(resolveCockpitPanels({ segmentStatus, override: folded })).toEqual({
        transcript: false,
        notes: false,
      });
    }
  });

  /**
   * 🔴 The one thing that still reopens them, and the reason this is not
   * simply "delete the staleness rule". Someone who collapsed their notes to
   * concentrate gets them back when the room stops; nobody is delivering a
   * speech while the clock is stopped.
   */
  it('drops an override from the speaking phase when the clock stops', () => {
    expect(
      resolveCockpitPanels({
        segmentStatus: 'paused',
        override: { scope: overrideScope('active'), transcript: false, notes: false },
      }),
    ).toEqual(BOTH_OPEN);
  });

  /** And the pause's own choice does not follow the speaker back into the speech. */
  it('drops an override from the pause when the clock restarts', () => {
    expect(
      resolveCockpitPanels({
        segmentStatus: 'active',
        override: { scope: overrideScope('paused'), transcript: false, notes: false },
      }),
    ).toEqual(BOTH_OPEN);
  });

  it('applies only the zone the override names', () => {
    expect(
      resolveCockpitPanels({
        ...base,
        override: { scope: overrideScope('active'), transcript: false, notes: null },
      }),
    ).toEqual({ transcript: false, notes: true });
  });
});

describe('overrideScope', () => {
  it('separates a stopped clock from a running one', () => {
    expect(overrideScope('paused')).toBe('paused');
    expect(overrideScope('active')).toBe('running');
  });

  /**
   * Everything that is not a pause is one scope, so an opinion survives a
   * segment ending, the gap, and the next one starting.
   */
  it('treats every phase that is not a pause as the same one', () => {
    const running = ['active', 'upcoming', 'completed', null] as const;
    for (const status of running) {
      expect(overrideScope(status)).toBe('running');
    }
  });
});
