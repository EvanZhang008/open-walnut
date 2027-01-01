/**
 * A queued message can go out while the person is editing it: the turn ends, or a switch of the
 * engine lands. Its row and the editor in it are gone then, and the words they had changed but not
 * saved stayed under a draft no box reads again. They go in front of what the session's message box
 * holds, where the person sees them and sends them as they like.
 */
import { useEvent } from '@/hooks/useWebSocket';
import { leadStoredDraft, sessionDraftKey } from '@/utils/composer-insert';
import { discardDraft, draftKey, draftKeysWith, shownDraft } from '@/utils/drafts';
import { DRAFT_FLUSH_EVENT, type DraftFlushDetail } from '@/utils/unsaved-work';
import { log } from '@/utils/log';

/** Move the unsaved edits of the rows `messageIds`, now delivered to `sessionId`, into its message box's draft. */
export function rescueQueuedEdits(sessionId: string, messageIds: readonly string[]): number {
  const keysOf = (id: string) => draftKeysWith(draftKey('queued-edit', id));
  // The open editor saves its last keys a moment after they are typed: now, before they are read.
  if (typeof document !== 'undefined' && document.querySelector('.session-msg-edit')) {
    window.dispatchEvent(new CustomEvent<DraftFlushDetail>(DRAFT_FLUSH_EVENT, { detail: { scope: 'reload', claims: [] } }));
  }
  let moved = 0;
  for (const key of messageIds.flatMap(keysOf)) {
    const words = shownDraft(key);
    if (words.trim()) {
      const box = sessionDraftKey(sessionId);
      leadStoredDraft(box, shownDraft(box).trim() ? `${words}\n\n` : words);
      // Storage refused it (full): the edit stays where it is.
      if (!shownDraft(box).includes(words)) continue;
      moved++;
    }
    discardDraft(key);
  }
  if (moved) log.info('queued-edit', 'a queued message went out while it was edited: the edited words are in the message box', { sessionId, moved });
  return moved;
}

/** In every chat panel: whichever session the row went to (a switch gives it a new one). */
export function useQueuedEditRescue(): void {
  useEvent('session:messages-delivered', (data) => {
    const d = data as { sessionId?: string; messageIds?: string[] };
    if (d.sessionId && d.messageIds?.length) rescueQueuedEdits(d.sessionId, d.messageIds);
  });
}
