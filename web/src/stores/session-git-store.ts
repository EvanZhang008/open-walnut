/**
 * Every session's git glance in this browser (branch, changed files, +/- lines,
 * unpushed commits, the Changed tab's count), shared by the rows and the
 * session panel that show it.
 *
 * Reads are batched: the rows that mount in one frame ask in ONE request
 * (/api/sessions/git-status, up to 50 ids). After that the server pushes each
 * change as `session:git-status`; the rows on screen re-ask every
 * KEEPALIVE_MS while the page is shown (the server re-reads only answers older
 * than that), and a reconnect asks again.
 *
 * A reading says two things, told apart: what the repos hold (useSessionGitGlance),
 * and when that was read (useSessionGitCheckedAt). The keepalive's answer is most
 * often the same reading made again: only its time is new, and only what shows the
 * time hears of it. Told to every row and chip as a new reading, it reached a page
 * that was being switched to at that moment and the whole switch was rendered a
 * second time (React makes a render it has not committed again when a store read
 * in it changes; a chat panel's body ran twice to mount, 6 clicks of 6 in the lab).
 *
 * While a session's Changed tab is open, its chip counts what the tab lists
 * (setTabCount): the two never disagree on screen, even for the moment between
 * the server's new count and the tab's re-read.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { fetchSessionGitGlances, type SessionGitGlance } from '@/api/session-git-status';
import { wsClient, type ConnectionState } from '@/api/ws';
import { isPlaceholderColumnId } from '@/utils/column-ids';
import { log } from '@/utils/log';

const BATCH_DELAY_MS = 60;
const BATCH_MAX = 50;
/** An id read this recently is not asked again by a row mounting. */
const REREAD_MS = 25_000;
/** Shown rows re-ask this often, so an edit made outside a session (an editor, a
 *  commit in a terminal) reaches them within about this; it also keeps the server's
 *  watch alive. The server re-reads only answers older than KEEPALIVE_MAX_AGE_S, and
 *  a running session's rows are pushed on its own tool calls sooner. */
const KEEPALIVE_MS = 30_000;
/** Shorter than KEEPALIVE_MS, so a reading made just before the last ask is not re-read twice in a row by jitter. */
const KEEPALIVE_MAX_AGE_S = 25;
/** Entries kept for sessions no row shows any more. */
const UNSHOWN_MAX = 500;

interface Entry {
  /** The server's last answer that said something new of the repos (its checkedAt is that reading's). */
  glance: SessionGitGlance | null;
  /** When the server last read, whether or not it found anything new (null = never). */
  checkedAt: string | null;
  /** What the hooks see: the answer, its count replaced by an open tab's (tabCount). */
  view: SessionGitGlance | null;
  /** Each open Changed tab's file count, by tab; the last one written counts. */
  tabCounts: Map<object, number>;
  /** Date.now() of the last answer, and of the last ask (0 = never). */
  at: number;
  askedAt: number;
  listeners: Set<() => void>;
  /** Who shows when the reading was made, told when only that moved. */
  timeListeners: Set<() => void>;
  /** `subscribeTime` and `checkedAt` of this session, made once (timeReader). */
  timeReader?: TimeReader;
}

/** What a hook hands React to read when a session was last read. */
interface TimeReader {
  subscribe: (listener: () => void) => () => void;
  get: () => string | null;
}
const NO_TIME: TimeReader = { subscribe: () => () => {}, get: () => null };

/** Two readings that say the same of the repos, whenever each was made. */
function sameReading(a: SessionGitGlance, b: SessionGitGlance): boolean {
  return JSON.stringify({ ...a, checkedAt: '' }) === JSON.stringify({ ...b, checkedAt: '' });
}

export interface GitGlanceClient {
  fetch: (ids: string[], opts: { refresh?: boolean; maxAgeSec?: number }) => Promise<Record<string, SessionGitGlance | null>>;
}

export class SessionGitStore {
  private entries = new Map<string, Entry>();
  private queued = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private wired = false;

