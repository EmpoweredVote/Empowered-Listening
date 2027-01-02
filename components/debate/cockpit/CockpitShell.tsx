'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { onTranscriptReveal } from '@/lib/transcript/reveal';
import type { PrepLive } from './BonusPools';
import { CockpitHeader } from './CockpitHeader';
import { IdleCheckIn } from './IdleCheckIn';
import { idleCheckInView } from './idle-check-in-view';
import { bonusPools } from '@/lib/debate/bonus-pools';
import { serverNow } from '@/lib/debate/clock';
import type { SlotDecision } from '@/lib/debate/advance-slot';
import { overrideScope, resolveCockpitPanels, type PanelOverride } from '@/lib/debate/cockpit-focus';
import { segmentRailItems } from '@/lib/debate/segment-rail';
import { LD_SEGMENTS } from '@/lib/debate/segments';
import { pageTimerState, type PrepTimerInput, type SegmentTimerState } from '@/lib/debate/timer-state';
import { prepElapsedMs, prepPoolNamed, prepPoolsStanding, prepStanding } from '@/lib/debate/prep-charge';
import { useDebateStore } from '@/store/debateStore';

/**
 * The speaker cockpit: one page carrying the video tiles, the live transcript
 * and the speaker's notes, so nobody debates out of two browser tabs.
 *
 * This is the shell. It owns exactly two pieces of state — the single 200ms
 * tick and the panel override — and everything it renders is presentational.
 *
 * 🔴 One tick, not four. `CockpitHeader`, `SegmentRail` and `BonusPools` take
 * already-computed props and run no interval of their own. Four components each
 * reading the clock on their own schedule is how two readouts of the same
 * segment end up a second apart on one screen, and a speaker paces what they
 * say by whichever one they are looking at.
 *
 * 🔴 The clock is `serverNow()`, never `Date.now()`. `end_time` is written by
 * Postgres, so a browser whose clock is wrong counts down to the wrong moment.
 * Timers are server-authoritative throughout: everything here renders, nothing
 * here enforces. The server ends segments (`lib/debate/expiry-registry.ts`).
 *
 * There is deliberately no HLS player on this page. The video arrives as the
 * `stage` prop; a later task hands it the live LiveKit room.
 */

/** The two zones that fold. The stage never does — the video is the point. */
type FoldableZone = 'transcript' | 'notes';

/** Width of a folded zone's rail. Wide enough for a vertical label and a toggle. */
const RAIL_WIDTH = '2.75rem';

/**
 * The frame around the whole page carries the segment clock, so a speaker
 * reading their notes still sees the state in their peripheral vision.
 */
const FRAME_TONE: Record<SegmentTimerState, string> = {
  normal: 'border-slate-800',
  warning: 'border-amber-400',
  red_mode: 'border-red-600',
  expired: 'border-red-500',
};

export interface CockpitShellProps {
  debateId: string;
  viewerRole: 'affirmative' | 'negative' | 'moderator';
  mySpeakerId: string | null;
  topic: string | null;
  /**
   * What the header's advance control offers. Computed by `advanceSlot` in
   * `DebateRoom` and passed straight through: the decision needs the viewer's
   * id, and the shell has no identity of its own. Giving it one to serve a
   * single prop would be a second source of truth about who is looking.
   */
  slot: SlotDecision;
  stage: ReactNode;
  transcript: ReactNode;
  /**
   * The third zone's body: `NotesPanel`, for every seat.
   *
   * 🔴 It was a tabbed panel for the moderator — Run of show beside Notes —
   * and so the `N` shortcut and the zone's label meant one thing for a
   * debater and another for the moderator. The controls now live in the
   * header and the footer, beside the clocks and the pools they move, so the
   * zone holds notes for everybody and the label below is fixed rather than
   * passed in.
   */
  aside: ReactNode;
  /** The footer's left-hand side: `EndDebateControl`. */
  controls: ReactNode;
}

/** Fixed, not a prop. See `aside` above. */
const ASIDE_LABEL = 'Notes';

