/**
 * A chat's cards' seen marks as the server keeps them (src/core/org/card-seen.ts, route
 * /api/v1/tasks/:id/card-seen), read per chat and shared by its cards, with his press and his Undo
 * written through: a press is drawn at once and taken back when the server did not take it (its
 * refusal said beside the key). A reload and another browser read the marks from the server.
 *
 * A read that failed (the Mac away from a replica: 503) keeps the marks already held and is tried again
 * at the next load (a card drawn, the threads read again), never kept as an empty answer. One card's
 * writes go one after another (a press, then his quick Undo on a slow link: the DELETE waits for the
 * POST), and an answer is drawn only while it is still the newest thing he did on that card, so the
 * card never shows a mark the server does not hold.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiDelete, apiGet, apiPost } from '@/api/client';
import { log } from '@/utils/log';
import { HUMAN_BY, normalizeSeenMark, seenKeyOf, type CardRef, type SeenMark } from '../../../../src/core/org/card-seen';

interface ChatMarks { marks: readonly SeenMark[]; loading: Promise<void> | null; loaded: boolean }

const chats = new Map<string, ChatMarks>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const EMPTY: readonly SeenMark[] = [];
const path = (chat: string) => `/api/v1/tasks/${encodeURIComponent(chat)}/card-seen`;
const marksOf = (chat: string): readonly SeenMark[] => chats.get(chat)?.marks ?? EMPTY;

/** Each card's newest act of his (its count) and the write it waits behind. */
const acts = new Map<string, { n: number; last: Promise<unknown> }>();
const cardKey = (chat: string, card: CardRef) => `${chat}\n${seenKeyOf(card)}`;

function put(chat: string, marks: readonly SeenMark[], loaded?: boolean): void {
  const was = chats.get(chat);
  chats.set(chat, { marks, loading: was?.loading ?? null, loaded: loaded ?? was?.loaded ?? false });
  tell();
}

function load(chat: string): void {
  const was = chats.get(chat);
  if (was?.loaded || was?.loading) return;
  const loading = apiGet<{ marks?: unknown[] }>(path(chat), undefined, { quietStatuses: [404, 409, 503] })
    .then((r) => {
      const read = (r.marks ?? []).map(normalizeSeenMark).filter((m): m is SeenMark => !!m);
      // A press made while the read ran stays: the read is older than it (and its write is on its way).
      const keys = new Set(read.map(seenKeyOf));
      const pressed = marksOf(chat).filter((m) => !keys.has(seenKeyOf(m)) && acts.has(cardKey(chat, m)));
      chats.set(chat, { marks: [...read, ...pressed], loading: null, loaded: true });
      tell();
    })
    .catch((err: unknown) => {
      log.warn('chat-card-seen', 'seen marks not read; tried again at the next load', { taskId: chat, error: err instanceof Error ? err.message : String(err) });
      chats.set(chat, { marks: marksOf(chat), loading: null, loaded: false });
    });
  chats.set(chat, { marks: was?.marks ?? EMPTY, loading, loaded: false });
}

/**
 * The seen marks of `chat`'s cards, shared by every card of the chat. Read once it loads; a read that
 * failed is tried again when `again` changes (the caller passes the chat's threads as read: each reload).
 */
export function useCardSeenMarks(chat: string | undefined, again?: unknown): readonly SeenMark[] {
  useEffect(() => { if (chat) load(chat); }, [chat, again]);
  return useSyncExternalStore(subscribe, () => (chat ? marksOf(chat) : EMPTY));
}

const without = (marks: readonly SeenMark[], card: CardRef) => { const key = seenKeyOf(card); return marks.filter((m) => seenKeyOf(m) !== key); };

/** One card's write, after the one before it; `mine` says whether its answer is still his newest act there. */
function queued<T>(chat: string, card: CardRef, write: (mine: () => boolean) => Promise<T>): Promise<T> {
  const k = cardKey(chat, card);
  const before = acts.get(k);
  const n = (before?.n ?? 0) + 1;
  const mine = () => acts.get(k)?.n === n;
  const run = (before?.last ?? Promise.resolve()).catch(() => undefined).then(() => write(mine));
  acts.set(k, { n, last: run });
  // The last act settled: nothing is on its way for this card any more.
  void run.catch(() => undefined).finally(() => { if (mine()) acts.delete(k); });
  return run;
}

/** His Acknowledge of one card: drawn at once, then the server's mark; refused: taken off, the error thrown. */
export function markCardSeenHere(chat: string, card: CardRef): Promise<void> {
  const mine: SeenMark = { ...card, how: 'acknowledged', at: new Date().toISOString(), by: HUMAN_BY };
  put(chat, [...without(marksOf(chat), card), mine]);
  return queued(chat, card, async (newest) => {
    try {
      const r = await apiPost<{ mark?: unknown }>(path(chat), { ...card, how: 'acknowledged' });
      const kept = normalizeSeenMark(r.mark);
      // Drawn as the server holds it, unless he took it back meanwhile (his Undo is queued after this).
      if (kept && newest()) put(chat, [...without(marksOf(chat), card), { ...kept, thread: card.thread }]);
    } catch (err) {
      if (newest()) put(chat, without(marksOf(chat), card));
      throw err;
    }
  });
}

const noMark = (err: unknown) => (err as { status?: number } | null)?.status === 404;

/** His Undo of one card's mark: taken off at once; refused: put back, the error thrown. A mark already gone (404) is done. */
export function unmarkCardSeenHere(chat: string, card: CardRef): Promise<void> {
  const had = marksOf(chat).find((m) => seenKeyOf(m) === seenKeyOf(card));
  put(chat, without(marksOf(chat), card));
  const q = new URLSearchParams({ thread: card.thread, row: card.row });
  return queued(chat, card, async (newest) => {
    try {
      await apiDelete(`${path(chat)}?${q.toString()}`);
    } catch (err) {
      if (noMark(err)) return;
      if (had && newest()) put(chat, [...without(marksOf(chat), card), had]);
      throw err;
    }
  });
}

/** Tests: forget every chat's marks. */
export function _resetCardSeenForTesting(): void { chats.clear(); acts.clear(); tell(); }
