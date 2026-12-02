'use client';

import { useEffect, useState } from 'react';
import { useDebateStore } from '@/store/debateStore';
import { segmentTimerState, type SegmentTimerState } from '@/lib/debate/timer-state';

function formatMMSS(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// Claude's-discretion colors (CONTEXT.md locked progression: neutral → amber → red → flash)
const STATE_CLASSES: Record<SegmentTimerState, string> = {
  normal:   'text-slate-200 bg-slate-800',
  warning:  'text-slate-900 bg-amber-400',
  red_mode: 'text-white bg-red-600',
  expired:  'text-white bg-red-600 lk-timer-blink',
};

interface SegmentTimerProps {
  className?: string;
}

export function SegmentTimer({ className = '' }: SegmentTimerProps) {
  // Subscribe to the active segment — re-renders when status / end_time changes
  const segmentId = useDebateStore(s => s.getActiveSegment()?.id ?? null);
  const totalMs = useDebateStore(s => (s.getActiveSegment()?.allocated_seconds ?? 0) * 1000);
  const segmentStatus = useDebateStore(s => s.getActiveSegment()?.status ?? null);
  const [, forceTick] = useState(0);

  // Local tick — drives the countdown display without storing ticks in Zustand
  useEffect(() => {
    const iv = setInterval(() => forceTick(n => n + 1), 100);
    return () => clearInterval(iv);
  }, []);

  if (!segmentId) return null;

  const remainingMs = useDebateStore.getState().computeRemainingMs();
  const state = segmentTimerState({ remainingMs, totalMs, segmentStatus });

  return (
    <div
      className={`rounded-lg px-6 py-4 font-mono text-5xl tabular-nums ${STATE_CLASSES[state]} ${className}`}
      data-timer-state={state}
      aria-live="polite"
    >
      {formatMMSS(remainingMs)}
    </div>
  );
}
