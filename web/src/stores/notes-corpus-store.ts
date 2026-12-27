/**
 * Vault-wide corpora the notes editor wants on every open: the flat note list
 * (wiki-link autocomplete; ~290 KB for a real vault) and the tag counts (#tag
 * autocomplete). Both are properties of the VAULT, not of the note being opened,
 * yet the editor shell used to refetch both on every note switch, and twice per
 * switch (once when the doc key changed, once when the panel remounted with the
 * loaded content). On a 1,900-note vault that was ~600 KB of JSON per click,
 * competing for the browser's six connections with the content fetch the user
 * was actually waiting on.
 *
 * Here each corpus is fetched once per page lifetime and then kept current from
 * the server's own change signals: `notes:tree-changed` (a note appeared, moved
 * or vanished) refreshes the list; `notes:updated` (a note was saved, so its
 * title or tags may have changed) refreshes both, debounced past the server's
 * index reconcile; `notes:index-ready` (the server's index is whole again: a list read before it
 * has file names for titles) refreshes both at once. A WebSocket reconnect refreshes both, since
 * events were missed while it was down. Readers always see the last good value while a
 * refresh is in flight (stale-while-revalidate); nothing ever blocks on it. Whoever would make a note
 * because the list lacks it asks `listIsCurrent` first: from the moment the socket went down until that
 * refresh is answered, a note that came meanwhile is not in it.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { wsClient } from '@/api/ws';
import { askUntilAnswered } from '@/api/notes-index-state';
import { fetchNotesList, fetchTags, type CorpusFetchOptions, type NotesList, type NotesListFetchOptions, type TagCount } from '@/api/notes-v2';

/** A save's index reconcile lands ~300 ms after the `notes:updated` event; wait it out, and coalesce autosave bursts. */
const UPDATED_REFRESH_DEBOUNCE_MS = 1500;

class Corpus<T, O extends CorpusFetchOptions = CorpusFetchOptions> {
  private value: T | null = null;
  private inflight: Promise<T> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  /** Someone asked for it, though it may have had no answer. */
  private wanted = false;
  /** A refresh had no answer yet: the value held may be an old one. */
  private stale = false;
  private renewing: AbortController | null = null;
  private unanswered: O | null = null;
  /** How often the page was out of touch with the server, now and when the value held was asked for. */
  private gaps = 0;
  private gapsAtAsk = 0;

  constructor(private readonly load: (opts?: O) => Promise<T>) {}

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  get = (): T | null => this.value;

  /** Fetch once; later calls return the cached value without a request. */
  ensure(opts?: O): Promise<T> {
    if (this.value && !this.stale) return Promise.resolve(this.value);
    return this.refetch(opts);
  }

  /** Re-fetch now (single-flight), keeping the old value visible until the new one lands. */
  refetch(opts?: O): Promise<T> {
    this.wanted = true;
    if (this.inflight) return this.inflight;
    const { gaps } = this;
    const mine = this.load(opts)
      .then((v) => {
        if (this.inflight !== mine) return v; // reset meanwhile
        this.value = v;
        this.gapsAtAsk = gaps;
        this.stale = false;
        this.notify();
        return v;
      })
      .finally(() => { if (this.inflight === mine) this.inflight = null; });
    this.inflight = mine;
    return mine;
  }

  /**
   * A new value now: past a request already out, which may have been answered before the change, and
   * asked again until it is answered for as long as anyone reads it.
   */
  renew(opts?: O): void {
    this.renewing?.abort();
    const ac = this.renewing = new AbortController();
    // What a renewal not answered yet was asked with still holds (a pressed link's scan).
    const all = this.unanswered = { ...this.unanswered, ...opts } as O;
    this.stale = this.value !== null;
    let first = true;
    const ask = async (): Promise<T> => {
      if (first) await this.inflight?.catch(() => {});
      else if (!this.listeners.size) ac.abort(); // the next reader asks (stale)
      first = false;
      if (ac.signal.aborted) throw new DOMException('no longer wanted', 'AbortError');
      return this.refetch(all);
    };
    void askUntilAnswered(ask, { signal: ac.signal }).then(() => { if (this.renewing === ac) this.unanswered = null; }).catch(() => {});
  }

  /** The page is, or was, out of touch with the server: what came meanwhile is not in the value held. Nothing drawn changes by it. */
  outOfTouch(): void { this.gaps += 1; }
  get missedSome(): boolean { return this.gapsAtAsk !== this.gaps; }

