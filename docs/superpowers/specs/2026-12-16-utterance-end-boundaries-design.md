# Transcript row boundaries from `UtteranceEnd`

**Date:** 2026-12-16
**Decided with:** Chris
**Issue:** #138
**Size:** small change

## Intent

Transcript rows break mid-sentence. The 2026-12-01 sitting (debate
`8ba181dd`, 60 rows) produced the evidence: a sentence split across two
rows, and fragments that are not utterances by any reading — `to what`,
`me yes`, `showing up`.

This matters past readability. Every row is a quote anchor, so a speaker
selecting a line to rebut gets half a sentence; and the exported PDF
prints one speaker heading per fragment.

## Goals

- A row ends where a speaker stopped talking, not where a clause ended.
- One boundary rule, so there is one place to change it next time.

## Non-goals

- Punctuation. That shipped separately on 2026-12-16 (`punctuate: 'true'`)
  and is not what makes a row break in the wrong place.
- Reducing live-transcript latency. This change spends latency; #151 is
  where the observer delay is tracked.
- Merging or re-splitting rows after the fact.

## Anti-goals

- **Losing a row.** An over-long row is a bad row; a missing row is a
  missing piece of the record. Every change here keeps the failure mode on
  the "too long" side.
- Trading a reliable boundary for a faster one. The point of the change is
  the boundary.

## Constraints

- `interim_results: 'true'` is required for `UtteranceEnd` and is already
  set.
- Deepgram's minimum useful `utterance_end_ms` is 1000: interim results
  arrive about every second, so a smaller value buys nothing.
- `UtteranceEnd` is a separate message type. `deepgram-connection.ts`
  currently drops every message that is not `Results`.
- The live rail is already perceptibly behind, remarked on by testers at
  the 2026-12-03 sitting.

## Approaches

Deepgram's own recommended client logic treats `speech_final` as the
boundary and **ignores any `UtteranceEnd` that follows it**. That is
backwards for this problem: rows break early *because* `speech_final`
fires eagerly. Adding `utterance_end_ms` alongside the current rule would
change nothing. All three approaches below therefore invert that
recommendation; they differ in how much else they disturb.

**A — `endpointing: false`, release on `UtteranceEnd`.** One signal on the
wire and one in the code. Rejected: it changes Deepgram's chunking cadence
as well as the release rule, and discards `endpointing: 500`, which PR #98
tuned against real audio.

**B — keep `endpointing: 500`, stop treating `speechFinal` as a boundary,
release on `UtteranceEnd`. (chosen)** One boundary rule in our code; two
signals on the wire, one deliberately ignored. The two features are
documented as independent, so leaving endpointing alone costs nothing and
keeps chunking pause-aligned under the buffer. Changes exactly one thing,
and reverting is one line.

**C — raise `endpointing` to ~1500ms, skip `UtteranceEnd` entirely.**
Smallest diff. Rejected: endpointing is VAD on audio energy, and both #138
and Deepgram's docs say background noise prevents the silence being
detected. A room with two or three open mics is that room — this would
pick the weaker signal on purpose.

Chris chose B on 2026-12-16, having first chosen one boundary rule over a
split fast-path/stored-record design, accepting the delay.

## The decided how

- `utterance_end_ms: 1000` on the Deepgram connection; `endpointing: 500`
  unchanged; `interim_results` unchanged.
- `vad_events: 'true'`. The UtteranceEnd page names only `interim_results`
  as required, while the endpointing page's examples also set
  `vad_events`. The docs disagree, it costs nothing, and the downside of
  guessing wrong is that no boundary ever arrives.
- `deepgram-connection.ts` handles `type === 'UtteranceEnd'` and flushes
  the buffer on it.
- `UtteranceBuffer.add` no longer releases on `speechFinal`. The
  `FinalChunk.speechFinal` field stays on the interface — it is what the
  connection reads off the wire — but stops being a release condition.
- `MAX_UTTERANCE_MS` stays at 15s and becomes load-bearing: it is now the
  only release if `UtteranceEnd` never arrives. Keeping it unchanged keeps
  the anti-goal above satisfied.
- ⚠ **Corrected in review (2026-12-16).** As first built the cap was
  evaluated inside `UtteranceBuffer.add`, i.e. only when another chunk
  arrived — and the case it exists for is the case where none does, because
  `UtteranceEnd` is computed from audio Deepgram is still receiving. A
  speaker who mutes mid-segment keeps their LiveKit publication, so no
  `TrackUnsubscribed` fires and nothing calls `stop()`; on unmute, `add`
  would join both sides of the silence into one row stamped before it, and
  `spoken_at` is what a quoted note anchors to. The cap is now armed on a
  wall clock in `DeepgramLiveConnection.syncUtteranceTimer`, on the first
  buffered chunk, disarmed by every flush. The `add` check is kept as a
  synchronous bound for a stalled event loop, not as the backstop.

## What is left to the builder

- Whether the `UtteranceEnd` flush goes through a new `UtteranceBuffer`
  method or reuses `flush()`. `flush()` already does exactly this and
  returns null on an empty buffer, so reuse is the default.
- Test shape, following `deepgram-connection.test.ts` and
  `utterance-buffer.test.ts`.
- Updating the written record. `utterance-buffer.ts`'s header comment
  states `speech_final` is the real utterance boundary and will be wrong
  after this change; #138 and `STATE.md` both carry the old diagnosis.

## Known unknowns — to settle at a sitting, not in code

- **Message ordering is undocumented.** Nothing official says whether
  `UtteranceEnd` can arrive before the last `is_final` of its own
  utterance. If it can, that utterance's final word lands at the top of
  the next row. Not handled; to be checked against a real transcript.
- **The delay is accepted but unmeasured.** A row cannot be released until
  a full second of word-gap has passed, against 500ms of VAD silence
  today. How much further behind the live rail falls is a sitting
  measurement.
- **Punctuated interim results** are also unmeasured, carried over from the
  2026-12-16 punctuation change.
