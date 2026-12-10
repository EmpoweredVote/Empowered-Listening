import Link from 'next/link';
import { PreviewBar, type PreviewRole } from './PreviewBar';

/** Holds a role's preview slot until its screen is built. */
export function ComingNext({ role, title, description }: { role: PreviewRole; title: string; description: string }) {
  return (
    <div className="flex min-h-screen flex-col bg-gray-50 dark:bg-gray-950">
      <PreviewBar current={role} />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 py-16">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-brand dark:text-brand-light">Coming next</p>
        <h1 className="mt-1.5 text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">{title}</h1>
        <p className="mt-2 text-base text-gray-600 dark:text-gray-400">{description}</p>
        <Link
          href="/preview/viewer"
          className="mt-6 inline-flex w-fit items-center rounded-md bg-brand-btn px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-brand-hover"
        >
          See the viewer preview
        </Link>
      </main>
    </div>
  );
}
