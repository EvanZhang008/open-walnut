/**
 * Host connect status store: ONE browser-side truth for "where is host X in its
 * connect chain", shared by the folder picker's host tabs and step row, Settings ›
 * Remote hosts, and the notification System pane.
 *
 * Data flow: the server owns the phase machine and pushes `host:status` on every
 * transition. This module mirrors it: HTTP hydrate for the cold read, WS push for
 * every change, re-hydrate on reconnect. It deliberately does NOT poll: a phase
 * that lasts 40 seconds (installing the daemon runtime) would otherwise be paid
 * for by a request per second per surface.
 *
 * Two ordering rules the WS transport forces on us:
 *   - the server keeps no event buffer, so every event during a disconnect is lost
 *     for good → `_ws:reconnected` re-hydrates rather than assuming continuity;
 *   - frames can land out of order behind a re-hydrate, so an update older than
 *     the stored `at` for the same host is dropped instead of rewinding the UI.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { serverClockNow, setServerClockSkew } from '@/utils/server-clock';
import { checkHostReadiness, fetchHostStatus, type HostStatus } from '@/api/hosts';
import { blockingReadinessProblem } from '@open-walnut/host-problem';
import { onEventsMayBeMissed } from '@/api/events-missed';
import { wsClient } from '@/api/ws';
import { log } from '@/utils/log';
import { hostClockMoment } from '@/hooks/host-clock-moments';

/** Stale-while-revalidate window for the HTTP hydrate. */
const HYDRATE_TTL_MS = 15_000;

const statuses = new Map<string, HostStatus>();
const listeners = new Set<() => void>();
let lastHydrateAt = 0;
let hydrating: Promise<void> | null = null;
/** The one forced read that waits for the read on its way to end. */
let hydrateAfter: Promise<void> | null = null;
/** Set when the server answered 404: an older build (or a replica) has no such
 *  route, and re-asking every 15s for the life of the tab buys nothing. Cleared by
 *  a forced hydrate (post-reconnect, i.e. possibly post-deploy) or by any push. */
let unsupported = false;
/** Cached array for useAllHostStatus: useSyncExternalStore compares by identity,
 *  so a fresh array per read would loop forever. */
let allCache: HostStatus[] = [];
/** Hosts written by a push/seed while a hydrate was in flight: the hydrate must not drop them. */
const touchedDuringHydrate = new Set<string>();
/** Tombstones seen while a hydrate was in flight (host -> frame at): an older answer must not revive them. */
const removedDuringHydrate = new Map<string, number>();
/**
 * Recent tombstones (host -> frame at, and when the memory ends). A Retry or
 * Check again answered after the host was removed carries a frame built before
 * the removal: it must not bring the host back. A frame newer than the
 * tombstone (the host was added again) clears it.
 */
export const TOMBSTONE_MEMORY_MS = 30_000;
const tombstones = new Map<string, { at: number; until: number }>();

/** A remembered tombstone that outranks this (older) frame. */
function buriedBy(next: HostStatus): boolean {
  const t = tombstones.get(next.host);
  if (!t) return false;
  if (Date.now() > t.until) { tombstones.delete(next.host); return false; }
  if (typeof next.at === 'number' && next.at > t.at) { tombstones.delete(next.host); return false; }
  return true;
}

/**
 * Fields a server frame measures at its own clock: the clock itself, the elapsed time of the
 * phase and of the connect, and the failure cache's countdown. Each read says more (or less)
 * while nothing changed. Every field the server computes from its `now` belongs here
 * (tests/web/host-status-clock-fields-ratchet.test.ts reads the server's builders for them).
 */
export const HOST_STATUS_CLOCK_FIELDS = ['at', 'serverNow', 'phaseElapsedMs', 'connectElapsedMs', 'retryInMs'] as const;
const CLOCK_FIELDS = new Set<string>(HOST_STATUS_CLOCK_FIELDS);
/** How far apart two frames may put the same moment (each reads the clock on its own). */
const SAME_MOMENT_MS = 1_000;

const sameValue = (a: unknown, b: unknown): boolean => a === b
  || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

/**
 * Whether a frame says what the stored entry says. Every frame is fresh JSON carrying the
 * server's clock, so the clock fields are compared as the moment they name: an elapsed time as
 * its start (at minus it), a countdown as its end (at plus it). A timer the server does not run
 * (0) or that one frame lacks is compared as it is.
 */
