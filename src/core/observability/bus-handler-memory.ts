/**
 * How much the process grew while each handler of a turn-boundary event ran: the event bus reads
 * the footprint when it hands such an event to a subscriber and again when that subscriber's work
 * settles. The server's biggest memory jumps (0.5 to 2.4 GB within a second, 2026-12-06 on the
 * Mac) start a second or two after a session's turn ends or starts, while its own CPU profile
 * holds almost no samples of them, so the work that grew is named here instead: the `memory
 * burst` line carries the handlers that settled in the last half minute with what grew while
 * they ran, and one that grew a lot logs a line of its own.
 *
 * A delta counts everything the process allocated in that time, other work's too: a handler that
 * ran across a jump shows it, and so may one beside it. Read the overlap, not one row.
 *
 * Only the events below are measured (about 20 microseconds a read, footprint.ts): the bus also
 * carries tens of thousands of streaming deltas, which never reach a read. One emit hands an
 * event to a score of subscribers in a row, so a reading is reused for READ_REUSE_MS: what a
 * handler grows in under that is not worth a row.
 *
 * A handler that starts in the first BOOT_RAMP_S of the process ran inside the boot ramp: every
 * start grows the server 450 to 1,150 MB in its first ten seconds with no handler running (the
 * memory burst lines of the Mac's starts, 2026-12-10 to 12-12), so its row is marked `boot` and
 * logs no line of its own; the burst line still shows it. 2026-12-12 12:05Z: session-request-watch
 * awaited 4 s from second 4 of a start, and its row read +381 MB, what that start grew anyway.
 *
 * The same for the wake ramp: a handler that starts within WAKE_RAMP_MS of the machine's latest wake
 * (lib/sleep-ledger.ts lastWokeAt) runs while the jobs due during the sleep take their turns and the
 * app reloads, and its row is marked `wake`, with no line of its own. 2026-12-18 02:38Z: 34 s after a
 * 6-minute sleep, session-request-watch read +702 MB in 5,026 ms with no host wait, inside a burst
 * that had risen 3,464 to 5,567 MB in the 14 s before it started, at the same rate.
 *
 * What grew while a handler only waited on another machine's Walnut server is not its own: each
 * handler runs under a remote-wait meter (core/remote-wait.ts) that every call to another host
 * reports into, and which reads the footprint when such a stretch begins and ends. A row's
 * `growMb` is its own growth (the total less what grew inside those stretches, never below 0),
 * what grew outside them: past `totalMb` when the process shrank inside a wait (other work's memory
 * freed meanwhile; 2026-12-17 00:15Z, awaited -17 MB read own +466 MB of a total +449 MB),
 * what ranks it and what its warn and its steps go by; `totalMb`, `awaitedMs` and `awaitedMb`
 * keep the rest in sight. 2026-12-15 18:30Z: session-request-watch's 6.1 s on a task's phase
 * edge were one transcript read on clouddev (6,106 ms over the link) while other work grew the
 * process 377 MB, and its row warned as if the hook had.
 */

import { log } from '../../logging/index.js';
import { physFootprintMb } from './footprint.js';
import { registerBurstContext } from './memory-ledger.js';
import { RemoteWaitMeter, outsideRemoteWait, runUnderRemoteWaitMeter } from '../remote-wait.js';
import { openWork, type Work } from './work-memory.js';
import { lastWokeAt } from '../../lib/sleep-ledger.js';

/** The events that end, start or move a turn or a task: what runs right before a jump. */
export const MEASURED_EVENTS: ReadonlySet<string> = new Set([
  'session:result', 'session:ended', 'session:started', 'session:status-changed',
  'task:updated', 'task:phase-changed', 'task:created', 'board:changed',
]);

/** A handler that grew this much (MB), or ran this long (ms) and grew SLOW_KEEP_MB, is kept for the burst line. */
const KEEP_MB = 50;
const KEEP_MS = 500;
const SLOW_KEEP_MB = 5;
/** A handler that grew this much logs a line of its own, at most once a minute. */
const WARN_MB = 300;
const WARN_EVERY_MS = 60_000;
/** Kept rows: the newest only, for the burst line's last half minute. */
const RING = 60;
const RECENT_MS = 30_000;
/** A handler that starts this soon after the process did runs inside the boot ramp (event-loop-sections.ts BOOT_SECTION_MS for stalls). */
export const BOOT_RAMP_S = 120;
/** A handler that starts this soon after a wake runs inside the wake ramp (background-turns.ts WAKE_WINDOW_MAX_MS). */
export const WAKE_RAMP_MS = 3 * 60_000;

/**
 * `growMb`: the handler's own growth. With a wait on another host: `totalMb` (all that grew while it
 * ran), `awaitedMs` and `awaitedMb` (inside those waits), `awaitedOn` (the hosts it waited on).
 */
export interface HandlerGrowth {
  subscriber: string; event: string; at: number; ms: number; growMb: number; startMb: number; steps?: string; boot?: true; wake?: true
  totalMb?: number; awaitedMs?: number; awaitedMb?: number; awaitedOn?: string
}

