/**
 * The script Content-Security-Policy (security audit 2026-12, F6-03).
 *
 * `middleware.ts` builds this per request with a fresh nonce. Next reads the nonce out of the
 * policy on the request it renders and stamps it on its own inline bootstrap scripts, so the
 * only scripts that may run are files from this origin, scripts carrying this request's nonce,
 * and whatever those load ('strict-dynamic'). Nonces only work on pages rendered per request,
 * which is why the root layout reads `headers()`.
 *
 * The framing part of the CSP (frame-ancestors, base-uri, object-src) is enforced separately
 * by `SECURITY_HEADERS` in next.config.ts on every response, pages and API alike.
 */

/**
 * ▶ THE ONE-LINE FLIP. `false` sends the policy as `Content-Security-Policy-Report-Only`:
 * the browser reports violations in the console and blocks nothing. Set it to `true` to
 * enforce. When enforced, the policy also carries the framing directives, because a page
 * response then has one enforced CSP from here and one from next.config.ts, and the page
 * must stay unframeable whichever of the two the server keeps.
 */
export const SCRIPT_CSP_ENFORCED = false;

export const SCRIPT_CSP_HEADER = SCRIPT_CSP_ENFORCED
  ? 'Content-Security-Policy'
  : 'Content-Security-Policy-Report-Only';

/** The Supabase project the browser client talks to (REST + realtime websocket). */
const SUPABASE_HOST = 'kxsdzaojfaibhuzmclfq.supabase.co';

/**
 * Every origin the browser reaches, and why. Keep this in step with the code that calls it.
 * - accounts-api.empowered.vote: sign-in cookie exchange, /account/me (lib/auth/accounts-api.ts).
 * - Supabase: anon-key client for realtime broadcast (lib/supabase/client.ts).
 * - LiveKit Cloud: speaker/moderator rooms; the server URL comes from LIVEKIT_URL, and the
 *   client also calls the project's regional hosts, so it is a *.livekit.cloud wildcard.
 * - Mux: HLS for observers. The playlist is on stream.mux.com; renditions and segments are
 *   served from other *.mux.com hosts.
 */
const CONNECT_SRC = [
  "'self'",
  'https://accounts-api.empowered.vote',
  `https://${SUPABASE_HOST}`,
  `wss://${SUPABASE_HOST}`,
  'https://*.livekit.cloud',
  'wss://*.livekit.cloud',
  'https://stream.mux.com',
  'https://*.mux.com',
];

/** hls.js plays through MediaSource (blob:); Safari plays the Mux playlist natively. */
const MEDIA_SRC = ["'self'", 'blob:', 'https://stream.mux.com', 'https://*.mux.com'];

export function buildScriptCsp(nonce: string, { dev = false }: { dev?: boolean } = {}): string {
  const directives: string[] = [
    "default-src 'self'",
    // React needs eval only in development, for its debugging stacks (Next's CSP guide).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // 'unsafe-inline' for styles: the server-rendered HTML carries style="" attributes from
    // React components and next/font, which no nonce can cover. Scripts are the target here.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    `media-src ${MEDIA_SRC.join(' ')}`,
    `connect-src ${CONNECT_SRC.join(' ')}`,
    // hls.js runs its demuxer in a worker built from a blob: URL.
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ];
  // frame-ancestors is ignored (with a console warning) in a report-only policy.
  if (SCRIPT_CSP_ENFORCED) directives.push("frame-ancestors 'none'");
  return directives.join('; ');
}

/** 128 random bits, base64. A fresh one for every request. */
export function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
