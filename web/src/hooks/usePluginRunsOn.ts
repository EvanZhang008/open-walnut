/**
 * Where a plugin runs, shared by every view that shows it (experiment `plugin_backend_on_host`):
 * the plugin's "Runs on" row on its Apps page, its own rows that need the machine (Calendar's
 * Accounts), and the views that must not reach a machine that is away (the calendar's toolbar,
 * event popover and menus, the Agenda side bar). One read per plugin however many views ask: asked
 * while one is mounted and the page is visible, every 10 s, at once after a config change or a host's
 * link changes, and after a pick (`refreshPluginRunsOn`). Off (the experiment): null, and nothing is
 * asked; an older server that has no such read is asked once.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { wsClient } from '@/api/ws';
import { fetchRunsOn, type RunsOnView } from '@/api/plugin-runs-on';
import { useExperimental } from '@/hooks/useExperimental';

const REFRESH_MS = 10_000;

/**
 * Where the read stands: `pending`, no answer yet; `view`, a row to show; `none`, the server says no
 * row applies; `absent`, an older server with no such read (the page keeps its old control, and
 * nothing is asked again); `failed`, every read so far failed (the row says so and tries again).
 */
export type RunsOnStatus = 'pending' | 'view' | 'none' | 'absent' | 'failed';

/** What a view of the row reads: the view, how the read stands, and whether the last read failed after it. */
export interface RunsOnRead {
  view: RunsOnView | null;
  status: RunsOnStatus;
  /** The last read failed: what shows is the one read at `readAt`. */
  stale: boolean;
  /** When the shown view was read (ms), or null. */
  readAt: number | null;
}

interface Entry {
  read: RunsOnRead;
  /** Views mounted now. */
  users: number;
  timer: number | null;
  inflight: Promise<void> | null;
  /** Asked again while a read ran: one more read when it ends. */
  again: boolean;
}

const PENDING: RunsOnRead = { view: null, status: 'pending', stale: false, readAt: null };
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();

function entryOf(pluginId: string): Entry {
  let e = entries.get(pluginId);
  if (!e) { e = { read: PENDING, users: 0, timer: null, inflight: null, again: false }; entries.set(pluginId, e); }
  return e;
}

function emit(pluginId: string): void {
  for (const fn of listeners.get(pluginId) ?? []) fn();
}

function stopTimer(e: Entry): void {
  if (e.timer !== null) { window.clearInterval(e.timer); e.timer = null; }
}

/** The next read, from the last one and one answer (or a failure: `next` null). Exported for its test. */
export function nextRunsOnRead(was: RunsOnRead, next: Awaited<ReturnType<typeof fetchRunsOn>> | null, now: number): RunsOnRead {
  if (!next) return was.view ? { ...was, stale: true } : { view: null, status: 'failed', stale: false, readAt: null };
  if (next.kind === 'view') {
    const view = JSON.stringify(was.view) === JSON.stringify(next.view) ? was.view : next.view;
    return { view, status: 'view', stale: false, readAt: now };
  }
  return { view: null, status: next.kind, stale: false, readAt: null };
}

/** Read it again now (one read in flight per plugin; a request during one runs once after it). */
export function refreshPluginRunsOn(pluginId: string): Promise<void> {
  const e = entryOf(pluginId);
  if (e.read.status === 'absent') return Promise.resolve();
  if (e.inflight) { e.again = true; return e.inflight; }
  e.inflight = (async () => {
    do {
      e.again = false;
      let answer: Awaited<ReturnType<typeof fetchRunsOn>> | null = null;
      try { answer = await fetchRunsOn(pluginId); } catch { /* a deadline, a restart, a lost link: nextRead says so */ }
      const read = nextRunsOnRead(e.read, answer, Date.now());
      // An older server: the old control stays, and nothing is asked again.
      if (read.status === 'absent') stopTimer(e);
      const changed = read.view !== e.read.view || read.status !== e.read.status || read.stale !== e.read.stale;
      // Unchanged, the snapshot keeps its identity (useSyncExternalStore); only its read time moves on.
      if (changed) { e.read = read; emit(pluginId); } else e.read.readAt = read.readAt;
    } while (e.again && e.read.status !== 'absent');
  })().finally(() => { e.inflight = null; });
  return e.inflight;
}

