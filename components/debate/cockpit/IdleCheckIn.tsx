'use client';

import { useState } from 'react';
import { authFetch } from '@/lib/auth/client-session';
import type { IdleCheckInView } from './idle-check-in-view';

/**
 * The room is asked whether anyone is still here.
 *
 * A watcher cancels a debate in which no clock has run for ten minutes, two
 * minutes after writing a deadline. This is the only part of that anyone sees:
 * the banner, and the button that answers it. It is rendered for every seat
 * (a warning only an absent moderator could see would cut the speakers off with
 * no idea why) and never for observers, who read a different snapshot.
 *
 * It renders and posts; the countdown arrives as `view`, computed once per tick
 * by the shell from `serverNow()`. Nothing here enforces anything.
 */
export interface IdleCheckInProps {
  debateId: string;
  /** Keys the local acknowledgement, so a later warning is asked afresh. */
  warningExpiresAt: string | null;
  view: IdleCheckInView;
}

function clockText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The route replies `NextResponse.json({ error })`, so the body is JSON and
 * showing it verbatim puts braces in front of the room. Anything that is not
 * that shape falls back to the status text.
 */
async function refusalReason(res: { status: number; statusText: string; text(): Promise<string> }): Promise<string> {
  try {
    const body: unknown = JSON.parse(await res.text());
    const error = (body as { error?: unknown } | null)?.error;
    if (typeof error === 'string' && error.trim()) return error;
  } catch {
    // not JSON; fall through
  }
  return res.statusText || `status ${res.status}`;
}

export function IdleCheckIn({ debateId, warningExpiresAt, view }: IdleCheckInProps) {
  const [sending, setSending] = useState(false);
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!view.visible) return null;

  const answered = answeredFor !== null && answeredFor === warningExpiresAt;

  async function stillHere() {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await authFetch(`/api/debates/${debateId}/still-here`, { method: 'POST' });
      // 409 means no warning is standing, which is exactly what a successful
      // press leaves behind. The realistic way to meet it is a reply lost
      // after the POST committed, so it is an answer, not a failure.
      if (res.ok || res.status === 409) {
        setAnsweredFor(warningExpiresAt);
      } else {
        setError(`Could not confirm: ${await refusalReason(res)}`);
      }
    } catch (err) {
      setError(`Could not confirm: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      data-idle-check-in
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-amber-500 bg-amber-950 px-4 py-2 text-sm text-amber-100"
    >
      {answered ? (
        <p role="status" aria-live="polite">Thanks, the debate stays open.</p>
      ) : (
        <>
          {/* Deliberately not a live region: the number changes every second, and a
              screen reader announcing each one would drown the room. */}
          <p className="min-w-0 flex-1">
            {view.ending
              ? 'No one has started a segment for 10 minutes. Ending now...'
              : `No one has started a segment for 10 minutes. This debate will end in ${clockText(view.secondsLeft)}.`}
          </p>
          <button
            type="button"
            onClick={() => void stillHere()}
            disabled={sending}
            aria-busy={sending}
            className="shrink-0 rounded bg-amber-500 px-3 py-1 text-xs font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            We&apos;re still here
          </button>
          {error && (
            <p role="alert" className="w-full text-xs font-medium text-red-300">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
