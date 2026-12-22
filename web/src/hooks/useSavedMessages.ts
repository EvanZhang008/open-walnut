/**
 * A session's saved messages (Save for later) for its composer: read from the server, re-read when
 * any device changes them (the `saved-messages:changed` event) or the socket comes back, and the
 * person's actions on them. Sending one claims the version the person saw, sends its words through
 * the composer's own send (so it is exactly a typed send), then removes it; a refused send leaves
 * it saved (api/saved-messages.ts).
 */
import { useEffect, useRef, useState } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useEvent } from '@/hooks/useWebSocket';
import { log } from '@/utils/log';
import { keptEmpty, keptJson } from '@/utils/same-json';
import type { ImageAttachment } from '@/api/chat';
import { draftKey, draftOriginOf, type DraftOrigin } from '@/utils/drafts';
import {
  claimSavedMessage, deleteSavedMessage, editSavedMessage, listSavedMessages, releaseSavedMessage,
  restoreSavedMessage, savableImages, saveMessage, savedRefusal, sendableImages, type SavedMessage,
} from '@/api/saved-messages';

/** How long a deleted one offers Undo. */
export const UNDO_MS = 15_000;
/** A send still running renews its claim this often (the server lets a claim lapse after 2 min). */
const CLAIM_RENEW_MS = 45_000;

export interface DeletedSaved { item: SavedMessage; at: number }

export interface SavedMessagesApi {
  items: SavedMessage[];
  /** Deleted in this window and still undoable, newest last. */
  deleted: DeletedSaved[];
  /** A sentence for the person when something they did was refused. */
  notice: string | null;
  clearNotice: () => void;
  save: (text: string, images?: ImageAttachment[]) => Promise<boolean>;
  edit: (item: SavedMessage, text: string) => Promise<boolean>;
  remove: (item: SavedMessage) => Promise<void>;
  undo: (d: DeletedSaved) => Promise<void>;
  /** Sends these, in this order, each as the version given; stops at the first refusal. */
  send: (list: SavedMessage[]) => Promise<number>;
  refresh: () => void;
}

/** The page's own send. `origin.saved` carries the claim: the server removes the saved one with the
 *  send, and a failed send leaves no bubble that could go out by itself (useSessionSend). */
type SendFn = (text: string, images: ImageAttachment[] | undefined, origin: DraftOrigin) => void | Promise<boolean>;

function token(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
}

/** No delete to undo: the one list every hook starts from and goes back to, so going back to it while it is held sets nothing. */
const NO_DELETED: DeletedSaved[] = [];

