'use client';

/**
 * HlsPlayer — client-only HLS video player with Safari native fallback.
 *
 * The parent renders this as soon as a playback ID exists. That is normally
 * BEFORE the stream is live -- egress needs a few seconds to reach Mux, which
 * 404s until then -- so recovering from a manifest that is not there yet is
 * this component's job, not the parent's. See lib/debate/hls-recovery.ts.
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import { hlsRecoveryAction, hlsRetryDelayMs } from '@/lib/debate/hls-recovery';
import { nativePlayingDateMs } from '@/lib/debate/playing-date';

interface HlsPlayerProps {
  /** Full m3u8 URL — the parent is responsible for building it. */
  src: string;
  /** Optional extra classes for the outer wrapper div. */
  className?: string;
  /** Badge label shown during active playback. Defaults to 'LIVE · delayed ~5-10s'. */
  badgeLabel?: string;
  /**
   * Called about once a second with the wall clock of the frame on screen, or
   * null when the player cannot say.
   *
   * This is how the rest of the observer page learns how far behind the room
   * it is, so the transcript, the segment timeline and a note's timestamp can
   * be held to the picture rather than to real time (#151). Mux stamps live
   * HLS with `EXT-X-PROGRAM-DATE-TIME` by default, which is what both branches
   * below are reading. Omit it and nothing is measured.
   */
  onPlayingDate?: (playingDateMs: number | null) => void;
}

type PlayerState = 'loading' | 'playing' | 'error';

/**
 * Attaching hls.js and parsing a manifest does not make a video play. Nothing
 * here ever called play(), and the <video> had no autoPlay, so a healthy
 * stream buffered its first frame and stopped — which looked exactly like a
 * broken stream, and was mistaken for one for a long time.
 *
 * Autoplay has to start muted: browsers block audible autoplay, and a rejected
 * play() leaves the same frozen frame. So it starts muted and offers sound.
 */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 8_000;
/** A live debate's stream can legitimately 404 for a while before egress reaches Mux. */
const MAX_RETRIES = 12;

/** How often the playhead's wall clock is reported upward. */
const CLOCK_REPORT_MS = 1_000;

