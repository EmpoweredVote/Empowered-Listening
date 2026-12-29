import type { RemoteTrack, AudioStream as AudioStreamType } from '@livekit/rtc-node';
import { env } from '@/lib/env';
import { pool } from '@/lib/db/pool';
import { sendBroadcast } from '@/lib/supabase/broadcast';
import { computeDebateTimeMmss } from './debate-time';
import { UtteranceBuffer, MAX_UTTERANCE_MS, type Utterance } from './utterance-buffer';
import { UtteranceOrderingProbe } from './utterance-ordering';

/**
 * How long a socket must stay open to count as healthy.
 *
 * Below this, a drop is flapping and the backoff keeps climbing.
 */
const STABLE_CONNECTION_MS = 30_000;

export class DeepgramLiveConnection {
  // Both assigned in start() via dynamic imports
  private socket: any = null;
  private audioStream!: AudioStreamType;
  private stopped = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private utteranceTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Which socket is the live one.
   *
   * A replaced socket's handlers stay bound to this instance — the SDK has
   * `off`, but using it would mean tracking five handler references, and a
   * handler added later and not tracked would silently come back to life.
   * Each handler captures the generation it was registered for and does
   * nothing once that is no longer current, so going stale is the default
   * rather than something each handler has to remember. See #195.
   */
  private connectionGeneration = 0;
  /** When the live socket opened, for deciding whether it was ever healthy. */
  private connectedAt: number | null = null;
  /** Regroups Deepgram's committed chunks into rows — see utterance-buffer.ts. */
  private readonly buffer = new UtteranceBuffer();
  /**
   * The #209 measurement. Temporary — see `utterance-ordering.ts`, which says
   * what closing the issue removes.
   */
  private readonly ordering = new UtteranceOrderingProbe();

  constructor(
    private readonly debateId: string,
    private readonly speakerId: string,
    private readonly track: RemoteTrack,
    private readonly debateActualStart: Date,
  ) {}

  async start(): Promise<void> {
    // Lazy-load native binaries only when transcription actually begins
    const { AudioStream } = await import('@livekit/rtc-node');
    this.audioStream = new AudioStream(this.track, 16000);

    await this.connectDeepgram();
    this.streamAudio().catch(err => {
      console.error('[deepgram] streamAudio error:', err);
    });
  }