let bound = false;
function bindEvents(): void {
  if (bound) return;
  bound = true;
  const all = () => { for (const [id, e] of entries) if (e.users > 0) void refreshPluginRunsOn(id); };
  wsClient.onEvent('config:changed', all);
  wsClient.onEvent('host:status', all);
}

function start(pluginId: string): () => void {
  const e = entryOf(pluginId);
  e.users += 1;
  bindEvents();
  if (e.users === 1 && e.read.status !== 'absent') {
    void refreshPluginRunsOn(pluginId);
    e.timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshPluginRunsOn(pluginId); }, REFRESH_MS);
  }
  return () => {
    e.users -= 1;
    if (e.users === 0) stopTimer(e);
  };
}

/** Told when the plugin's read changes (outside React: the calendar store's own reads follow it). */
export function subscribePluginRunsOn(pluginId: string, fn: () => void): () => void {
  return subscribe(pluginId, fn);
}

function subscribe(pluginId: string, fn: () => void): () => void {
  let set = listeners.get(pluginId);
  if (!set) { set = new Set(); listeners.set(pluginId, set); }
  set.add(fn);
  return () => { set!.delete(fn); };
}

/** One stable subscribe function per plugin, made at module level so it keeps no render alive
    (tests/web/lean-callback-ratchet.test.ts); a new plugin id is a new function, so React subscribes again. */
const subscribers = new Map<string, (fn: () => void) => () => void>();
const subscribeNone = (): (() => void) => () => {};
function subscriberOf(pluginId: string | null | undefined): (fn: () => void) => () => void {
  if (!pluginId) return subscribeNone;
  let s = subscribers.get(pluginId);
  if (!s) { s = (fn) => subscribe(pluginId, fn); subscribers.set(pluginId, s); }
  return s;
}

const OFF: RunsOnRead = { view: null, status: 'none', stale: false, readAt: null };

/** How the plugin's "Runs on" read stands while the experiment is on (asked while mounted); off: no row. */
export function usePluginRunsOnRead(pluginId: string | null | undefined): RunsOnRead {
  const on = useExperimental('plugin_backend_on_host') && !!pluginId;
  useEffect(() => (on && pluginId ? start(pluginId) : undefined), [on, pluginId]);
  const read = () => (on && pluginId ? entries.get(pluginId)?.read ?? PENDING : OFF);
  return useSyncExternalStore(subscriberOf(pluginId), read, read);
}

/** The plugin's "Runs on" view while the experiment is on, else null (a failed read keeps the last one). */
export function usePluginRunsOn(pluginId: string | null | undefined): RunsOnView | null {
  return usePluginRunsOnRead(pluginId).view;
}

/**
 * Whether the page shows the plugin's own "Runs on" row (PluginRunsOnGroup) instead of the jobs'
 * row of today: only once the new row can show something, a view or a read that keeps failing (it
 * says so). Until the first answer, with no such read (an older server) or no row that applies
 * (a replica), the jobs' row stays where it was: the page always has its one row.
 */
export function usePluginRunsOnRowShown(pluginId: string | null | undefined): boolean {
  const { status } = usePluginRunsOnRead(pluginId);
  return status === 'view' || status === 'failed';
}

/**
 * The view shown now, outside React (a write that runs from an Undo): only while a view of it is
 * mounted, so the experiment off (every view unmounted) reads null.
 */
export function peekPluginRunsOn(pluginId: string): RunsOnView | null {
  const e = entries.get(pluginId);
  return e && e.users > 0 ? e.read.view : null;
}

/**
 * The last view read, whether or not a view of it is mounted now (peekPluginRunsOn reads null then):
 * what a change of it is told against (stores/calendar-rest.ts onCalendarStands).
 */
export function lastPluginRunsOn(pluginId: string): RunsOnView | null {
  return entries.get(pluginId)?.read.view ?? null;
}

/** Test only: forget every plugin's view. */
export function __resetPluginRunsOnForTesting(): void {
  for (const e of entries.values()) stopTimer(e);
  entries.clear();
}
