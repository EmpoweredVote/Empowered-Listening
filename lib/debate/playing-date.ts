/**
 * The wall clock of the frame on screen, read from Safari's native player.
 *
 * hls.js hands this over directly as `hls.playingDate`, so it needs no helper.
 * Safari plays HLS itself and exposes the same information differently:
 * `HTMLMediaElement.getStartDate()` — a WebKit extension — gives the wall
 * clock of the media timeline's origin, and `currentTime` says how far into
 * that timeline the playhead has reached.
 *
 * Both readings come from Mux's `EXT-X-PROGRAM-DATE-TIME` tags, which are on
 * by default for live playback. See `playback-offset.ts` for what the number
 * is then used for.
 */

/** The shape read here — a real `HTMLVideoElement` satisfies it. */
export interface NativePlayingDateSource {
  getStartDate?: () => Date;
  currentTime: number;
}

/**
 * Milliseconds, or null when this player cannot say.
 *
 * 🔴 Null covers three different "not yet"s and they all have to be caught
 * here: a browser with no `getStartDate` at all, a Safari that has not parsed
 * a program date and returns an Invalid Date, and a playhead that is still
 * NaN. Letting any of them through produces NaN, which the offset
 * measurement would otherwise have to recognise as "no reading" rather than
 * as a reading.
 */
export function nativePlayingDateMs(video: NativePlayingDateSource): number | null {
  if (typeof video.getStartDate !== 'function') return null;

  let startMs: number;
  try {
    startMs = video.getStartDate().getTime();
  } catch {
    return null;
  }

  if (!Number.isFinite(startMs) || !Number.isFinite(video.currentTime)) return null;
  return startMs + video.currentTime * 1000;
}