  /** Renew a little later, coalescing a burst of change events into one request. */
  scheduleRefresh(delayMs: number): void {
    if (!this.wanted) return; // nobody has asked yet; the first reader fetches fresh
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.renew({ priority: 'low' } as O);
    }, delayMs);
  }

  private lastRecheck = 0;
  /**
   * A reader found a name the list does not have: after a bulk write (an import, an organize run)
   * the list may still lag the vault's index, so look again a little later, at most once per
   * `windowMs`.
   */
  recheck(delayMs = 2500, windowMs = 15_000): void {
    const now = Date.now();
    if (now - this.lastRecheck < windowMs) return;
    this.lastRecheck = now;
    this.scheduleRefresh(delayMs);
  }

  /** Test hook: forget everything. */
  reset(): void {
    this.value = null;
    this.wanted = this.stale = false;
    this.renewing?.abort();
    this.unanswered = null;
    this.gapsAtAsk = this.gaps;
    this.lastRecheck = 0;
    this.inflight = null;
    if (this.refreshTimer) { clearTimeout(this.refreshTimer); this.refreshTimer = null; }
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}

export const notesListCorpus = new Corpus<NotesList, NotesListFetchOptions>((opts) => fetchNotesList(opts));
export const noteTagsCorpus = new Corpus<TagCount[]>((opts) => fetchTags(opts));

/** The list again, once the server has looked for files changed while it was down: for a name it lacks that someone wants opened or made. */
export const renewListAfterScan = (): void => notesListCorpus.renew({ scanned: true });

/**
 * Whether a whole list held may say now that no note has a name. `answered`: it came since that was asked,
 * so it needs no connection; one held before is only as of now while the page would hear of a new note.
 */
export const listIsCurrent = (answered = false): boolean => !notesListCorpus.missedSome && (answered || wsClient.state === 'connected');

let wired = false;
/** Subscribe the corpora to the server's change signals. Idempotent; runs on first use. */
export function wireNotesCorpusEvents(): void {
  if (wired) return;
  wired = true;
  wsClient.onEvent('notes:tree-changed', () => {
    notesListCorpus.scheduleRefresh(UPDATED_REFRESH_DEBOUNCE_MS);
  });
  wsClient.onEvent('notes:updated', () => {
    notesListCorpus.scheduleRefresh(UPDATED_REFRESH_DEBOUNCE_MS);
    noteTagsCorpus.scheduleRefresh(UPDATED_REFRESH_DEBOUNCE_MS);
  });
  wsClient.onEvent('notes:index-ready', () => {
    notesListCorpus.scheduleRefresh(0);
    noteTagsCorpus.scheduleRefresh(0);
  });
  // Events were missed while the socket was down: refresh what someone holds.
  const backInTouch = () => {
    notesListCorpus.outOfTouch();
    notesListCorpus.scheduleRefresh(0);
    noteTagsCorpus.scheduleRefresh(0);
  };
  let wasConnected = wsClient.state === 'connected';
  wsClient.onConnectionChange((state) => {
    const connected = state === 'connected';
    if (connected && !wasConnected) backInTouch();
    else if (!connected && wasConnected) notesListCorpus.outOfTouch();
    wasConnected = connected;
  });
  // Back in front after a sleep: the socket said nothing for long, and may be dead though it is not closed.
  wsClient.onEvent('_ws:reconnected', (data) => { if ((data as { early?: boolean } | null)?.early) backInTouch(); });
}

/** Before the first list came: it cannot say that a note is not there. */
export const NO_NOTES_LIST_YET: NotesList = { notes: [], unfinished: 'indexing' };
const EMPTY_TAGS: TagCount[] = [];

/** The vault's note list, cached for the page lifetime. `enabled` false = never fetch. */
export function useNotesListCorpus(enabled: boolean): NotesList {
  const value = useSyncExternalStore(notesListCorpus.subscribe, notesListCorpus.get, notesListCorpus.get);
  useEffect(() => {
    if (!enabled) return undefined;
    wireNotesCorpusEvents();
    const ac = new AbortController();
    void askUntilAnswered(() => notesListCorpus.ensure(), { signal: ac.signal }).catch(() => {});
    return () => ac.abort();
  }, [enabled]);
  return value ?? NO_NOTES_LIST_YET;
}

/** The vault's tag counts, cached for the page lifetime. `enabled` false = never fetch. */
export function useNoteTagsCorpus(enabled: boolean): TagCount[] {
  const value = useSyncExternalStore(noteTagsCorpus.subscribe, noteTagsCorpus.get, noteTagsCorpus.get);
  useEffect(() => {
    if (!enabled) return undefined;
    wireNotesCorpusEvents();
    // The list comes from the notes' files; the tags are the index's, so they wait for a build of it.
    const ac = new AbortController();
    void askUntilAnswered(() => noteTagsCorpus.ensure(), { signal: ac.signal }).catch(() => {});
    return () => ac.abort();
  }, [enabled]);
  return value ?? EMPTY_TAGS;
}

/**
 * Warm both corpora while the user is elsewhere (low priority: waits for a free
 * connection). The first note the user opens then has its autocomplete corpora
 * already in memory.
 */
export function prefetchNotesCorpora(): void {
  wireNotesCorpusEvents();
  void notesListCorpus.ensure({ priority: 'low' }).catch(() => {});
  void noteTagsCorpus.ensure({ priority: 'low' }).catch(() => {});
}
