import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { middleware, config } from './middleware';

/**
 * Security audit 2026-12, F6-03: a script Content-Security-Policy with a fresh nonce per
 * request. Next stamps the nonce on its own inline bootstrap scripts by reading it out of
 * the CSP header on the REQUEST, so the middleware must hand the same value to Next (request
 * header) and to the browser (response header). It is ENFORCED (it ran report-only first).
 */

const SCRIPT_CSP = 'content-security-policy';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function request(path: string, ua = DESKTOP_UA) {
  return new NextRequest(`http://localhost:3000${path}`, { headers: { 'user-agent': ua } });
}

/** The nonce in a CSP value, or null. */
function nonceOf(policy: string | null): string | null {
  return policy?.match(/'nonce-([A-Za-z0-9+/_-]+={0,2})'/)?.[1] ?? null;
}

/** What NextResponse.next({ request: { headers } }) hands Next as the request header `name`. */
function forwardedRequestHeader(res: Response, name: string): string | null {
  return res.headers.get(`x-middleware-request-${name}`);
}

describe('script CSP with a per-request nonce (audit F6-03)', () => {
  it('sends an enforced script policy carrying a nonce on a page', async () => {
    const res = await middleware(request('/'));
    const policy = res.headers.get(SCRIPT_CSP);
    expect(policy, 'an enforced CSP on the response').toBeTruthy();
    expect(res.headers.get('content-security-policy-report-only'), 'no report-only copy').toBeNull();
    expect(nonceOf(policy)).toMatch(/^[A-Za-z0-9+/]{20,}={0,2}$/);
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(policy).toContain("default-src 'self'");
  });

  it('uses a different nonce on every request', async () => {
    const a = nonceOf((await middleware(request('/'))).headers.get(SCRIPT_CSP));
    const b = nonceOf((await middleware(request('/'))).headers.get(SCRIPT_CSP));
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it('hands Next the same nonce it sends the browser', async () => {
    const res = await middleware(request('/debates/abc'));
    const sent = nonceOf(res.headers.get(SCRIPT_CSP));
    expect(sent).toBeTruthy();
    // Next reads the nonce from the CSP on the request it renders (get-script-nonce-from-header).
    expect(nonceOf(forwardedRequestHeader(res, SCRIPT_CSP))).toBe(sent);
    expect(forwardedRequestHeader(res, 'x-nonce')).toBe(sent);
  });

  it('ignores a nonce or policy the client put on its own request', async () => {
    const req = new NextRequest('http://localhost:3000/', {
      headers: { 'user-agent': DESKTOP_UA, 'x-nonce': 'attacker', [SCRIPT_CSP]: "script-src 'nonce-attacker'" },
    });
    const res = await middleware(req);
    const nonce = forwardedRequestHeader(res, 'x-nonce');
    expect(nonce).toBeTruthy();
    expect(nonce).not.toBe('attacker');
    expect(nonceOf(forwardedRequestHeader(res, SCRIPT_CSP))).toBe(nonce);
  });

  it('keeps the page unframeable: the enforced policy carries the framing directives', async () => {
    // On a page this enforced policy may replace next.config.ts's framing CSP, so it must
    // carry frame-ancestors itself.
    const policy = (await middleware(request('/'))).headers.get(SCRIPT_CSP) ?? '';
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
  });
});

describe('middleware matcher', () => {
  const matches = (url: string, headers?: Record<string, string>) =>
    unstable_doesMiddlewareMatch({ config, url, headers });

  it('runs on every page', () => {
    for (const url of ['/', '/restricted', '/moderator/new', '/debates/abc', '/join/speaker/abc', '/moderator/abc/share']) {
      expect(matches(url), url).toBe(true);
    }
  });

  it('skips API routes, Next static assets and files', () => {
    for (const url of ['/api/health', '/api/debates/abc/stream', '/_next/static/chunks/main.js', '/_next/image', '/favicon.ico', '/icon.png']) {
      expect(matches(url), url).toBe(false);
    }
  });
});

describe('/join mobile gate (unchanged)', () => {
  it('flags a phone on a speaker or moderator join page', async () => {
    for (const path of ['/join/speaker/abc', '/join/moderator/abc']) {
      const res = await middleware(request(path, IPHONE_UA));
      expect(res.headers.get('x-mobile-gate'), path).toBe('1');
    }
  });

  it('does not flag a desktop browser, or a phone elsewhere', async () => {
    expect((await middleware(request('/join/speaker/abc'))).headers.get('x-mobile-gate')).toBeNull();
    expect((await middleware(request('/debates/abc', IPHONE_UA))).headers.get('x-mobile-gate')).toBeNull();
  });

  it('still sends the script policy on a gated page', async () => {
    const res = await middleware(request('/join/speaker/abc', IPHONE_UA));
    expect(nonceOf(res.headers.get(SCRIPT_CSP))).toBeTruthy();
  });
});
