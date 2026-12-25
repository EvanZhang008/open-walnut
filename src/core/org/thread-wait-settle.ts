/**
 * When the defaults of one session end (thread-wait-time.ts: times nobody chose), put right after a write gave
 * one or left a thread waiting with none, when its task is parked or comes back, and before one that is due wakes anybody. Run by the step of the
 * snoozes (thread-snooze-wake.ts); what is due for it is kept in thread-snooze-times.ts.
 *
 *  - Its task is parked (WAITING): it comes back by its own clock or trigger. The defaults take the clock's time
 *    (`clock`), which his page then shows, and wake nobody. With no clock, one that is due waits on in silence.
 *  - Else they end together, at the earliest of them: that one turn looks at them all, and none waits past its
 *    time. One that had taken a clock whose park ended early has its own length again, from now.
 *  - A turn of the session is running: it may park, write or close yet, so it is looked at a minute later.
 *  - A finished or deleted task: left as they are, and they end in silence.
 */
import type { SessionRecord, Task } from '../types.js';
import type { OrgThread, ThreadSnoozed, ThreadWriter } from './threads-model.js';
import { defaultNodes, unsettle } from './thread-snooze-times.js';
import { defaultWaitMs, defaultWaitOf, firstWait, waitsUntimed } from './thread-wait-time.js';

const AGAIN_MS = 60_000;
/** A default that is due while its task is parked with no clock is looked at again after this. */
const PARKED_AGAIN_MS = 24 * 60 * 60_000;

/** The clock a parked task comes back by, null for a park with none (a trigger), undefined for a task that is not parked. Pure. */
export function parkClock(task: Pick<Task, 'phase' | 'wait_until'>): string | null | undefined {
  if (task.phase !== 'WAITING') return undefined;
  return task.wait_until && Number.isFinite(Date.parse(task.wait_until)) ? new Date(task.wait_until).toISOString() : null;
}

/** What each default of one session becomes at `nowMs`, by thread id; one not named stays. Pure. */
export function settledWaits(waits: ReadonlyArray<{ id: string; s: ThreadSnoozed }>, park: string | null | undefined, nowMs: number): Map<string, ThreadSnoozed> {
  const out = new Map<string, ThreadSnoozed>();
  const put = (w: { id: string; s: ThreadSnoozed }, until: string, clock: boolean): void => {
    if (w.s.until === until && !!w.s.clock === clock) return;
    const { clock: _c, ...s } = w.s;
    out.set(w.id, { ...s, until, ...(clock ? { clock: true as const } : {}) });
  };
  // A clock that has passed is none to take: its task is woken by it, or waits for its host to be (task-wait-until.ts).
  if (park && Date.parse(park) > nowMs) { for (const w of waits) put(w, park, true); return out; }
  // The clock it had taken wakes its session now: the step gives it its next one (thread-snooze-wake.ts goOn).
  const live = waits.filter((w) => !(w.s.clock && Date.parse(w.s.until) <= nowMs));
  if (!live.length) return out;
  const own = (w: { s: ThreadSnoozed }): number => (w.s.clock ? nowMs + defaultWaitMs(w.s.byDefault ?? 1) : Date.parse(w.s.until));
  const first = Math.min(...live.map(own));
  const until = park === null && first <= nowMs ? nowMs + PARKED_AGAIN_MS : first;
  for (const w of live) put(w, new Date(until).toISOString(), false);
  return out;
}

async function inTurn(taskId: string): Promise<boolean> {
  const [{ getSessionsForTask }, { pickDeliverySession }, { inTurnNow }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js')]);
  const session = pickDeliverySession(await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]));
  return !!session && inTurnNow(session);
}

/** Put the defaults of `taskId`'s session right, wherever their threads are, and give one to each waiting thread of its own with no time (`wakes`: a session can be woken for it). */
export async function settleDefaultWaits(taskId: string, task: Task | undefined, nowMs: number, wakes: boolean): Promise<void> {
  if (!task || task.phase === 'COMPLETE') return;
  const by: ThreadWriter = `task:${taskId}`;
  const nodes = defaultNodes(taskId);
  if (!nodes.length) return;
  if (await inTurn(taskId)) { unsettle(taskId, nowMs + AGAIN_MS); return; }
  const store = await import('./threads-store.js');
  const waits: Array<{ node: string; id: string; s: ThreadSnoozed }> = [];
  for (const node of nodes) for (const t of (await store.readThreads(node)).threads) {
    const s = defaultWaitOf(t, by) ?? (wakes && node === taskId && waitsUntimed(t) ? firstWait(by, nowMs) : undefined);
    if (s) waits.push({ node, id: t.id, s });
  }
  const next = settledWaits(waits, parkClock(task), nowMs);
  for (const node of new Set(waits.map((w) => w.node))) {
    // A default given or ended since the read is looked at by the write that did it.
    const was = new Map(waits.filter((w) => w.node === node).map((w) => [w.id, w.s]));
    await store.putDefaultWaits(node, (t: OrgThread) => {
      const s = was.get(t.id), now = defaultWaitOf(t, by);
      if (!s) return undefined;
      if (now) return now.at === s.at && now.until === s.until ? next.get(t.id) : undefined;
      return waitsUntimed(t) ? next.get(t.id) ?? s : undefined;
    });
  }
}
