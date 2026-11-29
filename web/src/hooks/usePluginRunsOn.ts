/**
 * Where a plugin runs, shared by every view that shows it (experiment `plugin_backend_on_host`):
 * the plugin's "Runs on" row on its Apps page, its own rows that need the machine (Calendar's
 * Accounts), and the views that must not reach a machine that is away (the calendar's toolbar,
 * event popover and menus, the Agenda side bar). One read per plugin however many views ask: asked
 * while one is mounted and the page is visible, every 10 s, at once after a config change or a host's
 * link changes, and after a pick (`refreshPluginRunsOn`). Off (the experiment, or an older server
 * that has no such read): null, and nothing is asked.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { wsClient } from '@/api/ws';
import { fetchRunsOn, type RunsOnView } from '@/api/plugin-runs-on';
import { useExperimental } from '@/hooks/useExperimental';

const REFRESH_MS = 10_000;

interface Entry {
  view: RunsOnView | null;
  /** A read was answered (with a view or with none): until then the page cannot tell. */
  settled: boolean;
  /** Views mounted now. */
  users: number;
  timer: number | null;
  inflight: Promise<void> | null;
  /** Asked again while a read ran: one more read when it ends. */
  again: boolean;
}

const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();

function entryOf(pluginId: string): Entry {
  let e = entries.get(pluginId);
  if (!e) { e = { view: null, settled: false, users: 0, timer: null, inflight: null, again: false }; entries.set(pluginId, e); }
  return e;
}

function emit(pluginId: string): void {
  for (const fn of listeners.get(pluginId) ?? []) fn();
}

function sameView(a: RunsOnView | null, b: RunsOnView | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Read it again now (one read in flight per plugin; a request during one runs once after it). */
export function refreshPluginRunsOn(pluginId: string): Promise<void> {
  const e = entryOf(pluginId);
  if (e.inflight) { e.again = true; return e.inflight; }
  e.inflight = (async () => {
    do {
      e.again = false;
      let changed = false;
      try {
        const next = await fetchRunsOn(pluginId);
        if (!sameView(e.view, next)) { e.view = next; changed = true; }
        if (!e.settled) { e.settled = true; changed = true; }
      } catch { /* a server restarting, a deadline: what is shown stays until the next read */ }
      if (changed) emit(pluginId);
    } while (e.again);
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
  if (e.users === 1) {
    void refreshPluginRunsOn(pluginId);
    e.timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshPluginRunsOn(pluginId); }, REFRESH_MS);
  }
  return () => {
    e.users -= 1;
    if (e.users === 0 && e.timer !== null) { window.clearInterval(e.timer); e.timer = null; }
  };
}

function subscribe(pluginId: string, fn: () => void): () => void {
  let set = listeners.get(pluginId);
  if (!set) { set = new Set(); listeners.set(pluginId, set); }
  set.add(fn);
  return () => { set!.delete(fn); };
}

/** The plugin's "Runs on" view while the experiment is on, else null. */
export function usePluginRunsOn(pluginId: string | null | undefined): RunsOnView | null {
  const on = useExperimental('plugin_backend_on_host') && !!pluginId;
  useEffect(() => (on && pluginId ? start(pluginId) : undefined), [on, pluginId]);
  const read = () => (on && pluginId ? entries.get(pluginId)?.view ?? null : null);
  const sub = useCallback((fn: () => void) => (pluginId ? subscribe(pluginId, fn) : () => {}), [pluginId]);
  return useSyncExternalStore(sub, read, read);
}

/**
 * Whether the page shows the plugin's own "Runs on" row (PluginRunsOnGroup) instead of the jobs'
 * row of today: the experiment on and a read that gave a view, or a first read still running (so the
 * jobs' row does not show for a moment and go). An answer with no view (a replica, an older server)
 * leaves the jobs' row where it was: the page always has its one row.
 */
export function usePluginRunsOnRowShown(pluginId: string | null | undefined): boolean {
  const on = useExperimental('plugin_backend_on_host') && !!pluginId;
  const read = () => {
    const e = on && pluginId ? entries.get(pluginId) : undefined;
    return on && (!e || !e.settled || e.view !== null);
  };
  const sub = useCallback((fn: () => void) => (pluginId ? subscribe(pluginId, fn) : () => {}), [pluginId]);
  return useSyncExternalStore(sub, read, read);
}

/** Test only: forget every plugin's view. */
export function __resetPluginRunsOnForTesting(): void {
  for (const e of entries.values()) if (e.timer !== null) window.clearInterval(e.timer);
  entries.clear();
}
