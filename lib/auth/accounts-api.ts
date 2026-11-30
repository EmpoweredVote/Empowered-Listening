import { ACCOUNTS_API_ORIGIN } from '@empoweredvote/ev-ui/session';

/**
 * The one place this app names the accounts API (ev-accounts).
 *
 * In the browser, a production build calls the live API directly; its CORS
 * allow-list holds listening.empowered.vote and the sign-in cookie belongs to
 * `.empowered.vote`. In local development the browser calls a same-origin,
 * dev-only proxy instead (`app/dev-accounts-api/[...path]/route.dev.ts`), which
 * stores that cookie for localhost. That file does not exist in a production
 * build (see `pageExtensions` in next.config.ts).
 *
 * The dev prefix is not `/api`, the ev-ui default, because `/api` holds this
 * app's own route handlers.
 */
export const DEV_ACCOUNTS_API_PREFIX = '/dev-accounts-api';

/** Server side: route handlers always call the live API directly. */
export const ACCOUNTS_API_SERVER_BASE = `${ACCOUNTS_API_ORIGIN}/api`;

/** Browser side: the dev proxy under `next dev`, the live API otherwise. */
export const ACCOUNTS_API_BASE =
  process.env.NODE_ENV === 'development' ? DEV_ACCOUNTS_API_PREFIX : ACCOUNTS_API_SERVER_BASE;

/** The real sign-in page. */
export const AUTH_HUB_URL = 'https://accounts.empowered.vote';