function sameStatus(prev: HostStatus, next: HostStatus): boolean {
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  for (const k in a) if (!CLOCK_FIELDS.has(k) && !sameValue(a[k], b[k])) return false;
  for (const k in b) if (!CLOCK_FIELDS.has(k) && !(k in a) && b[k] !== undefined) return false;
  const sameMoment = (x: number | undefined, y: number | undefined, sign: 1 | -1) => x === y
    || (typeof x === 'number' && typeof y === 'number' && x !== 0 && y !== 0
      && Math.abs((prev.at + sign * x) - (next.at + sign * y)) <= SAME_MOMENT_MS);
  return sameMoment(prev.phaseElapsedMs, next.phaseElapsedMs, -1)
    && sameMoment(prev.connectElapsedMs, next.connectElapsedMs, -1)
    && sameMoment(prev.retryInMs, next.retryInMs, 1);
}

/**
 * A frame that says what the stored entry says keeps the entry's object, so no view that reads
 * it draws; only its clock fields move to the frame's (never back to an older frame's).
 * Ordering (`at`), a Retry settling on a frame after its click (host-action-store) and a
 * countdown's newest frame (HostFailureText's lastFrameAt getter) read the clock when they
 * look, so they still see this frame. True when the entry was kept.
 */
function keptAsSame(prev: HostStatus | undefined, next: HostStatus): boolean {
  if (!prev || !sameStatus(prev, next)) return false;
  if (typeof prev.at === 'number' && typeof next.at === 'number' && prev.at > next.at) return true;
  const into = prev as unknown as Record<string, unknown>;
  const from = next as unknown as Record<string, unknown>;
  for (const k of HOST_STATUS_CLOCK_FIELDS) {
    if (k in from) into[k] = from[k];
    else delete into[k];
  }
  return true;
}

/**
 * The server's clock as best this tab knows it. Every server time on a frame
 * (connectedAt, retryAt, attemptStartedAt) is compared against this, never
 * against Date.now(), so a laptop whose clock drifts does not show 'SSH · 8h'.
 */
export function serverNow(): number {
  return serverClockNow();
}

function noteClock(next: HostStatus): void {
  const t = typeof next.serverNow === 'number' ? next.serverNow : next.at;
  // Server clock minus this browser's clock, from the latest frame (serverNow ?? at).
  if (typeof t === 'number' && Number.isFinite(t)) setServerClockSkew(t - Date.now());
}

/**
 * Whether the store has EVER heard from the server. A host with no entry means two
 * very different things depending on this: "we have not asked yet" (show a
 * checking state, the answer is seconds away) versus "the server does not report
 * this host" (unknown for real). Settings mounts with dozens of other requests in
 * the browser's connection queue, so the first read can trail the first paint by
 * a couple of seconds: long enough for "Status unknown" to read as a verdict.
 */
export type HostStatusHydration = 'never' | 'pending' | 'done' | 'failed' | 'unsupported';
let hydration: HostStatusHydration = 'never';

function setHydration(next: HostStatusHydration): void {
  if (hydration === next) return;
  hydration = next;
  notify(`hydration:${next}`);
}

function rebuildAll(): void {
  // A task's own pod is no machine of a list (getHostStatus and useHostStatus still have it, for its session).
  allCache = Array.from(statuses.values()).filter((s) => !s.pod);
}

/** One notify, for a page that asked to record them (`globalThis.__hostStatusTrace`, an array). */
export interface HostStatusNotifyNote {
  at: number;
  why: string;
  /** The hosts whose entry is a new object, with the fields whose value differs from the entry before. */
  hosts?: { host: string; changed: string[] }[];
  /** How long the listeners took, and until the microtask after them (React draws what they woke there). */
  listenersMs?: number;
  drawnMs?: number;
}

