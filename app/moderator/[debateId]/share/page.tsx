import { redirect } from 'next/navigation';

/**
 * The old share screen. The lobby (`/moderator/[debateId]`) now carries each
 * speaker's private link alongside who has joined, so an old bookmark or a
 * link in someone's history lands there instead.
 */
export default async function ShareDebatePage({ params }: { params: Promise<{ debateId: string }> }) {
  const { debateId } = await params;
  redirect(`/moderator/${debateId}`);
}
