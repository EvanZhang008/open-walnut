/**
 * How many transcript builds a session's own calls may run at once (GET /api/v1/sessions/:id/transcript).
 *
 * Each build reads and parses up to 16 MB of a session's history; built for an agent, one page
 * costs about 300 ms and a few hundred MB allocated. 2026-12-21 16:06 to 16:19Z on the Mac, one
 * routine's script read task_history for 167 sessions from 8 threads, 25 pages back each, five
 * passes: 2,046 builds in 13 minutes (0 to 14 an hour on other hours), right on top of the work the
 * Mac does after a wake; the server reached 7,317 MB. A call that names its session
 * (x-walnut-caller-sid: every op call from an agent session; a script or job outside any session
 * counts as one caller, `automation`) now waits for one of PER_CALLER slots, and all such calls
 * together for one of AGENTS_TOTAL. A call that names neither (the app, a page) never waits.
 * A wait that outlives its deadline gives up without building (the route answers 503 retry, as for
 * any read past its deadline).
 *
 * The slots are counted per place that builds: this server, or the host whose Walnut server builds its
 * own sessions' pages and sends the rows (`where`). A page built on a host is mostly a wait here, so a
 * caller may have more of them at once, and a host that stalls holds up only the reads of its own
 * sessions. 2026-12-30 04:11Z: a slow link kept each page of one host's sessions 5 to 15 s, two at a
 * time, and 23 of one agent's reads ran out of time in the queue without ever starting.
 */

import { registerBurstContext } from './observability/memory-ledger.js';

/** Builds one calling session may run at once. */
export const TRANSCRIPT_BUILDS_PER_CALLER = 2;
/** The same for sessions whose own host builds the page: this server only waits for the rows. */
export const TRANSCRIPT_HOST_BUILDS_PER_CALLER = 4;
/**
 * Builds all calling sessions together may run at once in one place (this server, or one host). A slot frees for the caller running the fewest
 * builds, so one caller's long queue never keeps another's single read waiting behind it.
 */
export const TRANSCRIPT_BUILDS_AGENTS_TOTAL = 6;
/**
 * Builds all calling sessions together may run at once in every place: each host's rows still come
 * through this server, so several slow hosts never add up to more than this.
 */
export const TRANSCRIPT_BUILDS_EVERYWHERE = 10;
/** A slot that comes with less than this left of the read's deadline gives up: the build could not answer in time. */
export const TRANSCRIPT_SLOT_MIN_LEFT_MS = 250;

export class SlotExpiredError extends Error {
  constructor() { super('the transcript build waited past its deadline for a slot'); this.name = 'SlotExpiredError'; }
}

interface Waiter { caller: string; where: string; giveUpAt: number; start: () => void; expire: () => void }

/** Where a build runs when no host builds it. */
const HERE = '';
/** place -> caller -> builds running now; a place or caller with none is not held. */
const running = new Map<string, Map<string, number>>();
const waiting: Waiter[] = [];
let waitedTotal = 0;
let expiredTotal = 0;

function runningAt(where: string): number {
  let n = 0;
  for (const c of running.get(where)?.values() ?? []) n += c;
  return n;
}

function runningEverywhere(): number {
  let n = 0;
  for (const where of running.keys()) n += runningAt(where);
  return n;
}

function runningOf(caller: string, where: string): number {
  return running.get(where)?.get(caller) ?? 0;
}

function canRun(caller: string, where: string): boolean {
  const share = where === HERE ? TRANSCRIPT_BUILDS_PER_CALLER : TRANSCRIPT_HOST_BUILDS_PER_CALLER;
  return runningEverywhere() < TRANSCRIPT_BUILDS_EVERYWHERE && runningAt(where) < TRANSCRIPT_BUILDS_AGENTS_TOTAL && runningOf(caller, where) < share;
}

function take(caller: string, where: string): void {
  const at = running.get(where) ?? new Map<string, number>();
  at.set(caller, (at.get(caller) ?? 0) + 1);
  running.set(where, at);
}

function release(caller: string, where: string, now: () => number): void {
  const at = running.get(where);
  const n = (at?.get(caller) ?? 1) - 1;
  if (n > 0) at?.set(caller, n); else at?.delete(caller);
  if (at?.size === 0) running.delete(where);
  for (;;) {
    // A waiter too close to its deadline leaves; of the rest that may run, the caller running the
    // fewest builds goes first, then the one that waited longest.
    let pick = -1;
    for (let i = 0; i < waiting.length;) {
      const w = waiting[i]!;
      if (now() > w.giveUpAt - TRANSCRIPT_SLOT_MIN_LEFT_MS) { waiting.splice(i, 1); expiredTotal++; w.expire(); continue; }
      if (canRun(w.caller, w.where) && (pick < 0 || runningOf(w.caller, w.where) < runningOf(waiting[pick]!.caller, waiting[pick]!.where))) pick = i;
      i++;
    }
    if (pick < 0) return;
    const [w] = waiting.splice(pick, 1);
    take(w!.caller, w!.where);
    w!.start();
  }
}

/**
 * Run `build` in a slot of `caller`'s (none: at once). Waits while the caller or all callers are
 * at their limit in `where` (the host that builds the page; none: this server); rejects with SlotExpiredError, never building, when the slot comes after `giveUpAt`.
 */
export async function withTranscriptBuildSlot<T>(
  caller: string | undefined, giveUpAt: number, build: () => Promise<T>, now: () => number = Date.now, where: string = HERE,
): Promise<T> {
  if (!caller) return build();
  if (now() > giveUpAt - TRANSCRIPT_SLOT_MIN_LEFT_MS) { expiredTotal++; throw new SlotExpiredError(); }
  if (!canRun(caller, where)) {
    waitedTotal++;
    await new Promise<void>((resolve, reject) => {
      const w: Waiter = { caller, where, giveUpAt, start: resolve, expire: () => reject(new SlotExpiredError()) };
      waiting.push(w);
      // Nothing frees a slot while every build runs long: the deadline itself ends the wait.
      const t = setTimeout(() => {
        const i = waiting.indexOf(w);
        if (i < 0) return;
        waiting.splice(i, 1);
        expiredTotal++;
        w.expire();
      }, Math.max(0, giveUpAt - TRANSCRIPT_SLOT_MIN_LEFT_MS - now()));
      t.unref?.();
      const start = w.start;
      w.start = () => { clearTimeout(t); start(); };
    });
  } else {
    take(caller, where);
  }
  try {
    return await build();
  } finally {
    release(caller, where, now);
  }
}

/** What the slots hold now and have done since start (the memory burst line's `transcriptSlots`). */
export function transcriptBuildSlotsNow(): { running: number; waiting: number; waited: number; expired: number } {
  return { running: runningEverywhere(), waiting: waiting.length, waited: waitedTotal, expired: expiredTotal };
}

registerBurstContext('transcriptSlots', transcriptBuildSlotsNow);

/** Tests only. */
export function _resetTranscriptBuildSlotsForTesting(): void {
  running.clear();
  waiting.length = 0;
  waitedTotal = 0;
  expiredTotal = 0;
}
