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
 * card never shows a mark the server does not hold. A read that answers while a write of his is on its
 * way leaves that card as his write left it (review r2 L1), and an answer that is no longer his newest
 * act says nothing (L2: no "not saved" for a press he took back). The marks of other writers (a
 * session's) are kept as read and never taken off here: his press and Undo change only his own.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet } from '@/api/client';
import { keepWrite } from '@/api/kept-writes';
import { log } from '@/utils/log';
import { HUMAN_BY, normalizeSeenMark, seenKeyOf, type CardRef, type SeenMark } from '../../../../src/core/org/card-seen';

interface ChatMarks { marks: readonly SeenMark[]; loading: Promise<void> | null; loaded: boolean; since: string | null }

const chats = new Map<string, ChatMarks>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const EMPTY: readonly SeenMark[] = [];
const path = (chat: string) => `/api/v1/tasks/${encodeURIComponent(chat)}/card-seen`;
const marksOf = (chat: string): readonly SeenMark[] => chats.get(chat)?.marks ?? EMPTY;
const sinceOf = (chat: string): string | null => chats.get(chat)?.since ?? null;

/** Each card's newest act of his (its count) and the write it waits behind. */
const acts = new Map<string, { n: number; last: Promise<unknown> }>();
const cardKey = (chat: string, card: CardRef) => `${chat}\n${seenKeyOf(card)}`;

function put(chat: string, marks: readonly SeenMark[], loaded?: boolean): void {
  const was = chats.get(chat);
  chats.set(chat, { marks, loading: was?.loading ?? null, loaded: loaded ?? was?.loaded ?? false, since: was?.since ?? null });
  tell();
}

function load(chat: string): void {
  const was = chats.get(chat);
  if (was?.loaded || was?.loading) return;
  const loading = apiGet<{ marks?: unknown[]; since?: unknown }>(path(chat), undefined, { quietStatuses: [404, 409, 503] })
    .then((r) => {
      const read = (r.marks ?? []).map(normalizeSeenMark).filter((m): m is SeenMark => !!m);
      // A card with a write of his on its way stays as that write left it, his mark there or not: the
      // read may be older than it (a press, or an Undo, made while the read ran).
      const going = (m: SeenMark) => m.by === HUMAN_BY && acts.has(cardKey(chat, m));
      const local = marksOf(chat).filter(going);
      const since = typeof r.since === 'string' && Number.isFinite(Date.parse(r.since)) ? r.since : null;
      chats.set(chat, { marks: [...read.filter((m) => !going(m)), ...local], loading: null, loaded: true, since });
      tell();
    })
    .catch((err: unknown) => {
      log.warn('chat-card-seen', 'seen marks not read; tried again at the next load', { taskId: chat, error: err instanceof Error ? err.message : String(err) });
      chats.set(chat, { marks: marksOf(chat), loading: null, loaded: false, since: sinceOf(chat) });
    });
  chats.set(chat, { marks: was?.marks ?? EMPTY, loading, loaded: false, since: was?.since ?? null });
}

/**
 * The seen marks of `chat`'s cards, shared by every card of the chat. Read once it loads; a read that
 * failed is tried again when `again` changes (the caller passes the chat's threads as read: each reload).
 */
export function useCardSeenMarks(chat: string | undefined, again?: unknown): readonly SeenMark[] {
  useEffect(() => { if (chat) load(chat); }, [chat, again]);
  return useSyncExternalStore(subscribe, () => (chat ? marksOf(chat) : EMPTY));
}

/** When the chat's seen-mark store began (null: not read yet, or unknown): a card with no box to read drawn before it counts as seen "Earlier". */
export function useCardSeenSince(chat: string | undefined): string | null {
  return useSyncExternalStore(subscribe, () => (chat ? sinceOf(chat) : null));
}

/** `marks` without his own mark of `card` (another writer's stays). */
const without = (marks: readonly SeenMark[], card: CardRef) => { const key = seenKeyOf(card); return marks.filter((m) => m.by !== HUMAN_BY || seenKeyOf(m) !== key); };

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

/**
 * His Acknowledge of one card: drawn at once, then the server's mark; refused: taken off, the error thrown. `reply`: beside a
 * press that names the card's reply, whose own record then says whether he read it (card-seen.ts SeenMark).
 */
export function markCardSeenHere(chat: string, card: CardRef, { reply = false }: { reply?: boolean } = {}): Promise<void> {
  const named = reply ? { reply: true as const } : {};
  const mine: SeenMark = { ...card, how: 'acknowledged', at: new Date().toISOString(), by: HUMAN_BY, ...named };
  put(chat, [...without(marksOf(chat), card), mine]);
  // Kept from the press on (kept-writes.ts), his Undo behind it: a reload between the two loses neither.
  const sent = keepWrite<{ mark?: unknown }>({ method: 'POST', path: path(chat), body: { ...card, how: 'acknowledged', ...named }, order: orderOf(chat, card) });
  void sent.catch(() => undefined);
  return queued(chat, card, async (newest) => {
    try {
      const r = await sent;
      const kept = normalizeSeenMark(r.mark);
      // Drawn as the server holds it, unless he took it back meanwhile (his Undo is queued after this).
      if (kept && newest()) put(chat, [...without(marksOf(chat), card), { ...kept, thread: card.thread }]);
    } catch (err) {
      // His Undo came after it: nothing to take back and nothing to say.
      if (!newest()) return;
      put(chat, without(marksOf(chat), card));
      throw err;
    }
  });
}

const orderOf = (chat: string, card: CardRef): string => `seen:${chat}:${seenKeyOf(card)}`;
const noMark = (err: unknown) => (err as { status?: number } | null)?.status === 404;

/** His Undo of one card's mark: taken off at once; refused: put back, the error thrown. A mark already gone (404) is done. */
export function unmarkCardSeenHere(chat: string, card: CardRef): Promise<void> {
  const had = marksOf(chat).find((m) => m.by === HUMAN_BY && seenKeyOf(m) === seenKeyOf(card));
  put(chat, without(marksOf(chat), card));
  const q = new URLSearchParams({ thread: card.thread, row: card.row });
  const sent = keepWrite({ method: 'DELETE', path: `${path(chat)}?${q.toString()}`, order: orderOf(chat, card) });
  void sent.catch(() => undefined);
  return queued(chat, card, async (newest) => {
    try {
      await sent;
    } catch (err) {
      if (noMark(err) || !newest()) return;
      if (had) put(chat, [...without(marksOf(chat), card), had]);
      throw err;
    }
  });
}

/** Tests: a chat's marks as its cards read them; and read them from the server now. */
export const _cardSeenMarksForTesting = (chat: string): readonly SeenMark[] => marksOf(chat);
export const _loadCardSeenForTesting = (chat: string): Promise<void> | null => { load(chat); return chats.get(chat)?.loading ?? null; };

/** Tests: forget every chat's marks. */
export function _resetCardSeenForTesting(): void { chats.clear(); acts.clear(); tell(); }
