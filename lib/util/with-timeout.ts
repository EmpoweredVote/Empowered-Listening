/**
 * Resolve `promise`, or reject once `ms` has passed.
 *
 * 🔴 **This bounds the wait, not the work.** There is nothing to abort — the
 * underlying call keeps running and may well succeed a moment later. Use it
 * where giving up on the *answer* is safe because something else will notice
 * if the work really failed, and never where the caller's next step assumes
 * the work did not happen.
 *
 * An SDK's own timeout is better where one exists, because it aborts the
 * request. This is for the cases where there is none, or where the SDK's is
 * per-attempt and the call retries — `livekit-server-sdk` multiplies its
 * `requestTimeout` by up to three on a LiveKit Cloud host, so the only way to
 * bound the wall clock from here is to bound it from outside.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  // The abandoned promise is still a promise nobody is awaiting. Without this
  // a later rejection is an unhandled one, which in Node is a crashed process
  // rather than a failed call.
  promise.catch(() => {});

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
