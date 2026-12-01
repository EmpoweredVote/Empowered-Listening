'use client';

import { useState } from 'react';
import { signOut } from '@/lib/auth/client-session';

/**
 * Ends the visitor's Empowered session.
 *
 * `signOut()` asks the accounts API to clear its httpOnly session cookie
 * (`POST /auth/logout`, credentials included) and then forgets the in-memory
 * token. Forgetting the token alone is not enough: the cookie would sign the
 * visitor straight back in on the next load. SessionProvider hears the token
 * go and every page shows its signed-out state, so nothing here navigates.
 *
 * The cookie is shared by every Empowered Vote app, so this signs the visitor
 * out of all of them, as signing out of any other EV app does.
 */
export function SignOutButton({ className = '' }: { className?: string }) {
  const [pending, setPending] = useState(false);

  async function handleClick() {
    if (pending) return;
    setPending(true);
    try {
      await signOut();
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={pending}
      className={`text-sm font-medium text-ev-muted-blue underline underline-offset-2 hover:opacity-80 disabled:opacity-60 ${className}`}
    >
      {pending ? 'Signing out…' : 'Sign out'}
    </button>
  );
}
