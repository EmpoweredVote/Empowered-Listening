import { describe, it, expect } from 'vitest';
import nextConfig from './next.config';

/**
 * Security audit 2026-12, F6-03 and F6-08. Empowered Listening is a Node web service, so
 * ev-infra's render.yaml cannot set its headers the way it does for the static sites. They
 * live here instead, and this pins them: every page must send HSTS, block framing, carry a
 * CSP, set a referrer policy and send `nosniff` (which Render adds only to static sites).
 */
describe('security headers on every path (audit F6-03, F6-08)', () => {
  it('sends the five protective headers for /:path*', async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === '/:path*');
    expect(all, 'a rule covering every path').toBeDefined();
    const h = Object.fromEntries(all!.headers.map((x) => [x.key.toLowerCase(), x.value]));
    expect(h['strict-transport-security']).toMatch(/max-age=\d{7,}/);
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(h['x-content-type-options']).toBe('nosniff');
  });
});
