/**
 * A queued message can go out while the person is editing it: the turn ends, or a switch of the
 * engine lands. Its row and the editor in it are gone then, and the words they had changed but not
 * saved stayed under a draft no box reads again. They go in front of what the session's message box
 * holds, where the person sees them and sends them as they like.
 *
 * The editor often goes some seconds before the message is delivered (the panel follows the switch
 * first), under the person's hands. What they type from then on is kept with the edit, and the caret
 * is in the message box, behind those words, once they are there.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useEvent } from '@/hooks/useWebSocket';
import { leadStoredDraft, sessionDraftKey } from '@/utils/composer-insert';
import { discardDraft, draftKey, draftKeysWith, saveOwedWords, shownDraft } from '@/utils/drafts';
import { catchKeys, whenBoxOpens, type CaughtKeys } from '@/utils/followed-draft';
import { log } from '@/utils/log';

/** The edits whose editor went in this window, unsaved; with the keys caught for them where the person was typing there. */
const caught = new Map<string, CaughtKeys | null>();
/** The rows with an editor open in this window. */
const open = new Set<string>();
/** Message id -> the session it was delivered to while its editor was still open. */
const wentOut = new Map<string, string>();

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

/** The person was typing these words as their editor went: they go on typing them in the message box. */
function goOnInBox(key: string, words: string, keys: CaughtKeys): void {
  // The box may come later than the message went out (the panel is still on its way to the new session): the keys go onto its draft until then.
  keys.moved(key);
  const held = shownDraft(key);
  const caret = (frames: number): void => {
    const box = [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft-key]')].find((b) => b.getAttribute('data-draft-key') === key);
    if (!box || !keys.free()) { keys.end(); return; }
    const now = shownDraft(key);
    // The box shows a change of its draft in its next draw: a letter typed into it before that would be drawn over.
    if (box.value !== now && frames > 0) { requestAnimationFrame(() => caret(frames - 1)); return; }
    box.focus({ preventScroll: true });
    const at = now === held && box.value.startsWith(words) ? words.length : box.value.length;
    if (document.activeElement === box) box.setSelectionRange(at, at);
    keys.end();
  };
  whenBoxOpens(key, () => caret(120));
}

/** Move the unsaved edits of the rows `messageIds`, now delivered to `sessionId`, into its message box's draft. */
export function rescueQueuedEdits(sessionId: string, messageIds: readonly string[]): number {
  let moved = 0;
  for (const id of messageIds) {
    // Still open here: its words go once the editor does, whole.
    if (open.has(id)) {
      wentOut.set(id, sessionId);
      if (wentOut.size > 20) wentOut.delete(wentOut.keys().next().value!);
      continue;
    }
    let keys = caught.get(id);
    caught.delete(id);
    for (const key of draftKeysWith(draftKey('queued-edit', id))) {
      const words = shownDraft(key);
      if (words.trim()) {
        const box = sessionDraftKey(sessionId);
        if (!leadFocusedBox(box, words)) leadStoredDraft(box, shownDraft(box).trim() ? `${words}\n\n` : words);
        // Storage refused it (full): the edit stays where it is.
        if (!shownDraft(box).includes(words)) continue;
        moved++;
        if (keys) goOnInBox(box, words, keys);
        keys = null;
      }
      discardDraft(key);
    }
    keys?.end();
  }
  if (moved) log.info('queued-edit', 'a queued message went out while it was edited: the edited words are in the message box', { sessionId, moved });
  return moved;
}

/**
 * In the editor of a queued row. `settled`: saved or called off, so nothing of it is left to keep.
 */
export function useQueuedEditGoesOn(queueId: string, box: RefObject<HTMLTextAreaElement | null>, settled: RefObject<boolean>): void {
  const boxRef = useRef(box);
  boxRef.current = box;
  // In the commit that takes the editor away, while it still has the caret: no key is pressed in between.
  useLayoutEffect(() => {
    open.add(queueId);
    caught.get(queueId)?.end();
    caught.delete(queueId);
    return () => {
      open.delete(queueId);
      const sid = wentOut.get(queueId);
      wentOut.delete(queueId);
      if (settled.current) return;
      // Its last letters are stored a moment after they are typed: now, before they are read.
      saveOwedWords();
      const el = boxRef.current.current, key = el?.getAttribute('data-draft-key');
      caught.set(queueId, el && key && document.activeElement === el ? catchKeys(el, key) : null);
      if (caught.size > 20) caught.delete(caught.keys().next().value!);
      // After this commit: the message box may be drawn in it too.
      if (sid) setTimeout(() => rescueQueuedEdits(sid, [queueId]), 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by the row alone
  }, [queueId]);
}

/** A window with neither the editor nor the box in use leaves the edit this long to the one that has: two writing one draft at once lose letters. */
const OTHER_WINDOW_MS = 10_000;
const inUseHere = (sessionId: string, messageIds: readonly string[]): boolean => messageIds.some((id) => open.has(id) || caught.has(id))
  || document.activeElement?.getAttribute('data-draft-key') === sessionDraftKey(sessionId);

/** In every chat panel: whichever session the row went to (a switch gives it a new one). */
export function useQueuedEditRescue(): void {
  useEvent('session:messages-delivered', (data) => {
    const d = data as { sessionId?: string; messageIds?: string[] };
    if (!d.sessionId || !d.messageIds?.length) return;
    const rescue = rescueQueuedEdits.bind(null, d.sessionId, d.messageIds);
    if (inUseHere(d.sessionId, d.messageIds)) rescue();
    else setTimeout(rescue, OTHER_WINDOW_MS);
  });
}
