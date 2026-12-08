// ⚠ LOCAL DEVELOPMENT ONLY (`.dev.tsx`: a page only under `next dev`).
import { ComingNext } from '@/components/preview/ComingNext';

export default function ModeratorPreviewPage() {
  return (
    <ComingNext
      role="moderator"
      title="Moderator preview"
      description="The moderator's screen: both speakers, the controls that start, end and repeat each segment, prep time, and the share links. Not built yet."
    />
  );
}