const ring: HandlerGrowth[] = [];
const READ_REUSE_MS = 2;
let lastRead: { at: number; mb: number | null } = { at: -Infinity, mb: null };
let mono = (): number => performance.now();
function footprintNow(): number | null {
  const t = mono();
  if (t - lastRead.at < READ_REUSE_MS) return lastRead.mb;
  lastRead = { at: t, mb: physFootprintMb() };
  return lastRead.mb;
}
let lastWarnAt = 0;
let lastWaitedLineAt = 0;
let now = (): number => Date.now();
let uptimeS = (): number => process.uptime();
/** The machine's latest wake (wall clock), if this process saw one. */
let wokeAtNow: () => number | undefined = lastWokeAt;
function inWakeRamp(): boolean {
  const woke = wokeAtNow();
  return woke !== undefined && now() - woke < WAKE_RAMP_MS;
}

/** A started measurement: null for an event that is not measured or a footprint that cannot be read. */
export interface HandlerMark {
  subscriber: string; event: string; startedAt: number; startMb: number; steps: string[]; lastMb: number; stepped?: true; payload?: object; boot?: true; wake?: true
  /** The handler's waits on other hosts, and what grew inside them by its last step. */
  waits: RemoteWaitMeter; lastAwaitedMb: number
  /** The handler among the other kinds of work (work-memory.ts), so what it grew is named beside a request's. */
  work: Work
  /** Ended already: a second end is nothing. */
  ended?: true
}

/** A step of a handler that grew this much (MB) is named on its row. */
const STEP_KEEP_MB = 20;
/** The marks of each emitted event object still running, by subscriber: what handlerStep finds. */
const running = new WeakMap<object, Map<string, HandlerMark>>();

/** `payload`: the event object handed to the subscriber, so its handler can name its steps (handlerStep). */
export function startHandlerMark(subscriber: string, event: string, payload?: object): HandlerMark | null {
  if (!MEASURED_EVENTS.has(event)) return null;
  const startMb = footprintNow();
  if (startMb === null) return null;
  const mark: HandlerMark = {
    subscriber, event, startedAt: now(), startMb, steps: [], lastMb: startMb,
    waits: new RemoteWaitMeter(() => now(), footprintNow), lastAwaitedMb: 0,
    work: openWork(`on ${event} ${subscriber}`),
    ...(payload ? { payload } : {}), ...(uptimeS() < BOOT_RAMP_S ? { boot: true as const } : {}),
    ...(inWakeRamp() ? { wake: true as const } : {}),
  };
  if (payload) {
    let byName = running.get(payload);
    if (!byName) running.set(payload, (byName = new Map()));
    byName.set(subscriber, mark);
  }
  return mark;
}

/**
 * Run a bus handler: a measured one (its own code and every await under it) so its waits on other
 * hosts report into its mark; any other outside every meter, never in the emitter's (a tick that
 * emits a reap would else take its hooks for strands of its own work).
 */
export function runMeasured<T>(mark: HandlerMark | null, fn: () => T): T {
  return mark ? runUnderRemoteWaitMeter(mark.waits, () => mark.work.run(fn)) : outsideRemoteWait(fn);
}

/** What a mark grew since its last step that is its own: the growth less what grew inside its host waits meanwhile. */
function ownSinceStep(mark: HandlerMark, mb: number): number {
  const awaited = mark.waits.waitMb();
  const own = Math.max(0, mb - mark.lastMb - Math.max(0, awaited - mark.lastAwaitedMb));
  mark.lastMb = mb;
  mark.lastAwaitedMb = awaited;
  return own;
}

/**
 * A handler of a measured event names the step it just finished: one that grew STEP_KEEP_MB or more
 * shows on its row (`main-ai<session:result +233MB 645ms [phase+210]`). Cheap (one footprint read);
 * a step of an event or subscriber that is not measured is nothing.
 *
 * 2026-12-07, the Mac: main-ai's turn-end handler grew 190 to 266 MB in under a second four times in
 * a day, and its row could not say which of its dozen awaited steps did.
 */
export function handlerStep(payload: object, subscriber: string, label: string): void {
  try {
    const mark = running.get(payload)?.get(subscriber);
    if (!mark) return;
    const mb = footprintNow();
    if (mb === null) return;
    mark.stepped = true;
    const own = ownSinceStep(mark, mb);
    if (own >= STEP_KEEP_MB) mark.steps.push(`${label}+${own}`);
  } catch { /* a measurement lost, nothing else */ }
}

