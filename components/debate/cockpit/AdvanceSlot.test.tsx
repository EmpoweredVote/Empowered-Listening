// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const authFetch = vi.fn();
vi.mock('@/lib/auth/client-session', () => ({
  authFetch: (...args: unknown[]) => authFetch(...args),
}));

import { AdvanceSlot } from './AdvanceSlot';
import type { SlotAction, SlotDecision } from '@/lib/debate/advance-slot';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

/**
 * Both keys come down with the decision, each built from its own target's
 * `actual_start` — the slot borrows neither from the other, because the two
 * controls can point at different segments.
 */
interface Props {
  action?: SlotAction | null;
  repeat?: SlotDecision['repeat'];
  grantPrep?: SlotDecision['grantPrep'];
  pause?: SlotDecision['pause'];
}

function slot(props: Props) {
  return (
    <AdvanceSlot
      debateId="d1"
      action={props.action ?? null}
      repeat={props.repeat ?? null}
      grantPrep={props.grantPrep ?? null}
      pause={props.pause ?? null}
    />
  );
}

function render(props: Props) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(slot(props)));
  return container;
}

function rerender(props: Props) {
  act(() => root!.render(slot(props)));
}

function advanceButton(el: HTMLElement) {
  return el.querySelector<HTMLButtonElement>('button[data-control="advance"]');
}

function repeatButton(el: HTMLElement) {
  return el.querySelector<HTMLButtonElement>('button[data-control="repeat"]');
}

function grantButton(el: HTMLElement) {
  return el.querySelector<HTMLButtonElement>('button[data-control="grant-prep"]');
}