export function useSavedMessages(sessionId: string | null | undefined, enabled: boolean, sendFn: SendFn): SavedMessagesApi {
  const [items, setItems] = useState<SavedMessage[]>([]);
  const [deleted, deletedRef, setDeleted] = useHeldState<DeletedSaved[]>(NO_DELETED);
  const [notice, setNotice] = useSetOnChange<string | null>(null);
  const sidRef = useRef(sessionId);
  sidRef.current = sessionId;
  const sendRef = useRef(sendFn);
  sendRef.current = sendFn;
  const seq = useRef(0);

  const refresh = useLeanCallback(() => {
    const sid = sidRef.current;
    if (!sid || !enabled) { setItems(keptEmpty); return; }
    const mine = ++seq.current;
    listSavedMessages(sid).then((list) => {
      // An answer for another session, or overtaken by a newer read, is dropped.
      // A reread that brought nothing new (every reconnect asks again) keeps the list: the panel does not draw.
      if (mine === seq.current && sidRef.current === sid) setItems((prev) => keptJson(prev, list));
    }).catch((e) => log.warn('saved', 'could not read saved messages', { sessionId: sid, error: (e as Error).message }));
  }, [enabled]);

  useEffect(() => { setDeleted(NO_DELETED); setNotice(null); refresh(); }, [sessionId, refresh]);
  useEvent('saved-messages:changed', (data) => {
    if ((data as { sessionId?: string } | null)?.sessionId === sidRef.current) refresh();
  });
  useEvent('_ws:reconnected', refresh);

  // Undo offers expire.
  useEffect(() => {
    if (deleted.length === 0) return;
    const next = Math.min(...deleted.map((d) => d.at + UNDO_MS)) - Date.now();
    const t = setTimeout(() => setDeleted(deletedRef.current.filter((d) => Date.now() - d.at < UNDO_MS)), Math.max(0, next) + 20);
    return () => clearTimeout(t);
  }, [deleted]);

  const refused = useLeanCallback((e: unknown, what: string) => {
    const r = savedRefusal(e);
    const sentence = r?.code === 'changed' ? 'It was changed on another device: this is the newer version.'
      : r?.code === 'sending' ? 'It is being sent from another device.'
      : r?.code === 'gone' ? 'It was already removed (on another device?).'
      : r?.code === 'full' ? r.message
      : `Could not ${what}: ${(e as Error)?.message ?? 'no answer'}`;
    setNotice(sentence);
    refresh();
  }, [refresh]);

  const save = useLeanCallback(async (text: string, images?: ImageAttachment[]) => {
    const sid = sidRef.current;
    if (!sid) return false;
    const pics = savableImages(images);
    if (pics === null) { setNotice('A picture is still uploading: save once it is up.'); return false; }
    try {
      const item = await saveMessage(sid, text, pics, token());
      if (sidRef.current === sid) setItems((list) => (list.some((m) => m.id === item.id) ? list : [...list, item]));
      return true;
    } catch (e) { refused(e, 'save it'); return false; }
  }, [refused]);

  const edit = useLeanCallback(async (item: SavedMessage, text: string) => {
    const sid = sidRef.current;
    if (!sid) return false;
    try {
      const next = await editSavedMessage(sid, item.id, text, item.version);
      setItems((list) => list.map((m) => (m.id === next.id ? next : m)));
      return true;
    } catch (e) { refused(e, 'change it'); return false; }
  }, [refused]);

  const remove = useLeanCallback(async (item: SavedMessage) => {
    const sid = sidRef.current;
    if (!sid) return;
    setItems((list) => list.filter((m) => m.id !== item.id));
    try {
      await deleteSavedMessage(sid, item.id);
      setDeleted([...deletedRef.current, { item, at: Date.now() }]);
    } catch (e) { refused(e, 'delete it'); }
  }, [refused]);

  const undo = useLeanCallback(async (d: DeletedSaved) => {
    const sid = sidRef.current;
    if (!sid) return;
    setDeleted(deletedRef.current.filter((x) => x !== d));
    try {
      const item = await restoreSavedMessage(sid, d.item.id);
      setItems((list) => [...list.filter((m) => m.id !== item.id), item].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
    } catch (e) { refused(e, 'put it back'); }
  }, [refused]);

  const send = useLeanCallback(async (list: SavedMessage[]) => {
    const sid = sidRef.current;
    if (!sid) return 0;
    let sent = 0;
    for (const item of list) {
      // The panel moved to another session (a replacement): the rest stay saved where they are.
      if (sidRef.current !== sid) break;
      const t = token();
      try {
        await claimSavedMessage(sid, item.id, item.version, t);
      } catch (e) { refused(e, 'send it'); break; }
      setItems((all) => all.map((m) => (m.id === item.id ? { ...m, sending: true } : m)));
      let ok = false;
      // A slow send (pictures, a session starting) keeps its claim while it runs.
      const renew = setInterval(() => { void claimSavedMessage(sid, item.id, item.version, t).catch(() => {}); }, CLAIM_RENEW_MS);
      try {
        const origin: DraftOrigin = { ...draftOriginOf(draftKey('saved-send', sid, item.id), item.text), saved: { id: item.id, token: t } };
        const r = sendRef.current(item.text, sendableImages(item.images), origin);
        ok = r instanceof Promise ? await r : true;
      } catch { ok = false; } finally { clearInterval(renew); }
      if (!ok) {
        await releaseSavedMessage(sid, item.id, t).catch(() => {});
        setNotice('The send was refused: it is still saved.');
        refresh();
        break;
      }
      sent += 1;
      setItems((all) => all.filter((m) => m.id !== item.id));
      // The send went, and the server removed it with the send (session:send savedClaim). This
      // removal is the fallback for a server that did not (a replica relays it): already gone is fine.
      await deleteSavedMessage(sid, item.id, t)
        .catch(() => new Promise((r) => setTimeout(r, 1000)).then(() => deleteSavedMessage(sid, item.id, t)))
        .catch((e) => log.warn('saved', 'sent but not removed', { sessionId: sid, id: item.id, error: (e as Error).message }));
    }
    return sent;
  }, [refused, refresh]);

  return { items, deleted, notice, clearNotice: () => setNotice(null), save, edit, remove, undo, send, refresh };
}
