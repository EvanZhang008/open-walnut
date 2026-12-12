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
 */

import { log } from '../../logging/index.js';
import { physFootprintMb } from './footprint.js';
import { registerBurstContext } from './memory-ledger.js';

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

export interface HandlerGrowth { subscriber: string; event: string; at: number; ms: number; growMb: number; startMb: number; steps?: string; boot?: true }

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
let now = (): number => Date.now();
let uptimeS = (): number => process.uptime();

/** A started measurement: null for an event that is not measured or a footprint that cannot be read. */
export interface HandlerMark { subscriber: string; event: string; startedAt: number; startMb: number; steps: string[]; lastMb: number; stepped?: true; payload?: object; boot?: true }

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
    ...(payload ? { payload } : {}), ...(uptimeS() < BOOT_RAMP_S ? { boot: true as const } : {}),
  };
  if (payload) {
    let byName = running.get(payload);
    if (!byName) running.set(payload, (byName = new Map()));
    byName.set(subscriber, mark);
  }
  return mark;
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
    if (mb - mark.lastMb >= STEP_KEEP_MB) mark.steps.push(`${label}+${mb - mark.lastMb}`);
    mark.lastMb = mb;
  } catch { /* a measurement lost, nothing else */ }
}

export function endHandlerMark(mark: HandlerMark | null): void {
  if (!mark) return;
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
    if (mark.stepped && endMb - mark.lastMb >= STEP_KEEP_MB) mark.steps.push(`rest+${endMb - mark.lastMb}`);
    const row: HandlerGrowth = {
      subscriber: mark.subscriber, event: mark.event, at, ms: at - mark.startedAt, growMb: endMb - mark.startMb, startMb: mark.startMb,
      ...(mark.steps.length ? { steps: mark.steps.join(' ') } : {}),
      ...(mark.boot ? { boot: true as const } : {}),
    };
    // A slow handler that grew nothing (one that awaits a host) would push the rows that matter out.
    if (row.growMb < KEEP_MB && !(row.ms >= KEEP_MS && row.growMb >= SLOW_KEEP_MB)) return;
    ring.push(row);
    if (ring.length > RING) ring.shift();
    // The boot ramp's growth is the start's, not the handler's: no line of its own (BOOT_RAMP_S).
    if (row.growMb >= WARN_MB && !row.boot && at - lastWarnAt >= WARN_EVERY_MS) {
      lastWarnAt = at;
      log.obs.warn('memory grew while a bus handler ran', { ...row });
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
  try { return await work(); } finally { endHandlerMark(mark); }
}

/** The kept rows of the last half minute, the most growth first: what the burst line carries. */
export function recentHandlerGrowth(): HandlerGrowth[] {
  const since = now() - RECENT_MS;
  return ring.filter((r) => r.at >= since).sort((a, b) => b.growMb - a.growMb).slice(0, 8);
}

/** The burst line's `busHandlers`: one short row per kept handler, `boot` on one that started in the ramp. */
export function burstHandlerRows(): string[] {
  return recentHandlerGrowth().map((r) => `${r.subscriber}<${r.event} +${r.growMb}MB ${r.ms}ms${r.steps ? ` [${r.steps}]` : ''}${r.boot ? ' boot' : ''}`);
}

registerBurstContext('busHandlers', burstHandlerRows);

/** Tests only: a clock, an empty ring, every footprint read fresh (no reuse), and the process's uptime (default: past the boot ramp). */
export function _resetHandlerGrowthForTesting(clock?: () => number, uptime?: () => number): void {
  uptimeS = uptime ?? (clock ? (): number => BOOT_RAMP_S + 1 : (): number => process.uptime());
  ring.length = 0;
  lastWarnAt = 0;
  lastRead = { at: -Infinity, mb: null };
  now = clock ?? ((): number => Date.now());
  let step = 0;
  mono = clock ? (): number => (step += READ_REUSE_MS) : (): number => performance.now();
}
