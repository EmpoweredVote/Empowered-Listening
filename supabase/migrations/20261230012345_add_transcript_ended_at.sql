-- Migration: an utterance end on the transcript row (#217 / #223)
-- Design: docs/superpowers/specs/2026-12-29-utterance-end-column-design.md
--
-- APPLIED 2026-12-30T01:23:45Z as version 20261230012345. The Supabase API
-- stamps the version at apply time and `supabase db push` matches local
-- filenames against supabase_migrations.schema_migrations, so this filename
-- follows the apply rather than the other way round.
--
-- These bytes are exactly what was applied. This file is ASCII throughout,
-- comments included, which is stricter than the house rule (that one covers
-- string literals only). An apply transliterates non-ASCII, so dropping the
-- usual emoji markers is what keeps the file and the applied text identical --
-- and this is the one document a reader diffs against the live schema.
--
-- transcript_entries records when an utterance started and nothing about when
-- it stopped. Two readings of the transcript are blocked on that one gap:
--   #217  a long speech renders as one unbroken paragraph, and breaking on a
--         pause cannot tell a long sentence from a short one followed by
--         silence, because the interval between two spoken_at values contains
--         the first row's own duration.
--   #223  two people talking across each other render as two sequential
--         speeches, because a row has no span to intersect with another
--         speaker's.
--
-- The value is spoken_at plus the utterance's own span on Deepgram's stream
-- clock (the last word's end minus the first word's start, taken within one
-- socket). The span is measured and the anchor is not: spoken_at is an arrival
-- time carrying its socket's latency, and the two speakers compared for
-- overlap are on separate sockets.
--
-- Every string literal here is ASCII. An apply transliterates non-ASCII --
-- the deployed start_segment and repeat_segment differ from their own
-- migration files because an em-dash in a comment arrived as `--`. Harmless in
-- prose like this; inside a literal it rewrites the text silently.
--
-- Re-runnable: a migration whose version is missing from schema_migrations is
-- re-run, and a bare ADD CONSTRAINT aborts that push on 42710.
--
-- Nothing here touches the publication or the replica identity.
-- listening.transcript_entries is already REPLICA IDENTITY FULL and already in
-- supabase_realtime (20260423000000), so the column reaches Realtime
-- subscribers with no help; re-adding the table would raise 42710.
-- listening.correct_transcript_entry returns the table's rowtype via
-- RETURNING * INTO and picks the column up with no change.

-- 1. The column. Nullable with no default: NULL means "not measured", which
--    covers every row written before this migration (the audio is gone and the
--    offsets were never stored, so no backfill is possible) and every future
--    row whose Deepgram messages carried no usable word offsets.
ALTER TABLE listening.transcript_entries
  ADD COLUMN IF NOT EXISTS ended_at timestamptz;

-- 2. An end may be absent, but it may never precede its own start.
--
--    The writer already clamps a missing, non-finite or backwards span to
--    NULL, so this can only fire for a writer that skips the clamp -- which is
--    exactly the case worth finding out about. The cost is stated and
--    accepted: DeepgramLiveConnection.writeUtterance swallows its insert error
--    to console.error, so a row this refuses is gone from the permanent record
--    with nothing on any surface to say so.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'transcript_entries_ended_at_not_before_spoken_at'
       AND conrelid = 'listening.transcript_entries'::regclass
  ) THEN
    ALTER TABLE listening.transcript_entries
      ADD CONSTRAINT transcript_entries_ended_at_not_before_spoken_at
      CHECK (ended_at IS NULL OR ended_at >= spoken_at);
  END IF;
END $$;

-- 3. Say what the value is, for the next reader of the schema.
COMMENT ON COLUMN listening.transcript_entries.ended_at IS
  'When this utterance stopped: spoken_at plus the span of its own words on '
  'Deepgram''s stream clock. NULL means not measured, which is every row '
  'written before 2026-12-29 and any row whose Deepgram results carried no '
  'usable word offsets. Readers must degrade rather than assume a value. '
  'Added for issue 217 (paragraph breaks on a pause) and issue 223 (visible '
  'crosstalk overlap).';
