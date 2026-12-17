/**
 * Compact by itself (experiment `threads_compact`; the run is thread-compact-run.ts): after a node's
 * turn ended and filed its replies, a thread of that node with COMPACT_AUTO_MIN or more replies he
 * has not read gets them combined, once for a burst.
 *
 *   heard    `org-threads:changed` of the kinds a turn end files replies with: `answered` (answers
 *            read from the chat at the turn's end) and `cards-read` (its card lines written). Every
 *            other kind is skipped, a compact's own `updated` among them, so a run never asks for
 *            the next one;
 *   wait     COMPACT_SOON_MS after the first such change; changes until then are read together, and
 *            a node is never run within COMPACT_FLOOR_MS of its last run;
 *   run      on the leader only, with the experiment and the org on, never while a leader switch
 *            stops writes. While he is in the node's chat the run waits (it would change the card
 *            he is looking at): asked again every COMPACT_QUIET_MS, for COMPACT_QUIET_MAX_MS at
 *            most. Then compactNode with COMPACT_AUTO_MIN, as Walnut.
 *
 * Nothing on an ephemeral server (its threads are a copy) unless WALNUT_THREAD_COMPACT_AUTO=1 asks,
 * and nothing with WALNUT_THREAD_COMPACT_AUTO=0. On an ephemeral server the turn end's answers are
 * heard only from the reply card (threads_reply_is_card: `answered`; threads_card_stream:
 * `cards-read`), since the chat reader (thread-answers.ts) does not run there; Compact needs the first
 * anyway. Each run that does not happen says why in the log (CompactNotRun): the hold while he is in
 * the chat every time, every other reason once until it changes for that node. A start replaces a
 * listener left running; a handle's stop stops only its own.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import type { SessionRecord } from '../types.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { marksOnly } from '../../lib/threads-change.js';
import { COMPACT_AUTO_MIN } from './thread-compact.js';
import type { CompactRun } from './thread-compact-run.js';

const BUS_NAME = 'org-thread-compact';

/** How long after a turn end filed replies its node is read, so a burst is combined once. */
export const COMPACT_SOON_MS = 2 * 60_000;
/** A node is run at most once per this long. */
export const COMPACT_FLOOR_MS = 5 * 60_000;
/** He is in the node's chat: the run is asked again this much later, for at most COMPACT_QUIET_MAX_MS. */
export const COMPACT_QUIET_MS = 5 * 60_000;
export const COMPACT_QUIET_MAX_MS = 30 * 60_000;

/** The kinds of the change that file no reply at a turn's end: skipped (a compact's own `updated` among them). */
const SKIPPED_KINDS: ReadonlySet<string> = new Set(['filed', 'opened', 'updated', 'merged', 'split', 'swept', 'moved', 'below']);

const REAL_WAITS = { soon: COMPACT_SOON_MS, floor: COMPACT_FLOOR_MS, quiet: COMPACT_QUIET_MS, quietMax: COMPACT_QUIET_MAX_MS };
let waits = REAL_WAITS;
const soon = new Map<string, ReturnType<typeof setTimeout>>();
const ranAt = new Map<string, number>();
const heldSince = new Map<string, number>();
let runs = 0;

/** When a node whose replies were filed at `now` is run: COMPACT_SOON_MS on, never within COMPACT_FLOOR_MS of its last run. Pure. */
export function compactWait(lastRunAt: number | undefined, now: number, w: { soon: number; floor: number } = { soon: COMPACT_SOON_MS, floor: COMPACT_FLOOR_MS }): number {
  return Math.max(w.soon, (lastRunAt ?? 0) + w.floor - now);
}

function arm(taskId: string, wait: number): boolean {
  if (soon.has(taskId)) return false;
  const timer = setTimeout(() => { soon.delete(taskId); void runCompactSoon(taskId); }, wait);
  timer.unref?.();
  soon.set(taskId, timer);
  return true;
}

/** A run of `taskId` soon; false when one already waits (its replies until then are combined together). */
export function compactSoon(taskId: string, now: number = Date.now()): boolean {
  return arm(taskId, compactWait(ranAt.get(taskId), now, waits));
}

async function heIsInChat(taskId: string, now: number): Promise<boolean> {
  const [{ getSessionsForTask }, { userInTaskChat }] = await Promise.all([import('../session-tracker.js'), import('./user-away.js')]);
  return userInTaskChat(taskId, await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]), COMPACT_QUIET_MS, now);
}

/** Why a node's run by itself did not happen: each its own line in the log, with the node's full id. */
export type CompactNotRun = 'follower' | 'writes_stopped' | 'compact_off' | 'org_off' | 'no_task' | 'no_threads' | 'in_chat';

