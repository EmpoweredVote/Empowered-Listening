import { z } from 'zod';

/** A start a little in the past still passes: the form and the server clocks differ. */
const GRACE_MS = 60_000;
/** Far enough ahead for any real plan; further is almost certainly a typo in the year. */
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * A debate's scheduled start, as both POST /api/debates and the reschedule
 * route accept it: an ISO 8601 instant with an offset, in the future.
 */
export const scheduledStartSchema = z
  .string()
  .datetime({ offset: true })
  .transform((s) => new Date(s))
  .refine((d) => d.getTime() > Date.now() - GRACE_MS, 'The start time has to be in the future.')
  .refine((d) => d.getTime() < Date.now() + MAX_AHEAD_MS, 'The start time has to be within a year.');
