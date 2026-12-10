// ⚠ LOCAL DEVELOPMENT ONLY (`.dev.tsx`: a page only under `next dev`).
import { ComingNext } from '@/components/preview/ComingNext';

export default function SpeakerPreviewPage() {
  return (
    <ComingNext
      role="speaker"
      title="Speaker preview"
      description="The speaker's screen: your camera and your opponent's, the segment clock with your bonus time, and your rebuttal checklist. Not built yet."
    />
  );
}
