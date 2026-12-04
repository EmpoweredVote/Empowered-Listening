import type { Room as RoomType, RemoteTrack, RemoteTrackPublication, RemoteParticipant } from '@livekit/rtc-node';
import { mintToken } from '@/lib/livekit/tokens';
import { pool } from '@/lib/db/pool';
import { DeepgramLiveConnection } from './deepgram-connection';
import { withTimeout } from '@/lib/util/with-timeout';

/**
 * How long `stop()` waits for the closing words to be written, and then for
 * the room to let go.
 *
 * Together they fit inside `WORKER_STOP_TIMEOUT_MS`, which backstops the whole
 * of `stop()` from `teardownDebateMedia`. These two are the real bounds: they
 * are what keep a wedged flush from costing the room disconnect as well.
 */
export const FLUSH_TIMEOUT_MS = 6_000;
export const ROOM_DISCONNECT_TIMEOUT_MS = 4_000;

export class TranscriptionWorker {
  // Assigned in start() via dynamic import — not in constructor
  private room!: RoomType;
  private connections = new Map<string, DeepgramLiveConnection>();
  private stopped = false;

  constructor(
    private readonly debateId: string,
    private readonly roomName: string,
  ) {}

  async start(): Promise<void> {
    // Lazy-load the native binary only when a debate actually starts
    const { Room, RoomEvent, TrackKind } = await import('@livekit/rtc-node');
    this.room = new Room();

    const { rows: debateRows } = await pool.query<{ actual_start: string | null }>(
      `SELECT actual_start FROM listening.debates WHERE id = $1`,
      [this.debateId],
    );
    const debateActualStart = debateRows[0]?.actual_start
      ? new Date(debateRows[0].actual_start)
      : new Date();

    const { rows: speakerRows } = await pool.query<{ livekit_identity: string; id: string }>(
      // The moderator is transcribed too. They introduce segments, call time
      // and run cross-examination, and a transcript that drops all of that is
      // not a record of the debate that happened. Readers who want only the
      // speakers can filter the moderator out in the transcript panel.
      `SELECT livekit_identity, id FROM listening.debate_speakers
       WHERE debate_id = $1 AND role IN ('affirmative', 'negative', 'moderator')`,
      [this.debateId],
    );
    const speakerMap = new Map(speakerRows.map(r => [r.livekit_identity, r.id]));

    const token = await mintToken({
      identity: `transcription-worker:${this.debateId}`,
      roomName: this.roomName,
      role: 'worker',
    });

    const livekitUrl = process.env.LIVEKIT_URL;
    if (!livekitUrl) throw new Error('LIVEKIT_URL is not configured');

    this.room.on(
      RoomEvent.TrackSubscribed,
      (track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (track.kind !== TrackKind.KIND_AUDIO) return;
        const speakerId = speakerMap.get(participant.identity);
        if (!speakerId) return;
        if (this.connections.has(participant.identity)) return;

        const conn = new DeepgramLiveConnection(
          this.debateId,
          speakerId,
          track,
          debateActualStart,
        );
        this.connections.set(participant.identity, conn);
        conn.start().catch(err => {
          console.error(`[worker] DeepgramLiveConnection.start failed for ${participant.identity}:`, err);
          this.connections.delete(participant.identity);
        });
      },
    );

    this.room.on(
      RoomEvent.TrackUnsubscribed,
      (_track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
        const conn = this.connections.get(participant.identity);
        if (conn) {
          // Not awaited: LiveKit's event handler is synchronous. stop() flushes
          // the speaker's last buffered sentence, so it must still be called.
          void conn.stop();
          this.connections.delete(participant.identity);
        }
      },
    );

    this.room.on(RoomEvent.Disconnected, () => {
      for (const conn of this.connections.values()) void conn.stop();
      this.connections.clear();

      if (!this.stopped) {
        setTimeout(() => {
          if (!this.stopped) this.reconnect(token, livekitUrl);
        }, 2000);
      }
    });

    await this.room.connect(livekitUrl, token, { autoSubscribe: true, dynacast: false });
  }

  private reconnect(token: string, livekitUrl: string): void {
    this.room.connect(livekitUrl, token, { autoSubscribe: true, dynacast: false }).catch(err => {
      console.error('[worker] reconnect failed:', err);
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    try {
      // Awaited here, unlike the event handlers: this is the path that ends a
      // debate, and the closing words must land before the room goes away.
      await withTimeout(
        Promise.all([...this.connections.values()].map(conn => conn.stop())),
        FLUSH_TIMEOUT_MS,
        'transcript flush',
      );
    } catch (err) {
      console.error('[transcription] flush on stop did not finish:', err);
    } finally {
      this.connections.clear();
      // 🔴 In a `finally`, and bounded, because the disconnect is sequenced
      // after the flush and a wedged flush would otherwise mean the worker
      // never leaves the room. Nothing would catch that: the abandon watcher
      // excludes the worker from its count on purpose, and the egress sweep
      // sweeps egresses. It would hold a seat and bill for it indefinitely.
      if (this.room) {
        try {
          await withTimeout(this.room.disconnect(), ROOM_DISCONNECT_TIMEOUT_MS, 'room disconnect');
        } catch (err) {
          console.error('[transcription] room disconnect on stop failed:', err);
        }
      }
    }
  }
}
