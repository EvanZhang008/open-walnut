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
 */

import { registerBurstContext } from './observability/memory-ledger.js';

/** Builds one calling session may run at once. */
export const TRANSCRIPT_BUILDS_PER_CALLER = 2;
/**
 * Builds all calling sessions together may run at once. A slot frees for the caller running the fewest
 * builds, so one caller's long queue never keeps another's single read waiting behind it.
 */
export const TRANSCRIPT_BUILDS_AGENTS_TOTAL = 6;
/** A slot that comes with less than this left of the read's deadline gives up: the build could not answer in time. */
export const TRANSCRIPT_SLOT_MIN_LEFT_MS = 250;

export class SlotExpiredError extends Error {
  constructor() { super('the transcript build waited past its deadline for a slot'); this.name = 'SlotExpiredError'; }
}

interface Waiter { caller: string; giveUpAt: number; start: () => void; expire: () => void }

const running = new Map<string, number>();
let runningTotal = 0;
const waiting: Waiter[] = [];
let waitedTotal = 0;
let expiredTotal = 0;

function canRun(caller: string): boolean {
  return runningTotal < TRANSCRIPT_BUILDS_AGENTS_TOTAL && (running.get(caller) ?? 0) < TRANSCRIPT_BUILDS_PER_CALLER;
}

function take(caller: string): void {
  running.set(caller, (running.get(caller) ?? 0) + 1);
  runningTotal++;
}

function release(caller: string, now: () => number): void {
  const n = (running.get(caller) ?? 1) - 1;
  if (n > 0) running.set(caller, n); else running.delete(caller);
  runningTotal--;
  for (;;) {
    // A waiter too close to its deadline leaves; of the rest that may run, the caller running the
    // fewest builds goes first, then the one that waited longest.
    let pick = -1;
    for (let i = 0; i < waiting.length;) {
      const w = waiting[i]!;
      if (now() > w.giveUpAt - TRANSCRIPT_SLOT_MIN_LEFT_MS) { waiting.splice(i, 1); expiredTotal++; w.expire(); continue; }
      if (canRun(w.caller) && (pick < 0 || (running.get(w.caller) ?? 0) < (running.get(waiting[pick]!.caller) ?? 0))) pick = i;
      i++;
    }
    if (pick < 0) return;
    const [w] = waiting.splice(pick, 1);
    take(w!.caller);
    w!.start();
  }
}

/**
 * Run `build` in a slot of `caller`'s (none: at once). Waits while the caller or all callers are
 * at their limit; rejects with SlotExpiredError, never building, when the slot comes after `giveUpAt`.
 */
export async function withTranscriptBuildSlot<T>(
  caller: string | undefined, giveUpAt: number, build: () => Promise<T>, now: () => number = Date.now,
): Promise<T> {
  if (!caller) return build();
  if (now() > giveUpAt - TRANSCRIPT_SLOT_MIN_LEFT_MS) { expiredTotal++; throw new SlotExpiredError(); }
  if (!canRun(caller)) {
    waitedTotal++;
    await new Promise<void>((resolve, reject) => {
      const w: Waiter = { caller, giveUpAt, start: resolve, expire: () => reject(new SlotExpiredError()) };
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
    take(caller);
  }
  try {
    return await build();
  } finally {
    release(caller, now);
  }
}

/** What the slots hold now and have done since start (the memory burst line's `transcriptSlots`). */
export function transcriptBuildSlotsNow(): { running: number; waiting: number; waited: number; expired: number } {
  return { running: runningTotal, waiting: waiting.length, waited: waitedTotal, expired: expiredTotal };
}

registerBurstContext('transcriptSlots', transcriptBuildSlotsNow);

/** Tests only. */
export function _resetTranscriptBuildSlotsForTesting(): void {
  running.clear();
  runningTotal = 0;
  waiting.length = 0;
  waitedTotal = 0;
  expiredTotal = 0;
}
