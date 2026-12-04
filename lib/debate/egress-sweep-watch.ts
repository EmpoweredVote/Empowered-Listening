import 'server-only';
import { sweepOrphanedEgress, type SweepResult } from '@/lib/debate/teardown';

/**
 * Runs the orphaned-egress sweep on a clock.
 *
 * `sweepOrphanedEgress` has been the backstop for an egress that outlives its
 * debate since the day one ran 6h18m compositing an empty room — but nothing
 * ran it on a schedule. It fired when a segment started, which is the moment
 * it is least needed: a debate starting a segment is a debate somebody is
 * running. The case it exists for is the opposite. A `POST /end` hangs, a tab
 * closes, LiveKit is briefly unreachable, the egress survives, and nothing
 * sweeps until some *other* debate's first segment — which in a quiet week is
 * days of billing.
 *
 * This module adds the clock and nothing else. The sweep itself, its grace
 * window and its refusal to touch a `live` debate are unchanged.
 *
 * **The clock is in memory.** A deploy drops the interval and the next boot
 * arms a fresh one, so a restart costs at most one window. There is no state
 * worth recovering — unlike the segment expiry timers, which is exactly why
 * those re-arm at boot from `instrumentation.ts` and this one does not need
 * to. An orphan present at boot is caught one interval later.
 *
 * **Single instance.** The timer is module-scope state, which works because
 * Render runs `numInstances: 1`. **If this service is ever scaled, every
 * instance runs its own watcher** and they will sweep the same egress at the
 * same time. The outcome stays correct — `teardownDebateMedia` is safe to call
 * twice, and `shouldStopEgress` refuses anything whose debate still reads
 * `live` — but at that point this belongs in one worker or behind an advisory
 * lock rather than in every web process. The same note `abandon-watch.ts`
 * carries, for the same reason.
 */

/**
 * How often the sweep runs. Five minutes.
 *
 * `SWEEP_GRACE_MS` is two of those, so worst-case exposure is about seven
 * minutes of an orphan billing, against days today. An egress bills by the
 * minute and the grace already costs two, so polling faster buys nothing and
 * would cost ten times the `listEgress` calls on an idle service.
 */
export const EGRESS_SWEEP_POLL_MS = 5 * 60_000;

let timer: NodeJS.Timeout | null = null;
/** One pass at a time: `listEgress` plus N teardowns can outlast the tick. */
let running = false;

/**
 * One pass.
 *
 * Exported so tests drive it without fake timers, as `abandon-watch` does.
 * Resolves `null` only when a pass is already in flight. Never rejects: an
 * unhandled rejection inside a timer is a failed service, not a failed sweep,
 * and a LiveKit outage must cost one pass rather than the process.
 */
export async function runEgressSweepPass(): Promise<SweepResult | null> {
  if (running) return null;
  running = true;

  try {
    const result = await sweepOrphanedEgress();

    // Quiet unless it acted. 288 ticks a day each reporting "stopped 0" is a
    // log nobody reads, which is how a real line gets missed.
    if (result.stopped.length > 0) {
      console.warn(
        `[egress-sweep] stopped ${result.stopped.length} orphaned egress(es): ` +
        `${result.stopped.join(', ')} (inspected ${result.inspected}, skipped ${result.skipped})`,
      );
    }
    if (result.errors.length > 0) {
      console.error(`[egress-sweep] pass hit errors: ${result.errors.join('; ')}`);
    }

    return result;
  } catch (err) {
    // `sweepOrphanedEgress` throws when `listActiveEgress` fails — LiveKit
    // unreachable, or credentials that were never configured. Reported as a
    // pass that inspected nothing and carries the error, so `null` keeps its
    // one meaning: a pass was already running.
    console.error('[egress-sweep] pass failed:', err);
    return {
      inspected: 0,
      stopped: [],
      skipped: 0,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  } finally {
    // 🔴 In a `finally`, or one thrown pass wedges the watcher for the life of
    // the process.
    running = false;
  }
}

/**
 * Should this process run the sweep at all?
 *
 * Deployed: yes. A local checkout: no, unless asked.
 *
 * A checkout points at the shared instance, so an ungated watcher would stop
 * an egress belonging to somebody's real sitting — the same hazard that gates
 * the abandon watcher and the segment expiry timers.
 *
 * `EGRESS_SWEEP=1` turns it on anywhere, for a staging box. `EGRESS_SWEEP=0`
 * turns it off in production, as an escape hatch if it ever misbehaves.
 */
export function shouldRunEgressSweep(
  env: { NODE_ENV?: string; EGRESS_SWEEP?: string } = process.env,
): boolean {
  if (env.EGRESS_SWEEP === '1') return true;
  if (env.EGRESS_SWEEP === '0') return false;
  return env.NODE_ENV === 'production';
}

/**
 * Start the sweep. Idempotent — a second call is a no-op.
 *
 * A double-arm would double the poll rate and leave a timer nothing can reach
 * to stop it, the same failure `scheduleSegmentExpiry` guards against.
 */
export function startEgressSweep(): void {
  if (timer) return;
  timer = setInterval(() => {
    void runEgressSweepPass();
  }, EGRESS_SWEEP_POLL_MS);
  // Never hold the process open on account of this.
  timer.unref?.();
}

/** Stop the sweep. For tests and for shutdown. */
export function stopEgressSweep(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  running = false;
}
