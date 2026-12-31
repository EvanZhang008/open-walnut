/**
 * A thread's card shows its reply as it is written (experiment threads_card_stream), so the card
 * keeps pace with the chat, which streams, and does not wait for the whole reply to end. A
 * session opens each thread's words with an opening line (src/lib/card-tag.ts CARD_OPEN_FORM); the
 * words from it to the thread's own line are that card (src/lib/card-pairs.ts), across the turn's
 * messages (src/lib/card-turn.ts).
 *
 *   session:text-delta --> session-cache (the chat panel tracks the session already)
 *         |  a delta schedules one read (STREAM_READ_MS); a second's tick reads too, so a stream
 *         |  seeded from the server's snapshot (a reload) shows without a new delta
 *         v
 *   getStreamState(sid): the live turn's main-lane text blocks, oldest first, without the ones
 *         |  the chat never shows (stream/render-filter.ts neverReadBlocks, the chat's own rule)
 *         v
 *   cardStreamParts (src/lib/card-stream.ts, the server's own pair rule)
 *         v
 *   LiveStore, one per session, in CardStreamContext, provided only through SessionCardStream
 *   (card-stream-provider.tsx) by the surfaces that hold the session: SessionThreadsPane,
 *   ThreadsOnlyView, TopThread, and OrgTaskRail, the Org page's side bar, while the node's chat
 *   is shown beside its Threads (tests/web/card-stream-surfaces-ratchet.test.ts lists them).
 *   Each reader subscribes to its own slice
 *   (useSyncExternalStore): a card to whether its thread is live
 *   (useLiveFor), the live entry to its words (useLiveWords), the list to which threads are
 *   (useLiftedLive). A delta redraws the live entry only, never a sibling card or the list.
 *
 * Nothing is written to the thread store and no route is polled: every read is of this page's own
 * stream cache. The stored card takes the live words' place, in the same render, once their end line
 * came and the stored thread holds their write, made since the turn began (its start on the server's
 * clock, LiveStore.turnAt; the answer under his message where they answer one), or the server says the turn's lines are written and gave this thread
 * nothing (storedTookOver: by the stored thread as it is now and the node's `cards_read`, never by
 * comparing words or by what the card held when first drawn); words the server never spoke for go
 * END_WAIT_MS (the server's own bound) after the turn ended; an error turn, and a
 * session whose status left running with no result (a stop, a lost process), end them at once; a
 * reload starts from the server's snapshot (still writing: the words come back; ended: none).
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getStreamState, trackSession } from '@/cache/session-cache';
import { wsClient } from '@/api/ws';
import { sessionStatusStore } from '@/stores/session-status-store';
import { heldReplies, sentBackMsgIdsOf } from '@/stream/sent-back';
import { neverReadBlocks } from '@/stream/render-filter';
import { replyHoldScript } from '@/api/reply-language';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { serverNow } from '@/hooks/useHostStatus';
import { pageNow } from './page-clock';
import type { OrgThread } from '@/api/org-threads';
import type { AckStays } from './ack-stay';
import { pressOut, useAtPress } from './ack-stay-store';
import { cardsReadOf, subscribeCardsRead } from './cards-read';
import { onQueue, queuedOf, subscribeQueued, useOnQueue, type Queued } from './queued-now';
import { cardStreamIn, END_WAIT_MS, NEW_WATCH, nextLift, nextLiftAt, NO_LIFT, NONE, STREAM_READ_MS, storedTookOver, watchStep, type LiftState, type LiveCard, type LiveCards, type TurnWatch } from './card-stream-model';

export type { LiveCard, LiveCards } from './card-stream-model';

/** A session's live cards, read by slice (each reader's snapshot changes only with its own slice). */
export class LiveStore {
  private cards: LiveCards = NONE;
  private ids = '';
  /** Every thread the turn holds words for, written or waiting for the stored card (its end line came): a list keeps those listed. */
  private held = '';
  private subs = new Set<() => void>();
  /** The turn the words are of, counted up per turn this page saw stream. */
  turn = 0;
  /** When this page saw the turn begin, on the server's clock (ISO): a write at or after it is the turn's (storedTookOver). */
  turnAt = '';
  private read = 0;
  private readTurn = -1;
  /** The page saw a new turn begin `now` (server clock, ms). */
  begin(now: number): void { this.turn++; this.turnAt = new Date(now).toISOString(); }
  /**
   * The server's count of written turn ends (cards_read) as this turn's cards first read it: one count
   * per session, the same for every thread of the node (cards-read.ts), so the first reader
   * of the turn keeps it, whichever card or list it is.
   */
  readAtStart(read: number): number {
    if (this.readTurn !== this.turn) { this.readTurn = this.turn; this.read = read; }
    return this.read;
  }
  /** Told of the words, of a turn end written (cards-read.ts) and of a queue that moved (queued-now.ts): each reader's own slice says whether it is about it. */
  subscribe = (cb: () => void): (() => void) => { this.subs.add(cb); const offs = [subscribeCardsRead(cb), subscribeQueued(cb)]; return () => { this.subs.delete(cb); for (const off of offs) off(); }; };
  card = (thread: string): LiveCard | undefined => this.cards.get(thread);
  /** The threads whose words are being written now, sorted, as one string: a snapshot that changes only when the set does. */
  idsKey = (): string => this.ids;
  /** The threads the turn holds words for, being written or not, as one sorted key. */
  heldKey = (): string => this.held;
  /**
   * Put the turn's cards: each unchanged card keeps its object, so its readers do not redraw. A card
   * keeps the time its words were first put (`at`, read by the card as the answer's time: card-live-thread.ts),
   * and that moment on the page's own clock (`seen`, ordered against a threads read's start: card-live-hold.ts),
   * within one turn only: a card the last turn left (still waiting for the stored card) is never this
   * turn's, so a new turn on the same thread stamps its own first frame (2026-12-11: his follow-up's
   * words kept his first question's stamps, and a read sent between the turns released them as the
   * node's own update, 20 to 25 px above where they settled). Called from the stream's timer, never at render.
   */
  put(next: LiveCards, now = serverNow(), seen = pageNow()): void {
    const merged = new Map<string, LiveCard>();
    let changed = next.size !== this.cards.size;
    for (const [k, v] of next) {
      const had = this.cards.get(k);
      const was = had?.turn === this.turn ? had : undefined;
      const keep = was && was.words === v.words && was.writing === v.writing && was.ends === v.ends;
      merged.set(k, keep ? was : { ...v, turn: this.turn, at: was?.at ?? new Date(now).toISOString(), seen: was?.seen ?? seen });
      if (!keep) changed = true;
    }
    if (!changed) return;
    this.cards = merged.size ? merged : NONE;
    this.ids = [...merged.values()].filter((c) => c.writing).map((c) => c.thread).sort().join(' ');
    this.held = [...merged.keys()].sort().join(' ');
    for (const cb of [...this.subs]) cb();
  }
}

