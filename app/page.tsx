import Link from 'next/link';
import { LandingHeader } from '@/components/landing/LandingHeader';
import { DebateIllustration } from '@/components/landing/DebateIllustration';
import { DebateCard } from '@/components/landing/DebateCard';
import { CONTAINER } from '@/components/landing/container';
import { listPublicDebates, splitForLanding } from '@/lib/debate/public-list';

// Civic Spaces design system: brand-* tokens, Tailwind grays, gray-50 / gray-950
// page surfaces, rounded-2xl cards. Every row, header included, sits in the same
// CONTAINER so left and right edges line up down the whole page.
const HEADING = 'text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100';

/**
 * What a section shows when it has nothing to show.
 *
 * A real one, not a placeholder row: this app lists what exists and never
 * invents a debate to fill a grid (CLAUDE.md, "Real data, current code").
 */
function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-6 rounded-2xl border border-dashed border-gray-300 bg-white/50 px-6 py-10 text-center text-sm text-gray-600 dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-400">
      {children}
    </p>
  );
}

export default async function HomePage() {
  // Real rows, straight from the pool — not through our own HTTP route, which
  // would be a second hop for the same query. `GET /api/debates` serves the
  // same function to anyone who wants it over the wire.
  const { current, recorded } = splitForLanding(await listPublicDebates());

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 dark:bg-gray-950">
      <LandingHeader />

      <main>
        {/* Hero: the first screen below the 80px header, capped so on a tall
            monitor the debates start to show beneath it. */}
        <section className="flex bg-brand-muted py-16 lg:min-h-[min(calc(100vh-80px),760px)] lg:py-20 dark:bg-gray-900">
          {/* Civic Spaces' two-column pattern: equal columns, a 32px gutter, centred vertically. */}
          <div className={`${CONTAINER} grid items-center gap-12 lg:grid-cols-2 lg:gap-8`}>
            <div>
              <h1 className="text-4xl font-bold tracking-tight text-gray-900 xl:text-5xl dark:text-gray-100">
                Two sides. One local issue.
              </h1>
              <p className="mt-5 max-w-xl text-lg leading-relaxed text-gray-600 xl:text-xl dark:text-gray-300">
                Follow live debates on issues that matter to your community. See who’s speaking, what
                comes next, and read along with the live transcript.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <a
                  href="#live"
                  className="rounded-md bg-brand-btn px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-hover"
                >
                  Watch a debate
                </a>
                {/* Straight to the form: the moderator gate signs a visitor in and
                    brings them back, so there is no role picker in between. */}
                <Link
                  href="/moderator"
                  className="rounded-md border border-gray-300 bg-white px-5 py-3 text-sm font-semibold text-gray-800 transition-colors hover:bg-gray-50 dark:border-gray-600 dark:bg-transparent dark:text-gray-100 dark:hover:bg-gray-800"
                >
                  Run a debate
                </Link>
              </div>
            </div>
            {/* Right edge on the account button's; scaled up from its 360px drawing on wide screens. */}
            <div className="hidden justify-self-center sm:block lg:justify-self-end lg:pr-6 lg:pb-6">
              <div className="origin-center lg:origin-right lg:scale-110 xl:scale-125">
                <DebateIllustration />
              </div>
            </div>
          </div>
        </section>

        <section id="live" className="scroll-mt-20 bg-white py-14 dark:bg-gray-950">
          <div className={CONTAINER}>
            <h2 className={HEADING}>Live &amp; Upcoming Debates</h2>
            {current.length === 0 ? (
              <EmptyState>
                No debates are scheduled right now. Check back soon, or run one yourself.
              </EmptyState>
            ) : (
              <div className="mt-6 grid gap-5 md:grid-cols-3">
                {current.map((d) => (
                  <DebateCard key={d.id} debate={d} />
                ))}
              </div>
            )}
          </div>
        </section>

        <section
          id="recorded"
          className="scroll-mt-20 border-t border-gray-200 bg-gray-50 pt-14 pb-24 dark:border-gray-800 dark:bg-gray-900/50"
        >
          <div className={CONTAINER}>
            <h2 className={HEADING}>Previously Recorded Debates</h2>
            {recorded.length === 0 ? (
              <EmptyState>
                Once a debate finishes, its recording and transcript appear here.
              </EmptyState>
            ) : (
              <div className="mt-6 grid gap-5 md:grid-cols-3">
                {recorded.map((d) => (
                  <DebateCard key={d.id} debate={d} />
                ))}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
