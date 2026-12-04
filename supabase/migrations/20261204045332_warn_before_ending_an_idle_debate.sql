-- A debate nobody is running should not run all night.
--
-- When the idle watcher has seen no clock running for IDLE_GRACE_MS (ten
-- minutes), it writes a deadline here and the cockpit asks the room whether
-- anybody is still there. Anyone holding a seat in the debate can clear it;
-- when it lapses, the debate is cancelled and teardownDebateMedia releases the
-- egress, the Mux stream and the transcription worker.
--
-- NULL means nothing is being asked, which is the overwhelmingly common state.
--
-- No index, deliberately: every read of this column is already by debate id or
-- inside the watcher's own d.status = 'live' filter, and this instance shares a
-- small compute size on a daily Disk IO budget (ev-cto decision 0038).
ALTER TABLE listening.debates
  ADD COLUMN IF NOT EXISTS idle_warning_expires_at timestamptz;