/** What a surface that holds a session's stream provides: the session, and its live store. */
export interface CardStream { sid?: string; store?: LiveStore }
export const CardStreamContext = createContext<CardStream>({});
const noSub = () => () => {};

/** The live words of a thread: under its id, or an id a merge put under it (its `was`), as the server's lines name it now. */
const cardOf = (store: LiveStore | undefined, t: Pick<OrgThread, 'id' | 'was'>): LiveCard | undefined => store?.card(t.id) ?? t.was?.map((id) => store?.card(id)).find(Boolean);

/** The live words of this thread, where a surface provides the session's stream. */
export function useLiveWords(t: Pick<OrgThread, 'id' | 'was'>): LiveCard | undefined {
  const { store } = useContext(CardStreamContext);
  return useSyncExternalStore(store?.subscribe ?? noSub, () => cardOf(store, t));
}

/** The session whose stream the live words come from (their paths open on its machine). */
export const useCardStreamSession = (): string | undefined => useContext(CardStreamContext).sid;

/** A thread's live state as the card reads it: still being written, and since when (LiveStore.put): `at` on the server clock estimate, `seen` on the page clock. */
export interface LiveFor { writing: boolean; at: string; seen: number; ends?: boolean }

/**
 * The count of written turn ends (cards-read.ts) as card `t` reads it: its own slice, so a count that moves
 * draws the card whose words wait for it, and no other. While his press on its last box or his Undo is still
 * out, the card is drawn as at that press (ack-stay-draw.ts rowDrawn), the turn's answer not on it: the count
 * stays as it was too, so the words wait for the row that holds the answer (2026-12-29 review, S1: they left
 * at once, and the card showed neither till the press was answered).
 */