  private async connectDeepgram(): Promise<void> {
    // Claim a generation first: the previous socket's handlers are stale from
    // here on, so closing it below cannot drive this connection's own
    // reconnect logic.
    const generation = ++this.connectionGeneration;
    // A new socket is a new stream clock, starting at zero (#209).
    this.ordering.reset();
    const previous = this.socket;
    this.socket = null;
    this.connectedAt = null;
    if (previous) {
      try { previous.close(); } catch { /* already gone */ }
    }

    const { DefaultDeepgramClient } = await import('@deepgram/sdk');
    // Node.js 22 exposes a global WebSocket that is incompatible with the Deepgram SDK's
    // reconnecting wrapper. Force the SDK to use the `ws` package instead.
    (globalThis as any).WebSocket = undefined;
    const client = new DefaultDeepgramClient({ apiKey: env.DEEPGRAM_API_KEY });

    const socket = await client.listen.v1.connect({
      model: 'nova-3',
      language: 'en-US',
      interim_results: 'true',
      // Punctuation, capitals, and written forms for numbers, dates and money
      // ("twenty five percent" -> "25%"). smart_format implies punctuate; both
      // are set so turning one off later does not silently drop the other.
      // This trades a strictly verbatim record for a readable one -- see the
      // 2026-12-16 entry in .planning/STATE.md.
      smart_format: 'true',
      punctuate: 'true',
      // Deepgram's default endpointing is 10ms, which calls a pause between
      // ordinary words and fires `speech_final` mid-sentence. Half a second is
      // a pause a listener would hear as one, so utterance boundaries land
      // where a reader expects a row to end.
      endpointing: 500,
      // `UtteranceEnd` is the row boundary, not `speech_final`. It fires on a
      // gap between transcribed *words*, so unlike endpointing's voice-activity
      // detector it is not defeated by a room with several mics open. 1000 is
      // Deepgram's floor: interim results arrive about every second, so a
      // smaller value measures nothing. `vad_events` is set because the
      // UtteranceEnd page names only `interim_results` as required while the
      // endpointing page's examples also set this — the docs disagree, it costs
      // nothing, and guessing wrong means no boundary ever arrives.
      utterance_end_ms: 1000,
      vad_events: 'true',
      extra: { filler_words: 'true' },
      encoding: 'linear16',
      sample_rate: 16000,
      channels: 1,
      Authorization: `Token ${env.DEEPGRAM_API_KEY}`,
    });

    // Wait for WebSocket to be fully open before resolving — prevents "Socket is not open" race
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('open', resolve);
        socket.on('error', (err: Error) => reject(err));
      });
    } catch (err) {
      // Nothing else holds this socket, so nothing else will ever close it,
      // and an unclosed Deepgram stream is a stream we are billed for.
      try { socket.close(); } catch { /* never opened */ }
      throw err;
    }

    socket.on('message', async (data: any) => {
      if (generation !== this.connectionGeneration) return;

      // Nothing arriving after `stop()` is acted on, of any type. `stop()` has
      // already flushed, so a chunk buffered after it has no boundary left to
      // release it — it would sit in an object nobody reads again. Guarding
      // only the `UtteranceEnd` branch would buffer those words and then
      // silently discard them, which is the shape of a lost row.
      if (this.stopped) return;

      // Deepgram measured a gap between words: the speaker stopped. Whatever is
      // buffered is one whole utterance and becomes one row.
      if (data.type === 'UtteranceEnd') {
        // Before the flush, so the frontier is the one the flush acted on.
        this.logOrdering(data.last_word_end);
        await this.flushBuffer();
        return;
      }
      if (data.type !== 'Results') return;

      // Ahead of the transcript check below: a final with no words still
      // commits its own span, and counting it keeps a silence from reading as
      // uncommitted speech (#209).
      if (data.is_final === true) this.ordering.noteFinal(data);

      const alt = data.channel?.alternatives?.[0];
      if (!alt?.transcript) return;

      if (!data.is_final) {
        await this.broadcastInterim(alt.transcript);
        return;
      }

      // `is_final` commits a window, it does not end a sentence. The buffer
      // holds committed chunks until `UtteranceEnd` above marks the boundary.
      // `speechFinal` is passed along but nothing reads it — see the field's
      // own comment in utterance-buffer.ts before reaching for it again.
      const utterance = this.buffer.add({
        text: alt.transcript ?? '',
        confidence: alt.confidence ?? 0,
        speechFinal: data.speech_final === true,
        receivedAt: new Date(),
      });
      this.syncUtteranceTimer();
      if (utterance) await this.writeUtterance(utterance);
    });

    socket.on('close', () => {
      if (generation !== this.connectionGeneration) return;
      if (!this.stopped) this.scheduleReconnect();
    });

    socket.on('error', (err: Error & { status?: number }) => {
      if (generation !== this.connectionGeneration) return;
      console.error(`[deepgram] connection error (status=${err.status ?? 'unknown'}):`, err.message);
      if (!this.stopped) this.scheduleReconnect();
    });

    this.connectedAt = Date.now();
    this.socket = socket;
  }

  private async streamAudio(): Promise<void> {
    for await (const frame of this.audioStream) {
      if (this.stopped || !this.socket) break;
      const pcmBuffer = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
      this.socket.sendMedia(pcmBuffer);
    }
  }

  /** Write one grouped utterance as a `transcript_entries` row. */
  private async writeUtterance({ text, confidence, startedAt }: Utterance): Promise<void> {
    // When the speaker *started* the sentence, not when the buffer released
    // it — this is what a quoted note anchors to. See utterance-buffer.ts.
    const spokenAt = startedAt;
    const debateTimeMmss = computeDebateTimeMmss(this.debateActualStart, spokenAt);

    try {
      await pool.query(
        `INSERT INTO listening.transcript_entries
           (debate_id, segment_id, speaker_id, spoken_at, debate_time_mmss, text, confidence_score)
         VALUES ($1,
           (SELECT id FROM listening.debate_segments
            WHERE debate_id = $1 AND status = 'active' LIMIT 1),
           $2, $3, $4, $5, $6)`,
        [this.debateId, this.speakerId, spokenAt, debateTimeMmss, text, confidence],
      );
    } catch (err) {
      console.error('[deepgram] DB insert failed:', err);
    }

    await this.broadcastFinal(text, spokenAt);
  }

  private async broadcastFinal(text: string, spokenAt: Date): Promise<void> {
    const debateTimeMmss = computeDebateTimeMmss(this.debateActualStart, spokenAt);
    try {
      await sendBroadcast([
        {
          topic: `transcript-${this.debateId}`,
          event: 'final',
          payload: { speakerId: this.speakerId, text, spokenAt: spokenAt.toISOString(), debateTimeMmss },
        },
      ]);
    } catch (err) {
      // The row is already in the database; only the live push is lost, and the
      // next page load will show it. Not worth retrying — more speech has
      // arrived by the time a retry would land.
      console.error('[deepgram] broadcastFinal failed:', err);
    }
  }

  private async broadcastInterim(text: string): Promise<void> {
    try {
      await sendBroadcast([
        {
          topic: `transcript-${this.debateId}`,
          event: 'interim',
          payload: { speakerId: this.speakerId, text },
        },
      ]);
    } catch (err) {
      console.error('[deepgram] broadcastInterim failed:', err);
    }
  }

  /**
   * Write whatever the buffer is holding.
   *
   * Called before the socket goes away — on reconnect and on stop — so a
   * sentence that was still accumulating is recorded instead of discarded.
   * A reconnect also means the next chunks belong to a new utterance, not a
   * continuation of this one.
   */
  private async flushBuffer(): Promise<void> {
    const utterance = this.buffer.flush();
    // Before the await: the buffer is already empty, so the release has
    // nothing left to release whether or not the write succeeds.
    this.syncUtteranceTimer();
    if (utterance) await this.writeUtterance(utterance);
  }

  /**
   * Arm or disarm the wall-clock release so it matches what the buffer holds.
   *
   * 🔴 `MAX_UTTERANCE_MS` cannot be checked on chunk arrival, which is what
   * `UtteranceBuffer.add` does and why that check is not a backstop. Both
   * `UtteranceEnd` and `speech_final` are computed from audio Deepgram is
   * still receiving, so the case the cap exists for — no boundary ever
   * arrives — is the same case in which no further chunk arrives to run the
   * check. A speaker who mutes mid-segment is the live example: LiveKit keeps
   * the publication up, nothing calls `stop()`, and on unmute `add` would join
   * both sides of the silence into one row stamped before it.
   *
   * Armed on the FIRST buffered chunk and not re-armed by later ones — this
   * bounds a row's length rather than measuring idleness, and re-arming per
   * chunk would let continuous speech postpone it indefinitely.
   *
   * 🔴 The interval below is the module constant, which is also what
   * `UtteranceBuffer.add` trips on — the buffer takes no cap of its own, so
   * the two cannot be set to different values. Keep it that way: a timer
   * armed at one cap while the synchronous check uses another restores
   * exactly the gap the paired checks exist to close.
   */
  private syncUtteranceTimer(): void {
    if (this.stopped || !this.buffer.hasPending) {
      if (this.utteranceTimer !== null) {
        clearTimeout(this.utteranceTimer);
        this.utteranceTimer = null;
      }
      return;
    }
    if (this.utteranceTimer !== null) return;
    this.utteranceTimer = setTimeout(() => {
      // 🔑 Drop the handle before flushing, or the re-arm guard above refuses
      // every release after this one and the cap fires once per connection.
      this.utteranceTimer = null;
      if (this.stopped) return;
      this.flushBuffer().catch(err => {
        console.error('[deepgram] timed flush failed:', err);
      });
    }, MAX_UTTERANCE_MS);
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    // A socket error is normally followed by a close, so this runs twice for
    // one drop. Without this guard the second call overwrote the first timer
    // handle, and the orphan still fired — two sockets for one speaker, both
    // billed, both subscribed to the same audio (#195).
    if (this.reconnectTimer !== null) return;

    this.flushBuffer().catch(err => {
      console.error('[deepgram] flush before reconnect failed:', err);
    });

    // Backoff should reflect current trouble, not lifetime trouble: a socket
    // that served a long stretch and then dropped starts over. One that drops
    // straight after opening is flapping and keeps its place in the backoff,
    // which is what stops a refusing server becoming a one-second hot loop.
    if (this.connectedAt !== null && Date.now() - this.connectedAt >= STABLE_CONNECTION_MS) {
      this.reconnectAttempt = 0;
    }
    this.connectedAt = null;

    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempt), 30_000);
    this.reconnectAttempt++;
    console.log(`[deepgram] reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})`);
    this.reconnectTimer = setTimeout(async () => {
      // Clear before reconnecting, or the guard above would refuse every
      // further attempt: a fired timer leaves a non-null handle behind.
      this.reconnectTimer = null;
      if (this.stopped) return;
      try {
        await this.connectDeepgram();
      } catch (err) {
        console.error('[deepgram] reconnect failed:', err);
        this.scheduleReconnect();
      }
    }, delay);
  }

  /**
   * Async because the last words a speaker said are still in the buffer when
   * the track goes away, and the end of a closing statement is exactly the
   * part worth keeping. Callers that cannot await — LiveKit's synchronous
   * event handlers — should `void` this rather than drop the flush.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.syncUtteranceTimer();
    if (this.socket) {
      try { this.socket.close(); } catch { /* ignore */ }
      this.socket = null;
    }
    try {
      await this.flushBuffer();
    } catch (err) {
      console.error('[deepgram] flush on stop failed:', err);
    }
    this.logOrderingSummary();
  }

  /**
   * One line per `UtteranceEnd`, carrying the #209 question's raw numbers.
   *
   * `early=yes` means the boundary ran past the last word any `is_final` had
   * committed — the flush below it wrote a row without the tail of its own
   * sentence. `lag` is logged on every boundary, early or not, so the verdict
   * can be retaken at a different threshold from the logs alone rather than
   * from another sitting.
   */
  private logOrdering(lastWordEnd: unknown): void {
    if (typeof lastWordEnd !== 'number' || !Number.isFinite(lastWordEnd)) return;
    const seen = this.ordering.noteUtteranceEnd(lastWordEnd);
    console.log(
      `[deepgram:ordering] debate=${this.debateId} speaker=${this.speakerId}` +
        ` last_word_end=${seen.lastWordEndSec.toFixed(3)}` +
        ` committed_to=${seen.committedToSec.toFixed(3)}` +
        ` lag=${seen.lagSec.toFixed(3)} early=${seen.early ? 'yes' : 'no'}`,
    );
  }

  /** The one line worth reading first after a sitting. */
  private logOrderingSummary(): void {
    const { utteranceEnds, early, maxLagSec } = this.ordering.summary();
    console.log(
      `[deepgram:ordering] summary debate=${this.debateId} speaker=${this.speakerId}` +
        ` ${utteranceEnds} boundaries, ${early} early,` +
        ` max lag ${maxLagSec === null ? 'n/a' : `${maxLagSec.toFixed(3)}s`}`,
    );
  }
}