function pauseButton(el: HTMLElement) {
  return el.querySelector<HTMLButtonElement>('button[data-control="pause"]');
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

/** `s1`, ended by the debater who holds it. */
const endS1 = (takeKey = 's1#T1'): SlotAction => ({
  kind: 'end',
  segmentId: 's1',
  takeKey,
  label: "I'm finished",
  busyLabel: 'Finishing…',
});

/** The same segment, as the moderator sees it. */
const modEndS1 = (takeKey = 's1#T1'): SlotAction => ({
  kind: 'end',
  segmentId: 's1',
  takeKey,
  label: 'End segment',
  busyLabel: 'Ending…',
});

/** The next segment, not yet started, so it has no take. */
const startS2 = (): SlotAction => ({
  kind: 'start',
  segmentId: 's2',
  takeKey: 's2#null',
  label: 'Start NC',
  busyLabel: 'Starting…',
});

const repeatS1 = (takeKey = 's1#T1') => ({ segmentId: 's1', takeKey, label: 'Repeat AC' });

/**
 * The prep before `s2`, to its owner. Both prep controls key on the same
 * string, built from the two accumulating counters and `prep_started_at` —
 * see `prepKeyFor` in `lib/debate/advance-slot.ts`.
 */
const IDLE = 's2#prep#0:0#idle';
const RUNNING = 's2#prep#0:0#2026-12-02T10:30:00Z';
/** The same gap after a prep was force-ended: the counter has grown. */
const SPENT = 's2#prep#45:0#idle';

const takePrep = (takeKey = IDLE): SlotAction => ({
  kind: 'take_prep',
  segmentId: 's2',
  takeKey,
  label: 'Take prep 4:00',
  busyLabel: 'Starting prep…',
  spending: 'pool',
});

/** The same control for a debater whose pool is gone: the press costs bonus. */
const takePrepOnBonus = (takeKey = IDLE): SlotAction => ({
  ...takePrep(takeKey),
  label: 'Take prep 0:18',
  spending: 'bonus',
});

const ready = (takeKey = RUNNING): SlotAction => ({
  kind: 'ready',
  segmentId: 's2',
  takeKey,
  label: "I'm ready",
  busyLabel: 'Starting…',
});

const grantPrep = (takeKey = IDLE) => ({
  segmentId: 's2',
  takeKey,
  label: 'Give prep to Nina',
});

const pauseS1 = (takeKey = 's1#active#T1') => ({
  kind: 'pause' as const,
  segmentId: 's1',
  takeKey,
  label: 'Pause',
  busyLabel: 'Pausing…',
});

const resumeS1 = (takeKey = 's1#paused#null') => ({
  kind: 'resume' as const,
  segmentId: 's1',
  takeKey,
  label: 'Resume',
  busyLabel: 'Resuming…',
});

beforeEach(() => authFetch.mockReset());

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('AdvanceSlot', () => {
  /**
   * The label is `advanceSlot`'s, not the component's: it is role-aware and
   * names the segment on a start, and re-deriving either here would be a
   * second place for the two to disagree.
   */
  it('renders the action label', () => {
    const el = render({ action: endS1() });
    expect(advanceButton(el)!.textContent).toContain("I'm finished");

    rerender({ action: startS2() });
    expect(advanceButton(el)!.textContent).toContain('Start NC');
  });

  /**
   * The busy word travels down with the decision too, so the slot speaks in
   * the viewer's own voice in both states. `advanceSlot` owns which word that
   * is; this pins only that the component renders it rather than one of its
   * own.
   */
  it("renders the decision's busy label, whosever voice it is", async () => {
    let settle!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => (settle = r)));
    const el = render({ action: modEndS1() });

    await act(async () => advanceButton(el)!.click());
    expect(advanceButton(el)!.textContent).toContain('Ending…');

    await act(async () => settle({ ok: true }));
  });

  /**
   * 🔴 A successful press never gives the control back for its own take. It
   * stays disabled until Realtime reports the segment completed, which is a
   * beat after the 200 comes back. Re-arming inside that window put a second
   * press against a segment that was already `completed`, which failed
   * `canEndSegment` and 403'd "Not authorized to end this segment" beside a
   * segment that had ended perfectly.
   */
  it('posts end to the segment route and stays spent for that take', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: endS1() });

    await act(async () => advanceButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    const [path, init] = authFetch.mock.calls[0];
    expect(path).toBe('/api/debates/d1/segments/s1');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ action: 'end' });

    const btn = advanceButton(el)!;
    expect(btn.disabled).toBe(true);
    // The busy word is the decision's, not this component's: a speaker who
    // pressed "I'm finished" must not then read the moderator's "Ending…".
    expect(btn.textContent).toContain('Finishing…');

    // A second, slower press reaches nothing — and raises no error beside a
    // segment that ended perfectly.
    await act(async () => btn.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[role="alert"]')).toBeNull();

    // Nor does a rerender on the same take hand the press back.
    rerender({ action: endS1() });
    expect(advanceButton(el)!.disabled).toBe(true);
  });

  /**
   * 🔴 `listening.repeat_segment` reuses the row — it rewrites `status`,
   * `end_time` and `actual_start` and leaves the id alone — so a press
   * remembered by segment id alone stays spent through the retake, and the
   * person who then cannot end it is precisely the one who needs to.
   */
  it('comes back for a repeat of the same segment id', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: endS1('s1#2026-12-02T10:00:00Z') });

    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(advanceButton(el)!.disabled).toBe(true);

    // The take ends; nothing is running.
    rerender({ action: null });

    // The moderator repeats it: same row, same id, a new `actual_start`.
    rerender({ action: endS1('s1#2026-12-02T10:04:30Z') });

    const retake = advanceButton(el)!;
    expect(retake.disabled).toBe(false);

    await act(async () => retake.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    // Still the same segment: the id is what the call goes to, the take is
    // only what the press is remembered against.
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/segments/s1');
  });

  /** A press that failed has to come back: the take is still running. */
  it('re-arms after a failed press', async () => {
    authFetch.mockResolvedValue({
      ok: false,
      statusText: 'Service Unavailable',
      json: async () => ({ error: 'Only the speaker may end this segment' }),
    });
    const el = render({ action: endS1() });

    await act(async () => advanceButton(el)!.click());
    await flush();

    const btn = advanceButton(el)!;
    expect(btn.disabled).toBe(false);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Only the speaker may end this segment',
    );

    await act(async () => btn.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('posts start to the segment route for a start action', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: startS2() });

    await act(async () => advanceButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/segments/s2');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'start' });
  });

  /**
   * Absent, not disabled — and reserved, not collapsed. The rail sits beside
   * this slot, and a slot that collapsed would resize all seven boxes every
   * time the debate changed state.
   */
  it('renders no button but reserves width when action is null', () => {
    const el = render({ action: null });
    expect(advanceButton(el)).toBeNull();
    const reserved = el.querySelector<HTMLElement>('[data-advance-slot]');
    expect(reserved).not.toBeNull();
    expect(reserved!.className).toContain('min-w-[9rem]');
  });

  /**
   * Repeat names its take because its object can differ from the primary's:
   * once a segment completes the slot reads `Start NC` while Repeat still
   * points at the take that just ended.
   */
  it('renders Repeat with the segment name when offered', () => {
    const el = render({ action: startS2(), repeat: repeatS1() });
    expect(repeatButton(el)!.textContent).toContain('Repeat AC');

    rerender({ action: startS2(), repeat: null });
    expect(repeatButton(el)).toBeNull();
  });

  it("posts repeat to its own target, which need not be the action's segment", async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: startS2(), repeat: repeatS1() });

    await act(async () => repeatButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/segments/s1');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'repeat' });
  });

  /**
   * Repeat is spent for the take it repeated, and comes back once the row is
   * running again — `repeat_segment` reuses the id and rewrites
   * `actual_start`, so a moderator who needs a second retake is looking at
   * the same segment id and a new take.
   */
  it('stays spent for the take it repeated, and comes back for the new one', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: startS2(), repeat: repeatS1('s1#T1') });

    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(repeatButton(el)!.disabled).toBe(true);

    // A second press on the same take reaches nothing.
    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);

    // The repeat lands: s1 is running again on a new `actual_start`.
    rerender({ action: modEndS1('s1#T2'), repeat: repeatS1('s1#T2') });
    const again = repeatButton(el)!;
    expect(again.disabled).toBe(false);

    await act(async () => again.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/segments/s1');
  });

  /**
   * 🔴 **The whole cycle, and the reason Repeat's key is its own target's.**
   *
   * Keyed on the primary's take — which is null between segments — the key
   * for "nothing running, s1 last completed" is the same string every time
   * the debate passes through that state. A press is never given back once
   * spent, so the second time round the moderator found Repeat disabled and
   * reading `Repeating…`, with no way back in the page. A retake that also
   * goes badly is exactly when a second retake is wanted.
   *
   * s1 ends → Repeat pressed → s1 runs again → s1 ends again: Repeat must be
   * live, and must say so.
   */
  it('offers a second retake when the state comes round again', async () => {
    authFetch.mockResolvedValue({ ok: true });
    // Nothing running, s1 completed on its first take.
    const el = render({ action: startS2(), repeat: repeatS1('s1#T1') });

    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(repeatButton(el)!.disabled).toBe(true);

    // The repeat lands: s1 is active again on take 2.
    rerender({ action: modEndS1('s1#T2'), repeat: repeatS1('s1#T2') });
    expect(repeatButton(el)!.disabled).toBe(false);

    // The retake also runs to the end. Nothing is running, and the last
    // completed segment is s1 again — the same shape as the opening state.
    rerender({ action: startS2(), repeat: repeatS1('s1#T2') });

    const again = repeatButton(el)!;
    expect(again.disabled).toBe(false);
    expect(again.textContent).toContain('Repeat AC');
    expect(again.textContent).not.toContain('Repeating…');

    await act(async () => again.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/segments/s1');
  });

  /**
   * The same recurrence, seen through a failure: a message stored against a
   * key that comes round again resurfaces beside a control nothing is wrong
   * with.
   */
  it('does not resurface an old repeat failure when the state comes round', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      statusText: 'Forbidden',
      json: async () => ({ error: 'Could not repeat AC' }),
    });
    const el = render({ action: startS2(), repeat: repeatS1('s1#T1') });

    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Could not repeat AC');

    // The moderator starts the next segment instead, and it runs and ends.
    rerender({ action: modEndS1('s1#T2'), repeat: repeatS1('s1#T2') });
    expect(el.querySelector('[role="alert"]')).toBeNull();
    rerender({ action: startS2(), repeat: repeatS1('s1#T2') });
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  /**
   * The two controls can be live at once against different segments, so one
   * shared busy flag would disable the wrong one.
   */
  it('keeps the primary pressable while a repeat is in flight', async () => {
    let settleRepeat!: (v: unknown) => void;
    authFetch
      .mockReturnValueOnce(new Promise(r => (settleRepeat = r)))
      .mockResolvedValue({ ok: true });

    const el = render({ action: startS2(), repeat: repeatS1() });

    await act(async () => repeatButton(el)!.click());
    expect(repeatButton(el)!.disabled).toBe(true);
    expect(advanceButton(el)!.disabled).toBe(false);

    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/segments/s2');

    // And the repeat is still spent for its own press, which has not come
    // back. One shared store would have handed it back when the primary took
    // the flag, which is a second repeat on a take already being repeated.
    expect(repeatButton(el)!.disabled).toBe(true);
    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);

    await act(async () => settleRepeat({ ok: true }));
    await flush();
  });

  /**
   * The race the per-take bookkeeping exists to survive: a press still failing
   * when the debate has moved on must not undo the press made on what came
   * next, and must not show its message there either. Both guards are in the
   * tail of the press; removing either keeps every other test green.
   */
  it("does not let a slow failure undo the next take's press", async () => {
    let failFirst!: (v: unknown) => void;
    authFetch
      .mockReturnValueOnce(new Promise(r => (failFirst = r)))
      .mockResolvedValue({ ok: true });

    const el = render({ action: endS1('s1#T1') });
    await act(async () => advanceButton(el)!.click());
    // s1's press is in flight and has not resolved.

    // The moderator ends s1 and starts s2; the speaker ends s2 successfully.
    rerender({
      action: { kind: 'end', segmentId: 's2', takeKey: 's2#T1', label: "I'm finished", busyLabel: 'Finishing…' },
    });
    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(advanceButton(el)!.disabled).toBe(true);

    // Only now does s1's press come back, as a 403.
    await act(async () => {
      failFirst({ ok: false, statusText: 'Forbidden', json: async () => ({ error: 'stale' }) });
      await Promise.resolve();
    });
    await flush();

    // s2's press stands, and s1's message does not surface on s2.
    expect(advanceButton(el)!.disabled).toBe(true);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    // And s2 cannot be pressed again by the failure having cleared the ref.
    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
  });

  it('refuses a second press while the first is in flight', async () => {
    let resolve!: (v: unknown) => void;
    authFetch.mockReturnValue(new Promise(r => (resolve = r)));
    const el = render({ action: endS1() });

    await act(async () => {
      advanceButton(el)!.click();
      advanceButton(el)!.click();
    });
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => resolve({ ok: true }));
  });

  /**
   * 🔴 **While a segment is running both controls point at it, and two calls
   * against one segment in the same frame costs a take.**
   *
   * `end` and `repeat` are the moderator's, side by side, and on an active
   * segment `advanceSlot` aims both at the same row. Fire them together and
   * if `repeat` lands first the take restarts and the `end` immediately
   * completes the restarted take: a speaker is cut off mid-sentence in front
   * of an audience. Both RPCs lock the row, so the bonus-pool invariant
   * survives it — the take does not.
   *
   * The panel this replaces could not do it: one `segmentBusyRef` covered
   * start, end and repeat together. Splitting the bookkeeping per control was
   * right, because the two can aim at different segments — so the guard is
   * scoped to the segment rather than shared outright.
   */
  it('refuses a repeat while an end on the same segment is in flight', async () => {
    let settleEnd!: (v: unknown) => void;
    authFetch.mockReturnValueOnce(new Promise(r => (settleEnd = r))).mockResolvedValue({ ok: true });

    // The moderator's view of a running segment: both controls, one target.
    const el = render({ action: modEndS1(), repeat: repeatS1() });

    await act(async () => advanceButton(el)!.click());
    expect(repeatButton(el)!.disabled).toBe(true);
    // Disabled, not "Repeating…": nothing was repeated, and a label saying
    // otherwise would be a lie about what is in flight.
    expect(repeatButton(el)!.textContent).toContain('Repeat AC');

    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);

    // 🔴 Released when the call lands, not held for ever. Once the end is
    // through, the take that just ended is exactly the one a moderator wants
    // to retake, and the control has to be there for it.
    await act(async () => settleEnd({ ok: true }));
    await flush();
    expect(repeatButton(el)!.disabled).toBe(false);

    await act(async () => repeatButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(authFetch.mock.calls[1][1].body)).toEqual({ action: 'repeat' });
  });

  it('refuses an end while a repeat on the same segment is in flight', async () => {
    let settleRepeat!: (v: unknown) => void;
    authFetch
      .mockReturnValueOnce(new Promise(r => (settleRepeat = r)))
      .mockResolvedValue({ ok: true });

    const el = render({ action: modEndS1(), repeat: repeatS1() });

    await act(async () => repeatButton(el)!.click());
    expect(advanceButton(el)!.disabled).toBe(true);
    expect(advanceButton(el)!.textContent).toContain('End segment');

    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => settleRepeat({ ok: true }));
    await flush();
  });

  /**
   * 🔴 **The ref is what guards; `disabled` is only how the other control
   * looks.**
   *
   * The two tests above click in *separate* `act()` calls, so React has
   * re-rendered in between and the second press is refused by the `disabled`
   * attribute before `claim` is ever reached. That leaves the synchronous half
   * unpinned — and the synchronous half is the one that matters, because the
   * race it guards happens inside a single frame, where no re-render has
   * happened yet and both handlers run against the render that decided neither
   * was disabled.
   *
   * So both clicks land inside one `act()` here. The only thing that can
   * refuse the second is the ref `claim` sets synchronously. Lose it and
   * `repeat` reaches the route alongside the `end`: if the repeat lands first
   * the take restarts and the end immediately completes the restarted take — a
   * speaker cut off mid-sentence in front of an audience.
   */
  it('refuses the second of two presses made in one frame, before any re-render', async () => {
    let settleEnd!: (v: unknown) => void;
    authFetch.mockReturnValueOnce(new Promise(r => (settleEnd = r))).mockResolvedValue({ ok: true });

    // The moderator's view of a running segment: both controls, one target.
    const el = render({ action: modEndS1(), repeat: repeatS1() });
    // Both are live at the moment the frame begins. Nothing is in flight, so
    // `disabled` is not what refuses the second click below — it cannot be.
    expect(advanceButton(el)!.disabled).toBe(false);
    expect(repeatButton(el)!.disabled).toBe(false);

    await act(async () => {
      advanceButton(el)!.click();
      repeatButton(el)!.click();
    });
    await flush();

    // One call, and it is the one pressed first.
    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/segments/s1');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'end' });

    await act(async () => settleEnd({ ok: true }));
    await flush();
  });

  /**
   * 🔴 **One claim per segment, not one claim in total.**
   *
   * Between segments three controls aim at two rows: `Start CX` and
   * `Give prep` at the segment that is next, `Repeat NC` at the one that just
   * ended. A lock holding a single claim is overwritten by the press against
   * the *other* segment, and the third press then finds a claim that no longer
   * names the row it is about to touch — so two RPCs go out against it. The
   * SQL survives that; what the moderator sees is a red alert on the rail
   * during a live debate.
   *
   * All three clicks are in one `act()` for the reason the test above is:
   * `disabled` is derived from state and cannot refuse anything before React
   * re-renders, so what refuses the third press is the claim or nothing.
   */
  it('refuses a third press on a segment a press is already in flight on', async () => {
    let settleStart!: (v: unknown) => void;
    let settleRepeat!: (v: unknown) => void;
    authFetch
      .mockReturnValueOnce(new Promise(r => (settleStart = r)))
      .mockReturnValueOnce(new Promise(r => (settleRepeat = r)))
      .mockResolvedValue({ ok: true });

    const el = render({ action: startS2(), repeat: repeatS1(), grantPrep: grantPrep() });

    await act(async () => {
      advanceButton(el)!.click(); // s2
      repeatButton(el)!.click(); // s1 — a different row, and legitimate
      grantButton(el)!.click(); // s2 again, while the Start is still in flight
    });
    await flush();

    await act(async () => {
      settleStart({ ok: true });
      settleRepeat({ ok: true });
    });
    await flush();

    const paths = authFetch.mock.calls.map(c => c[0]);
    expect(paths).toEqual(['/api/debates/d1/segments/s2', '/api/debates/d1/segments/s1']);
  });
});

