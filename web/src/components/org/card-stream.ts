/**
 * A thread's card shows its reply as it is written (experiment threads_card_stream; 2026-12-04, the
 * user: "the chat streams, but a thread's card has to wait until the whole reply has ended"). A
 * session opens each thread's words with an opening line (src/lib/card-tag.ts CARD_OPEN_FORM); the
 * words from it to the thread's own line are that card (src/lib/card-pairs.ts), across the turn's
 * messages (src/lib/card-turn.ts).
 *
 *   session:text-delta --> session-cache (the chat panel tracks the session already)
 *         |  a delta schedules one read (STREAM_READ_MS); a second's tick reads too, so a stream
 *         |  seeded from the server's snapshot (a reload) shows without a new delta
 *         v
 *   getStreamState(sid): the live turn's main-lane text blocks, oldest first, without the ones
 *         |  he never reads (stream/render-filter.ts neverReadBlocks, the chat's own rule)
 *         v
 *   cardStreamParts (src/lib/card-stream.ts, the server's own pair rule)
 *         v
 *   LiveStore, one per session, in CardStreamContext, provided only through SessionCardStream
 *   (card-stream-provider.tsx) by the surfaces that hold the session: SessionThreadsPane,
 *   ThreadsOnlyView, TopThread, and OrgTaskRail, the Org page's side bar, while the node's chat
 *   is shown beside its Threads (tests/web/card-stream-surfaces-ratchet.test.ts lists them).
 *   Each reader subscribes to its own slice
 *   (useSyncExternalStore; 2026-12-05 review, S4): a card to whether its thread is live
 *   (useLiveFor), the live entry to its words (useLiveWords), the list to which threads are
 *   (useLiftedLive). A delta redraws the live entry only, never a sibling card or the list.
 *
 * Nothing is written to the thread store and no route is polled: every read is of this page's own
 * stream cache. The stored card takes the live words' place, in the same render, the moment it
 * answers anew after their end line came, or the server says the turn's lines are written and gave
 * this thread nothing (storedTookOver: keyed by what it answers and by the thread's `cards_read`,
 * never by comparing words); words the server never spoke for go END_WAIT_MS (the server's own
 * bound) after the turn ended; an error turn, and a
 * session whose status left running with no result (a stop, a lost process), end them at once; a
 * reload starts from the server's snapshot (still writing: the words come back; ended: none).
 */
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getStreamState, trackSession } from '@/cache/session-cache';
import { wsClient } from '@/api/ws';
import { sessionStatusStore } from '@/stores/session-status-store';
import { heldReplies, sentBackMsgIdsOf } from '@/stream/sent-back';
import { neverReadBlocks } from '@/stream/render-filter';
import { replyHoldScript } from '@/api/reply-language';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import { answerSig, cardsReadOf, cardStreamIn, END_WAIT_MS, NEW_WATCH, nextLift, nextLiftAt, NO_LIFT, NONE, STREAM_READ_MS, storedTookOver, watchStep, type LiftState, type LiveCard, type LiveCards, type TurnWatch } from './card-stream-model';

export type { LiveCard, LiveCards } from './card-stream-model';

/** A session's live cards, read by slice (each reader's snapshot changes only with its own slice). */
export class LiveStore {
  private cards: LiveCards = NONE;
  private ids = '';
  private subs = new Set<() => void>();
  /** The turn the words are of, counted up per turn this page saw stream. */
  turn = 0;
  /** What each thread's stored card answered with when its words of this turn were first drawn (useLiveFor). */
  private starts = new Map<string, string>();
  private startsTurn = -1;
  /**
   * The stored card's answers when this thread's words of this turn first showed: kept here, not in
   * the card, so a card drawn anew (it moved to another list as its write came in) still knows them.
   */
  startSig(thread: string, sig: string): string {
    if (this.startsTurn !== this.turn) { this.starts.clear(); this.startsTurn = this.turn; }
    const was = this.starts.get(thread);
    if (was !== undefined) return was;
    this.starts.set(thread, sig);
    return sig;
  }
  /** The server's count of written turn ends (cards_read) when this thread's words of this turn first showed, kept as startSig is. */
  startRead(thread: string, read: number): number {
    return Number(this.startSig(`${thread}#read`, String(read)));
  }
  subscribe = (cb: () => void): (() => void) => { this.subs.add(cb); return () => { this.subs.delete(cb); }; };
  card = (thread: string): LiveCard | undefined => this.cards.get(thread);
  /** The threads whose words are being written now, sorted, as one string: a snapshot that changes only when the set does. */
  idsKey = (): string => this.ids;
  /**
   * Put the turn's cards: each unchanged card keeps its object, so its readers do not redraw. A card
   * keeps the time its words were first put (`at`, read by the card as the answer's time: card-live-thread.ts).
   */
  put(next: LiveCards, now = Date.now()): void {
    const merged = new Map<string, LiveCard>();
    let changed = next.size !== this.cards.size;
    for (const [k, v] of next) {
      const was = this.cards.get(k);
      const keep = was && was.words === v.words && was.writing === v.writing && sameLine(was.line, v.line);
      merged.set(k, keep ? was : { ...v, at: was?.at ?? new Date(now).toISOString() });
      if (!keep) changed = true;
    }
    if (!changed) return;
    this.cards = merged.size ? merged : NONE;
    this.ids = [...merged.values()].filter((c) => c.writing).map((c) => c.thread).sort().join(' ');
    for (const cb of [...this.subs]) cb();
  }
}

