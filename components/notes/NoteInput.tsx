'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { useNotesStore } from '@/store/notesStore';
import { useDebateStore } from '@/store/debateStore';
import { computeDebateTimeMmss } from '@/lib/transcription/debate-time';
import { usePlaybackOffsetMs } from '@/hooks/usePlaybackOffset';
import { segmentAtPlayhead } from '@/lib/debate/segment-at';
import { serverNow } from '@/lib/debate/clock';

interface NoteInputProps {
  debateId: string;
  token: string;
  /** When true, the textarea receives focus on mount. */
  initialFocus?: boolean;
  /** Called after a note is successfully saved. */
  onSaved?: () => void;
}

/**
 * Sticky note input bar for the NotesPanel.
 *
 * - Enter (no Shift) → save note
 * - Shift+Enter → native newline
 * - Auto-grows from 2 rows up to 6 rows
 * - Shows inline error on save failure (auto-clears after 3s)
 * - Disabled while save is in flight
 */
export function NoteInput({ debateId, token, initialFocus, onSaved }: NoteInputProps) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const addNote = useNotesStore((s) => s.addNote);

  // How far behind the room this surface is: 0 for a speaker or the
  // moderator, the measured HLS lag for an observer. See below.
  const playbackOffsetMs = usePlaybackOffsetMs();

  function showError(msg: string, clearInput = false) {
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    setError(msg);
    if (clearInput) setValue('');
    errorTimerRef.current = setTimeout(() => setError(null), 3000);
  }

  async function save() {
    const content = value.trim();
    if (!content) return;

    // Stamp the note at the moment the writer was experiencing, which on the
    // observer page is not now.
    //
    // 🔴 An observer's picture runs five to thirty seconds behind the room
    // (#151), and a note is written about something they have just heard. At
    // real time it files against a point in the transcript they have not
    // reached, and in the exported PDF it lands beside the wrong line — which
    // is the whole job of the timestamp. Both halves have to move: the clock,
    // and WHICH segment it is measured from, because twenty seconds after a
    // handover the store names a segment whose `actual_start` is, for this
    // viewer, still in the future. Measuring from that start floors at zero,
    // so every note taken in that window would read 00:00.
    //
    // `playbackOffsetMs` is 0 on the speaker and moderator surfaces, where
    // this reduces to the old behaviour — bar `serverNow()` replacing
    // `Date.now()`, which it should always have been: `actual_start` is a
    // Postgres timestamp and the browser clock is the one known to be wrong
    // (see lib/debate/clock.ts).
    const atMs = serverNow() - playbackOffsetMs;
    const segments = Object.values(useDebateStore.getState().segments);
    const activeSegment =
      playbackOffsetMs > 0
        ? segmentAtPlayhead(segments, atMs)
        : useDebateStore.getState().getActiveSegment();

    let debateTimeMmss: string | null = null;
    if (activeSegment?.actual_start) {
      try {
        debateTimeMmss = computeDebateTimeMmss(
          new Date(activeSegment.actual_start),
          new Date(atMs),
        );
      } catch {
        // Non-fatal; proceed without timestamp
      }
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/debates/${debateId}/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          content,
          debateTimeMmss,
          sourceTranscriptEntryId: null,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const msg = (data as { error?: string }).error ?? `Save failed (${res.status})`;
        // On 5xx: keep textarea content; on 4xx: also keep (user may want to edit)
        showError(msg, false);
        return;
      }

      const data = await res.json() as { note: import('@/store/notesStore').NoteRow };
      addNote(data.note);
      setValue('');
      onSaved?.();
    } catch {
      showError('Network error — note not saved.', false);
    } finally {
      setSaving(false);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void save();
    }
    // Shift+Enter falls through to default — browser inserts a newline
  }

  return (
    <div className="flex flex-col gap-1 px-3 py-2 border-t border-slate-800 bg-slate-950">
      <textarea
        ref={(el) => {
          (textareaRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el;
          if (initialFocus && el) el.focus();
        }}
        rows={2}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={saving}
        placeholder="Type a note and press Enter to save…"
        aria-label="Note input"
        className={[
          'w-full resize-none rounded bg-slate-800 px-3 py-2',
          'text-sm text-slate-100 placeholder-slate-500',
          'border border-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-500',
          'disabled:opacity-50 disabled:cursor-not-allowed',
          'min-h-[3rem] max-h-[9rem]',
        ].join(' ')}
        style={{ fieldSizing: 'content' } as React.CSSProperties}
      />
      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}
      <p className="text-xs text-slate-500 select-none">
        Enter to save &middot; Shift+Enter for new line
      </p>
    </div>
  );
}
