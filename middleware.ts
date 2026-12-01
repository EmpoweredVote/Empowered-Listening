import { NextRequest, NextResponse, userAgent } from 'next/server';
import { SCRIPT_CSP_HEADER, buildScriptCsp, createNonce } from '@/lib/security/script-csp';

const JOIN_PATHS = /^\/join\/(speaker|moderator)(\/|$)/;
/** What the matcher covered before it grew to every page (`/join/:path*`). The dev bypass stays there. */
const JOIN_PREFIX = /^\/join(\/|$)/;

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Script CSP (audit F6-03): a fresh nonce per page request. Next reads it from the policy on
  // the request and stamps it on its own inline scripts; the browser gets the same policy.
  // Both request headers are overwritten here, so a nonce or policy the client sent is dropped.
  const nonce = createNonce();
  const policy = buildScriptCsp(nonce, { dev: process.env.NODE_ENV === 'development' });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set(SCRIPT_CSP_HEADER, policy);
  const next = () => {
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set(SCRIPT_CSP_HEADER, policy);
    return response;
  };

  if (JOIN_PATHS.test(pathname)) {
    const { device } = userAgent(request);
    if (device.type === 'mobile' || device.type === 'tablet') {
      const response = next();
      response.headers.set('x-mobile-gate', '1');
      return response;
    }
  }

  if (
    JOIN_PREFIX.test(pathname) &&
    process.env.AUTH_BYPASS === '1' &&
    process.env.NODE_ENV === 'development'
  ) {
    const response = next();
    response.headers.set('x-user-id', '00000000-0000-0000-0000-000000000001');
    return response;
  }

  return next();
}

export const config = {
  matcher: [
    /*
     * Every page, so every page gets a nonce. Skipped: API routes, Next's static files and
     * image optimiser, and any path ending in a file extension (icon.png, favicon.ico, ...).
     * Link prefetches are skipped too, as Next's CSP guide recommends: they carry no HTML,
     * and the page is rendered again, with its own nonce, when it is visited.
     */
    {
      source: '/((?!api(?:/|$)|_next/static|_next/image|.*\\.[a-zA-Z0-9]+$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
