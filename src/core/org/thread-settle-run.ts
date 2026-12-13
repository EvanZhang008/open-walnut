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
import { beforeHisOpenWord, doneDayFile, OPEN_WORD_MS, settleFile, settleOn, settleSeenOwnOn, setSettle, type SettleOpts, type SettleTask, type ThreadExtras } from './thread-settle.js';
import { actMarked, type OrgThread, type ThreadsFile } from './threads-model.js';
import type { Task } from '../types.js';
import { keepsThreads } from './keeps-threads.js';

/** At most this many nodes per sweep (a node at a time). */
const SWEEP_NODES_MAX = 2_000;

/** The task store's rows, read only, by id and as the list the node's view reads. */
export interface TasksNow { byId: ReadonlyMap<string, SettleTask>; all: readonly Task[] }
async function tasksNow(): Promise<TasksNow> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const all = await taskStoreSnapshot();
  return { byId: new Map(all.map((t) => [t.id, t] as const)), all };
}

/**
 * What the node's view adds to its stored threads (threads-store.ts nodeView): a decision asked in
 * a task, the node's own ask on a thread. Read before the lock, as every reader of his list reads it,
 * so a close by Walnut asks the same facts he sees (thread-settle.ts waitsOnHim; thread-complete-close-run.ts too).
 */
export async function extrasOf(taskId: string, threads: readonly OrgThread[], tasks: TasksNow): Promise<ReadonlyMap<string, ThreadExtras>> {
  const { nodeView } = await import('./threads-store.js');
  const out = new Map<string, ThreadExtras>();
  for (const t of (await nodeView(taskId, threads, tasks.all, { carry: false })).threads) {
    if (t.askedIn || t.heldAsk) out.set(t.id, { ...(t.askedIn ? { askedIn: t.askedIn } : {}), ...(t.heldAsk ? { heldAsk: t.heldAsk } : {}) });
  }
  return out;
}

/**
 * Why a settle pass runs, as its log line says: a turn's end (or a reply under his act), the start sweep,
 * the switch turned on, or the recheck pass over the cards holding only his act an hour on (act_waited).
 */
export type SettleWhy = 'turn' | 'start' | 'switch' | 'act_waited';

