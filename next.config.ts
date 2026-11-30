import type { NextConfig } from 'next';

// Security headers (security audit 2026-12, F6-03 and F6-08). The static EV sites get
// these from ev-infra's render.yaml; this is a Node web service, so it sets its own.
// Keep the values in step with render.yaml. The CSP only blocks framing, <base> and
// plugins for now; a script policy comes after a report-only trial on the compass.
const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ['@livekit/rtc-node', '@livekit/rtc-ffi-bindings'],
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
