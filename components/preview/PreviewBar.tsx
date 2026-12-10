import Link from 'next/link';

// The strip across the top of every local-only role preview: says plainly that
// the page is sample data, and switches between the three roles.

export type PreviewRole = 'moderator' | 'speaker' | 'viewer';

const ROLES: { role: PreviewRole; label: string }[] = [
  { role: 'moderator', label: 'Moderator' },
  { role: 'speaker', label: 'Speaker' },
  { role: 'viewer', label: 'Viewer' },
];

export function PreviewBar({ current }: { current: PreviewRole }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 bg-brand-yellow px-4 py-2 text-sm text-gray-900">
      <span className="font-bold">Preview</span>
      <span className="text-gray-800">Sample data, on this computer only. Nothing here is a real debate.</span>
      <nav aria-label="Preview as" className="ml-auto flex items-center gap-1">
        <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-gray-800">Preview as</span>
        {ROLES.map(({ role, label }) => (
          <Link
            key={role}
            href={`/preview/${role}`}
            aria-current={role === current ? 'page' : undefined}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
              role === current ? 'bg-gray-900 text-white' : 'text-gray-900 hover:bg-brand-yellow-hover'
            }`}
          >
            {label}
          </Link>
        ))}
        <Link href="/" className="ml-2 rounded-full px-3 py-1 text-xs font-semibold text-gray-900 hover:bg-brand-yellow-hover">
          Exit
        </Link>
      </nav>
    </div>
  );
}
