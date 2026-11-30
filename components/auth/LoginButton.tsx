'use client';

import { redirectToLogin } from '@/lib/auth/client-session';

/** The real sign-in page in production; the local copy (`/dev-sign-in`) under `next dev`. */
export function LoginButton() {
  return (
    <button
      onClick={() => redirectToLogin()}
      type="button"
      className="inline-flex items-center justify-center rounded-md bg-ev-muted-blue px-6 py-3 text-white font-medium hover:opacity-90 transition"
    >
      Log in via Empowered
    </button>
  );
}