export function CockpitShell({
  debateId,
  viewerRole,
  mySpeakerId,
  topic,
  slot,
  stage,
  transcript,
  aside,
  controls,
}: CockpitShellProps) {
  const activeSegment = useDebateStore(s => s.getActiveSegment());
  const segments = useDebateStore(s => s.segments);
  const speakers = useDebateStore(s => s.speakers);
  const debateStatus = useDebateStore(s => s.debate?.status);
  const idleWarningExpiresAt = useDebateStore(s => s.debate?.idle_warning_expires_at ?? null);

  // The override is written on toggle and never cleared. `resolveCockpitPanels`
  // compares its scope and ignores one from the other side of a pause, which
  // keeps staleness a pure comparison instead of an effect racing the phase it
  // is reacting to.
  const [override, setOverride] = useState<PanelOverride | null>(null);

  // The single tick. Nothing below this line starts another one.
  const [, forceTick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => forceTick(n => n + 1), 200);
    return () => clearInterval(iv);
  }, []);

  const stageRef = useRef<HTMLElement>(null);
  const transcriptRef = useRef<HTMLElement>(null);
  const notesRef = useRef<HTMLElement>(null);

  const segmentStatus = activeSegment?.status ?? null;
  const activeSegmentId = activeSegment?.id ?? null;

  const panels = resolveCockpitPanels({ segmentStatus, override });

  const setZoneOpen = useCallback(
    (name: FoldableZone, open: boolean) => {
      const scope = overrideScope(segmentStatus);
      setOverride(prev => {
        // An override from the other side of a pause says nothing about this
        // side of it, so it is replaced rather than extended — the other zone
        // falls back to open.
        const base: PanelOverride =
          prev && prev.scope === scope ? prev : { scope, transcript: null, notes: null };
        return { ...base, [name]: open };
      });
    },
    [segmentStatus],
  );

  // 🔴 #243. A rebuttal item can ask the transcript to show the line it
  // quotes, and a folded transcript zone would swallow that silently: the
  // fold keeps its children *mounted, clipped and `inert`*
  // (`h-0 w-0 overflow-hidden opacity-0`), not unmounted, so the panel's
  // `querySelector` finds the row and `scrollIntoView` runs against a
  // zero-size box. The speaker sees nothing change — on the main debater
  // surface.
  //
  // This is the payoff of `reveal.ts` being a window event rather than a
  // store or a prop chain: a second consumer is a subscription.
  //
  // It opens the zone for an id the panel will not find, too. That is the
  // right failure: the speaker asked to see the transcript.
  useEffect(() => onTranscriptReveal(() => setZoneOpen('transcript', true)), [setZoneOpen]);

  // 🔴 When a zone folds itself, focus has to go somewhere deliberate.
  //
  // The fold is automatic — your segment starts, the notes zone goes `inert`,
  // and the browser blurs the textarea you were typing into. Focus then falls
  // to `document`, where `v`, `t` and `n` are live shortcuts, so the next
  // three letters of the sentence you were mid-way through start jumping
  // between zones. The stage is the one place that is always open, always
  // visible and scrollable with the arrow keys, so that is where it goes.
  //
  // Only when the fold is what cost the focus: focus somewhere else entirely
  // is left exactly where it is.
  const previousPanels = useRef(panels);
  useEffect(() => {
    const before = previousPanels.current;
    previousPanels.current = panels;
    const justFolded = (before.transcript && !panels.transcript) || (before.notes && !panels.notes);
    if (!justFolded) return;

    // Scoped to the clipped content, not the whole zone: a folded zone's rail
    // keeps its chevron focusable and visible, and somebody who tabbed to it
    // should stay there.
    const active = document.activeElement;
    const content = active?.closest?.('[data-zone-content]') ?? null;
    const name = content?.getAttribute('data-zone-content');
    const strandedInside =
      (name === 'transcript' && !panels.transcript) || (name === 'notes' && !panels.notes);
    if (active && active !== document.body && !strandedInside) return;

    stageRef.current?.focus();
    // `panels` is rebuilt every render; the two booleans are the change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panels.transcript, panels.notes]);

  // Keyboard shortcuts, same convention as the observer page's DesktopLayout:
  // bound on `document` and skipped whenever the event came from somewhere the
  // viewer is typing — without that guard a speaker mid-note jumps out of it.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'v':
          stageRef.current?.focus();
          break;
        case 't':
          // Expand first: a zone that is focused while folded is a trap, since
          // the viewer is now typing into something they cannot see.
          if (!panels.transcript) setZoneOpen('transcript', true);
          transcriptRef.current?.focus();
          break;
        case 'n':
          if (!panels.notes) setZoneOpen('notes', true);
          notesRef.current?.focus();
          break;
        default:
          return;
      }
    }

    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [panels.transcript, panels.notes, setZoneOpen]);

  // --- what the tick recomputes --------------------------------------------
  //
  // `computeRemainingMs` reads `serverNow()` again inside the store, so these
  // two are timestamps a fraction of a millisecond apart rather than literally
  // one reading. At a 200ms tick that is invisible, and the countdown rule
  // staying in one place is worth more than the symmetry — but it is two reads,
  // not one. The thing that matters is that no *component* polls on its own
  // schedule; `nowMs` feeds everything below.
  //
  // The `getState()` read bypasses the subscription on purpose: time is not a
  // store change and nothing would publish it. The `segments` subscription
  // above covers every change to the data, and this tick covers the clock.
  const nowMs = serverNow();
  const remainingMs = useDebateStore.getState().computeRemainingMs();
  const totalMs = (activeSegment?.allocated_seconds ?? 0) * 1000;

  // 🔴 Prep is running when an `upcoming` row has `prep_started_at` set.
  // `paused` means only that the moderator pressed Pause, and
  // `prep_speaker_id` names whose prep it is without deciding that one is
  // running. The pools stay whole for the whole of a prep — nothing is
  // debited until it ends — so what is left is the budget less the time since
  // it began. Each pool is floored on its own, as `prepCharge` and the rail's
  // button do, so the clock and the button agree about what "empty" means.
  const prepSegment =
    Object.values(segments).find(s => s.status === 'upcoming' && s.prep_started_at !== null) ?? null;
  const prepSeat = prepSegment?.prep_speaker_id ? (speakers[prepSegment.prep_speaker_id] ?? null) : null;
  const prepInput: PrepTimerInput | null =
    prepSegment && prepSeat
      ? {
          // Stops at `prep_paused_at`: a paused prep's clock is frozen, as
          // the server charges nothing for the pause (#163).
          elapsedMs: prepElapsedMs(prepSegment, nowMs),
          poolMs: Math.max(0, prepSeat.prep_time_seconds) * 1000,
          bonusMs: Math.max(0, prepSeat.bonus_time_seconds) * 1000,
        }
      : null;
  // 🔴 **Two pools, never their sum.** `prepStanding` is the only copy of the
  // pivot rule, and the rail's *Take prep* label calls it too — with
  // `elapsed = 0`, which is this clock's first reading — so the button and the
  // clock it hands over to cannot disagree. The clock counts the prep pool
  // down to zero, pivots, and counts the bonus pool down in red: `4:00 →
  // 0:00`, then `1:00 → 0:00`. One `5:00` would hide the moment one pool
  // becomes the other, which is the moment the red exists to announce.
  // Chris's call, 2026-12-03.
  const standing = prepInput
    ? prepStanding(prepInput.elapsedMs, prepInput.poolMs, prepInput.bonusMs)
    : null;
  const prepMs = standing ? standing.remaining : null;

  // 🔴 The pool boxes' copy of the same countdown, off the same `standing`.
  // The server debits neither pool until the prep ends, so the stored numbers
  // sit still for the whole prep and then jump -- which is exactly what the
  // box used to show while the clock above it counted down (#241).
  const prepLive: PrepLive | null =
    standing && prepInput && prepSegment?.prep_speaker_id
      ? {
          speakerId: prepSegment.prep_speaker_id,
          prepSeconds: prepPoolsStanding(standing, prepInput.bonusMs).pool / 1000,
          bonusSeconds: prepPoolsStanding(standing, prepInput.bonusMs).bonus / 1000,
          spending: standing.spending,
        }
      : null;

  // The one rule for how urgent the page is. Red from a prep that has begun
  // spending bonus comes in here, as its own reason — not by widening what a
  // segment reads as, which would paint every prep red.
  const timerState = pageTimerState({ remainingMs, totalMs, segmentStatus }, prepInput);

  // Signed, so the header can count up past the deadline. `computeRemainingMs`
  // clamps at zero (it also drives the countdown everywhere else), and the
  // overrun is exactly what the server charges to the speaker's bonus pool.
  const endMs = activeSegment?.end_time ? Date.parse(activeSegment.end_time) : NaN;
  const clockMs: number | null = !activeSegment
    ? null
    : activeSegment.status === 'paused'
      ? // `paused` means a moderator pressed Pause, and nothing else: prep is
        // taken between segments now and stops no running clock. The clock is
        // frozen, so show what it was frozen at.
        (activeSegment.paused_remaining_seconds ?? 0) * 1000
      : Number.isFinite(endMs)
        ? endMs - nowMs
        : null;

  // The banner asks the room whether anyone is still here. It reads the same
  // `nowMs` as everything else on the tick; the status gate is in the view rule.
  const idleView = idleCheckInView(debateStatus, idleWarningExpiresAt, nowMs);

  // 🔴 The rail's clock is the page's clock. It reads the same `nowMs` as the
  // header, counts from the same `end_time`, and rounds the same way, because
  // the two numbers sit on one screen a few inches apart (#215) and a
  // disagreement between them is worse than either being absent.
  //
  // The pool is the one the server would charge this overrun to: the seat
  // holding the floor. A segment with no speaker — a CX — charges nobody, so
  // it passes 0 and the rail shows no bonus behind it.
  const floorSeat = activeSegment?.speaker_id ? (speakers[activeSegment.speaker_id] ?? null) : null;
  const railItems = segmentRailItems(Object.values(segments), {
    nowMs,
    bonusPoolSeconds: Math.max(0, floorSeat?.bonus_time_seconds ?? 0),
  });
  const pools = bonusPools({
    speakers: Object.values(speakers),
    activeSegment: activeSegment
      ? {
          speaker_id: activeSegment.speaker_id,
          status: activeSegment.status,
          end_time: activeSegment.end_time,
        }
      : null,
    nowMs,
  });
  const segmentLabel =
    LD_SEGMENTS.find(s => s.segmentType === activeSegment?.segment_type)?.displayName ?? null;

  const gridTemplateColumns = [
    // 🔴 `20rem`, not `0`. Both panels at their maximum reserve ~808px of
    // chrome, and desktop-only is enforced by user agent, not by width or
    // zoom — so a 1280×800 laptop at 125% zoom is 1024 CSS px wide, and the
    // stage was 216px to divide between three tiles, which is not video. The
    // floor takes that case to 320px (measured), the panels giving up the
    // difference. Both widths fit without a scrollbar; one appears only below
    // ~872px, where the floor plus the panels' own minimums exceed the
    // viewport — which is the point of a floor, to fail into something a
    // person can see rather than into unusable video.
    'minmax(20rem, 1fr)',
    panels.transcript ? 'minmax(18rem, 26rem)' : RAIL_WIDTH,
    panels.notes ? 'minmax(16rem, 24rem)' : RAIL_WIDTH,
  ].join(' ');

  return (
    <div
      data-timer-state={timerState}
      className={`relative flex h-full min-h-0 flex-col border-4 bg-slate-950 text-slate-100 ${FRAME_TONE[timerState]}`}
    >
      {timerState === 'expired' && (
        // `motion-safe:` compiles to @media (prefers-reduced-motion: no-preference),
        // so the pulse simply does not exist for anyone who asked for less motion.
        // The red frame underneath still carries the state without it.
        <div
          data-expired-pulse
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 border-4 border-red-500 motion-safe:animate-pulse"
        />
      )}

      <CockpitHeader
        topic={topic}
        railItems={railItems}
        pools={pools}
        mySpeakerId={mySpeakerId}
        segmentLabel={segmentLabel}
        clockMs={clockMs}
        prepMs={prepMs}
        // 🔴 The word, not the standing. `prepStanding` is right to say
        // `bonus` the instant the pool is spent — that is where the next
        // second comes from — but a debater with no bonus left must not be
        // told `Bonus · <name> 0:00`, a pool named at the moment it does not
        // exist. `prepPoolNamed` guards the label and leaves the rule alone;
        // the observer timeline uses the same guard. The red is untouched:
        // the prep has outrun its pool, which is a real thing to say.
        prepSpending={standing && prepInput ? prepPoolNamed(standing, prepInput.bonusMs) : null}
        prepOwner={prepSeat?.display_name ?? null}
        prepLive={prepLive}
        // Either clock the moderator can stop: a paused speech, or a paused
        // prep between segments (#163).
        paused={segmentStatus === 'paused' || prepSegment?.prep_paused_at != null}
        timerState={timerState}
        advance={{
          debateId,
          action: slot.action,
          repeat: slot.repeat,
          pause: slot.pause,
        }}
      />

      <IdleCheckIn debateId={debateId} warningExpiresAt={idleWarningExpiresAt} view={idleView} />

      <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns }}>
        {/*
          🔴 The focusable element is the scrolling element. `V` focuses this
          section, and if the scroller were an inner div the arrow keys would do
          nothing after pressing it — the only way down would be a wheel over the
          stage. The stage is sized not to overflow (see `CockpitStage`), so this
          scrollbar should never appear; it is here for the case where it does,
          and it has to be on the element the shortcut lands on.
        */}
        <section
          ref={stageRef}
          tabIndex={0}
          data-zone="stage"
          aria-label="Video"
          className="min-w-0 overflow-y-auto overflow-x-hidden bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {stage}
        </section>

        <CockpitZone
          name="transcript"
          label="Transcript"
          open={panels.transcript}
          onToggle={() => setZoneOpen('transcript', !panels.transcript)}
          zoneRef={transcriptRef}
        >
          {transcript}
        </CockpitZone>

        <CockpitZone
          name="notes"
          label={ASIDE_LABEL}
          open={panels.notes}
          onToggle={() => setZoneOpen('notes', !panels.notes)}
          zoneRef={notesRef}
        >
          {aside}
        </CockpitZone>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-slate-800 px-4 py-2">
        <div className="flex items-center gap-2">{controls}</div>
        <div className="text-xs text-slate-500">
          Shortcuts: V video &middot; T transcript &middot; N {ASIDE_LABEL.toLowerCase()}
        </div>
      </footer>
    </div>
  );
}

