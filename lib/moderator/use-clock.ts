'use client';

import { useSyncExternalStore } from 'react';
import { localTimeZone } from './time';

// The current time and the browser's time zone, for screens that say
// "Scheduled" until a start time passes and "Waiting for speakers" after.
//
// Both read as null / UTC while rendering on the server, and the browser's
// own values once it hydrates, so a page never mismatches between the two.

const TICK_MS = 30_000;
let now = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  if (!timer) {
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

function snapshot() {
  if (!now) now = Date.now();
  return now;
}

/** Milliseconds since the epoch, refreshed every 30 seconds; null on the server. */
export function useNow(): number | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

const noSubscribe = () => () => {};

/** The browser's time zone; "UTC" on the server. */
export function useLocalZone(): string {
  return useSyncExternalStore(noSubscribe, localTimeZone, () => 'UTC');
}
