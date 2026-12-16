/**
 * The search of one agent's Threads view (experiment threads_search; model: threads-view-search.ts,
 * drawn by ThreadsViewSearch.tsx). One controller per view: its bar's key, its field row and the
 * hits over its list all read it.
 *
 * - Off a phone layout the field always shows (threads-view-search.ts searchFieldOpen; 2026-12-16,
 *   the user: "the search bar should always show at the top"): no key, nothing to open or close, and
 *   it never takes the focus by itself, over a view with no thread too (All agents still finds
 *   other agents' threads from there). On a phone its key opens it.
 * - What he typed, whether the field is open and All agents are a page view per node (view-memory.ts),
 *   so a reload or another page and back finds the search as he left it. All agents is off each time
 *   the field opens, and off a phone each time its words go.
 * - The request is the live thread search (api/thread-search.ts), its scope the view's own
 *   (`within=`) unless All agents is on, after Home's pause (SEARCH_DEBOUNCE_MS). The last answer
 *   stays drawn until the next one comes (no "Searching" between keystrokes; the field's ring says a
 *   request runs). A failed one is said in place with a Retry. With All agents off only the rows the
 *   view lists are kept (keepListedHere: a server that ignores the scope answers every agent's).
 *   The last answer and a failure go with the words: the next words never start under them.
 * - Where the cards list draws, the hits this view holds are its thread cards, in the answer's order
 *   (`found`, threads-view-search.ts foundHitsOf; drawn by threads-found.tsx), and only another
 *   agent's hit is a row, opening where it is kept. There the hits cover the list only once the
 *   first answer (or a failure) for the words came: until then the list stays on screen and his to
 *   use, the field's ring says a request runs, and off a phone the hits' head line comes with them,
 *   so nothing moves at the first keystroke. A list not read yet is never covered (it shows its own
 *   loading or error).
 * - A jump to a thread from outside the search (a chat's thread line, a card's parent link, the top
 *   card's "read whole": thread-focus.ts outsideAskSeq) while the cards list's search holds words
 *   ends it, so the card it asked for shows. That ending owes the list no place: the jump's own
 *   scroll places it.
 * - On the new screen (threads_request_view) every hit is a row, and one listed in this view opens
 *   here (open-thread.ts `here`): the hits step aside, the words stay, and Back to results (or more
 *   typing) brings them back. The ask names the hit's request, so the screen opens that thread's page
 *   at it through its own jump (OrgRequestView.tsx); the page stands in place of the list until the
 *   search ends, and then gives the list back where it stood as the words came
 *   (threads-search-place.ts showHitPage).
 * - His list never jumps: every way the search ends (Esc, the clear key, the words emptied, on a
 *   phone the magnifier with no words) goes through `change`, which has every mounted view of the node note
 *   its own place before the search changes (threads-search-place.ts): where the list stood as the
 *   words came when the hits stood over it, else where it stands as the search ends (his own
 *   scrolling kept), and puts it back once the list is drawn again: each card at that y, moved up
 *   only by what opening the field moved it down. Places are the node's own: another node's view
 *   never gets them.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { searchThreadRows, type ThreadSearchAnswer } from '@/api/thread-search';
import type { ThreadHitRow } from '@/components/tasks/thread-search-hits';
import type { ThreadBadge } from './thread-badge';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { tellKeepersMoved } from '@/hooks/scroll-jump';
import { SEARCH_DEBOUNCE_MS } from '@/hooks/useTaskSearch';
import { log } from '@/utils/log';
import { usePageViewOf } from '@/utils/view-memory';
import { useOpenThread } from './open-thread';
import { dropSearchAsk, outsideAskSeq, useThreadFocusTick } from './thread-focus';
import { useThreadHitStates } from './thread-hit-states';
import { THREADS_SEARCH_CLOSED, foundCountLine, foundHitsOf, hitListedHere, isThreadsSearchKept, keepListedHere, keptWithWords, searchFieldOpen, threadsScopeNote, threadsViewScopeOf, type FoundHits, type ThreadsViewSearchKept } from './threads-view-search';
import { hitPageShown, leaveHitPages, movedSince, noteSearchPlaces, placeOf, placeOwed, restorePlace, searchEnds, searchStepOf, tellIfMoved, watchSearchPlace, type ListPlace } from './threads-search-place';

export interface ThreadsViewSearch {
  /** The experiment is on. */
  on: boolean;
  /** The field shows (off a phone layout, always). */
  open: boolean;
  /** The field always shows (not a phone layout): no key is drawn, and there is nothing to close. */
  always: boolean;
  query: string;
  allAgents: boolean;
  /**
   * The hits cover the list: the field holds words and no hit's card is on show; where the cards
   * list draws, only once the first answer (or a failure) for the words came and its threads are read.
   */
  showHits: boolean;
  /** The hits' head line (the count, Results, All agents) shows: on a phone with the field; off it with the words, and where the cards list draws, with the hits. */
  head: boolean;
  /** A hit's card is on show, the words kept: Back to results is offered. */
  fromHit: boolean;
  /** The last answer (kept while the next request runs); null before the first, or after a failure. */
  answer: ThreadSearchAnswer | null;
  /** The words `answer` answers (the field may hold newer ones while their request runs). */
  answerQuery: string;
  /** The cards list draws (threads_request_view off): the hits this view holds are its thread cards, not rows. */
  asCards: boolean;
  /**
   * With `asCards`: the answer's hits as this view's thread cards and the rows of other agents
   * (foundHitsOf); null until an answer and the view's threads are both read.
   */
  found: FoundHits | null;
  /** How many threads the hits show for the words (0 with no answer), and whether the answer says more match than it holds. */
  count: number;
  more: boolean;
  /** The head line's words for them ("5 threads, 2 in other agents"), '' with no hit. */
  countLine: string;
  /** A request for what the field holds now is still running. */
  busy: boolean;
  failed: boolean;
  /** The hits' head line's note on where it looks (a scope cut to the node alone), else ''. */
  scopeNote: string;
  /** Where each listed thread stands, as its card says (thread-hit-states.ts), for its hit row. */
  states: ReadonlyMap<string, ThreadBadge> | undefined;
  keyRef: RefObject<HTMLButtonElement | null>;
  fieldRef: RefObject<HTMLInputElement | null>;
  hostRef: RefObject<HTMLDivElement | null>;
  openField: () => void;
  close: () => void;
  setQuery: (q: string) => void;
  setAllAgents: (on: boolean) => void;
  retry: () => void;
  openHit: (row: ThreadHitRow) => void;
  backToHits: () => void;
}

