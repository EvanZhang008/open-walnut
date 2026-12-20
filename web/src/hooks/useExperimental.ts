import { useSyncExternalStore } from 'react';
import { experimentalEnabled, runExperimentIds, type ExperimentalFeatureId, type ExperimentalFlags } from '@open-walnut/core';
import { fetchConfig, fetchFreshConfig } from '@/api/config';
import { wsClient } from '@/api/ws';
import { testRunLabel } from '@/api/test-run';
import { keepEqual } from '@/utils/keep-equal';
import { setThreadsOn, threadsOnNow } from '@open-walnut/keeps-threads';

/**
 * Whether an experiment (src/core/experimental.ts) is on, for a view to read.
 * One app-wide copy of `config.experimental`: one fetch and one `config:changed`
 * subscription for the whole page (read again after a reconnect, which may have
 * missed a change), the last read kept in localStorage so a switch that is on does
 * not flash off while the config loads. The moments the server recorded (`experimental_on`,
 * experimentOnAt) are kept in the same entry with the switches (one entry, one writer, read at the
 * first render), so what the page knew at its last visit it knows before the first answer
 * (2026-12-08: a cold load drew the results group's cards folded and their holding boxes with no
 * Acknowledge until the config answered). An entry an older build wrote holds no moments: that first
 * load reads them as unknown, as before, once. A test run's tab keeps nothing: its flags
 * are its own, and the next ordinary tab must not start on them.
 *
 * The newest read always wins. A change announced while a read is out starts a read of
 * its own, past the shared answer of the last few seconds (the read out, or that answer,
 * may predate the change), and an answer that lands after a newer one is dropped. A view
 * that mounts while a read is out joins it.
 *
 * A view redraws only when what it reads changed (2026-11-25, task 9bceb9f2): an answer equal to
 * the last one tells no one, and `useExperimental` reads its one switch, so a change to another
 * experiment draws nothing. Every config change and reconnect read the flags again and handed
 * every reader a new object: each open session panel (it reads six) drew its whole body again.
 */

let cached: ExperimentalFlags | null = null;
/** Does this page know whether Threads are on: a config answered, or a visit kept it (a test run's default counts). */
let threadsKnown = false;
/** How many times Threads as a whole moved on this page: what was read while they were off is read anew after a move (ThreadsOffNote). */
let threadsMoves = 0;
/** config.yaml `experimental_on` as last read (experimentOnAt); before the first answer, as last kept (lastRead). */
let onAt: Record<string, string> | null = null;
let inflight: Promise<void> | null = null;
/** Reads started, and the newest one whose answer is on the page. */
let started = 0;
let shown = 0;
let wsBound = false;
const listeners = new Set<() => void>();
const LAST_KEY = 'walnut:experimental-flags';
/**
 * The key the moments are kept under, inside the switches' entry. No switch has this id, and an
 * older build reading the entry reads switches by id only (experimentalEnabled), so it skips it.
 */
const ON_AT_KEY = 'experimental_on';

/** The switches and the moments last kept, parsed once (a test run's tab keeps nothing). */
let kept: { flags: ExperimentalFlags; on: Record<string, string> } | null = null;
function lastRead(): { flags: ExperimentalFlags; on: Record<string, string> } {
  if (kept) return kept;
  kept = { flags: {}, on: {} };
  // Nothing kept from a visit and no answer yet: Threads read off, as every experiment does until the
  // config answers (a new install must never draw them first). The test runs' own default aside.
  const run = runExperimentIds();
  noteThreads(Object.fromEntries(run.map((id) => [id, true])));
  if (run.length) threadsKnown = true;
  if (testRunLabel()) return kept;
  try {
    const raw = localStorage.getItem(LAST_KEY);
    const v = JSON.parse(raw ?? '{}') as Record<string, unknown> | null;
    if (!v || typeof v !== 'object') return kept;
    const { [ON_AT_KEY]: on, ...flags } = v;
    const moments = on && typeof on === 'object' ? Object.fromEntries(Object.entries(on).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {};
    kept = { flags: flags as ExperimentalFlags, on: moments };
    // What the page knew at its last visit, Threads as a whole included (noteThreads): no flash of them on a reload.
    if (raw !== null) { noteThreads(kept.flags); threadsKnown = true; }
  } catch { /* a broken entry: nothing kept */ }
  return kept;
}

/** The flags a view reads before the first answer: the last read kept. */
function current(): ExperimentalFlags {
  return cached ?? lastRead().flags;
}

/** The moments: the last answer's, else the last kept. */
function moments(): Record<string, string> {
  return onAt ?? lastRead().on;
}

/**
 * Threads as a whole (the experiment `threads`), told to the page's copy of the rule every view asks
 * (src/core/org/keeps-threads.ts keepsThreads), so no view keeps Threads while they are off. Before
 * a config answered they read as the last visit kept them, and off where no visit was kept (lastRead).
 */
function noteThreads(flags: ExperimentalFlags): boolean {
  const was = threadsOnNow();
  setThreadsOn(experimentalEnabled(flags, 'threads'));
  if (was === threadsOnNow()) return false;
  threadsMoves += 1;
  return true;
}
export function threadsMovesNow(): number { return threadsMoves; }
/** Threads as a whole as this page knows them, the last visit read first. */
function threadsOnRead(): boolean {
  if (!cached) lastRead();
  return threadsOnNow();
}

function publish(v: ExperimentalFlags, onMoved = false) {
  // A moment the server recorded (experimentOnAt) that moved is a change too: a new copy of the flags.
  const kept = keepEqual(current(), v);
  const next = onMoved && kept === current() ? { ...kept } : kept;
  // A first answer equal to nothing kept still moves Threads from unknown (on) to off: a change too.
  // The first answer is news too where it only confirms off: a view that waited for it may now act.
  const firstKnown = !threadsKnown;
  threadsKnown = true;
  const changed = noteThreads(next) || next !== current() || firstKnown;
  cached = next;
  if (!testRunLabel()) {
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ ...next, [ON_AT_KEY]: moments() })); } catch { /* private mode */ }
  }
  if (changed) for (const l of [...listeners]) l();
}

