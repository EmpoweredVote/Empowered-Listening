import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

// Security headers (security audit 2026-12, F6-03 and F6-08). The static EV sites get
// these from ev-infra's render.yaml; this is a Node web service, so it sets its own.
// Keep the values in step with render.yaml. This CSP blocks framing, <base> and plugins on
// every response. The script policy is separate: middleware.ts sends it on pages only, with
// a fresh nonce per request (lib/security/script-csp.ts), report-only for now.
const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
];

const DEFAULT_PAGE_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'];

export default function config(phase: string): NextConfig {
  return {
    // Local development only (security audit F6-04): files named `*.dev.tsx` /
    // `*.dev.ts` are pages and routes under `next dev` and nothing in any other
    // phase, so `/dev-sign-in` and the `/dev-accounts-api` proxy are absent from
    // a production build.
    pageExtensions:
      phase === PHASE_DEVELOPMENT_SERVER
        ? [...DEFAULT_PAGE_EXTENSIONS, 'dev.tsx', 'dev.ts']
        : DEFAULT_PAGE_EXTENSIONS,
    serverExternalPackages: ['@livekit/rtc-node', '@livekit/rtc-ffi-bindings'],
    async headers() {
      return [{ source: '/:path*', headers: SECURITY_HEADERS }];
    },
  };
}
