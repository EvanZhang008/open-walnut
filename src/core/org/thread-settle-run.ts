/**
 * When the settled rule (thread-settle.ts) runs, always under the node's own lock, never a model call:
 *   - the turn his next chat message started ends, after its reply's card lines were written
 *     (session-hooks/builtins.ts, after reply-card.ts turnEndedWith): his message is what makes "he
 *     went on" true, and by then the reply has joined it to the thread of its subject, so no thread
 *     closes seconds before his follow-up lands on it. A thread that took a message or a join in
 *     that turn is left alone;
 *   - the server starts, and the switch turns on: every node, one at a time with a yield between,
 *     so the cards that already stand go without his doing anything.
 * Each close is logged with its node and count. Nothing runs on a replica, which keeps no Threads.
 */
import { log } from '../../logging/index.js';
import { doneDayFile, settleFile, settleOn, setSettle, type SettleOpts } from './thread-settle.js';
import type { EndedTask } from './thread-ended.js';
import type { ThreadsFile } from './threads-model.js';
import type { Task } from '../types.js';
import { keepsThreads } from './keeps-threads.js';

/** At most this many nodes per sweep (a node at a time). */
const SWEEP_NODES_MAX = 2_000;

async function tasksNow(): Promise<ReadonlyMap<string, EndedTask>> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  return new Map((await taskStoreSnapshot()).map((t) => [t.id, t] as const));
}

