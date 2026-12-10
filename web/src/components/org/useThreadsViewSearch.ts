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
 *   words stay, and Back to results (or more typing) brings them back.
 * - His list never jumps: every way the search ends (Esc, the clear key, the magnifier again, the
 *   words emptied) goes through `change`, which reads where the list stands as the search starts
 *   covering it (the field opening, the words coming) and puts it back as it ends: each card on
 *   screen at the same y again (threads-search-place.ts), once the list is drawn back (after a hit
 *   he opened and Results too, as clearing always did). Places are the node's own: another node's
 *   view never gets them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { searchThreadRows, type ThreadSearchAnswer } from '@/api/thread-search';
import type { ThreadHitRow } from '@/components/tasks/thread-search-hits';
import type { ThreadBadge } from './thread-badge';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { SEARCH_DEBOUNCE_MS } from '@/hooks/useTaskSearch';
import { log } from '@/utils/log';
import { usePageViewOf } from '@/utils/view-memory';
import { useOpenThread } from './open-thread';
import { useThreadHitStates } from './thread-hit-states';
import { THREADS_SEARCH_CLOSED, hitListedHere, isThreadsSearchKept, keepListedHere, threadsScopeNote, threadsViewScopeOf, type ThreadsViewSearchKept } from './threads-view-search';
import { placeOf, restorePlace, type ListPlace } from './threads-search-place';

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

/** `nodeId`: the task whose Threads the view draws (none yet: no key). */
export function useThreadsViewSearch(nodeId: string | undefined, threads: readonly OrgThread[] | null): ThreadsViewSearch {
  const node = nodeId ?? '';
  const on = useExperimental('threads_search') && !!node;
  const [kept, setKept] = usePageViewOf('org', 'threads.search', node, THREADS_SEARCH_CLOSED, isThreadsSearchKept);
  /** The last answer, the view and the request it answers (another view's never shows here). */
  const [got, setGot] = useState<{ node: string; key: string; q: string; within: string; answer: ThreadSearchAnswer } | null>(null);
  const [failed, setFailed] = useState(false);
  const [hitCard, setHitCard] = useState<string | null>(null);
  const [retries, setRetries] = useState(0);
  const keyRef = useRef<HTMLButtonElement | null>(null);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  /** Where this node's list stood as the field opened and as the words came (see `change`). */
  const placeAt = useRef<{ node: string; open: ListPlace | null; words: ListPlace | null }>({ node: '', open: null, words: null });
  /** The place the list is owed once it is drawn back (the layout effect below). */
  const owed = useRef<{ node: string; open: boolean; words: boolean; place: ListPlace } | null>(null);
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
   * The one way the field opens, gets words, loses them or closes: where the list stood is read as
   * the search starts covering it (the field opening, the words coming) and owed back as it ends
   * (the words going: where they came; the field closing: where it opened), the list put back once
   * the render that ends it is drawn (the layout effect below).
   */
  const change = (next: ThreadsViewSearchKept | ((k: ThreadsViewSearchKept) => ThreadsViewSearchKept)) => {
    const now = typeof next === 'function' ? next(kept) : next;
    const scroller = scrollerOf(hostRef.current);
    if (placeAt.current.node !== node) placeAt.current = { node, open: null, words: null };
    const at = placeAt.current;
    const was = { open: kept.open, words: kept.open && !!kept.q.trim() };
    const will = { open: now.open, words: now.open && !!now.q.trim() };
    if (scroller) {
      if (!was.open && will.open) at.open = placeOf(scroller);
      if (!was.words && will.words) at.words = placeOf(scroller);
      const place = was.open && !will.open ? at.open : was.words && !will.words ? at.words : null;
      if (place) owed.current = { node, open: will.open, words: will.words, place };
    }
    if (!will.words) at.words = null;
    if (!will.open) at.open = null;
    setKept(now);
  };

  // The list owed its place is put back by the render that ended the search (the field gone, or the
  // hits), after its own layout and the list's hold (a child's layout effect runs first), before it
  // is painted. A render of anything else in between waits.
  useLayoutEffect(() => {
    const due = owed.current;
    if (!due) return;
    if (due.node !== node) { owed.current = null; return; }
    if (due.open !== open || due.words !== (open && !!q)) return;
    owed.current = null;
    const scroller = scrollerOf(hostRef.current);
    if (scroller) restorePlace(scroller, due.place);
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
    if (hitListedHere(row, node, threads)) {
      setHitCard(row.threadId);
      openThread(row.node, row.threadId, node);
      return;
    }
    // Another agent's thread (All agents): it opens where it is kept, as Home's hit does.
    openThread(row.node, row.threadId);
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
