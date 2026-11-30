import { NextRequest } from 'next/server';
import { ACCOUNTS_API_ORIGIN } from '@empoweredvote/ev-ui/session';
import { rewriteSetCookieForLocalhost } from '@empoweredvote/ev-ui/dev';

// ⚠ LOCAL DEVELOPMENT ONLY (security audit F6-04). The `.dev.ts` extension is
// a route file only under `next dev` (`pageExtensions` in next.config.ts), so a
// production build does not contain this proxy.
//
// The browser's same-origin path to the live accounts API. The sign-in cookie
// the API sets belongs to `.empowered.vote`, which a browser refuses to store
// for localhost, and a Next.js rewrite to another host passes `Set-Cookie`
// through unchanged. So this handler forwards the request and rewrites the
// cookie for localhost (ev-ui `rewriteSetCookieForLocalhost`: no `Domain`, no
// `Secure`; still `HttpOnly`). `/dev-sign-in` signs in through it and
// `lib/auth/client-session.ts` restores the session through it.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The client's own framing; fetch sets these again for the upstream request.
const DROP_REQUEST = ['host', 'origin', 'referer', 'connection', 'content-length', 'accept-encoding'];
// fetch has already decoded the body, so its length and encoding no longer apply.
const DROP_RESPONSE = ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection'];

async function forward(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const target = `${ACCOUNTS_API_ORIGIN}/api/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;

  const headers = new Headers(req.headers);
  for (const name of DROP_REQUEST) headers.delete(name);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const upstream = await fetch(target, {
    method: req.method,
    headers,
    body: hasBody ? await req.arrayBuffer() : undefined,
    redirect: 'manual',
    cache: 'no-store',
  });

  const out = new Headers(upstream.headers);
  for (const name of DROP_RESPONSE) out.delete(name);
  for (const cookie of rewriteSetCookieForLocalhost(upstream.headers.getSetCookie())) {
    out.append('set-cookie', cookie);
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