export default function HlsPlayer({
  src,
  className,
  badgeLabel,
  onPlayingDate,
}: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playerState, setPlayerState] = useState<PlayerState>('loading');
  const [isMuted, setIsMuted] = useState(true);
  /** play() was rejected outright — the viewer has to start it themselves. */
  const [needsGesture, setNeedsGesture] = useState(false);
  /** Bumped by "Try again" to re-run the effect against the same src. */
  const [reloadKey, setReloadKey] = useState(0);
  /** The live hls.js instance, when this browser is using one. */
  const hlsRef = useRef<Hls | null>(null);
  /** Latest `onPlayingDate`, so the reporting interval never re-attaches. */
  const onPlayingDateRef = useRef(onPlayingDate);
  // Mirrored in an effect, not during render — see react-hooks/refs.
  useEffect(() => {
    onPlayingDateRef.current = onPlayingDate;
  });

  const startPlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.play().then(
      () => setNeedsGesture(false),
      () => setNeedsGesture(true),
    );
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    setPlayerState('loading');
    setNeedsGesture(false);

    if (Hls.isSupported()) {
      // Chrome / Firefox / Edge — use hls.js via MSE
      const hls = new Hls({
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 5,
        lowLatencyMode: false,   // Mux 'reduced' latency is standard HLS, not LL-HLS
        maxBufferLength: 30,
        enableWorker: true,
      });

      let retries = 0;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let destroyed = false;
      let manifestParsed = false;

      // attachMedia BEFORE loadSource — required order per hls.js docs
      hls.attachMedia(video);
      hls.loadSource(src);
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        retries = 0;
        manifestParsed = true;
        setPlayerState('playing');
        startPlayback();
      });

      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          // Backed off and bounded. The previous version called startLoad()
          // immediately on every fatal network error, which against a stream
          // that is simply not live yet is an unbounded hot retry loop.
          //
          // 🔴 And startLoad() is the wrong call before a manifest has ever
          // parsed: there are no levels to resume, so it does nothing and
          // emits no further error, which means no further retry is ever
          // scheduled and the player sits on "Connecting to stream…" until
          // the page is reloaded. See lib/debate/hls-recovery.ts.
          const action = hlsRecoveryAction({ manifestParsed, retries, maxRetries: MAX_RETRIES });
          if (destroyed || action === 'give-up') {
            setPlayerState('error');
            return;
          }
          const delay = hlsRetryDelayMs(retries, RETRY_BASE_MS, RETRY_MAX_MS);
          retries++;
          retryTimer = setTimeout(() => {
            if (destroyed) return;
            if (action === 'reload-source') {
              // Asking for the manifest again is the only thing that recovers
              // a stream that was not live yet when we first asked.
              hls.loadSource(src);
            } else {
              hls.startLoad();
            }
          }, delay);
          return;
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          // Recoverable in hls.js's own terms — worth one attempt before giving up.
          hls.recoverMediaError();
          return;
        }

        setPlayerState('error');
      });

      return () => {
        destroyed = true;
        if (retryTimer) clearTimeout(retryTimer);
        hlsRef.current = null;
        hls.destroy();
      };
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari — native HLS support via the <video> element.
      //
      // 🔴 This path had no retry at all: one 404 from a stream that was not
      // live yet and the viewer got "Stream unavailable" until they reloaded.
      // Same bug as the hls.js path, with no recovery instead of the wrong one.
      let retries = 0;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let destroyed = false;

      const load = () => {
        video.src = src;
        video.load();
      };

      const onLoaded = () => {
        retries = 0;
        setPlayerState('playing');
        startPlayback();
      };
      const onError = () => {
        if (destroyed) return;
        // Native HLS gives us no manifest signal, so treat a failure before
        // first playback as "the stream is not up yet" and ask again.
        if (hlsRecoveryAction({ manifestParsed: false, retries, maxRetries: MAX_RETRIES }) === 'give-up') {
          setPlayerState('error');
          return;
        }
        const delay = hlsRetryDelayMs(retries, RETRY_BASE_MS, RETRY_MAX_MS);
        retries++;
        retryTimer = setTimeout(() => {
          if (!destroyed) load();
        }, delay);
      };

      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('error', onError);
      load();

      return () => {
        destroyed = true;
        if (retryTimer) clearTimeout(retryTimer);
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onError);
      };
    } else {
      // Browser supports neither hls.js nor native HLS
      setPlayerState('error');
    }
  }, [src, startPlayback, reloadKey]);

  /**
   * Report how far behind the picture is, once a second.
   *
   * 🔴 Polled rather than driven off a media event. hls.js's `playingDate`
   * moves with `currentTime`, which has no event of its own worth using —
   * `timeupdate` fires on an interval the browser picks and stops entirely
   * when playback stalls, which is exactly when the offset is changing most.
   * A plain interval keeps reporting through a rebuffer, and a null reading
   * is harmless: `nextPlaybackOffset` holds the last good value.
   *
   * Independent of the attach effect above so that re-running that effect —
   * "Try again", a new src — does not drop the reporting, and so that a
   * caller who passes no handler costs nothing but one `if`.
   */
  useEffect(() => {
    if (!onPlayingDate) return;

    const report = () => {
      const hls = hlsRef.current;
      // hls.js owns the timeline when it is driving; Safari's native player
      // carries it on the element itself.
      const playingDateMs = hls
        ? hls.playingDate?.getTime() ?? null
        : videoRef.current
          ? nativePlayingDateMs(videoRef.current)
          : null;
      onPlayingDateRef.current?.(
        playingDateMs !== null && Number.isFinite(playingDateMs) ? playingDateMs : null,
      );
    };

    report();
    const timer = setInterval(report, CLOCK_REPORT_MS);
    return () => clearInterval(timer);
    // `onPlayingDate` is read through a ref; this only cares whether there is
    // one at all, and a parent that passes an inline arrow would otherwise
    // tear the interval down on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(onPlayingDate)]);

  function unmute() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = false;
    setIsMuted(false);
    // The click is a user gesture, so this also clears a blocked autoplay.
    startPlayback();
  }

  return (
    <div className={`relative w-full aspect-video bg-black ${className ?? ''}`}>
      {/*
        autoPlay + muted is the only combination browsers will start on their
        own. playsInline keeps iOS from taking over the whole screen.
      */}
      <video
        ref={videoRef}
        controls
        autoPlay
        muted
        playsInline
        className="w-full h-full"
        onVolumeChange={e => setIsMuted(e.currentTarget.muted)}
      />

      {playerState === 'playing' && (
        <div
          className="absolute top-2 left-2 bg-red-600 text-white text-xs font-bold px-2 py-1 rounded"
          role="status"
          aria-live="polite"
        >
          {badgeLabel ?? 'LIVE · delayed ~5-10s'}
        </div>
      )}

      {/* Muted autoplay is the price of autoplay at all. A debate is useless
          without sound, so the way back to it has to be obvious. */}
      {playerState === 'playing' && isMuted && !needsGesture && (
        <button
          type="button"
          onClick={unmute}
          className="absolute bottom-16 left-1/2 -translate-x-1/2 rounded-full bg-white/90 px-4 py-2 text-sm font-semibold text-slate-900 shadow-lg hover:bg-white"
        >
          🔇 Tap for sound
        </button>
      )}

      {/* play() was refused even muted — only a real click will start it. */}
      {needsGesture && (
        <button
          type="button"
          onClick={() => {
            const video = videoRef.current;
            if (video) video.muted = false;
            setIsMuted(false);
            startPlayback();
          }}
          className="absolute inset-0 flex items-center justify-center bg-black/50 text-white"
        >
          <span className="rounded-full bg-white/90 px-5 py-3 text-base font-semibold text-slate-900 shadow-lg">
            ▶ Play
          </span>
        </button>
      )}

      {playerState === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center text-white">
          Connecting to stream…
        </div>
      )}

      {playerState === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-red-400">
          <p>Stream unavailable.</p>
          <button
            type="button"
            // Re-runs the effect against the same src, tearing down the dead
            // hls instance and building a fresh one with the retry count reset.
            onClick={() => setReloadKey(k => k + 1)}
            className="rounded border border-red-400 px-3 py-1.5 text-sm text-red-300 hover:bg-red-400/10"
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