/**
 * One collapsible zone.
 *
 * 🔴 A folded zone stays in the document. It narrows to a rail carrying its
 * label and its toggle, so it is always one click away, and its children stay
 * mounted and clipped rather than unmounted or `display: none` — a half-typed
 * note must survive the fold.
 */
function CockpitZone({
  name,
  label,
  open,
  onToggle,
  zoneRef,
  children,
}: {
  name: FoldableZone;
  label: string;
  open: boolean;
  onToggle: () => void;
  zoneRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <section
      ref={zoneRef}
      tabIndex={0}
      data-zone={name}
      data-collapsed={open ? 'false' : 'true'}
      aria-label={label}
      className="flex min-w-0 flex-col overflow-hidden border-l border-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
    >
      <div
        className={
          open
            ? 'flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 px-2 py-1'
            : 'flex flex-1 flex-col items-center gap-2 py-2'
        }
      >
        <span
          className={`text-xs uppercase tracking-wide text-slate-400 ${
            open ? 'truncate' : '[writing-mode:vertical-rl]'
          }`}
        >
          {label}
        </span>
        <button
          type="button"
          data-zone-toggle={name}
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
          onClick={onToggle}
          className="rounded px-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {open ? '›' : '‹'}
        </button>
      </div>

      {/*
        Clipped to nothing when folded, never removed: React keeps the subtree
        mounted and the DOM keeps whatever was typed into it.

        🔴 `inert`, not `aria-hidden`. Clipping to zero size is not hiding —
        unlike `display: none` it leaves every descendant tabbable, so without
        this a speaker tabbing out of the stage lands in a zero-size textarea
        and types into nothing. That is the same trap the shortcuts avoid by
        expanding before they focus, arriving through the Tab key instead.
        `inert` takes the subtree out of both the tab order and the
        accessibility tree while leaving it mounted, which is the combination
        this zone needs; `aria-hidden` alone would have told a screen reader the
        textarea does not exist while still letting its user focus it.
      */}
      <div
        data-zone-content={name}
        inert={!open}
        className={open ? 'min-h-0 flex-1 overflow-hidden' : 'h-0 w-0 overflow-hidden opacity-0'}
      >
        {children}
      </div>
    </section>
  );
}
