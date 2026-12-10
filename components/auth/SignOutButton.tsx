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
export function SignOutButton({
  className = '',
  variant = 'link',
}: {
  className?: string;
  /** `menu`: an item in the header's account menu, with an icon, styled by `className`. */
  variant?: 'link' | 'menu';
}) {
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

  const label = pending ? 'Signing out…' : 'Sign out';

  if (variant === 'menu') {
    return (
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={pending}
        className={`disabled:cursor-wait disabled:opacity-60 ${className}`}
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" />
        </svg>
        <span>{label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={pending}
      className={`text-sm font-medium text-ev-muted-blue underline underline-offset-2 hover:opacity-80 disabled:opacity-60 ${className}`}
    >
      {label}
    </button>
  );
}