function useCountRead(t: OrgThread, store: LiveStore | undefined, sid: string | undefined): number {
  // Read only while the thread has words; the count at the press is then the last one drawn, else the one now.
  const now = useSyncExternalStore(store?.subscribe ?? noSub, () => (cardOf(store, t) ? cardsReadOf(t, sid) : null));
  return useAtPress(t.id, now === null ? null : { v: now }, () => cardsReadOf(t, sid))?.v ?? 0;
}

/**
 * Whether thread `t` shows live words now, and whether they are still being written: the card's
 * own slice (its turn, whether its words are written, when they began), never its words, so a delta
 * does not redraw the card. Null once the stored card took their place (storedTookOver), and for a
 * thread whose stored card already holds the turn's write when it is first drawn.
 */
export function useLiveFor(t: OrgThread): LiveFor | null {
  const { store, sid } = useContext(CardStreamContext);
  const slice = useSyncExternalStore(store?.subscribe ?? noSub, () => { const c = cardOf(store, t); return c ? `${store!.turn} ${c.writing ? 1 : 0} ${c.ends ? 1 : 0} ${c.seen ?? ''} ${c.at ?? ''}` : ''; });
  const live = useMemo((): LiveFor | null => {
    if (!slice) return null;
    const [, writing, ends, seen, at] = slice.split(' ');
    return { writing: writing === '1', at: at ?? '', seen: seen ? Number(seen) : Number.NaN, ...(ends === '1' ? { ends: true } : {}) };
  }, [slice]);
  const read = useCountRead(t, store, sid), row = useOnQueue(t, !!live);
  if (!live || !store) return null;
  return storedTookOver(live, row, store.turnAt, store.readAtStart(read), read, sid) ? null : live;
}

/**
 * Whether thread `t`'s stored card has taken its live words' place (storedTookOver), while the store
 * still holds them: what tells a swap from words that went with no stored write (an error, his stop,
 * the END_WAIT_MS drop), where the card keeps nothing of them (thread-fold.tsx useKeptRoom).
 */
export function useLiveSwapped(t: OrgThread): boolean {
  const { store, sid } = useContext(CardStreamContext);
  const read = useCountRead(t, store, sid), atPress = useAtPress(t.id, null, () => queuedOf(t.id));
  return useSyncExternalStore(store?.subscribe ?? noSub, () => {
    const c = cardOf(store, t);
    return !!c && !!store && storedTookOver(c, onQueue(t, (atPress ?? { v: queuedOf(t.id) }).v), store.turnAt, store.readAtStart(read), read, sid);
  });
}

/** The threads whose words are being written now, as one sorted key (LiveStore idsKey); `held`: every thread the turn holds words for, until the stored card takes them (heldKey). Never the words. */
export function useLiveIdsKey(held = false): string {
  const { store } = useContext(CardStreamContext);
  return useSyncExternalStore(store?.subscribe ?? noSub, () => (held ? store?.heldKey() : store?.idsKey()) ?? '');
}

/**
 * The threads of `all` whose live words stand now as useLiveFor reads each card (a merged thread by its
 * `was`; none once its stored card took over), as one key: the list's groups ask what each card's fold
 * asks (turn-groups.ts), so a card is let go of at the swap, not END_WAIT_MS after it. `stays`: the list's
 * greyed set, for the queue of a card whose press is still out (useAtPress's rule, for many cards at once).
 */
export function useLiveForKey(all: readonly OrgThread[] | null, stays?: AckStays): string {
  const { store, sid } = useContext(CardStreamContext);
  const atPress = useRef(new Map<string, Queued | undefined>()).current;
  for (const id of atPress.keys()) if (!stays || !pressOut(stays, id)) atPress.delete(id);
  for (const id of stays?.stays.keys() ?? []) if (!atPress.has(id) && pressOut(stays!, id)) atPress.set(id, queuedOf(id));
  return useSyncExternalStore(store?.subscribe ?? noSub, () => (store && all ? all.filter((t) => {
    const c = cardOf(store, t);
    const read = cardsReadOf(t, sid);
    return !!c && !storedTookOver(c, onQueue(t, atPress.has(t.id) ? atPress.get(t.id) : queuedOf(t.id)), store.turnAt, store.readAtStart(read), read, sid);
  }).map((t) => t.id).join(' ') : ''));
}

/** Whether thread `t`'s words are being written now: its "Writing" mark's own slice, never the words (a delta redraws no mark). */
export function useLiveWriting(t: Pick<OrgThread, 'id' | 'was'>): boolean {
  const { store } = useContext(CardStreamContext);
  return useSyncExternalStore(store?.subscribe ?? noSub, () => !!cardOf(store, t)?.writing);
}