const sameLine = (a: LiveCard['line'], b: LiveCard['line']): boolean => a?.state === b?.state && a?.latest === b?.latest;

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

/** A thread's live state as the card reads it: still being written, since when, whether its words are bare holding words' length, and what its end line said once it came. */
export interface LiveFor { writing: boolean; at: string; bare: boolean; line?: LiveCard['line'] }

/**
 * Whether thread `t` shows live words now, and whether they are still being written: the card's
 * own slice (its turn, when its words began, and its end line), never its words, so a delta does
 * not redraw the card. Null once the stored card took their place (storedTookOver).
 */
export function useLiveFor(t: OrgThread): LiveFor | null {
  const { store, sid } = useContext(CardStreamContext);
  const slice = useSyncExternalStore(store?.subscribe ?? noSub, () => { const c = cardOf(store, t); return c ? JSON.stringify([store!.turn, c.writing, c.at ?? '', c.bare, c.line ?? null]) : ''; });
  const live = useMemo((): LiveFor | null => {
    if (!slice) return null;
    const [, writing, at, bare, line] = JSON.parse(slice) as [number, boolean, string, boolean, LiveCard['line'] | null];
    return { writing, at, bare, ...(line ? { line } : {}) };
  }, [slice]);
  if (!live || !store) return null;
  const { sig, read } = noteStart(store, t, sid);
  return storedTookOver(live, store.startSig(t.id, sig), sig, store.startRead(t.id, read), read) ? null : live;
}

/**
 * What thread `t`'s stored card answers with now, kept as its start if its words of this turn have
 * none yet (LiveStore.startSig: the first one wins). The list notes the start of every thread whose
 * words begin (useLiftedLive), so a card drawn only after the write (it was in a fold not opened
 * while written) never takes the stored answer for its start and keeps the words beside it: drawn
 * twice for END_WAIT_MS (2026-12-10, card-stream-onscreen.spec.ts).
 */
function noteStart(store: LiveStore, t: OrgThread, sid: string | undefined): { sig: string; read: number } {
  const sig = answerSig(t);
  const read = cardsReadOf(t, sid);
  store.startSig(t.id, sig);
  store.startRead(t.id, read);
  return { sig, read };
}

/**
 * The threads a list draws lifted at its top (nextLift): the ones being written that it keeps out
 * of sight, through the list's own hold (`reading`: useThreadsHold), each staying LIFT_READ_MS
 * once its words are done. `inSight`: the list draws it where it is now (or it is closed). `all`:
 * the list's threads, whose start each one being written keeps (noteStart), drawn or not.
 */
export function useLiftedLive(inSight: (id: string) => boolean, reading: boolean, all: readonly OrgThread[] | null): readonly string[] {
  const { store, sid } = useContext(CardStreamContext);
  const key = useSyncExternalStore(store?.subscribe ?? noSub, () => store?.idsKey() ?? '');
  const [lift, setLift] = useState<LiftState>(NO_LIFT);
  const [, setTick] = useState(0);
  const live = useMemo(() => (key ? key.split(' ') : []), [key]);
  if (store) for (const t of all ?? []) if (live.includes(t.id) || t.was?.some((id) => live.includes(id))) noteStart(store, t, sid);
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
      // What he never reads in the chat (a reply sent back or held for its language, a retried
      // response) is on no card either: the chat's own rule (render-filter.ts neverReadBlocks).
      const unshown = st ? neverReadBlocks(st.blocks, { sentBackMsgIds: sentBackMsgIdsOf(sid), held: heldReplies(st.blocks, st.isStreaming, replyHoldScript()) }) : undefined;
      const r = watchStep(w, st, sessionStatusStore.getStatus(sid)?.process_status, Date.now(), unshown);
      w = r.w;
      if (r.newTurn) { store.turn++; if (drop) { clearTimeout(drop); drop = null; } }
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