/**
 * The prep controls. They share the slot with Start, End and Repeat because
 * they do the same job from a different seat: they move the debate from one
 * segment to the next, and that belongs at the end of the rail.
 */
describe('AdvanceSlot prep', () => {
  it('posts Take prep to the prep route, which names no seat', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: takePrep() });
    expect(advanceButton(el)!.textContent).toContain('Take prep 4:00');

    await act(async () => advanceButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    const [path, init] = authFetch.mock.calls[0];
    expect(path).toBe('/api/debates/d1/prep');
    expect(JSON.parse(init.body)).toEqual({ action: 'start' });
    expect(advanceButton(el)!.textContent).toContain('Starting prep…');
  });

  /**
   * 🔴 **The cost is visible before the press, not only after it.** A prep
   * taken on bonus time spends the cushion that lets a speaker run long
   * later, and the clock announces that in red the moment it starts. Waiting
   * for the clock to say so puts the news after the decision.
   *
   * The tone is the cockpit's existing one for bonus being spent, not a new
   * one: `BonusPools` fills a draining pool `bg-red-800 text-white`, and
   * `CockpitHeader`'s `PREP_TONE` takes the same red for the clock.
   */
  it('tones Take prep for the pool it would spend', () => {
    const pool = render({ action: takePrep() });
    expect(advanceButton(pool)!.getAttribute('data-spending')).toBe('pool');
    expect(advanceButton(pool)!.className).toContain('bg-emerald-600');
    expect(advanceButton(pool)!.className).not.toContain('bg-red');
    act(() => root!.unmount());
    container!.remove();
    root = null;
    container = null;

    const bonus = render({ action: takePrepOnBonus() });
    expect(advanceButton(bonus)!.textContent).toContain('Take prep 0:18');
    expect(advanceButton(bonus)!.getAttribute('data-spending')).toBe('bonus');
    expect(advanceButton(bonus)!.className).toContain('bg-red-800');
    expect(advanceButton(bonus)!.className).not.toContain('bg-emerald');
  });

  /** Every other action keeps the one filled green: only prep has two pools. */
  it('leaves the other actions in the single way-forward tone', () => {
    const el = render({ action: ready() });
    expect(advanceButton(el)!.getAttribute('data-spending')).toBeNull();
    expect(advanceButton(el)!.className).toContain('bg-emerald-600');
  });

  /**
   * 🔴 **One call, and it is `start_segment`.**
   *
   * `listening.start_segment` was widened to authorise the owner of a prep
   * running for that segment, and it charges the prep itself. Ending the prep
   * first clears `prep_speaker_id`, so a second call would refuse the very
   * person who pressed the button — which is why the count is asserted, not
   * just the path.
   */
  it("posts I'm ready as a single segment start, never a prep end first", async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: ready() });
    expect(advanceButton(el)!.textContent).toContain("I'm ready");

    await act(async () => advanceButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/segments/s2');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'start' });
    expect(authFetch.mock.calls.some(c => String(c[0]).endsWith('/prep'))).toBe(false);
  });

  /** Quiet, beside Repeat: a correction to a seat nobody is sitting in. */
  it('renders Give prep beside Repeat and posts it to the prep route', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: startS2(), repeat: repeatS1(), grantPrep: grantPrep() });
    expect(grantButton(el)!.textContent).toContain('Give prep to Nina');

    await act(async () => grantButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/prep');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'start' });

    rerender({ action: startS2(), repeat: repeatS1(), grantPrep: null });
    expect(grantButton(el)).toBeNull();
  });

  /**
   * 🔴 **The press must come back when the gap comes round again.**
   *
   * `AdvanceSlot` spends a press per take key and never returns it. A prep
   * that is force-ended by the server clears `prep_started_at`, which leaves
   * the gap looking exactly as it did before anybody claimed it — so a key
   * built from that column alone recurs, and *Take prep* is dead with no way
   * back in the page. The accumulating counters are what make this third key
   * new.
   */
  it('hands Take prep back after a prep is force-ended', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: takePrep(IDLE) });

    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(advanceButton(el)!.disabled).toBe(true);

    // The prep is running: the same control now ends it and starts the turn.
    rerender({ action: ready(RUNNING) });
    expect(advanceButton(el)!.disabled).toBe(false);

    // The server force-ends it instead. The gap is open again, and the only
    // thing that says so is the counter.
    rerender({ action: takePrep(SPENT) });
    const again = advanceButton(el)!;
    expect(again.disabled).toBe(false);
    expect(again.textContent).toContain('Take prep 4:00');
    expect(again.textContent).not.toContain('Starting prep…');

    await act(async () => again.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(authFetch.mock.calls[1][0]).toBe('/api/debates/d1/prep');
  });

  /** A failure on a key the gap returns to must not resurface beside a live control. */
  it('does not resurface a spent prep failure on the next window', async () => {
    authFetch.mockResolvedValueOnce({
      ok: false,
      statusText: 'Conflict',
      json: async () => ({ error: 'There is no prep window open' }),
    });
    const el = render({ action: takePrep(IDLE) });

    await act(async () => advanceButton(el)!.click());
    await flush();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'There is no prep window open',
    );

    rerender({ action: takePrep(SPENT) });
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });
});

