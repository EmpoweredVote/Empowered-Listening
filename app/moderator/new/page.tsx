import { CreateDebateScreen } from '@/components/moderator/CreateDebateScreen';
import { MODERATOR_ROUTES } from '@/lib/moderator/types';
import { CreateDebateForm } from './CreateDebateForm';

/** The setup form. `?when=instant` opens it on an instant debate; anything else schedules. */
export default async function NewDebatePage({ searchParams }: { searchParams: Promise<{ when?: string }> }) {
  const { when } = await searchParams;
  return (
    <CreateDebateScreen routes={MODERATOR_ROUTES}>
      <CreateDebateForm key={when} when={when === 'instant' ? 'instant' : 'scheduled'} />
    </CreateDebateScreen>
  );
}