/** One node's settled threads closed (but `except`) as of `now`; their ids. A read first: no write when none settles. Never throws. */
export async function settleNode(taskId: string, why: SettleWhy, except?: ReadonlySet<string>, tasks?: TasksNow, upTo?: string, now?: number): Promise<string[]> {
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return [];
    const store = await import('./threads-store.js');
    const read = await store.readThreads(taskId);
    const known = tasks ?? await tasksNow();
    // A sweep never reads a message of his that a running turn still has to answer (thread-settle.ts beforeHisOpenWord).
    if (why !== 'turn') upTo ??= beforeHisOpenWord(read, now ?? Date.now());
    let extras: ReadonlyMap<string, ThreadExtras> = new Map();
    const { replyIsCardNow } = await import('./reply-is-card-switch.js');
    const replyIsCard = replyIsCardNow();
    // threads_settle_seen_own, read fresh: the rule reads it sync (thread-settle.ts settleSeenOwnNow).
    await settleSeenOwnOn();
    const opts = (): SettleOpts & { except?: ReadonlySet<string> } => ({ now: now ?? Date.now(), tasks: known.byId, extras, replyIsCard, ...(except ? { except } : {}), ...(upTo ? { upTo } : {}) });
    if (!settleFile(read, opts()).closed.length) return [];
    extras = await extrasOf(taskId, read.threads, known);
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

/** With nothing known of the turn before, a message of his this recent counts as this turn's. */
const TURN_LOOK_BACK_MS = 6 * 3600_000;
const ENDS_MAX = 500;
/** When each session's last turn ended (this process): the turn just ended began after it. */
const lastEnd = new Map<string, string>();

/**
 * The threads holding a message of his newer than `since`: they took a message or a join this turn.
 * With threads_settle_seen_own, his act on a card (a thanks: its mark, threads-model.ts actMarked) the node
 * already replied to asks nothing a reply could still join: that card settles at this turn's end (QA r31).
 * One with no reply yet (queued behind this turn) is held, here and by the rule (thread-settle.ts waitsOnHim;
 * review r31 r1, M2). Pure but for the switch.
 */
export function touchedSince(file: ThreadsFile, since: string): Set<string> {
  return new Set(file.threads.filter((t) => t.messages.some((m) => m.at > since && !(actMarked(m) && !!m.answer))).map((t) => t.id));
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
    // In the session's card-write chain, after this turn's entry: its reply's lines are written and
    // the thread his message opened is placed (reply-card.ts turnEndedWith, thread-for-now.ts
    // settleForNow) before anything here closes. Bounded like every entry of the chain.
    const { queueCardWrite } = await import('../sessions/status-thread-carded.js');
    await queueCardWrite(sessionId, async () => {
      const except = new Set([...touchedSince(before, since), ...touchedSince(await store.readThreads(task.id), since)]);
      // Only his words up to this turn's end: a message sent since starts the next turn, settled at its end.
      await settleNode(task.id, 'turn', except, undefined, end);
    });
  } catch (err) {
    log.task.warn('org threads: settled threads not read at the turn end', { taskId: task.id, sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Threads `ids` of node `taskId`, whose act of his just got the node's reply (reply-part-answers.ts
 * filePartAnswers, act-reply-read.ts readActReplies; threads_settle_seen_own), settle now as at their turn's end, his words read up to
 * `upTo`; every other thread waits for its own pass. It reads neither keepsThreads nor `kept` from
 * setThreadAnswers: both are safe to skip, the rule reads the stored file. Never throws.
 */
export async function settleActsReplied(taskId: string, ids: readonly string[], upTo: string, now?: number, why: 'turn' | 'act_waited' = 'turn'): Promise<string[]> {
  try {
    if (!(await settleOn())) return [];
    const store = await import('./threads-store.js');
    const keep = new Set(ids);
    const except = new Set((await store.readThreads(taskId)).threads.map((t) => t.id).filter((id) => !keep.has(id)));
    return await settleNode(taskId, why, except, undefined, upTo, now);
  } catch (err) {
    log.task.warn('org threads: threads his act was replied on not settled', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [];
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
    if (!(await settleOn()) || !doneDayFile(file, { now }).closed.length) return [];
    const tasks = await tasksNow();
    const opts = { now, tasks: tasks.byId, extras: await extrasOf(taskId, file.threads, tasks) };
    if (!doneDayFile(file, opts).closed.length) return [];
    const store = await import('./threads-store.js');
    const closed = await store.writeThreadsFor(taskId, (cur) => {
      const r = doneDayFile(cur, opts);
      return { file: r.file, out: r.closed, ...(r.closed.length ? { changed: { kind: 'swept' as const } } : {}) };
    });
    if (closed.length) log.task.info('org threads: done threads closed a day after their answer', { taskId, closed: closed.length, threads: closed });
    return closed;
  } catch (err) {
    log.task.warn('org threads: done threads not closed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/**
 * Threads of `file` whose newest message is his act (threads-model.ts actMarked) with no reply, past the
 * hour the rule holds it for a turn that may still answer it (thread-settle.ts actAwaitsReply,
 * OPEN_WORD_MS). Pure but for the switch.
 */
export function actsWaitedOut(file: ThreadsFile, now: number): string[] {
  return file.threads.filter((t) => {
    const m = t.messages[t.messages.length - 1];
    return !t.closed && t.state === 'answered' && !!m && actMarked(m) && !m.answer && now - Date.parse(m.at) >= OPEN_WORD_MS;
  }).map((t) => t.id);
}

/**
 * His act no reply came under (no turn ran for it, or one that filed nothing), an hour on: those cards
 * settle on the overdue reminder's pass over the nodes (thread-recheck.ts, every few minutes), as the
 * done threads' day does, never a timer per card. Without it such a card waited for the node's next
 * turn or a restart, and with no other turn it never closed (QA r33). `file`: the node's threads as that
 * pass read them, no write when none is due. Never throws.
 */
export async function settleActsWaitedOut(taskId: string, file: ThreadsFile, now: number): Promise<string[]> {
  try {
    await settleSeenOwnOn();
    const ids = actsWaitedOut(file, now);
    return ids.length ? await settleActsReplied(taskId, ids, new Date(now).toISOString(), now, 'act_waited') : [];
  } catch (err) {
    log.task.warn('org threads: threads holding only his act not settled', { taskId, error: err instanceof Error ? err.message : String(err) });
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
