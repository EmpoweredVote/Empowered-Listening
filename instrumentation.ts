export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { setDefaultResultOrder } = await import('node:dns');
    setDefaultResultOrder('ipv4first');

    // Segment expiry timers live in process memory, so a deploy or a restart
    // drops them. Without this, a debate that was mid-segment when the service
    // restarted would never advance again on its own. Re-armed before the
    // abandon watch starts, so a debate that is still being run is ticking
    // again before anything starts deciding whether it has been left.
    try {
      const { rescheduleActiveSegments, reschedulePendingPreps, shouldRunSegmentExpiry } =
        await import('./lib/debate/expiry-registry');
      if (shouldRunSegmentExpiry()) {
        await rescheduleActiveSegments();
        // A running prep has no segment clock, but it has a force-end floor.
        await reschedulePendingPreps();
      }
    } catch (err) {
      console.error('[expiry] failed to re-arm segment timers:', err);
    }
    // The quiet clock is in memory too: a deadline from the last process would
    // run out against a debate this one never saw go quiet.
    //
    // 🔴 Behind no switch, on purpose. Clearing is always the safe direction —
    // one filtered UPDATE that can only ever remove a countdown — while leaving
    // a deadline standing is not: with IDLE_WATCH=0 the pass's idle loop breaks
    // before it could clear anything, so a warning written before the flip
    // would sit on the row for ever, and every cockpit would count to zero and
    // render "Ending now..." while nothing is left to end it. Flipping that
    // switch mid-sitting is likeliest at exactly the moment a warning stands.
    //
    // Its own try: a failure above must not skip this clear (the abandon watch
    // starts next and would cancel on a stale deadline), and a failure here must
    // not be logged as a segment-timer failure.
    try {
      const { clearStaleIdleWarnings } = await import('./lib/debate/abandon-watch');
      const cleared = await clearStaleIdleWarnings();
      if (cleared > 0) console.log(`[idle-watch] cleared ${cleared} stale idle warning(s)`);
    } catch (err) {
      console.error('[idle-watch] failed to clear stale idle warnings:', err);
    }

    // Ends a debate everybody has left. See lib/debate/abandon-watch.ts for
    // why this lives in the web process and what that assumes about instance
    // count. Wrapped because a watcher that cannot start is a backstop we
    // lose, not a reason to refuse to serve.
    try {
      const { startAbandonWatch, shouldStartAbandonWatch, ABANDON_POLL_MS } =
        await import('./lib/debate/abandon-watch');
      if (shouldStartAbandonWatch()) {
        startAbandonWatch();
        console.log(`[abandon-watch] started — polling every ${ABANDON_POLL_MS / 1000}s`);
      }
    } catch (err) {
      console.error('[abandon-watch] failed to start:', err);
    }

    // Stops an egress that outlived its debate. The sweep itself is older than
    // this; what it never had was a clock, so it only ran when some other
    // debate started a segment — the moment it is least needed. See
    // lib/debate/egress-sweep-watch.ts. Wrapped for the same reason as the
    // block above it: a backstop that cannot start is a backstop we lose, not
    // a reason to refuse to serve.
    try {
      const { startEgressSweep, shouldRunEgressSweep, EGRESS_SWEEP_POLL_MS } =
        await import('./lib/debate/egress-sweep-watch');
      if (shouldRunEgressSweep()) {
        startEgressSweep();
        console.log(`[egress-sweep] started — sweeping every ${EGRESS_SWEEP_POLL_MS / 60_000}m`);
      }
    } catch (err) {
      console.error('[egress-sweep] failed to start:', err);
    }

    // Gives up on a debate that was scheduled and never run. Unlike the two
    // above it guards neither the bill nor a live sitting — it guards the
    // record, and the landing page, from a debate that has been about to
    // start for four days. One pass immediately, because the hourly timer
    // would otherwise leave an hour of exactly the state it exists to clear
    // after every deploy, and a deploy is when somebody is most likely to be
    // looking. See lib/debate/stale-scheduled-watch.ts.
    try {
      const {
        startStaleScheduledSweep,
        sweepStaleScheduled,
        shouldRunStaleScheduledSweep,
        STALE_SCHEDULED_POLL_MS,
      } = await import('./lib/debate/stale-scheduled-watch');
      if (shouldRunStaleScheduledSweep()) {
        const first = await sweepStaleScheduled();
        startStaleScheduledSweep();
        console.log(
          `[stale-scheduled] started — sweeping every ${STALE_SCHEDULED_POLL_MS / 60_000}m; ` +
          `first pass cancelled ${first.cancelled.length} of ${first.checked}`,
        );
      }
    } catch (err) {
      console.error('[stale-scheduled] failed to start:', err);
    }
  }
}
