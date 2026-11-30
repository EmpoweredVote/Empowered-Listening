'use client';

import { useEffect, useState, type ComponentType } from 'react';
import type { DevSignInProps } from '@empoweredvote/ev-ui/dev-sign-in';
import { DEV_ACCOUNTS_API_PREFIX } from '@/lib/auth/accounts-api';

// ⚠ LOCAL DEVELOPMENT ONLY (security audit F6-04). The `.dev.tsx` extension is
// a page only under `next dev` (`pageExtensions` in next.config.ts), so a
// production build has no `/dev-sign-in`; the dynamic import behind the
// NODE_ENV check keeps the sign-in form out of any other bundle as well.
//
// The real sign-in page (accounts.empowered.vote/login) never sends anyone back
// to localhost, so under `next dev` "Log in" opens this local copy. It signs in
// to a real account through the dev proxy (`/dev-accounts-api`), which stores
// the sign-in cookie for localhost, then returns to `?redirect=`; the app then
// restores its session from that cookie exactly as it does in production.
export default function DevSignInPage() {
  const [Form, setForm] = useState<ComponentType<DevSignInProps> | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'development') return;
    void import('@empoweredvote/ev-ui/dev-sign-in').then(({ DevSignIn }) => setForm(() => DevSignIn));
  }, []);

  return Form ? <Form apiBase={DEV_ACCOUNTS_API_PREFIX} /> : null;
}
