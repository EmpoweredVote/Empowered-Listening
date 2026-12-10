'use client';

import { useSyncExternalStore } from 'react';

// The colour scheme is the `dark` class on <html>. The root layout sets it from
// the `ev_theme` cookie, the estate-wide name every EV app reads, so a choice
// made in another EV product carries here and there is no flash on load.
// Dark is the default, as in Civic Spaces. Only the landing page has dark
// styles so far; other pages ignore the class.

const COOKIE = 'ev_theme';

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

const isDark = () => document.documentElement.classList.contains('dark');

function remember(scheme: 'light' | 'dark') {
  const host = window.location.hostname;
  const shared = host === 'empowered.vote' || host.endsWith('.empowered.vote');
  document.cookie = [
    `${COOKIE}=${scheme}`,
    'path=/',
    'max-age=31536000',
    'SameSite=Lax',
    ...(shared ? ['domain=.empowered.vote'] : []),
    ...(window.location.protocol === 'https:' ? ['Secure'] : []),
  ].join('; ');
}

export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);

  function toggle() {
    const next = dark ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    remember(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      className="flex h-9 w-9 items-center justify-center rounded-full text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-300 dark:hover:bg-gray-800 dark:hover:text-white"
    >
      {dark ? (
        <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2}>
          <circle cx="12" cy="12" r="4" />
          <path strokeLinecap="round" d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      ) : (
        <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
        </svg>
      )}
    </button>
  );
}
