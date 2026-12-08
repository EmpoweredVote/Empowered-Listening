import type { DebateStatus } from './types';

/**
 * What a moderator is told about a debate. The database has one 'scheduled'
 * status for every debate that has not gone live; the moderator sees two:
 * "Scheduled" while its start time is ahead, "Waiting for speakers" once it
 * has arrived (an instant debate is there from the moment it is created).
 */
export type DisplayStatus = 'upcoming' | 'waiting' | 'live' | 'completed' | 'cancelled';

export function displayStatus(status: DebateStatus, scheduledStart: string, nowMs: number | null): DisplayStatus {
  if (status !== 'scheduled') return status;
  // Before the clock is known (server render), a debate reads as scheduled.
  if (nowMs === null) return 'upcoming';
  return new Date(scheduledStart).getTime() > nowMs ? 'upcoming' : 'waiting';
}

export const STATUS_LABEL: Record<DisplayStatus, string> = {
  upcoming: 'Scheduled',
  waiting: 'Waiting for speakers',
  live: 'Live',
  completed: 'Finished',
  cancelled: 'Cancelled',
};