/**
 * Pause and Resume, the moderator's answer to an interruption. They alternate
 * on one control, so each press lands on a key the other has not spent.
 */
describe('AdvanceSlot pause', () => {
  it('posts Pause to the pause route', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: modEndS1(), repeat: repeatS1(), pause: pauseS1() });
    expect(pauseButton(el)!.textContent).toContain('Pause');

    await act(async () => pauseButton(el)!.click());
    await flush();

    expect(authFetch).toHaveBeenCalledTimes(1);
    expect(authFetch.mock.calls[0][0]).toBe('/api/debates/d1/pause');
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({ action: 'pause' });
    expect(pauseButton(el)!.textContent).toContain('Pausing…');
  });

  /**
   * 🔴 The cycle a key fixed per segment would kill: pause, resume, pause.
   * The third press is on the value the first was spent on unless the key
   * moves with the clock, and the moderator is then looking at a dead Pause
   * in the middle of a sitting.
   */
  it('alternates Pause and Resume without leaving a dead button', async () => {
    authFetch.mockResolvedValue({ ok: true });
    const el = render({ action: modEndS1(), pause: pauseS1('s1#active#T1') });

    await act(async () => pauseButton(el)!.click());
    await flush();
    expect(pauseButton(el)!.disabled).toBe(true);

    // The segment is paused. Resume is a key nothing has been spent on.
    rerender({ action: modEndS1(), pause: resumeS1() });
    expect(pauseButton(el)!.disabled).toBe(false);
    await act(async () => pauseButton(el)!.click());
    await flush();
    expect(JSON.parse(authFetch.mock.calls[1][1].body)).toEqual({ action: 'resume' });

    // Resume wrote a new end_time, so the second Pause of the sitting is new too.
    rerender({ action: modEndS1(), pause: pauseS1('s1#active#T2') });
    const again = pauseButton(el)!;
    expect(again.disabled).toBe(false);
    expect(again.textContent).toContain('Pause');
    expect(again.textContent).not.toContain('Pausing…');

    await act(async () => again.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(3);
  });

  /**
   * One call at a time against one segment, across every control. End, Repeat
   * and Pause all aim at the running row, and two of them landing together
   * costs the take.
   */
  it('refuses a pause while an end on the same segment is in flight', async () => {
    let settleEnd!: (v: unknown) => void;
    authFetch.mockReturnValueOnce(new Promise(r => (settleEnd = r))).mockResolvedValue({ ok: true });

    const el = render({ action: modEndS1(), repeat: repeatS1(), pause: pauseS1() });

    await act(async () => advanceButton(el)!.click());
    expect(pauseButton(el)!.disabled).toBe(true);
    // Disabled, not "Pausing…": nothing was paused.
    expect(pauseButton(el)!.textContent).toContain('Pause');

    await act(async () => pauseButton(el)!.click());
    await flush();
    expect(authFetch).toHaveBeenCalledTimes(1);

    await act(async () => settleEnd({ ok: true }));
    await flush();
    expect(pauseButton(el)!.disabled).toBe(false);
  });
});