/** The fields of two frames of one host whose values differ (a new host: every field). */
export function changedFields(prev: HostStatus | undefined, next: HostStatus | undefined): string[] {
  if (!prev || !next) return ['*'];
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

let pendingNote: HostStatusNotifyNote['hosts'] | undefined;

function traceNotify(why: string): HostStatusNotifyNote | undefined {
  const trace = (globalThis as { __hostStatusTrace?: HostStatusNotifyNote[] }).__hostStatusTrace;
  const hosts = pendingNote;
  pendingNote = undefined;
  if (!Array.isArray(trace) || trace.length >= 2_000) return undefined;
  const note: HostStatusNotifyNote = { at: performance.now(), why, ...(hosts ? { hosts } : {}) };
  trace.push(note);
  return note;
}

/** Notes a host's entry changing identity, for the next notify's record (only while a page records). */
function noteChange(host: string, prev: HostStatus | undefined, next: HostStatus | undefined): void {
  if (!Array.isArray((globalThis as { __hostStatusTrace?: unknown }).__hostStatusTrace)) return;
  (pendingNote ??= []).push({ host, changed: changedFields(prev, next) });
}

/**
 * The store's own clock: at the next moment a host's verdict changes with no frame (the end of a
 * checking window, a drop leaving the flapping window, a reconnect old enough for its banner row,
 * the picker's give-up: host-clock-moments.ts), that host gets a new object and the store
 * notifies, so every view that reads it draws then, as it did for a frame. A frame that moves only
 * the clock draws nothing (keptAsSame), and it was such frames that used to move these views on.
 * Re-armed on every change and every frame taken, one timer for all hosts.
 *
 * A moment counts from the server time each object was first stored at (`seenFrom`), not from the
 * time the timer runs: a timer that runs late (a hidden tab, a Mac that slept, a long task), a skew
 * estimate that moved, or another host's frame landing between the moment and the timer still finds
 * the moment passed, and the host's readers draw then.
 */
let clockTimer: ReturnType<typeof setTimeout> | null = null;
let clockTimerAt: number | null = null;
/** Local time the pending timer runs at, to re-arm when only the skew estimate moved. */
let clockTimerDue = 0;
/** The server time each stored object was first seen at: what its readers last drew from. */
let seenFrom = new WeakMap<HostStatus, number>();
/** setTimeout runs a delay over 2^31 - 1 ms at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The time readers drew this object from. It comes down when the skew estimate moves back (a frame
 * the page took late): a reader that draws then draws from before a moment already swept, and that
 * moment must come round again.
 */
function seenAt(s: HostStatus, now: number): number {
  let t = seenFrom.get(s);
  if (t === undefined || now < t) { t = now; seenFrom.set(s, t); }
  return t;
}

function armClock(): void {
  let next: number | null = null;
  const now = serverNow();
  for (const s of statuses.values()) {
    const t = hostClockMoment(s, seenAt(s, now));
    if (t !== null && (next === null || t < next)) next = t;
  }
  // 50 ms past the moment: the verdict is read with serverNow() and must be past it by then.
  const delay = next === null ? 0 : Math.min(MAX_TIMER_MS, Math.max(0, next - now + 50));
  const due = Date.now() + delay;
  if (next === clockTimerAt && (next === null || Math.abs(due - clockTimerDue) < 25)) return;
  if (clockTimer) clearTimeout(clockTimer);
  clockTimer = null;
  clockTimerAt = next;
  if (next === null) return;
  clockTimerDue = due;
  clockTimer = setTimeout(clockMoment, delay);
}

function clockMoment(): void {
  clockTimer = null;
  clockTimerAt = null;
  const now = serverNow();
  let moved = false;
  for (const [host, s] of statuses) {
    // Passed: a moment after the time its readers drew from is not after now.
    const t = hostClockMoment(s, seenAt(s, now));
    if (t === null || t > now) continue;
    const next = { ...s };
    seenFrom.set(next, now);
    noteChange(host, s, next);
    statuses.set(host, next);
    moved = true;
  }
  if (moved) {
    rebuildAll();
    notify('clock');
  } else armClock();
}

/** Every listener hears every change: one that throws keeps it from none after it (logged). */
function notify(why = 'change'): void {
  armClock();
  const note = traceNotify(why);
  for (const l of listeners) {
    try { l(); } catch (err) { log.warn('host-status', 'a listener failed', { error: String(err) }); }
  }
  if (!note) return;
  const at = note.at;
  note.at = Math.round(at);
  note.listenersMs = Math.round(performance.now() - at);
  queueMicrotask(() => { note.drawnMs = Math.round(performance.now() - at); });
}

/**
 * Apply one status, newest-wins per host. 'changed' when the store changed; 'same' when the
 * frame was taken but says what the stored entry says (the entry keeps its object, so no
 * reader draws); false when it was dropped.
 *
 * Equal `at` is treated as an update (a server that stamps two builds in the same
 * millisecond still gets its later fields applied); strictly older is dropped.
 */
function upsert(next: HostStatus | null | undefined): 'changed' | 'same' | false {
  if (!next || typeof next.host !== 'string' || !next.host) return false;
  const prev = statuses.get(next.host);
  if (prev && typeof next.at === 'number' && typeof prev.at === 'number' && next.at < prev.at) {
    return false;
  }
  if (!next.removed && buriedBy(next)) return false;
  if (hydrating) touchedDuringHydrate.add(next.host);
  if (next.removed) {
    // Tombstone: the host left the config (or was disabled). Every surface drops it.
    const at = typeof next.at === 'number' ? next.at : Number.MAX_SAFE_INTEGER;
    if (hydrating) removedDuringHydrate.set(next.host, at);
    tombstones.set(next.host, { at, until: Date.now() + TOMBSTONE_MEMORY_MS });
    if (!prev) return false;
    noteChange(next.host, prev, undefined);
    statuses.delete(next.host);
    rebuildAll();
    return 'changed';
  }
  noteClock(next);
  if (keptAsSame(prev, next)) { armClock(); return 'same'; }
  noteChange(next.host, prev, next);
  statuses.set(next.host, next);
  rebuildAll();
  return 'changed';
}

/**
 * A full answer REPLACES the map: a host the server no longer reports is gone
 * (its banner row, picker tab and Settings row with it). A frame pushed while
 * the request was in flight is kept when it is newer than the answer's.
 */
function replaceAll(hosts: HostStatus[]): boolean {
  const next = new Map<string, HostStatus>();
  for (const h of hosts) {
    if (!h || typeof h.host !== 'string' || !h.host || h.removed) continue;
    const removedAt = removedDuringHydrate.get(h.host);
    if (removedAt !== undefined && removedAt >= h.at) continue;
    if (buriedBy(h)) continue;
    const prev = statuses.get(h.host);
    const keepPrev = !!prev && touchedDuringHydrate.has(h.host) && typeof prev.at === 'number' && prev.at > h.at;
    if (keepPrev) { next.set(h.host, prev!); continue; }
    noteClock(h);
    // The same answer again is fresh JSON with a newer clock: the stored object stays, so no reader draws.
    next.set(h.host, keptAsSame(prev, h) ? prev! : h);
  }
  for (const host of touchedDuringHydrate) {
    const prev = statuses.get(host);
    if (prev && !next.has(host)) next.set(host, prev);
  }
  touchedDuringHydrate.clear();
  removedDuringHydrate.clear();
  const changed = next.size !== statuses.size || Array.from(next).some(([k, v]) => statuses.get(k) !== v);
  if (!changed) { armClock(); return false; }
  for (const [k, v] of next) if (statuses.get(k) !== v) noteChange(k, statuses.get(k), v);
  for (const k of statuses.keys()) if (!next.has(k)) noteChange(k, statuses.get(k), undefined);
  statuses.clear();
  for (const [k, v] of next) statuses.set(k, v);
  rebuildAll();
  return true;
}

/**
 * Pull every host's status over HTTP.
 *
 * TTL-guarded and in-flight-deduped: four surfaces can mount at once (picker
 * open + Settings + System pane + a host tab per host) and still cost one request.
 * `force` is for when events may have been missed (api/events-missed.ts), where the cache may be a
 * lie; a read already on its way may be one too, so a forced read begins after it.
 */
export function hydrateHostStatus(opts?: { force?: boolean }): Promise<void> {
  if (opts?.force) unsupported = false;
  else if (unsupported) return Promise.resolve();
  if (!opts?.force && Date.now() - lastHydrateAt < HYDRATE_TTL_MS) return Promise.resolve();
  if (hydrating) {
    if (!opts?.force) return hydrating;
    hydrateAfter ??= hydrating.then(() => { hydrateAfter = null; return hydrateHostStatus({ force: true }); });
    return hydrateAfter;
  }
  // Only the first read is a "checking" state for the UI; a re-read after a
  // successful one keeps showing the last answer (stale-while-revalidate).
  if (hydration !== 'done') setHydration('pending');
  hydrating = fetchHostStatus()
    .then((hosts) => {
      lastHydrateAt = Date.now();
      if (replaceAll(hosts)) notify('hydrate-answer');
      setHydration('done');
      // Each host whose frame the store took (a kept entry holds the answer's clock now).
      for (const h of hosts) if (h && typeof h.host === 'string' && statuses.get(h.host)?.at === h.at) tellFrame(h.host);
    })
    .catch((err) => {
      lastHydrateAt = Date.now();
      touchedDuringHydrate.clear();
      removedDuringHydrate.clear();
      if ((err as { status?: unknown } | null)?.status === 404) {
        unsupported = true;
        setHydration('unsupported');
        log.info('host-status', 'server has no /api/hosts/status route: falling back to list-dirs polling');
        return;
      }
      setHydration('failed');
      log.warn('host-status', 'hydrate failed', { error: String(err) });
    })
    .finally(() => { hydrating = null; });
  return hydrating;
}

/** Has the store heard from the server yet (and how did that go)? */
export function getHostStatusHydration(): HostStatusHydration {
  return hydration;
}

export function useHostStatusHydration(): HostStatusHydration {
  return useSyncExternalStore(subscribeHostStatus, getHostStatusHydration);
}

// Module scope, subscribed once: survives every component unmount, so a status
// that changes while the picker is closed is already correct when it reopens.
// Whether this connection has EVER delivered a host:status push. A hydrated
// status alone is not evidence that pushes will follow: a cloud replica answers
// the GET but has no phase machine to push from.
let pushSeen = false;

wsClient.onEvent('host:status', (data: unknown) => {
  const taken = upsert(data as HostStatus);
  if (!taken) return;
  pushSeen = true;
  // A push is proof the server speaks this protocol, so a 404 we saw earlier was
  // a different build (or a race with a deploy): allow hydrating again.
  unsupported = false;
  const wasDone = hydration === 'done';
  hydration = 'done';
  if (taken === 'changed' || !wasDone) notify('push');
  tellFrame((data as HostStatus).host);
});

/**
 * Every frame the store takes, pushed or re-read, including one that moves only the clock (which
 * keeps the entry's object and notifies no reader). For logic that compares a host's server time,
 * such as the folder picker lifting a failure the user retried once a newer frame says it again.
 */
const frameListeners = new Set<(host: string) => void>();

function tellFrame(host: string): void {
  for (const l of frameListeners) {
    try { l(host); } catch (err) { log.warn('host-status', 'a frame listener failed', { error: String(err) }); }
  }
}

export function onHostFrame(cb: (host: string) => void): () => void {
  frameListeners.add(cb);
  return () => { frameListeners.delete(cb); };
}

/** True once at least one host:status push has arrived on this socket. */
export function hasSeenHostStatusPush(): boolean {
  return pushSeen;
}

// Events missed are gone for good (no server-side replay), so the only honest recovery is a
// fresh read. With nothing read yet nothing here is out of date: the first reader asks.
onEventsMayBeMissed((why) => {
  if (why !== 'reconnected' && (unsupported || (!lastHydrateAt && !hydrating))) return;
  void hydrateHostStatus({ force: true });
});

/**
 * Subscribe to any change. Also kicks a TTL-guarded hydrate so a surface that
 * only reads (a host tab dot) doesn't have to remember to fetch.
 */
export function subscribeHostStatus(cb: () => void): () => void {
  listeners.add(cb);
  installReadinessFocusRecheck();
  void hydrateHostStatus();
  return () => { listeners.delete(cb); };
}

/** A blocked host is re-checked at most this often by window focus. */
export const FOCUS_RECHECK_MIN_MS = 60_000;
const lastFocusRecheck = new Map<string, number>();
let focusRecheckInstalled = false;
const recheckQueue: string[] = [];
let recheckRunning = false;

/**
 * One focus re-check at a time, in the background lane. Each can take the
 * server's 15s deadline, and five blocked hosts asked at once as urgent POSTs
 * held five of the browser's six connections while the page repainted after
 * the focus. The answers also arrive as pushes, so nothing waits on this chain.
 */
function drainRechecks(): void {
  if (recheckRunning) return;
  const host = recheckQueue.shift();
  if (!host) return;
  recheckRunning = true;
  checkHostReadiness(host, { background: true })
    .then(seedHostStatus)
    .catch((err) => { log.warn('host-status', 'focus readiness recheck failed', { host, error: String(err) }); })
    .finally(() => { recheckRunning = false; drainRechecks(); });
}

/**
 * The user upgraded Claude Code in a terminal and came back: re-ask every host
 * that has a blocking readiness problem, so the banner and the Start gate move
 * without a trip to Settings. At most one ask per host per minute.
 */
export function recheckBlockedHosts(now: number = Date.now()): string[] {
  const asked: string[] = [];
  for (const s of statuses.values()) {
    if (!s.connected || !blockingReadinessProblem(s)) continue;
    const last = lastFocusRecheck.get(s.host);
    if (last !== undefined && now - last < FOCUS_RECHECK_MIN_MS) continue;
    lastFocusRecheck.set(s.host, now);
    asked.push(s.host);
    if (!recheckQueue.includes(s.host)) recheckQueue.push(s.host);
  }
  drainRechecks();
  return asked;
}

/** Installed once, on the first subscriber (never at import: tests and SSR have no window). */
export function installReadinessFocusRecheck(): void {
  if (focusRecheckInstalled || typeof window === 'undefined' || typeof document === 'undefined') return;
  focusRecheckInstalled = true;
  window.addEventListener('focus', () => { recheckBlockedHosts(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheckBlockedHosts();
  });
}

/** Imperative read for non-hook call sites (useLiveDirs' effect body). */
export function getHostStatus(host: string): HostStatus | undefined {
  return statuses.get(host);
}

/** Imperative read of every known host. */
export function getAllHostStatus(): HostStatus[] {
  return allCache;
}

/** Live status for one host. undefined = the server never reported this host. */
export function useHostStatus(host: string | null | undefined): HostStatus | undefined {
  return useSyncExternalStore(
    subscribeHostStatus,
    () => (host ? statuses.get(host) : undefined),
  );
}

/**
 * One thing a view reads from a host's status (a flag, a sentence), redrawing it only when that
 * changes. A frame that changes any field of a host is a new object, and a view that keeps the
 * whole status draws again for it (2026-11-25: every open session panel and its
 * chat, on every frame of every host); a frame that changes only the clock keeps the object
 * (keptAsSame). `select` must return a primitive or a value it keeps.
 */
export function useHostStatusOf<T>(host: string | null | undefined, select: (status: HostStatus | undefined) => T): T {
  const read = () => select(host ? statuses.get(host) : undefined);
  return useSyncExternalStore(subscribeHostStatus, read, read);
}

/** Whether a host is connected (null: no status yet). */
export const hostConnectedOf = (status: HostStatus | undefined): boolean | null => (status ? status.connected === true : null);

/**
 * Calls `onBack` once each time `host`'s link comes back after this mount saw it down: what was
 * written there while nothing reached it is read again (the chat's history, the recovery bar).
 *
 * It listens to the store and draws nothing: a hook state here made its view (every open chat's
 * history) draw again, in one synchronous pass, each time the link went and came back (2026-12-15,
 * five heavy chats: 600 ms of CPU in one task when a host came back, the next key's wait).
 */
export function useHostBack(host: string | null | undefined, onBack: () => void): void {
  const back = useCommittedRef(onBack);
  useEffect(() => {
    if (!host) return undefined;
    let wasDown = hostConnectedOf(statuses.get(host)) === false;
    return subscribeHostStatus(() => {
      const connected = hostConnectedOf(statuses.get(host));
      if (connected === false) { wasDown = true; return; }
      if (connected !== true || !wasDown) return;
      wasDown = false;
      back.current();
    });
  }, [host, back]);
}

/** Live status for every host, in first-seen order (never reshuffles on update). */
export function useAllHostStatus(): HostStatus[] {
  return useSyncExternalStore(subscribeHostStatus, getAllHostStatus);
}

/**
 * Imperative write: the "Connect now" button's HTTP response. The WS push from
 * the same server-side transition also arrives; `at` ordering makes whichever
 * lands second a no-op.
 */
export function seedHostStatus(status: HostStatus | null | undefined): void {
  const taken = upsert(status);
  if (taken === 'changed') notify('seed');
  if (taken && status) tellFrame(status.host);
}

/** Test hook. */
export function __resetHostStatusForTests(): void {
  statuses.clear();
  allCache = [];
  lastHydrateAt = 0;
  hydrating = null;
  hydrateAfter = null;
  unsupported = false;
  hydration = 'never';
  pushSeen = false;
  setServerClockSkew(0);
  touchedDuringHydrate.clear();
  removedDuringHydrate.clear();
  tombstones.clear();
  lastFocusRecheck.clear();
  recheckQueue.length = 0;
  recheckRunning = false;
  focusRecheckInstalled = false;
  notify();
  listeners.clear();
  frameListeners.clear();
  if (clockTimer) clearTimeout(clockTimer);
  clockTimer = null;
  clockTimerAt = null;
  seenFrom = new WeakMap();
}
