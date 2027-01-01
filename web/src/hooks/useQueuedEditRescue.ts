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
import { discardDraft, draftHash, draftKey, draftKeysWith, moveDraft, saveOwedWords, shownDraft, writeDraft } from '@/utils/drafts';
import { catchKeys, whenBoxOpens, type CaughtKeys } from '@/utils/followed-draft';
import { wsClient } from '@/api/ws';
import { log } from '@/utils/log';
import { splitAttachmentHeaders } from '@open-walnut/attachment-headers';
import type { QueuedCancelledWire } from './handed-back';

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
    // Went out while its Save had no answer: the answer says in which words.
    if (unanswered.has(id)) continue;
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

/** Rows handed back to the message box while their editor was open: it goes with nothing left to keep. */
const handedBack = new Set<string>();

/** Rows handed back to the message box (a Stop, a cancelled switch), each with its unsaved edit in place of the words it was queued with. */
export function withOpenEdits(d: QueuedCancelledWire): QueuedCancelledWire {
  saveOwedWords();
  const edits = (d.messageIds ?? []).map((id) => {
    const keys = draftKeysWith(draftKey('queued-edit', id));
    const words = keys.map(shownDraft).find((w) => w.trim());
    for (const key of keys) discardDraft(key);
    caught.get(id)?.end();
    caught.delete(id);
    if (open.has(id)) handedBack.add(id);
    return words;
  });
  if (!edits.some(Boolean)) return d;
  return {
    ...d,
    asSent: edits.map((words, i) => {
      const sent = d.asSent?.[i] ?? null;
      if (!words) return sent;
      // The words alone are edited: what was attached stays in front of them.
      const was = splitAttachmentHeaders(sent ?? '').text;
      return sent?.endsWith(was) ? `${sent.slice(0, sent.length - was.length)}${words}` : words;
    }),
  };
}

/**
 * Whether the editor of `messageId` was open in this window and went unsaved with its row still waiting (the panel followed
 * the task to its new session): it opens again where the row is drawn now. `caret`: the person was typing in it, that far before the end of the words.
 */
export function editLeftOpen(messageId: string): { caret: number | null } | null {
  const keys = caught.get(messageId);
  return keys === undefined ? null : { caret: keys?.free() ? keys.beforeEnd : null };
}

/**
 * Whether the message `text` waits with changed words that were kept and not saved (the page was closed or loaded again):
 * the server holds it for them (core/sessions/edit-hold.ts), so its editor opens on them again.
 */
export function editKept(messageId: string, text: string): boolean {
  const key = draftKey('queued-edit', messageId, draftHash(text));
  // Typed over words the message no longer has (another window saved its own meanwhile): they are still the person's, and the server counts them.
  for (const was of draftKeysWith(draftKey('queued-edit', messageId))) {
    if (was === key) continue;
    if (shownDraft(was).trim()) moveDraft(was, key);
    else discardDraft(was);
  }
  const words = shownDraft(key);
  if (words.trim() === text.trim()) { discardDraft(key); return false; }
  return !!words.trim();
}

/** Rows whose edit was saved and did not reach the server: their editor opens on it again. */
const openAgain = new Set<string>();
/** Whether the editor of `messageId` is to open again, asked once. */
export const editToOpenAgain = (messageId: string): boolean => openAgain.delete(messageId);

/**
 * A saved edit that did not apply: its words are kept. `waits`: the message still waits in its words of before (`was`), so its
 * editor opens on them again, and the message waits for it; one that went out leaves them to the message box of `sessionId`.
 */
export function keepUnsavedEdit(sessionId: string, messageId: string, was: string, words: string, waits: boolean): void {
  if (!words.trim() || words === was) return;
  writeDraft(draftKey('queued-edit', messageId, draftHash(was)), words);
  if (waits) openAgain.add(messageId);
  else rescueQueuedEdits(sessionId, [messageId]);
}

/** Edits whose Save got no answer, asked again once the connection is back. */
const unanswered = new Set<string>();

/**
 * A Save of `words` over `was` whose answer never came: it may have applied. Asked again when the connection is back, unless the
 * person went on in the editor that opened on them. `settle`: the answer, as if it were the first.
 */
export function saveAgainOnceBack<T>(messageId: string, was: string, words: string, save: () => Promise<T>, settle: (answer: T) => void): void {
  const key = draftKey('queued-edit', messageId, draftHash(was));
  if (!shownDraft(key).trim()) return;
  unanswered.add(messageId);
  const back = (): void => {
    wsClient.offEvent('_ws:reconnected', back);
    saveOwedWords();
    if (shownDraft(key) !== words) { unanswered.delete(messageId); return; }
    save().then((answer) => {
      unanswered.delete(messageId);
      if (shownDraft(key) !== words) return;
      discardDraft(key);
      settle(answer);
    }, () => wsClient.onEvent('_ws:reconnected', back));
  };
  wsClient.onEvent('_ws:reconnected', back);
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
      if (handedBack.delete(queueId) || settled.current) return;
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
