/**
 * Groups Deepgram's committed chunks into whole utterances.
 *
 * Deepgram's `is_final` does not mean "the speaker finished a thought" — it
 * means "this window is committed and will not be revised." On continuous
 * speech with the default 10ms endpointing it fires every word or two, so
 * writing a `transcript_entries` row per `is_final` produced a transcript of
 * one-word rows: `now` / `now` / `i` / `me` / `alright` / `so`. Every surface
 * that renders an entry with a speaker heading — the live panel, the moderator
 * review page, the exported PDF — then showed one heading per word, which is
 * unreadable. 04-RESEARCH.md picked `is_final` per chunk deliberately and named
 * this exact risk ("very fragmented entries"); the risk landed.
 *
 * `speech_final` looked like the answer and was the release condition until
 * 2026-12-16. It is endpointing's signal: a voice-activity detector finding
 * silence in the audio. It fires at clause boundaries, which made rows break
 * mid-sentence and produced fragments that are not utterances by any reading —
 * `to what`, `me yes` (#138). Raising `endpointing` only lengthens the silence
 * it waits for, and a room with several mics open may never go that quiet.
 *
 * The boundary is now Deepgram's `UtteranceEnd`: a gap of a second or more
 * between transcribed *words*, measured on word timings rather than on the
 * audio signal, so an open mic does not hide it. It arrives as its own message
 * and the connection turns it into a `flush()`. This buffer accumulates
 * committed chunks until then.
 *
 * Deepgram's own recommended logic is the opposite — treat `speech_final` as
 * the boundary and ignore an `UtteranceEnd` that follows it. The inversion is
 * deliberate. It costs at least a second of delay on every row — and for an
 * unbroken stretch of speech with no word gap, the row does not land until the
 * cap below, during which the committed rail does not advance at all. See
 * `docs/superpowers/specs/2026-12-16-utterance-end-boundaries-design.md`.
 *
 * 🔴 **The one documented risk in that inversion has been measured, and it does
 * not occur.** `UtteranceEnd` and the trailing `is_final` of the same utterance
 * are computed from the same audio, and Deepgram does not document which lands
 * first; if the boundary could arrive first, a flush would write a row missing
 * the tail of its own sentence. The sitting of 2026-12-29 instrumented every
 * boundary (#209): **187 boundaries across two speakers and seven segments, 0
 * early, maximum lag 0.000s.** Many boundaries were *behind* the commit point
 * by one to three seconds — the frontier was never short. So a flush on
 * `UtteranceEnd` never acts on uncommitted words, and `speech_final` is not
 * needed as a fallback. It is no longer carried on a chunk at all.
 *
 * ⚠ That verdict is for this configuration: `utterance_end_ms: 1000`,
 * `endpointing: 500`, `vad_events` on, one mono track per speaker. Change any
 * of those and the ordering question is open again — the probe that answered
 * it is in the history of this file's sibling, `utterance-ordering.ts`, deleted
 * when #209 closed.
 *
 * Nothing here rewrites words. Deepgram's `smart_format` already punctuates
 * and writes numbers, dates and money in written form, and `filler_words`
 * stays on; grouping only decides where one row ends and the next begins, and
 * the chunks inside are joined exactly as Deepgram sent them.
 */

/**
 * Chunks below this confidence are dropped rather than written.
 *
 * Deepgram emits near-zero-confidence results for breaths, keyboard noise and
 * room tone. Carried over unchanged from the per-chunk implementation.
 */
export const CONFIDENCE_FLOOR = 0.1;

/**
 * Release an utterance after this long even without an `UtteranceEnd`.
 *
 * 🔴 **The cap that actually backstops a missing `UtteranceEnd` is the wall
 * clock in `DeepgramLiveConnection.syncUtteranceTimer`, not the check below.**
 * The check below runs only when another chunk arrives, and the case this cap
 * exists for is the case where none does: `UtteranceEnd` and `speech_final`
 * are both computed from audio Deepgram is still receiving, so a stream that
 * stops yields neither a boundary nor a chunk. Read the connection's comment
 * before reasoning about what releases a row.
 *
 * What the check below still buys is a synchronous bound that survives an
 * event loop too busy to run the timer on time. Fifteen seconds is a long
 * sentence but still a readable paragraph, so the failure mode is an over-long
 * row rather than a lost one, which is the spec's anti-goal. Do not shorten it
 * to chase latency, and do not remove either half: together they are
 * load-bearing in a way neither was when `speech_final` also released.
 */
export const MAX_UTTERANCE_MS = 15_000;

/** One committed (`is_final`) Deepgram result. */
export interface FinalChunk {
  text: string;
  confidence: number;
  receivedAt: Date;
  /**
   * Where this chunk's words sit on Deepgram's stream clock, from
   * `wordTimingsOf`. Either end is null when the message carried nothing
   * usable.
   *
   * 🔴 Required properties rather than optional ones, on purpose: the
   * connection is the only producer, and the compiler should refuse a call
   * site that forgets rather than silently writing an unmeasured row.
   */
  startSec: number | null;
  endSec: number | null;
}