export function endHandlerMark(mark: HandlerMark | null): void {
  if (!mark || mark.ended) return;
  mark.ended = true;
  mark.work.end();
  // Never a throw into the bus's dispatch: it would read as the subscriber's failure.
  try {
    if (mark.payload) running.get(mark.payload)?.delete(mark.subscriber);
    const endMb = footprintNow();
    if (endMb === null) return;
    const at = now();
    // The growth after the last named step of a handler that names its steps, even when no earlier
    // step grew: a row whose whole growth came after its last step otherwise named no step at all
    // (2026-12-12 02:11Z, seven rows of 61 to 244 MB, none with a step). A handler that names none
    // gets no `rest`: it would only repeat its growth.
    const rest = ownSinceStep(mark, endMb);
    if (mark.stepped && rest >= STEP_KEEP_MB) mark.steps.push(`rest+${rest}`);
    const waited = mark.waits.close();
    const totalMb = endMb - mark.startMb;
    const awaitedMb = mark.lastAwaitedMb;
    const row: HandlerGrowth = {
      subscriber: mark.subscriber, event: mark.event, at, ms: at - mark.startedAt, growMb: Math.max(0, totalMb - awaitedMb), startMb: mark.startMb,
      ...(mark.steps.length ? { steps: mark.steps.join(' ') } : {}),
      ...(mark.boot ? { boot: true as const } : {}),
      ...(mark.wake ? { wake: true as const } : {}),
      ...(waited.remoteWaitMs > 0 || awaitedMb > 0
        ? { totalMb, awaitedMs: waited.remoteWaitMs, awaitedMb, awaitedOn: mark.waits.askedHosts().join(',') }
        : {}),
    };
    // A slow handler that grew nothing (one that awaits a host) would push the rows that matter out.
    // Kept by all it grew, so a row whose growth came inside its host waits still shows.
    if (totalMb < KEEP_MB && !(row.ms >= KEEP_MS && totalMb >= SLOW_KEEP_MB)) return;
    ring.push(row);
    if (ring.length > RING) ring.shift();
    // Only its own growth warns: what grew while it waited on another host was other work's.
    // The boot ramp's growth is the start's, not the handler's: no line of its own (BOOT_RAMP_S).
    if (row.growMb >= WARN_MB && !row.boot && !row.wake && at - lastWarnAt >= WARN_EVERY_MS) {
      lastWarnAt = at;
      log.obs.warn('memory grew while a bus handler ran', { ...row });
    } else if ((row.totalMb ?? 0) >= WARN_MB && !row.boot && !row.wake && at - lastWaitedLineAt >= WARN_EVERY_MS) {
      // Grown inside its host waits: likely other work's, but a big answer it parsed before the wait
      // ended, or its own work beside a call, count there too. Findable, never an alarm.
      lastWaitedLineAt = at;
      log.obs.info('memory grew while a bus handler waited on another host', { ...row });
    }
  } catch { /* a measurement lost, nothing else */ }
}

/**
 * Work a subscriber of a measured event starts later or hands off (a timer, a dispatcher that
 * returns at once), measured as a handler of that event: its own row on the burst line. Without it,
 * such work grows the process while no row names it (org/thread-answers.ts reads a turn 1.5 s after
 * its result).
 */
export async function measuredWork<T>(subscriber: string, event: string, work: () => Promise<T>): Promise<T> {
  const mark = startHandlerMark(subscriber, event);
  try { return await runMeasured(mark, work); } finally { endHandlerMark(mark); }
}

/**
 * The kept rows of the last half minute, the most total growth first: what the burst line carries.
 * By all a row grew, not its own: growth inside a host wait may still be its (an answer it parsed,
 * its own work beside a call), and such a row must not drop out of the eight.
 */
export function recentHandlerGrowth(): HandlerGrowth[] {
  const since = now() - RECENT_MS;
  const all = (r: HandlerGrowth): number => r.totalMb ?? r.growMb;
  return ring.filter((r) => r.at >= since).sort((a, b) => all(b) - all(a)).slice(0, 8);
}

/**
 * The burst line's `busHandlers`: one short row per kept handler, its own growth first; `awaited`
 * what grew inside its waits on other hosts, and how long it waited; `boot` on one that started in the ramp.
 */
export function burstHandlerRows(): string[] {
  return recentHandlerGrowth().map((r) => `${r.subscriber}<${r.event} +${r.growMb}MB ${r.ms}ms${r.steps ? ` [${r.steps}]` : ''}`
    + `${r.awaitedOn !== undefined ? ` awaited +${r.awaitedMb}MB ${r.awaitedMs}ms on ${r.awaitedOn}` : ''}${r.boot ? ' boot' : ''}${r.wake ? ' wake' : ''}`);
}

registerBurstContext('busHandlers', burstHandlerRows);

/** Tests only: a clock, an empty ring, every footprint read fresh (no reuse), and the process's uptime (default: past the boot ramp). */
export function _resetHandlerGrowthForTesting(clock?: () => number, uptime?: () => number, wokeAt?: () => number | undefined): void {
  wokeAtNow = wokeAt ?? (clock ? (): undefined => undefined : lastWokeAt);
  uptimeS = uptime ?? (clock ? (): number => BOOT_RAMP_S + 1 : (): number => process.uptime());
  ring.length = 0;
  lastWarnAt = 0;
  lastWaitedLineAt = 0;
  lastRead = { at: -Infinity, mb: null };
  now = clock ?? ((): number => Date.now());
  let step = 0;
  mono = clock ? (): number => (step += READ_REUSE_MS) : (): number => performance.now();
}
