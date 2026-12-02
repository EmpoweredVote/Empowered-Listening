'use client';

import { ModeratorPanel } from '../ModeratorPanel';
import { NotesPanel } from '@/components/notes/NotesPanel';

/**
 * The moderator's run of show: start / end / repeat, prep per speaker, end
 * debate, cancel. It is `ModeratorPanel` as a panel body — the clocks are not
 * here, the cockpit header carries all three for every seat.
 *
 * Prep lives here and only here. A speaker-side prep control is out of scope.
 */
export function RunOfShow({ debateId }: { debateId: string }) {
  return <ModeratorPanel debateId={debateId} />;
}

type Tab = 'controls' | 'notes';

const TABS: ReadonlyArray<{ key: Tab; label: string }> = [
  { key: 'controls', label: 'Run of show' },
  { key: 'notes', label: 'Notes' },
];

/**
 * What the shell's third zone holds for a moderator. Without the Notes tab the
 * moderator silently loses note-taking, which they have today in a second tab.
 *
 * 🔴 Both panels stay mounted. The inactive one is hidden with the `hidden`
 * attribute, not unmounted, so switching tabs neither re-fetches notes nor
 * loses a half-typed one.
 */
export function RunOfShowZone({
  debateId,
  tab,
  onTabChange,
}: {
  debateId: string;
  tab: Tab;
  onTabChange: (tab: Tab) => void;
}) {
  return (
    <div className="flex h-full flex-col" data-run-of-show>
      <div role="tablist" className="flex shrink-0 border-b border-slate-800">
        {TABS.map(t => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`ros-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`ros-panel-${t.key}`}
            onClick={() => onTabChange(t.key)}
            className={`px-3 py-2 text-sm ${
              tab === t.key ? 'border-b-2 border-emerald-500 text-slate-100' : 'text-slate-400'
            }`}>
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="ros-panel-controls"
        aria-labelledby="ros-tab-controls"
        hidden={tab !== 'controls'}
        className="min-h-0 flex-1 overflow-y-auto p-2">
        <RunOfShow debateId={debateId} />
      </div>
      <div
        role="tabpanel"
        id="ros-panel-notes"
        aria-labelledby="ros-tab-notes"
        hidden={tab !== 'notes'}
        className="min-h-0 flex-1">
        <NotesPanel debateId={debateId} />
      </div>
    </div>
  );
}