/** A complete utterance, ready to become one `transcript_entries` row. */
export interface Utterance {
  text: string;
  confidence: number;
  /**
   * When the speaker *started* this utterance, not when they stopped.
   *
   * This becomes the row's `spoken_at` and its `debate_time_mmss`, which is
   * what a quoted note anchors to. Stamping the flush time instead would push
   * every quote marker to the end of the sentence it quotes.
   */
  startedAt: Date;
  /**
   * When they stopped, or null when it could not be measured.
   *
   * `startedAt` plus the utterance's own span on Deepgram's stream clock —
   * the last surviving chunk's last word minus the first surviving chunk's
   * first word. This becomes `transcript_entries.ended_at`, and it exists for
   * two readings that a start time alone cannot support: a paragraph break on
   * a pause (#217), which needs the gap between one row's end and the next
   * row's start, and crosstalk (#223), which needs two speakers' spans to
   * intersect.
   *
   * 🔴 The span is measured, the anchor is not. `startedAt` is an arrival
   * time and carries its socket's latency; taking the end from a second
   * arrival time would carry that latency twice, and the two speakers being
   * compared for overlap are on separate sockets with separate latencies.
   *
   * 🔴 Null is a real answer and not a failure to report. A missing,
   * non-finite or backwards span yields null rather than a guess, because
   * `writeUtterance` swallows its insert error: a value that violates the
   * column's CHECK would delete that row from the permanent record silently.
   */
  endedAt: Date | null;
}

/**
 * The utterance's end, or null when it cannot be measured.
 *
 * Both offsets come from the same socket — an utterance never spans one,
 * because `scheduleReconnect` empties the buffer synchronously before
 * reconnecting — so the subtraction is on a single stream clock and needs no
 * wall-clock anchor of its own.
 *
 * The chunks are the ones that survived `CONFIDENCE_FLOOR`, which are the same
 * chunks `startedAt` and `text` are taken from. A span that is incomplete,
 * non-finite or negative is no measurement; zero is a measurement, and a
 * one-word chunk can legitimately produce it.
 */
function endedAtOf(chunks: FinalChunk[], startedAt: Date): Date | null {
  const from = chunks[0].startSec;
  const to = chunks[chunks.length - 1].endSec;

  if (from === null || to === null) return null;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;

  const spanSec = to - from;
  if (spanSec < 0) return null;

  // 🔑 A finite span can still overflow the Date range, and an Invalid Date is
  // neither a measurement nor a refusal — it reaches the insert, which fails,
  // and `writeUtterance` swallows that. Null is the only other answer here.
  const ended = new Date(startedAt.getTime() + Math.round(spanSec * 1000));
  return Number.isFinite(ended.getTime()) ? ended : null;
}

/**
 * 🔴 Neither limit is a constructor parameter, and that is deliberate.
 *
 * `MAX_UTTERANCE_MS` used to be one, defaulting to the constant. Nothing in
 * production ever passed a value, but the seam was real: `DeepgramLiveConnection`
 * arms its wall-clock release from the module constant directly, so a buffer
 * constructed with a different cap would have been checked synchronously at its
 * own value and released on a timer at fifteen seconds. The two halves of the
 * cap are load-bearing *together* — see the constant's comment and the
 * connection's `syncUtteranceTimer` — and a knob that can only ever separate
 * them is not configurability, it is a way to break the pair silently.
 *
 * Reading the constants directly means the compiler refuses the mistake rather
 * than a test having to catch it. If a per-debate cap is ever genuinely wanted,
 * it has to reach the connection's timer in the same change.
 */
export class UtteranceBuffer {
  private chunks: FinalChunk[] = [];

  /**
   * Take one committed chunk. Returns an utterance when this chunk closed one,
   * otherwise null.
   */
  add(chunk: FinalChunk): Utterance | null {
    const text = chunk.text.trim();
    if (text && chunk.confidence >= CONFIDENCE_FLOOR) {
      this.chunks.push({ ...chunk, text });
    }

    // A dropped chunk still counts toward the cap below — see its test — but
    // there is nothing to close if no chunk has survived the floor yet.
    if (this.chunks.length === 0) return null;

    const elapsed = chunk.receivedAt.getTime() - this.chunks[0].receivedAt.getTime();
    if (elapsed >= MAX_UTTERANCE_MS) return this.flush();

    return null;
  }

  /**
   * Release whatever is buffered. Call this before closing or reconnecting the
   * socket, so a part-finished sentence is written rather than dropped.
   */
  flush(): Utterance | null {
    if (this.chunks.length === 0) return null;

    const chunks = this.chunks;
    this.chunks = [];

    const startedAt = chunks[0].receivedAt;

    return {
      text: chunks.map((c) => c.text).join(' '),
      // The lowest chunk confidence, not an average: a row is only as
      // trustworthy as its least certain words, and averaging would let a run
      // of confident filler hide a garbled clause in the middle.
      confidence: Math.min(...chunks.map((c) => c.confidence)),
      startedAt,
      endedAt: endedAtOf(chunks, startedAt),
    };
  }

  /** True when a flush would produce an utterance. */
  get hasPending(): boolean {
    return this.chunks.length > 0;
  }
}