/**
 * The threads a list draws lifted at its top (nextLift): the ones being written that it keeps out
 * of sight, through the list's own hold (`reading`: useThreadsHold), each staying LIFT_READ_MS
 * once its words are done. `inSight`: the list draws it where it is now (or it is closed).
 */
export function useLiftedLive(inSight: (id: string) => boolean, reading: boolean): readonly string[] {
  const key = useLiveIdsKey();
  const [lift, setLift] = useState<LiftState>(NO_LIFT);
  const [, setTick] = useState(0);
  const live = useMemo(() => (key ? key.split(' ') : []), [key]);
  const step = nextLift(lift, live, reading, inSight, Date.now());
  useEffect(() => { if (step !== lift) setLift(step); }, [step, lift]);
  // The first reading time to run out steps the lift again by itself.
  useEffect(() => {
    const at = nextLiftAt(lift);
    if (at === null) return;
    const id = setTimeout(() => setTick((n) => n + 1), Math.max(0, at - Date.now()));
    return () => clearTimeout(id);
  }, [lift]);
  return step.ids;
}

/**
 * The live store of session `sid`'s reply (none with the experiment off, or no session). Reads the
 * page's stream cache and the session's status only; never throws.
 */
export function useCardStream(sid: string | undefined): CardStream {
  const on = cardStreamIn(useExperimentalFlags()) && !!sid;
  const store = useMemo(() => (on && sid ? new LiveStore() : undefined), [on, sid]);
  useEffect(() => {
    if (!store || !sid) return;
    trackSession(sid);
    let w: TurnWatch = NEW_WATCH;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let drop: ReturnType<typeof setTimeout> | null = null;
    const read = () => {
      timer = null;
      const st = getStreamState(sid);
      // What he never reads in the chat (a reply sent back or held for its language) is on no
      // card either: the chat's own rule (render-filter.ts neverReadBlocks).
      const unshown = st ? neverReadBlocks(st.blocks, { sentBackMsgIds: sentBackMsgIdsOf(sid), held: heldReplies(st.blocks, st.isStreaming, replyHoldScript()) }) : undefined;
      const r = watchStep(w, st, sessionStatusStore.getStatus(sid)?.process_status, Date.now(), unshown);
      w = r.w;
      if (r.newTurn) { store.begin(serverNow()); if (drop) { clearTimeout(drop); drop = null; } }
      if (r.cards) store.put(r.cards);
      // Ended: the words wait END_WAIT_MS (the server's bound) at most; useLiveFor swaps in the stored card as the server writes or says it wrote nothing.
      if (r.ended) { if (drop) clearTimeout(drop); drop = setTimeout(() => store.put(NONE), END_WAIT_MS); }
    };
    const soon = (data: unknown) => {
      if ((data as { sessionId?: string })?.sessionId !== sid || timer) return;
      timer = setTimeout(read, STREAM_READ_MS);
    };
    const ended = (data: unknown) => { if ((data as { sessionId?: string })?.sessionId === sid) setTimeout(read, 0); };
    // An error turn writes no card: its words go at once.
    const failed = (data: unknown) => {
      const d = data as { sessionId?: string; retryAt?: string };
      if (d?.sessionId === sid && !d.retryAt) { w = { ...w, endedAt: Date.now() }; store.put(NONE); }
    };
    // A reply sent back (the turn-end language check) leaves the card as it leaves the chat.
    const listeners: Array<[string, (data: unknown) => void]> = [['session:text-delta', soon], ['session:reply-sent-back', soon], ['session:result', ended], ['session:error', failed]];
    for (const [name, cb] of listeners) wsClient.onEvent(name, cb);
    const offStatus = sessionStatusStore.subscribe(() => { if (!timer) timer = setTimeout(read, 0); });
    read();
    // A stream seeded from the server's snapshot (a reload in the middle) has no delta of its own yet.
    const tick = setInterval(read, 1000);
    return () => {
      if (timer) clearTimeout(timer);
      if (drop) clearTimeout(drop);
      clearInterval(tick);
      offStatus();
      for (const [name, cb] of listeners) wsClient.offEvent(name, cb);
    };
  }, [store, sid]);
  return useMemo(() => (store && sid ? { sid, store } : {}), [store, sid]);
}