/** The last reason logged per node, so a switch left off is said once, not at every turn end. */
const saidWhy = new Map<string, CompactNotRun>();

function notRun(taskId: string, why: CompactNotRun, extra: Record<string, unknown> = {}): null {
  if (why === 'in_chat' || saidWhy.get(taskId) !== why) log.task.info('thread compact: the run by itself did not happen for a node', { taskId, why, ...extra });
  saidWhy.set(taskId, why);
  return null;
}

/** At most this many skipped threads are named in the log line of a run that combined nothing. */
const SKIPS_LOGGED = 5;

/**
 * The run of one node, under the conditions above. Null when it was not run (off, a follower, a
 * switch's stop, a node that keeps no Threads, or he is in its chat: asked again), each said in the
 * log with its reason (CompactNotRun). Never throws.
 */
export async function runCompactSoon(taskId: string, now: number = Date.now()): Promise<CompactRun | null> {
  try {
    const [{ isFollower }, { isOrgEnabled }, run] = await Promise.all([import('../server-role.js'), import('./org-enabled.js'), import('./thread-compact-run.js')]);
    if (isFollower()) return notRun(taskId, 'follower');
    if (homeWritesStopped()) return notRun(taskId, 'writes_stopped');
    if (!(await run.compactOn())) return notRun(taskId, 'compact_off');
    if (!(await isOrgEnabled())) return notRun(taskId, 'org_off');
    const task = (await (await import('../task-manager.js')).listTasks()).find((t) => t.id === taskId);
    if (!task) return notRun(taskId, 'no_task');
    const { keepsThreads } = await import('./keeps-threads.js');
    if (!keepsThreads(task)) return notRun(taskId, 'no_threads');
    // He is in this chat: a combined reply would change the card under his eyes. Asked again shortly, for so long.
    const since = heldSince.get(taskId) ?? now;
    if (now - since < waits.quietMax && await heIsInChat(taskId, now)) {
      heldSince.set(taskId, since);
      arm(taskId, waits.quiet);
      return notRun(taskId, 'in_chat', { heldMs: now - since, againInMs: waits.quiet });
    }
    heldSince.delete(taskId);
    saidWhy.delete(taskId);
    ranAt.set(taskId, now);
    runs += 1;
    const out = await run.compactNode(taskId, { min: COMPACT_AUTO_MIN, by: 'agent', auto: true, now });
    if (!out.compacted.length) log.task.info('thread compact: the run by itself combined nothing on a node', { taskId, skippedCount: out.skipped.length, skipped: out.skipped.slice(0, SKIPS_LOGGED) });
    return out;
  } catch (err) {
    log.task.warn('thread compact: the run by itself failed for a node', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** The listener running now, by the handle that started it. */
let live: object | null = null;

function stopListening(): void {
  if (!live) return;
  live = null;
  bus.unsubscribe(BUS_NAME);
  for (const t of soon.values()) clearTimeout(t);
  soon.clear();
}

/** Start it (web/server.ts, beside the thread check). */
export function startThreadCompactAuto(opts: { ephemeral?: boolean } = {}): { stop: () => void } {
  const asked = process.env.WALNUT_THREAD_COMPACT_AUTO;
  if (asked === '0' || (opts.ephemeral && asked !== '1')) return { stop: () => {} };
  stopListening();
  const mine = {};
  live = mine;
  bus.subscribe(BUS_NAME, (event) => {
    const d = event.data as { taskId?: string; kind?: string } | undefined;
    // A turn's marks only (lib/threads-change.ts): no reply was filed.
    if (marksOnly(d)) return;
    if (!d?.taskId || !d.kind || SKIPPED_KINDS.has(d.kind)) return;
    compactSoon(d.taskId);
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] });
  return { stop: () => { if (live === mine) stopListening(); } };
}

/** Tests: the nodes waiting for their run, and how many runs were made. */
export function compactSoonWaiting(): string[] {
  return [...soon.keys()];
}
export const compactAutoRuns = (): number => runs;

/** Tests: shorter waits (null: the real ones; `quiet`, `quietMax`: the hold while he is in the chat), and forget every wait, run time and count. */
export function setCompactAutoWaitsForTests(w: { soon: number; floor: number; quiet?: number; quietMax?: number } | null): void {
  waits = w ? { ...REAL_WAITS, ...w } : REAL_WAITS;
}
export function resetCompactAutoForTests(): void {
  for (const t of soon.values()) clearTimeout(t);
  soon.clear();
  ranAt.clear();
  heldSince.clear();
  saidWhy.clear();
  runs = 0;
}
