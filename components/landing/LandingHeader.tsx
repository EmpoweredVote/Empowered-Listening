'use client';

import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import { ListeningIcon } from './ListeningIcon';
import { ThemeToggle } from './ThemeToggle';
import { AccountMenu } from './AccountMenu';
import { CONTAINER } from './container';

// Follows the Civic Spaces header: Empowered Vote logo left, the product's own
// mark centred, theme toggle and account menu right.

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

/** `dashboardHref`: set by moderator pages, so the account menu offers the moderator dashboard. */
export function LandingHeader({ dashboardHref }: { dashboardHref?: string } = {}) {
  const dark = useSyncExternalStore(
    subscribe,
    () => document.documentElement.classList.contains('dark'),
    () => false,
  );

  return (
    <header className="sticky top-0 z-40 border-b border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
      <div
        className={`${CONTAINER} flex h-[63px] items-center justify-between gap-3 md:grid md:h-[79px] md:grid-cols-[1fr_auto_1fr] md:gap-6`}
      >
        <div className="flex min-w-0 items-center">
          <a href="https://empowered.vote" className="hidden shrink-0 items-center sm:flex">
            {/* eslint-disable-next-line @next/next/no-img-element -- a fixed-size local logo, swapped by theme */}
            <img
              src={dark ? '/images/ev-logo-dark-bg.png' : '/images/ev-logo.png'}
              alt="Empowered Vote"
              className="h-9 w-auto"
            />
          </a>
        </div>

        <Link
          href="/"
          className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap text-lg font-extrabold tracking-tight md:flex-none md:justify-center md:text-xl"
        >
          <ListeningIcon className="h-7 w-7 shrink-0 md:h-8 md:w-8" />
          <span className="sr-only min-[430px]:not-sr-only">
            <span className="text-brand dark:text-brand-light">Empowered</span>{' '}
            <span className="text-brand-coral-text dark:text-brand-coral">Listening</span>
          </span>
        </Link>

        <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-2">
          <ThemeToggle />
          <AccountMenu dashboardHref={dashboardHref} />
        </div>
      </div>
    </header>
  );
}
