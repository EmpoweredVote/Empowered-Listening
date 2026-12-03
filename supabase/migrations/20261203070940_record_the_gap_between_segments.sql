ALTER TABLE listening.debates
  ADD COLUMN between_segments text NOT NULL DEFAULT 'prep'
  CHECK (between_segments IN ('none','moderator','prep'));

-- Every debate that exists ran under the moderator's call. A completed debate
-- must not retroactively claim prep windows nobody was offered. Unconditional:
-- at apply time every row is pre-existing, and created_at is nullable.
UPDATE listening.debates SET between_segments = 'moderator';
