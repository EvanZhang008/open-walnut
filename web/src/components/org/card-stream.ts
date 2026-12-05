/**
 * A thread's card shows its reply as it is written (experiment threads_card_stream; 2026-12-04, the
 * user: "the chat streams, but a thread's card has to wait until the whole reply has ended"). A
 * session opens each thread's words with an opening line (src/lib/card-tag.ts CARD_OPEN_FORM); the
 * words between it and the thread's own line are that card (src/lib/card-pairs.ts).
 *
 *   session:text-delta --> session-cache (the chat panel tracks the session already)
 *         |  a delta schedules one read (STREAM_READ_MS); a second's tick reads too, so a stream
 *         |  seeded from the server's snapshot (a reload) shows without a new delta
 *         v
 *   getStreamState(sid): the live turn's main-lane text blocks, each one message
 *         v
 *   cardStreamParts (src/lib/card-stream.ts, the server's own pair rule) per message, newest wins
 *         v
 *   CardStreamContext (the surfaces that hold the session: SessionThreadsPane, ThreadsOnlyView,
 *   TopThread) -> ThreadCard's live words (thread-reply-entries.tsx ThreadReplyLive); OrgThreads lifts a thread being
 *   written into sight
 *
 * Nothing is written to the thread store and no route is polled: every read is of this page's own
 * stream cache. The words stay after the turn ends until the stored card holds them (storedHolds:
 * the card swaps in place, no doubled text), at most GRACE_MS (a stop, a status answer that wrote
 * other words); an error turn clears them at once (the server writes no card for it); a reload
 * starts from the server's snapshot (still writing: the words come back; ended: none).
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getStreamState, trackSession } from '@/cache/session-cache';
import { wsClient } from '@/api/ws';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { cardStreamIn, GRACE_MS, liveCardsOf, NONE, STREAM_READ_MS, turnTexts, type LiveCard, type LiveCards } from './card-stream-model';

export { liftedLive, storedHolds, type LiveCard, type LiveCards } from './card-stream-model';

/** What a surface that holds a session's stream provides: the session, and its live cards. */
export interface CardStream { sid?: string; cards: LiveCards }
const NO_STREAM: CardStream = { cards: NONE };
export const CardStreamContext = createContext<CardStream>(NO_STREAM);
/** The live words of this thread, where a surface provides the session's stream. */
export const useLiveCard = (thread: string): LiveCard | undefined => useContext(CardStreamContext).cards.get(thread);
export const useLiveCards = (): LiveCards => useContext(CardStreamContext).cards;
/** The session whose stream the live words come from (their paths open on its machine). */
export const useCardStreamSession = (): string | undefined => useContext(CardStreamContext).sid;

/**
 * The live cards of session `sid`'s reply (none with the experiment off, or no session). Reads the
 * page's stream cache only; never throws.
 */
export function useCardStream(sid: string | undefined): CardStream {
  const on = cardStreamIn(useExperimentalFlags()) && !!sid;
  const [cards, setCards] = useState<LiveCards>(NONE);
  // The live turn's first block, kept while it streams so its end is read from the same place.
  const turn = useRef<{ from: number; endedAt: number | null; seen: boolean }>({ from: 0, endedAt: null, seen: false });
  useEffect(() => {
    setCards(NONE);
    if (!on || !sid) return;
    trackSession(sid);
    turn.current = { from: 0, endedAt: null, seen: false };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const put = (next: LiveCards) => setCards((cur) => (same(cur, next) ? cur : next));
    const read = () => {
      timer = null;
      const s = getStreamState(sid);
      const t = turn.current;
      if (s?.isStreaming) {
        // A new turn: its blocks start at the boundary the cache keeps.
        if (t.endedAt !== null || !t.seen || s.completedLen > t.from) { t.from = s.completedLen; t.endedAt = null; }
        t.seen = true;
        put(liveCardsOf(turnTexts(s, t.from), false));
        return;
      }
      // Ended: the turn's words, read once more, then held until GRACE_MS. One this page never saw stream shows nothing.
      if (t.endedAt === null) {
        t.endedAt = Date.now();
        put(s && t.seen ? liveCardsOf(turnTexts(s, t.from), true) : NONE);
      } else if (Date.now() - t.endedAt > GRACE_MS) put(NONE);
    };
    const soon = (data: unknown) => {
      if ((data as { sessionId?: string })?.sessionId !== sid || timer) return;
      timer = setTimeout(read, STREAM_READ_MS);
    };
    const ended = (data: unknown) => { if ((data as { sessionId?: string })?.sessionId === sid) setTimeout(read, 0); };
    // An error turn writes no card: its words go at once.
    const failed = (data: unknown) => {
      const d = data as { sessionId?: string; retryAt?: string };
      if (d?.sessionId === sid && !d.retryAt) { turn.current.endedAt = 0; put(NONE); }
    };
    const listeners: Array<[string, (data: unknown) => void]> = [['session:text-delta', soon], ['session:result', ended], ['session:error', failed]];
    for (const [name, cb] of listeners) wsClient.onEvent(name, cb);
    read();
    // A stream seeded from the server's snapshot (a reload in the middle) has no delta of its own yet.
    const tick = setInterval(read, 1000);
    return () => { if (timer) clearTimeout(timer); clearInterval(tick); for (const [name, cb] of listeners) wsClient.offEvent(name, cb); };
  }, [on, sid]);
  return useMemo(() => (cards.size && sid ? { sid, cards } : NO_STREAM), [cards, sid]);
}

function same(a: LiveCards, b: LiveCards): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) { const w = b.get(k); if (!w || w.words !== v.words || w.writing !== v.writing) return false; }
  return true;
}

