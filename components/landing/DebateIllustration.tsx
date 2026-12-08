// Decorative hero illustration of a live debate card. Not data: the question is
// fixed design copy, and the bars stand in for text. Hidden from screen readers.

function Bar({ className }: { className: string }) {
  return <div className={`h-[5px] rounded-full ${className}`} />;
}

function SpeakerTile({ avatar }: { avatar: string }) {
  return (
    <div className="flex h-[78px] flex-col justify-between rounded-[6px] bg-[#F7F7F8] p-3 dark:bg-gray-800">
      <div className={`h-[34px] w-[34px] rounded-full ${avatar}`} />
      <div className="space-y-[6px]">
        <Bar className="w-[64%] bg-[#E2E3E5] dark:bg-gray-600" />
        <Bar className="w-[92%] bg-[#ECEDEF] dark:bg-gray-700" />
      </div>
    </div>
  );
}

function AgendaRow({ active }: { active?: boolean }) {
  return (
    <div className="flex items-center gap-[10px]">
      <span
        className={`flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border-[1.5px] ${
          active ? 'border-[#2563EB] bg-[#2563EB]' : 'border-[#D1D5DB] bg-white dark:border-gray-600 dark:bg-gray-900'
        }`}
      >
        {active && <span className="h-[6px] w-[6px] rounded-full bg-white" />}
      </span>
      <div className="flex-1 space-y-[5px]">
        <Bar className={`w-[74%] ${active ? 'bg-[#BFDBFE] dark:bg-blue-400/60' : 'bg-[#E5E7EB] dark:bg-gray-600'}`} />
        <Bar className="w-[37%] bg-[#ECEDEF] dark:bg-gray-700" />
      </div>
    </div>
  );
}

export function DebateIllustration() {
  return (
    <div aria-hidden className="relative h-[324px] w-[360px] shrink-0">
      <div className="absolute -bottom-[22px] -right-[24px] h-[108px] w-[108px] rounded-full bg-[#E3EEF9] dark:bg-gray-800" />

      <div className="relative flex h-full flex-col rounded-[10px] bg-white px-[22px] dark:bg-gray-900 dark:shadow-[0_4px_18px_rgba(0,0,0,0.5)] pt-[20px] pb-[22px] shadow-[0_4px_18px_rgba(15,23,42,0.13)]">
        <div className="flex items-center justify-between">
          <span className="text-[9px] font-medium tracking-[0.04em] text-[#6B7280] dark:text-gray-400">LIVE DEBATE</span>
          <span className="flex items-center gap-[5px] text-[8.5px] text-[#4B5563] dark:text-gray-300">
            <span className="h-[5px] w-[5px] rounded-full bg-[#F87171]" />
            In Progress
          </span>
        </div>
        <p className="mt-[6px] text-[11px] font-medium text-[#111827] dark:text-gray-100">
          Should cities implement congestion pricing?
        </p>

        <div className="mt-[16px] grid grid-cols-2 gap-[9px]">
          <SpeakerTile avatar="bg-[#BFDBFE]" />
          <SpeakerTile avatar="bg-[#A7F3D0]" />
        </div>

        <div className="mt-[24px] space-y-[12px]">
          <AgendaRow active />
          <AgendaRow />
          <AgendaRow />
        </div>

        <div className="mt-auto flex h-[42px] items-center gap-[10px] rounded-[6px] border border-[#A7F3D0] bg-[#ECFDF5] px-[9px] dark:border-emerald-800 dark:bg-emerald-950/60">
          <span className="h-[22px] w-[22px] shrink-0 rounded-full bg-[#10D98A]" />
          <div className="flex-1 space-y-[4px]">
            <Bar className="w-[72%] bg-[#6EE7B7] dark:bg-emerald-500/70" />
            <Bar className="w-full bg-[#A7F3D0] dark:bg-emerald-700/70" />
          </div>
        </div>
      </div>
    </div>
  );
}