/** One node's settled threads closed (but `except`); their ids. A read first: no write when none settles. Never throws. */
export async function settleNode(taskId: string, why: 'turn' | 'start' | 'switch', except?: ReadonlySet<string>, tasks?: ReadonlyMap<string, EndedTask>, upTo?: string): Promise<string[]> {
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return [];
    const store = await import('./threads-store.js');
    const read = await store.readThreads(taskId);
    const known = tasks ?? await tasksNow();
    const opts = (): SettleOpts & { except?: ReadonlySet<string> } => ({ now: Date.now(), tasks: known, ...(except ? { except } : {}), ...(upTo ? { upTo } : {}) });
    if (!settleFile(read, opts()).closed.length) return [];
    const closed = await store.writeThreadsFor(taskId, (cur) => {
      const r = settleFile(cur, opts());
      return { file: r.file, out: r.closed, ...(r.closed.length ? { changed: { kind: 'swept' as const } } : {}) };
    });
    if (closed.length) log.task.info('org threads: settled threads closed', { taskId, why, closed: closed.length, threads: closed });
    return closed;
  } catch (err) {
    log.task.warn('org threads: settled threads not closed', { taskId, why, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/** How long the turn end waits for its reply's card lines to be written before it settles anyway. */
const CARDS_WAIT_MS = 15_000;
/** With nothing known of the turn before, a message of his this recent counts as this turn's. */
const TURN_LOOK_BACK_MS = 6 * 3600_000;
const ENDS_MAX = 500;
/** When each session's last turn ended (this process): the turn just ended began after it. */
const lastEnd = new Map<string, string>();

/** The threads holding a message of his newer than `since`: they took a message or a join this turn. Pure. */
export function touchedSince(file: ThreadsFile, since: string): Set<string> {
  return new Set(file.threads.filter((t) => t.messages.some((m) => m.at > since)).map((t) => t.id));
}

/** The node's newest answer under one of his messages, up to `upTo`: what came after it is this turn's. Pure. */
export function newestAnswerAt(file: ThreadsFile, upTo: string): string | null {
  let at: string | null = null;
  for (const t of file.threads) for (const m of t.messages) if (m.answer && m.answer.at <= upTo && (!at || m.answer.at > at)) at = m.answer.at;
  return at;
}

/**
 * The turn of `sessionId` on node `task` ended at `endedAt`: once its card lines are written, the
 * node's threads settle, but those that took a message or a join in this turn. This turn began
 * after the session's last turn end here, and after the node's last answer read before it (this
 * turn's own answer is read a moment after its end: thread-answers.ts), whichever is earlier, so a
 * restart that forgot the last end only leaves more threads alone. Never throws.
 */
export async function settleAtTurnEnd(task: Pick<Task, 'id' | 'org_role'> & { threads_on?: boolean }, sessionId: string, endedAt?: string): Promise<void> {
  try {
    if (!keepsThreads(task)) return;
    const end = endedAt ?? new Date().toISOString();
    const store = await import('./threads-store.js');
    // Read first, before this turn's answer is read under his message.
    const before = await store.readThreads(task.id);
    const prev = lastEnd.get(sessionId);
    lastEnd.delete(sessionId);
    lastEnd.set(sessionId, end);
    if (lastEnd.size > ENDS_MAX) lastEnd.delete(lastEnd.keys().next().value!);
    if (!(await settleOn())) return;
    const since = [newestAnswerAt(before, end), prev].filter((x): x is string => !!x).sort()[0] ?? new Date(Date.parse(end) - TURN_LOOK_BACK_MS).toISOString();
    const { cardsWritten } = await import('../sessions/status-thread-carded.js');
    await cardsWritten(sessionId, CARDS_WAIT_MS);
    const except = new Set([...touchedSince(before, since), ...touchedSince(await store.readThreads(task.id), since)]);
    // Only his words up to this turn's end: a message sent since starts the next turn, settled at its end.
    await settleNode(task.id, 'turn', except, undefined, end);
  } catch (err) {
    log.task.warn('org threads: settled threads not read at the turn end', { taskId: task.id, sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The done threads of node `taskId` a day after their newest answer close (thread-settle.ts
 * doneDayFile), checked on the overdue reminder's pass over the nodes (thread-recheck.ts), never a
 * timer per thread. `file`: the node's threads as that pass read them: no write when none is due.
 * Never throws.
 */
export async function closeDoneDays(taskId: string, file: ThreadsFile, now: number): Promise<string[]> {
  try {
    if (!(await settleOn()) || !doneDayFile(file, now).closed.length) return [];
    const store = await import('./threads-store.js');
    const closed = await store.writeThreadsFor(taskId, (cur) => {
      const r = doneDayFile(cur, now);
      return { file: r.file, out: r.closed, ...(r.closed.length ? { changed: { kind: 'swept' as const } } : {}) };
    });
    if (closed.length) log.task.info('org threads: done threads closed a day after their answer', { taskId, closed: closed.length, threads: closed });
    return closed;
  } catch (err) {
    log.task.warn('org threads: done threads not closed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

let sweeping: Promise<number> | null = null;

/** Every node, one at a time with a yield between. Returns how many threads closed; one sweep at a time. */
export function settleAllNodes(why: 'start' | 'switch'): Promise<number> {
  sweeping ??= (async () => {
    try {
      if (!(await settleOn())) return 0;
      const store = await import('./threads-store.js');
      const nodes = (await store.threadTaskIds()).slice(0, SWEEP_NODES_MAX);
      const tasks = await tasksNow();
      let n = 0;
      for (const node of nodes) {
        n += (await settleNode(node, why, undefined, tasks)).length;
        await new Promise<void>((r) => setImmediate(r));
      }
      log.task.info('org threads: settled sweep done', { why, nodes: nodes.length, closed: n });
      return n;
    } catch (err) {
      log.task.warn('org threads: settled sweep failed', { why, error: err instanceof Error ? err.message : String(err) });
      return 0;
    } finally {
      sweeping = null;
    }
  })();
  return sweeping;
}

let seen: boolean | undefined;

/** The switch as every config change reads it (user-status-sync.ts): turned on, the standing cards are swept. */
export function noteSettleSwitch(on: boolean): void {
  setSettle(on);
  const turnedOn = seen === false && on;
  seen = on;
  if (turnedOn) void settleAllNodes('switch');
}

/** Tests only. */
export function resetSettleRun(): void { seen = undefined; lastEnd.clear(); }