/** One read of the server's flags; `fresh` skips the shared answer of the last few seconds. */
function read(fresh: boolean): Promise<void> {
  const seq = ++started;
  const done: Promise<void> = (fresh ? fetchFreshConfig() : fetchConfig())
    .then((c) => {
      if (seq < shown) return; // a newer read already answered
      shown = seq;
      const on = (c as { experimental_on?: Record<string, string> }).experimental_on;
      const was = JSON.stringify(moments());
      onAt = on && typeof on === 'object' ? on : {};
      publish((c as { experimental?: ExperimentalFlags }).experimental ?? {}, JSON.stringify(onAt) !== was);
    })
    .catch(() => { /* keep what we have */ })
    .finally(() => { if (inflight === done) inflight = null; });
  inflight = done;
  return done;
}

function bindConfigChanges() {
  if (wsBound) return;
  wsBound = true;
  wsClient.onEvent('config:changed', (data: unknown) => {
    // Read back, never taken from the event: a test run's own flags are only in its GET.
    const { key } = (data ?? {}) as { key?: string };
    if (key && key !== 'experimental' && key !== 'experimental_on') return;
    void read(true);
  });
  // Only on a reconnect, never the first connect: the socket was down, so a change may have been missed.
  wsClient.onEvent('_ws:reconnected', () => { void read(true); });
}

/**
 * When the server says an experiment came on for this install (config.yaml `experimental_on`, written
 * by the server only: core/org/holding-ack-switch.ts), from the page's last read, else as the page kept
 * it at its last visit; undefined when none is recorded or known. Read with the flags, so a view that
 * redraws on them sees it. `threads_held_read_by_him`: no experiment, the moment recorded beside one
 * (core/org/thread-answer-facts.ts HELD_READ_BY_HIM_KEY). `threads_sweep`: the moment the sweep came on,
 * kept since it became part of Threads (core/org/thread-sweep-moment.ts).
 */
export function experimentOnAt(id: ExperimentalFeatureId | 'threads_held_read_by_him' | 'threads_sweep'): string | undefined {
  const v = moments()[id];
  return typeof v === 'string' ? v : undefined;
}

/** The same answer outside a render, for a menu built at the click (the page's last read). */
export function experimentalOn(id: ExperimentalFeatureId): boolean {
  return experimentalEnabled(current(), id);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  bindConfigChanges();
  if (cached === null && !inflight) void read(false);
  return () => { listeners.delete(listener); };
}

/** Every experiment's switch, for a view that gates on several (Settings' pane gates). */
export function useExperimentalFlags(): ExperimentalFlags {
  return useSyncExternalStore(subscribe, current, current);
}

/** Whether Threads are on as a whole, for a view that draws them (the rule itself: keepsThreads). */
/**
 * Whether this page knows yet if Threads are on. A view that undoes something of the user's because
 * Threads are off (closing a kept Threads view) waits for it, so a first load never does it by mistake.
 */
export function useThreadsKnown(): boolean {
  const known = () => { if (!cached) lastRead(); return threadsKnown; };
  return useSyncExternalStore(subscribe, known, known);
}

export function useThreadsOn(): boolean {
  return useSyncExternalStore(subscribe, threadsOnRead, threadsOnRead);
}

export function useExperimental(id: ExperimentalFeatureId): boolean {
  // A primitive, so a new reader function each render is fine (React compares what it returns).
  const on = () => experimentalEnabled(current(), id);
  return useSyncExternalStore(subscribe, on, on);
}