  constructor(private client: GitGlanceClient, private now: () => number = () => Date.now()) {}

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      // Before the new one is in: it has no listener and no reading yet, so it was the oldest of
      // all and the first to go, and the row that asked for it listened to an entry the store no
      // longer held (never told of its reading, never asked again by the keepalive).
      if (this.entries.size >= UNSHOWN_MAX * 2) this.prune();
      e = { glance: null, checkedAt: null, view: null, tabCounts: new Map(), at: 0, askedAt: 0, listeners: new Set(), timeListeners: new Set() };
      this.entries.set(id, e);
    }
    return e;
  }

  /** Forget the oldest entries no row listens to. */
  private prune(): void {
    let unshown = [...this.entries].filter(([, e]) => e.listeners.size + e.timeListeners.size === 0);
    unshown = unshown.sort((a, b) => a[1].at - b[1].at).slice(0, Math.max(0, unshown.length - UNSHOWN_MAX));
    for (const [id] of unshown) this.entries.delete(id);
  }

  get = (id: string): SessionGitGlance | null => this.entries.get(id)?.view ?? null;

  /** When the server last read session `id`'s repos (null = not yet): the newest reading's time,
   *  which the glance's own checkedAt is not once a later reading found nothing new. */
  checkedAt = (id: string): string | null => this.entries.get(id)?.checkedAt ?? null;

  private publish(id: string, e: Entry): void {
    const tabCount = e.tabCounts.size ? [...e.tabCounts.values()].pop()! : null;
    if (tabCount === null) e.view = e.glance;
    else if (e.glance) e.view = e.glance.changedFiles === tabCount ? e.glance : { ...e.glance, changedFiles: tabCount };
    // Not read yet: the chip can still show the tab's count.
    else e.view = { sessionId: id, repos: [], changedFiles: tabCount, checkedAt: new Date(0).toISOString() };
    for (const l of e.listeners) l();
  }

  /** The Changed tab `tab` (any object it keeps) lists `count` files of session `id`
   *  (null: it closed, or shows another comparison). Two tabs of one session never
   *  clear each other's: the last one written counts. */
  setTabCount = (id: string, tab: object, count: number | null): void => {
    if (!id || isPlaceholderColumnId(id)) return;
    const e = this.entry(id);
    if (count === null ? !e.tabCounts.has(tab) : e.tabCounts.get(tab) === count) return;
    e.tabCounts.delete(tab);
    if (count !== null) e.tabCounts.set(tab, count);
    this.publish(id, e);
  };

  subscribe = (id: string, listener: () => void): (() => void) => {
    this.wire();
    const e = this.entry(id);
    e.listeners.add(listener);
    this.want(id);
    return () => {
      e.listeners.delete(listener);
    };
  };

  /** Hear when session `id` was read again. Asks nothing itself: whoever shows the time shows the reading too. */
  subscribeTime = (id: string, listener: () => void): (() => void) => {
    const e = this.entry(id);
    e.timeListeners.add(listener);
    return () => {
      e.timeListeners.delete(listener);
    };
  };

  /** The two functions useSyncExternalStore takes for session `id`'s reading time: the same two
   *  for as long as the store holds the session, so the hook keeps no closure of its own. */
  timeReader = (id: string): TimeReader => {
    if (!id) return NO_TIME;
    const e = this.entry(id);
    return (e.timeReader ??= { subscribe: (listener) => this.subscribeTime(id, listener), get: () => this.checkedAt(id) });
  };

  /** Accept one glance (a response or a pushed event). */
  apply = (glance: SessionGitGlance): void => {
    if (!glance || typeof glance.sessionId !== 'string' || !Array.isArray(glance.repos)) return;
    const e = this.entry(glance.sessionId);
    // A late response never puts back an older reading than the newest taken (a new
    // Changed count goes out with the reading time it was added to, so it passes).
    if (e.checkedAt && Date.parse(glance.checkedAt) < Date.parse(e.checkedAt)) return;
    e.at = this.now();
    if (e.checkedAt !== glance.checkedAt) {
      e.checkedAt = glance.checkedAt;
      for (const l of e.timeListeners) l();
    }
    // The same reading again (a second ask), or the same made again later (a keepalive: the
    // server read once more and found nothing new): nothing that shows the reading re-renders.
    if (e.glance && sameReading(e.glance, glance)) return;
    e.glance = glance;
    this.publish(glance.sessionId, e);
  };

  /** Ask for an id unless it was read lately; batched with the others asked now. */
  want(id: string, force = false): void {
    if (!id || isPlaceholderColumnId(id)) return;
    const e = this.entry(id);
    if (!force && this.now() - Math.max(e.at, e.askedAt) < REREAD_MS) return;
    this.queued.add(id);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush(); }, BATCH_DELAY_MS);
  }

  /** Read one session now, the server re-reading its repos (an open Changed tab). */
  refresh = async (id: string): Promise<void> => {
    if (!id || isPlaceholderColumnId(id)) return;
    try {
      const got = await this.client.fetch([id], { refresh: true });
      this.take([id], got);
    } catch (err) {
      log.warn('git-glance', 'refresh failed', { sessionId: id, error: String(err) });
    }
  };

  private take(ids: string[], got: Record<string, SessionGitGlance | null>): void {
    for (const id of ids) {
      const g = got[id];
      // null = not read yet: the server reads it behind and pushes it.
      if (g) this.apply(g);
    }
  }

  private async flush(ids: string[] = [...this.queued], opts: { maxAgeSec?: number } = {}): Promise<void> {
    if (ids === undefined || ids.length === 0) return;
    for (const id of ids) this.queued.delete(id);
    for (let i = 0; i < ids.length; i += BATCH_MAX) {
      const batch = ids.slice(i, i + BATCH_MAX);
      // Marked asked before the answer, so rows mounting meanwhile do not ask again.
      for (const id of batch) this.entry(id).askedAt = this.now();
      try {
        this.take(batch, await this.client.fetch(batch, opts));
      } catch (err) {
        for (const id of batch) this.entry(id).askedAt = 0;
        log.warn('git-glance', 'batch read failed', { sessions: batch.length, error: String(err) });
      }
    }
  }

  private shownIds(): string[] {
    return [...this.entries].filter(([, e]) => e.listeners.size + e.timeListeners.size > 0).map(([id]) => id);
  }

  private wire(): void {
    if (this.wired || typeof window === 'undefined') return;
    this.wired = true;
    wsClient.onEvent('session:git-status', (data) => this.apply(data as SessionGitGlance));
    wsClient.onConnectionChange((state: ConnectionState) => {
      // Pushes missed while away: ask again for every row on screen.
      if (state === 'connected') for (const id of this.shownIds()) this.want(id, true);
    });
    this.keepAlive = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void this.flush(this.shownIds(), { maxAgeSec: KEEPALIVE_MAX_AGE_S });
    }, KEEPALIVE_MS);
  }

  /** Tests: forget everything. */
  _reset(): void {
    this.entries.clear();
    this.queued.clear();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }
}

export const sessionGitStore = new SessionGitStore({ fetch: (ids, opts) => fetchSessionGitGlances(ids, opts) });

/**
 * A session's git glance, live; null while unknown (or for no session). It changes when what the
 * repos hold changes, never for a reading that found the same again: its `checkedAt` is the time
 * of the reading that last said something new. For "checked 2m ago" read useSessionGitCheckedAt.
 */
export function useSessionGitGlance(sessionId: string | null | undefined): SessionGitGlance | null {
  const id = sessionId ?? '';
  const subscribe = useCallback((listener: () => void) => (id ? sessionGitStore.subscribe(id, listener) : () => {}), [id]);
  const snapshot = useCallback(() => (id ? sessionGitStore.get(id) : null), [id]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** When a session's repos were last read, live; null while never (or for no session). */
export function useSessionGitCheckedAt(sessionId: string | null | undefined): string | null {
  const reader = sessionGitStore.timeReader(sessionId ?? '');
  return useSyncExternalStore(reader.subscribe, reader.get);
}