/** The list's scroller: the host's first child (ThreadsSearchHost wraps the view's own scroller). */
const scrollerOf = (host: HTMLDivElement | null): HTMLElement | null => (host?.firstElementChild as HTMLElement | null) ?? null;

/** The node's search as every view of it keeps it (a page view per node, view-memory.ts). */
const useKeptSearch = (node: string) => usePageViewOf('org', 'threads.search', node, THREADS_SEARCH_CLOSED, isThreadsSearchKept);

/**
 * `node`'s search holds words now, for a view that keeps what one of its hits opened (OrgRequestView.tsx
 * hitPage): a search that ended while that view was not mounted leaves nothing of it behind.
 */
export function useThreadsSearchHolds(node: string): boolean {
  const on = useExperimental('threads_search') && !!node;
  const phone = usePhoneLayout();
  const [kept] = useKeptSearch(node);
  return on && searchStepOf(kept, phone).words;
}

/** `nodeId`: the task whose Threads the view draws (none yet: no key). */
export function useThreadsViewSearch(nodeId: string | undefined, threads: readonly OrgThread[] | null): ThreadsViewSearch {
  const node = nodeId ?? '';
  const on = useExperimental('threads_search') && !!node;
  // The cards list draws its hits as cards; the new screen keeps rows and a hit's page.
  const asCards = !useExperimental('threads_request_view');
  const phone = usePhoneLayout();
  const [kept, setKept] = useKeptSearch(node);
  /** The last answer, the view and the request it answers (another view's never shows here). */
  const [got, setGot] = useState<{ node: string; key: string; q: string; within: string; answer: ThreadSearchAnswer } | null>(null);
  const [failed, setFailed] = useState(false);
  const [hitCard, setHitCard] = useState<string | null>(null);
  const [retries, setRetries] = useState(0);
  const keyRef = useRef<HTMLButtonElement | null>(null);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  /**
   * This view's places for its node: where the list stood as the field opened (until the open render
   * measured `shift`, how far opening moved it down) and as the words came (see `notePlace`).
   */
  const placeAt = useRef<{ node: string; opening: ListPlace | null; shift: number; words: ListPlace | null }>({ node: '', opening: null, shift: 0, words: null });
  /**
   * The place the list is owed once it is drawn back, `shift` px from where it was read, and where it
   * stood as the search ended (`before`, for the keeper: threads-search-place.ts tellIfMoved).
   */
  const owed = useRef<{ node: string; open: boolean; words: boolean; place: ListPlace; shift: number; before: ListPlace } | null>(null);
  /** Whether the field was open in the last render laid out, and for which node. */
  const drawnOpen = useRef<{ node: string; open: boolean } | null>(null);
  const openThread = useOpenThread();
  /** The list as it is now, for the answer that lands after it changed. */
  const threadsNow = useRef(threads);
  threadsNow.current = threads;

  const open = on && searchFieldOpen(kept, phone);
  const q = open ? kept.q.trim() : '';
  const { scope, cut } = threadsViewScopeOf(node, threads);
  const scopeKey = scope.join(',');
  const within = kept.all ? '' : scopeKey;
  /** The request the field asks for now. */
  const askKey = `${q}\u0000${within}\u0000${retries}`;

  // An answer of another scope (All agents just switched) never shows: its rows would open the wrong
  // agent's threads. Only more typing in one scope keeps the last answer up.
  const answer = got && got.node === node && got.within === within ? got.answer : null;
  const answerQuery = answer ? got!.q : q;
  const busy = !!q && !failed && got?.key !== askKey;
  /** An answer or a failure came for the words the field holds, in any scope (All agents switched keeps the hits up). */
  const landed = failed || got?.node === node;
  // Where the cards list draws, the hits cover the list only from then on, over threads that are read.
  const showHits = open && !!q && hitCard === null && (!asCards || (landed && threads !== null));
  const head = open && (phone || (asCards ? showHits : !!q));
  /** Whether the hits cover the list now, for the place noted as the search changes. */
  const coveredNow = useRef(showHits);
  coveredNow.current = showHits;
  const states = useThreadHitStates(node, threads, showHits && !asCards);
  // Made again only when an answer lands or the view's threads are read again, never per keystroke:
  // the found cards are drawn from it (threads-found.tsx).
  const found = useMemo(() => (asCards && answer && threads ? foundHitsOf(answer.rows, node, threads) : null), [asCards, answer, node, threads]);
  // What the hits show: as cards, the hits this view holds and other agents'; else every row of the answer.
  const count = asCards ? (found ? found.cards.length + found.others.length : 0) : answer?.rows.length ?? 0;
  // The answer's own word: a hit left out here (its thread gone from the view) does not take it back.
  const more = !!answer?.more;

  /**
   * The hits are about to cover a list that stayed his while the first answer was on its way (the
   * cards list): its place is read again, before the cover and the head line above it are drawn, so
   * a scroll of his in that time is the place the search's end gives back.
   */
  const noteCover = () => {
    const at = placeAt.current;
    const scroller = scrollerOf(hostRef.current);
    if (asCards && !coveredNow.current && scroller && at.node === node && at.words) at.words = placeOf(scroller);
  };
  const cover = useRef(noteCover);
  cover.current = noteCover;

  // The request: after Home's pause, its scope the view's own unless All agents is on. Nothing is
  // cleared as it starts: the last answer stays until this one lands. The words gone, the last
  // answer and a failure go with them: the next words never start under another search's hits.
  useEffect(() => {
    if (!q) { setGot(null); setFailed(false); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchThreadRows(q, { signal: controller.signal, ...(within ? { within: within.split(',') } : {}) }).then((a) => {
        if (controller.signal.aborted) return;
        cover.current();
        setGot({ node, key: askKey, q, within, answer: within ? keepListedHere(a, node, threadsNow.current) : a });
        setFailed(false);
      }, (err: unknown) => {
        if (controller.signal.aborted) return;
        log.warn('threads', 'threads view search failed', { node, error: err instanceof Error ? err.message : String(err) });
        cover.current();
        setGot(null);
        setFailed(true);
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [q, within, retries, node, askKey]);

  // The list under the hits is out of reach while they cover it (keyboard and screen reader alike).
  // Only while the experiment is on: off, nothing of the search touches the list.
  useEffect(() => {
    if (!on) return;
    const scroller = scrollerOf(hostRef.current);
    if (!scroller) return;
    scroller.inert = showHits;
    return () => { scroller.inert = false; };
  }, [on, showHits]);

  /**
   * This view notes its own place as the node's search changes, whichever view changed it (both
   * share it): read as the field opens and as the words come, and owed back as the search ends (the
   * words going, the field closing), where placeOwed says. Called before the change is drawn.
   * `jump`: the search gives way to a jump to a thread, which owes the list no place.
   */
  const notePlace = (was: ThreadsViewSearchKept, will: ThreadsViewSearchKept, jump: boolean) => {
    const scroller = scrollerOf(hostRef.current);
    if (placeAt.current.node !== node) placeAt.current = { node, opening: null, shift: 0, words: null };
    const at = placeAt.current;
    const a = searchStepOf(was, phone);
    const b = searchStepOf(will, phone);
    if (scroller) {
      if (!a.open && b.open) { at.opening = placeOf(scroller); at.shift = 0; }
      if (!a.words && b.words) at.words = placeOf(scroller);
      // A hit's page of the new screen in place of the list: the list is not on screen, as under the hits.
      // A jump places the list itself: its ending owes nothing.
      const owe = jump ? null : placeOwed(a, b, coveredNow.current || hitPageShown(node));
      const now = owe ? placeOf(scroller) : null;
      const place = owe === 'words' ? at.words ?? now : now;
      if (place && now) owed.current = { node, open: b.open, words: b.words, place, shift: b.open ? 0 : -at.shift, before: now };
    }
    if (jump) owed.current = null;
    if (!b.words) at.words = null;
    if (!b.open) { at.opening = null; at.shift = 0; }
  };
  const noter = useRef(notePlace);
  noter.current = notePlace;
  useLayoutEffect(() => watchSearchPlace(node, noter), [node]);

  /** The one way the field opens, gets words, loses them or closes: every view of the node notes its place first (`jump`: notePlace). */
  const change = (next: ThreadsViewSearchKept | ((k: ThreadsViewSearchKept) => ThreadsViewSearchKept), jump = false) => {
    const now = typeof next === 'function' ? next(kept) : next;
    noteSearchPlaces(node, kept, now, jump);
    // The list comes back in the render that ends the search, so its place is put back on it; a hit
    // no view took yet goes with the search.
    if (searchEnds(searchStepOf(kept, phone), searchStepOf(now, phone))) { dropSearchAsk(node); leaveHitPages(node); }
    setKept(now);
  };

  // After the list's own hold (a child's layout effect runs first), before paint: the render that
  // opened the field measures how far that moved the list; the render that ended the search (the
  // field gone, or the hits) puts the list back where it is owed. A render of anything else waits.
  // Each tells the list's keeper to read its place again only when the cards moved inside its box
  // (tellIfMoved: Threads only, where the field's row takes the view's top padding), after any write.
  useLayoutEffect(() => {
    const scroller = scrollerOf(hostRef.current);
    const at = placeAt.current;
    const was = drawnOpen.current;
    drawnOpen.current = { node, open };
    let told = false;
    if (at.node === node && at.opening && open) {
      if (scroller) { at.shift = movedSince(scroller, at.opening); tellIfMoved(scroller, at.opening); }
      at.opening = null;
      told = true;
    }
    const due = owed.current;
    if (due && due.node !== node) owed.current = null;
    else if (due && due.open === open && due.words === (open && !!q)) {
      owed.current = null;
      told = true;
      if (scroller) restorePlace(scroller, due.place, due.shift, due.before);
    }
    // The field came or went with no change() (the experiment switched while the field was kept open,
    // the window crossed a phone's width): nothing read a place before it was drawn, so there is
    // nothing to put back or measure against. The keeper reads its place again from the layout now
    // instead of pulling the list to one read inside the field (where nothing moved inside the box,
    // that reads the same place again: no move).
    if (!told && scroller && was?.node === node && was.open !== open) tellKeepersMoved(scroller);
  });

  // A jump to a thread from outside the search while the cards list's search holds words: the words
  // go, so the card it asked for shows, not the found cards over it. Once per ask, on the search as
  // it is then; an ask still kept as this view mounts counts too (the click that opened the view).
  const askTick = useThreadFocusTick();
  const jumpSeen = useRef(0);
  useEffect(() => {
    const seq = outsideAskSeq(node);
    if (seq <= jumpSeen.current) return;
    jumpSeen.current = seq;
    if (asCards && q) change((k) => keptWithWords(k, '', phone), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask, on the search as it is then
  }, [askTick, node]);

  // Focus in the field as it opens: pressing the key is asking to type (a reload that finds it open
  // leaves focus where the page puts it).
  const openField = useLeanCallback(() => {
    setHitCard(null);
    change({ open: true, q: '', all: false });
    requestAnimationFrame(() => fieldRef.current?.focus({ preventScroll: true }));
  }, [kept, node, setKept]);

  const close = useLeanCallback(() => {
    // The words go with the field, and the last answer with them (the request's effect).
    change(THREADS_SEARCH_CLOSED);
    setHitCard(null);
    requestAnimationFrame(() => keyRef.current?.focus({ preventScroll: true }));
  }, [kept, node, setKept]);

  const setQuery = useLeanCallback((next: string) => {
    change((k) => keptWithWords(k, next, phone));
    setHitCard(null);
  }, [kept, node, setKept, phone]);

  const setAllAgents = useLeanCallback((all: boolean) => {
    setHitCard(null);
    change((k) => ({ ...k, all }));
  }, [kept, node, setKept]);

  const retry = useLeanCallback(() => setRetries((n) => n + 1), []);

  const openHit = useLeanCallback((row: ThreadHitRow) => {
    const no = row.req !== undefined ? { no: row.req } : {};
    if (hitListedHere(row, node, threads)) {
      setHitCard(row.threadId);
      openThread(row.node, row.threadId, node, { ...no, search: true });
      return;
    }
    // Another agent's thread (All agents): it opens where it is kept, as Home's hit does.
    openThread(row.node, row.threadId, undefined, no);
  }, [node, threads, openThread]);

  const backToHits = useLeanCallback(() => {
    setHitCard(null);
    fieldRef.current?.focus({ preventScroll: true });
  }, []);

  return {
    on, open, always: on && !phone, query: open ? kept.q : '', allAgents: open && kept.all, showHits, head, fromHit: open && !!q && hitCard !== null,
    answer, answerQuery, asCards, found, count, more, countLine: q ? foundCountLine(count, found?.others.length ?? 0, more) : '', busy, failed, scopeNote: open ? threadsScopeNote(kept.all, cut) : '', states, keyRef, fieldRef, hostRef, openField, close, setQuery, setAllAgents, retry, openHit, backToHits,
  };
}
