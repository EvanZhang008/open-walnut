/**
 * The search of one agent's Threads view (experiment threads_search; model: threads-view-search.ts,
 * drawn by ThreadsViewSearch.tsx). One controller per view: its bar's key, its field row and the
 * hits over its list all read it.
 *
 * - What he typed, whether the field is open and All agents are a page view per node (view-memory.ts),
 *   so a reload or another page and back finds the search as he left it. All agents is off each time
 *   the field opens.
 * - The request is the live thread search (api/thread-search.ts), its scope the view's own
 *   (`within=`) unless All agents is on, after Home's pause (SEARCH_DEBOUNCE_MS). The last answer
 *   stays drawn until the next one comes (no "Searching" between keystrokes; the field's ring says a
 *   request runs). A failed one is said in place with a Retry. With All agents off only the rows the
 *   view lists are kept (keepListedHere: a server that ignores the scope answers every agent's).
 * - A hit listed in this view opens its card here (open-thread.ts `here`): the hits step aside, the
 *   words stay, and Back to results (or more typing) brings them back. The ask names the hit's
 *   request, so the new screen (threads_request_view) opens that thread's page at it through its own
 *   jump (OrgRequestView.tsx); the page stands in place of the list until the search ends, and then
 *   gives the list back where it stood as the words came (threads-search-place.ts showHitPage).
 * - His list never jumps: every way the search ends (Esc, the clear key, the magnifier with no
 *   words, the words emptied) goes through `change`, which has every mounted view of the node note
 *   its own place before the search changes (threads-search-place.ts): where the list stood as the
 *   words came when the hits stood over it, else where it stands as the search ends (his own
 *   scrolling kept), and puts it back once the list is drawn again: each card at that y, moved up
 *   only by what opening the field moved it down. Places are the node's own: another node's view
 *   never gets them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { searchThreadRows, type ThreadSearchAnswer } from '@/api/thread-search';
import type { ThreadHitRow } from '@/components/tasks/thread-search-hits';
import type { ThreadBadge } from './thread-badge';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { tellKeepersMoved } from '@/hooks/scroll-jump';
import { SEARCH_DEBOUNCE_MS } from '@/hooks/useTaskSearch';
import { log } from '@/utils/log';
import { usePageViewOf } from '@/utils/view-memory';
import { useOpenThread } from './open-thread';
import { dropSearchAsk } from './thread-focus';
import { useThreadHitStates } from './thread-hit-states';
import { THREADS_SEARCH_CLOSED, hitListedHere, isThreadsSearchKept, keepListedHere, threadsScopeNote, threadsViewScopeOf, type ThreadsViewSearchKept } from './threads-view-search';
import { hitPageShown, leaveHitPages, movedSince, noteSearchPlaces, placeOf, placeOwed, restorePlace, searchEnds, searchStepOf, tellIfMoved, watchSearchPlace, type ListPlace } from './threads-search-place';

export interface ThreadsViewSearch {
  /** The experiment is on: the key is drawn. */
  on: boolean;
  /** The field is open. */
  open: boolean;
  query: string;
  allAgents: boolean;
  /** The hits cover the list (the field holds words and no hit's card is on show). */
  showHits: boolean;
  /** A hit's card is on show, the words kept: Back to results is offered. */
  fromHit: boolean;
  /** The last answer (kept while the next request runs); null before the first, or after a failure. */
  answer: ThreadSearchAnswer | null;
  /** The words `answer` answers (the field may hold newer ones while their request runs). */
  answerQuery: string;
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
  const [kept] = useKeptSearch(node);
  return on && searchStepOf(kept).words;
}

