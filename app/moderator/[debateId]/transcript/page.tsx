import { TranscriptReview } from './TranscriptReview';

/**
 * The transcript review page renders no debate data server-side, on purpose.
 *
 * It used to query the pool directly — every entry, every `original_text`,
 * and the moderator's name — with no auth check of any kind. The observer
 * route `/debates/[debateId]` is anonymous by design, so a debate id is
 * effectively public, which made any debate's full transcript and every
 * pre-correction original readable by anyone who had one. A server component
 * could not have fixed this in place: this app holds its JWT in page memory
 * (lib/auth/client-session.ts), never in a cookie of its own, so nothing on the
 * server knows who is asking.
 *
 * The data now comes from GET /api/moderator/debates/[debateId]/transcript,
 * which requires the caller to hold this debate's moderator speaker row —
 * the same check `correct_transcript_entry` already made for edits. The share
 * page was fixed the same way and for the same reason.
 */
export default async function ModeratorTranscriptPage({
  params,
}: {
  params: Promise<{ debateId: string }>;
}) {
  const { debateId } = await params;

  return (
    <div className="min-h-screen bg-slate-950 p-8 text-slate-100">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">Transcript Review</h1>
        <p className="mt-1 text-sm text-slate-400">
          Click any entry to edit.  Originals are preserved.
        </p>
        {/*
          * Points at the share page, not /moderator/[debateId] — that is not a
          * route and never was, so this link 404'd.  /join/moderator/[debateId]
          * cannot stand in either: it notFound()s without the ?s=<slotId> this
          * page has no way to know.  The share page carries the moderator's own
          * join link, so it is the way back into the debate.
          */}
        <a
          href={`/moderator/${debateId}/share`}
          className="mt-2 inline-block text-sm text-blue-400 hover:underline"
        >
          &larr; Debate links
        </a>
      </header>

      <div className="mx-auto max-w-3xl">
        <TranscriptReview debateId={debateId} />
      </div>
    </div>
  );
}
