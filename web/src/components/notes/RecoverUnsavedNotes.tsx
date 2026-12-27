import { useEffect } from 'react';
import { useNotificationActions } from '@/contexts/notifications';
import { isFieldKey } from '@/hooks/useNoteGone';
import { recoverUnsavedNotes } from './recover-unsaved';

const WHY = {
  changed: 'The note changed on the same lines meanwhile, so your text is',
  deleted: 'The note was deleted meanwhile, so your text is',
  apart: 'Your text is',
};
const titleOf = (path: string): string =>
  (isFieldKey(path) ? 'Unsaved text kept' : `Unsaved text of \u201c${path.replace(/^.*\//, '').replace(/\.md$/i, '')}\u201d kept`);

/** The words a window that is gone left unsaved in a note, brought back as the app starts (recover-unsaved.ts). */
export function RecoverUnsavedNotes() {
  const { notify } = useNotificationActions();
  useEffect(() => {
    void recoverUnsavedNotes(({ path, beside, why }) => notify({
      kind: 'hint', toastReason: 'out-of-sight', severity: 'warning',
      title: titleOf(path),
      body: `${WHY[why]} in the note \u201c${beside.replace(/\.md$/i, '')}\u201d.`,
      action: { label: 'Open it', kind: 'navigate', to: `/notes?path=${encodeURIComponent(beside)}` },
      // In the feed too: it can come up while nobody looks at the window.
      persistent: true, durationMs: 30_000, dedupKey: `unsaved-note:${beside}`,
    }));
  }, [notify]);
  return null;
}