/** `nodeId`: the task whose Threads the view draws (none yet: no key). */
export function useThreadsViewSearch(nodeId: string | undefined, threads: readonly OrgThread[] | null): ThreadsViewSearch {
  const node = nodeId ?? '';
  const on = useExperimental('threads_search') && !!node;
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

  const open = on && kept.open;
  const q = open ? kept.q.trim() : '';
  const { scope, cut } = threadsViewScopeOf(node, threads);
  const scopeKey = scope.join(',');
  const within = kept.all ? '' : scopeKey;
  /** The request the field asks for now. */
  const askKey = `${q}\u0000${within}\u0000${retries}`;

  // The request: after Home's pause, its scope the view's own unless All agents is on. Nothing is
  // cleared as it starts: the last answer stays until this one lands.
  useEffect(() => {
    if (!q) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchThreadRows(q, { signal: controller.signal, ...(within ? { within: within.split(',') } : {}) }).then((a) => {
        if (controller.signal.aborted) return;
        setGot({ node, key: askKey, q, within, answer: within ? keepListedHere(a, node, threadsNow.current) : a });
        setFailed(false);
      }, (err: unknown) => {
        if (controller.signal.aborted) return;
        log.warn('threads', 'threads view search failed', { node, error: err instanceof Error ? err.message : String(err) });
        setGot(null);
        setFailed(true);
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [q, within, retries, node, askKey]);

  // An answer of another scope (All agents just switched) never shows: its rows would open the wrong
  // agent's threads. Only more typing in one scope keeps the last answer up.
  const answer = got && got.node === node && got.within === within ? got.answer : null;
  const answerQuery = answer ? got!.q : q;
  const busy = !!q && !failed && got?.key !== askKey;
  const showHits = open && !!q && hitCard === null;
  /** Whether a hit's card is on show now, for the place noted as the search changes. */
  const hitCardNow = useRef(hitCard);
  hitCardNow.current = hitCard;
  const states = useThreadHitStates(node, threads, showHits);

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
   */
  const notePlace = (was: ThreadsViewSearchKept, will: ThreadsViewSearchKept) => {
    const scroller = scrollerOf(hostRef.current);
    if (placeAt.current.node !== node) placeAt.current = { node, opening: null, shift: 0, words: null };
    const at = placeAt.current;
    const a = searchStepOf(was);
    const b = searchStepOf(will);
    if (scroller) {
      if (!a.open && b.open) { at.opening = placeOf(scroller); at.shift = 0; }
      if (!a.words && b.words) at.words = placeOf(scroller);
      // A hit's page of the new screen in place of the list: the list is not on screen, as under the hits.
      const owe = placeOwed(a, b, hitCardNow.current === null || hitPageShown(node));
      const now = owe ? placeOf(scroller) : null;
      const place = owe === 'words' ? at.words ?? now : now;
      if (place && now) owed.current = { node, open: b.open, words: b.words, place, shift: b.open ? 0 : -at.shift, before: now };
    }
    if (!b.words) at.words = null;
    if (!b.open) { at.opening = null; at.shift = 0; }
  };
  const noter = useRef(notePlace);
  noter.current = notePlace;
  useLayoutEffect(() => watchSearchPlace(node, noter), [node]);

  /** The one way the field opens, gets words, loses them or closes: every view of the node notes its place first. */
  const change = (next: ThreadsViewSearchKept | ((k: ThreadsViewSearchKept) => ThreadsViewSearchKept)) => {
    const now = typeof next === 'function' ? next(kept) : next;
    noteSearchPlaces(node, kept, now);
    // The list comes back in the render that ends the search, so its place is put back on it; a hit
    // no view took yet goes with the search.
    if (searchEnds(searchStepOf(kept), searchStepOf(now))) { dropSearchAsk(node); leaveHitPages(node); }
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
    // The field came or went with no change() (the experiment switched while the field was kept open):
    // nothing read a place before it was drawn, so there is nothing to put back or measure against. The
    // keeper reads its place again from the layout now instead of pulling the list to one read inside
    // the field (where nothing moved inside the box, that reads the same place again: no move).
    if (!told && scroller && was?.node === node && was.open !== open) tellKeepersMoved(scroller);
  });

  // Focus in the field as it opens: pressing the key is asking to type (a reload that finds it open
  // leaves focus where the page puts it).
  const openField = useLeanCallback(() => {
    setHitCard(null);
    change({ open: true, q: '', all: false });
    requestAnimationFrame(() => fieldRef.current?.focus({ preventScroll: true }));
  }, [kept, node, setKept]);

  const close = useLeanCallback(() => {
    change(THREADS_SEARCH_CLOSED);
    setHitCard(null);
    // Opened again, the field starts from nothing: no answer of the last visit shows under new words.
    setGot(null);
    setFailed(false);
    requestAnimationFrame(() => keyRef.current?.focus({ preventScroll: true }));
  }, [kept, node, setKept]);

  const setQuery = useLeanCallback((next: string) => {
    change((k) => ({ ...k, q: next }));
    setHitCard(null);
  }, [kept, node, setKept]);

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
    on, open, query: open ? kept.q : '', allAgents: open && kept.all, showHits, fromHit: open && !!q && hitCard !== null,
    answer, answerQuery, busy, failed, scopeNote: open ? threadsScopeNote(kept.all, cut) : '', states, keyRef, fieldRef, hostRef, openField, close, setQuery, setAllAgents, retry, openHit, backToHits,
  };
}
