/**
 * A queued message can go out while the person is editing it: the turn ends, or a switch of the
 * engine lands. Its row and the editor in it are gone then, and the words they had changed but not
 * saved stayed under a draft no box reads again. They go in front of what the session's message box
 * holds, where the person sees them and sends them as they like.
 */
import { useEvent } from '@/hooks/useWebSocket';
import { leadStoredDraft, sessionDraftKey } from '@/utils/composer-insert';
import { discardDraft, draftKey, draftKeysWith, saveOwedWords, shownDraft } from '@/utils/drafts';
import { DRAFT_FLUSH_EVENT, type DraftFlushDetail } from '@/utils/unsaved-work';
import { log } from '@/utils/log';

/**
 * The box of `key` the person writes in now takes the words itself, as if typed in front, the caret staying
 * where it was: a box being typed in shows no change of its stored draft and would save over it.
 */
function leadFocusedBox(key: string, words: string): boolean {
  const box = typeof document === 'undefined' ? null : document.activeElement as HTMLTextAreaElement | null;
  if (box?.tagName !== 'TEXTAREA' || box.getAttribute('data-draft-key') !== key || !document.execCommand) return false;
  const { selectionStart: from, selectionEnd: to } = box;
  const lead = box.value.trim() ? `${words}\n\n` : words;
  box.setSelectionRange(0, 0);
  const took = document.execCommand('insertText', false, lead);
  box.setSelectionRange(from + (took ? lead.length : 0), to + (took ? lead.length : 0));
  if (took) saveOwedWords();
  return took;
}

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
      if (!leadFocusedBox(box, words)) leadStoredDraft(box, shownDraft(box).trim() ? `${words}\n\n` : words);
      // Storage refused it (full): the edit stays where it is.
      if (!shownDraft(box).includes(words)) continue;
      moved++;
    }
    discardDraft(key);
  }
  if (moved) log.info('queued-edit', 'a queued message went out while it was edited: the edited words are in the message box', { sessionId, moved });
  return moved;
}

/** A window with neither the editor nor the box in use leaves the edit this long to the one that has: two writing one draft at once lose letters. */
const OTHER_WINDOW_MS = 3_000;
const inUseHere = (sessionId: string): boolean => !!document.querySelector('.session-msg-edit')
  || document.activeElement?.getAttribute('data-draft-key') === sessionDraftKey(sessionId);

/** In every chat panel: whichever session the row went to (a switch gives it a new one). */
export function useQueuedEditRescue(): void {
  useEvent('session:messages-delivered', (data) => {
    const d = data as { sessionId?: string; messageIds?: string[] };
    if (!d.sessionId || !d.messageIds?.length) return;
    const rescue = rescueQueuedEdits.bind(null, d.sessionId, d.messageIds);
    if (inUseHere(d.sessionId)) rescue();
    else setTimeout(rescue, OTHER_WINDOW_MS);
  });
}
