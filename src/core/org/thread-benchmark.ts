/**
 * The Threads benchmark (experiment threads_benchmark; 2026-12-16, the user: "Have to build a bench
 * mark system run at backend periodically", after asking whether every chat message of his becoming
 * a thread makes a mess). Every BENCH_EVERY_MS each node that keeps Threads is counted once, one
 * node at a time: what his messages of today and of yesterday opened and what became of those
 * threads (thread-benchmark-rules.ts: merged away and by whom, kept, split, closed and by whom).
 * Beside them the row keeps what the thread check found that day (thread-audit-store.ts) and his
 * complaints the reflection kept from that node's chat (pains.ts). No model reads anything: every
 * number is counted from the node's own threads (2026-12-18: the model's read of the day was
 * removed; tests/core/org/thread-benchmark-no-model-guard.test.ts keeps it out).
 * One row per node and day (thread-benchmark-store.ts), read with GET /api/v1/thread-benchmark and
 * the op thread_benchmark; `run` counts one node now.
 *
 * It only measures: it changes no thread and tells no node anything, so it runs with the org off too
 * (a task with Threads on keeps them without an org; the thread check stops there because its notes
 * go to nodes). A day is counted again until SETTLE_MS after it ended (a thread opened late in the
 * day is merged minutes later), then it is final. A node's first count also fills the BACKFILL_DAYS
 * before, and a count after days with none (the server was off) fills those days (`backfilled`).
 * Leader only, never on an ephemeral server, the switch read at every pass (off stops it with no
 * restart). The log holds counts only.
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { experimentalEnabled } from '../experimental.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { withBackgroundTurn } from '../background-turns.js';
import { DAY_MS, dayCounts, dayVerdict, dayWindow, openNow, type BenchCounts } from './thread-benchmark-rules.js';
import { dayOf, readBench, writeRows, type BenchFile, type BenchRow } from './thread-benchmark-store.js';

const HOUR = 3_600_000;
/** How often one node is counted, how often the clock looks, and how many nodes one look counts. */
export const BENCH_EVERY_MS = 6 * HOUR;
const TICK_MS = 30 * 60_000;
const FIRST_TICK_MS = 7 * 60_000;
const NODES_PER_TICK = 12;
/** A day is final this long after it ended: its late threads had time to be merged or kept. */
export const SETTLE_MS = 6 * HOUR;
/**
 * A node counted for the first time gets this many days before yesterday too, and one counted again
 * after days with no count (the server was off) those days, at most this many, from what its threads
 * still hold (a closed thread is kept a week, at most CLOSED_KEPT of them a node), marked `backfilled`.
 */
export const BACKFILL_DAYS = 7;
/** A completed task is still counted this long after it last changed (its last day gets its final row). */
const COMPLETE_KEPT_MS = 2 * DAY_MS;
export async function threadBenchmarkOn(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    return experimentalEnabled((await getConfig()).experimental, 'threads_benchmark');
  } catch {
    return false;
  }
}

export interface BenchResult {
  taskId: string;
  ran: boolean;
  why?: 'off' | 'follower' | 'no_task' | 'no_threads' | 'stopped' | 'failed';
  /** The rows counted (today's, and yesterday's until it is final), newest day first. */
  rows: Array<{ date: string; row: BenchRow }>;
}

const idle = (taskId: string, why: BenchResult['why']): BenchResult => ({ taskId, ran: false, why, rows: [] });

/** Nothing of the day is on this node's threads: no row is written for it. Pure. */
export function emptyDay(c: BenchCounts): boolean {
  return !c.messages && !c.opened && !c.nodeOpened && !c.splits && !c.hisMerges && !c.agentMerges && !Object.values(c.closed).some(Boolean);
}

/** Today and the `n - 1` UTC days before it, newest first. Pure. */
export function benchDates(now: number, n: number): string[] {
  return Array.from({ length: n }, (_, i) => dayOf(now - i * DAY_MS));
}

/**
 * The days one node is counted for now, newest first: today and yesterday, and back to the day
 * after its newest final row (a row not final before it too), so the days a server that was off
 * missed get their rows and a day left open gets its final one; a node with no row yet, the
 * BACKFILL_DAYS before yesterday. At most 2 + BACKFILL_DAYS. Pure.
 */
export function nodeDates(file: BenchFile, taskId: string, now: number): string[] {
  const mine = Object.keys(file.days).filter((d) => !!file.days[d][taskId]).sort();
  if (!mine.length) return benchDates(now, 2 + BACKFILL_DAYS);
  const lastFinal = mine.filter((d) => file.days[d][taskId].final).at(-1);
  const open = mine.find((d) => !file.days[d][taskId].final);
  const after = lastFinal ? dayOf(Date.parse(`${lastFinal}T00:00:00.000Z`) + DAY_MS) : mine[0];
  const start = open && open < after ? open : after;
  const span = Math.round((Date.parse(`${dayOf(now)}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / DAY_MS) + 1;
  return benchDates(now, Math.min(2 + BACKFILL_DAYS, Math.max(2, span)));
}

/** His complaints the reflection kept, per UTC day and per task whose chat he said them in: every reflecting node's pain registry, read once a pass. Never throws. */
export async function complaintsByDay(all: readonly Task[], dates: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const [{ dutyOn }, { readPainsFile }] = await Promise.all([import('./duties/node-duties.js'), import('./reflection/pains-store.js')]);
    const wanted = new Set(dates);
    const seen = new Set<string>();
    for (const node of all) {
      if (!dutyOn(node, 'reflection')) continue;
      const pains = await readPainsFile(node.id);
      if (pains.state !== 'ok') continue;
      for (const p of pains.entries) for (const q of p.quotes) {
        const date = q.at.slice(0, 10);
        if (!q.taskId || !wanted.has(date)) continue;
        // One complaint kept by two reflecting nodes (Main and a lead) is one.
        const once = `${q.taskId} ${q.at} ${q.text}`;
        if (seen.has(once)) continue;
        seen.add(once);
        const key = complaintKey(date, q.taskId);
        out.set(key, (out.get(key) ?? 0) + 1);
      }
    }
  } catch (err) {
    log.task.debug('thread benchmark: the pain registries were not read, the rows go without complaints', { error: err instanceof Error ? err.message : String(err) });
  }
  return out;
}
const complaintKey = (date: string, taskId: string): string => `${date} ${taskId}`;

interface BenchOpts { now?: number; tasks?: readonly Task[]; complaints?: ReadonlyMap<string, number>; write?: boolean }

/** The counts running now, per node: a run-now and the clock's pass on one node are one count, never two. */
const counting = new Map<string, { count: Promise<BenchResult>; writes: boolean }>();

/**
 * The count of one node now: today's row and yesterday's while it is not final (nodeDates). With
 * `write` false the rows are only returned (the clock writes every node's in one write). A count of
 * the node already running is joined: its rows are the answer, written here when the joined count
 * leaves the writing to its pass (a run-now that met the clock shows its rows at once). Never throws.
 */
export function benchNode(taskId: string, opts: BenchOpts = {}): Promise<BenchResult> {
  const running = counting.get(taskId);
  if (running) {
    if (opts.write === false || running.writes) return running.count;
    return running.count.then(async (r) => {
      if (r.ran && !homeWritesStopped()) await writeRows(r.rows.map((row) => ({ ...row, taskId })), opts.now ?? Date.now()).catch(() => {});
      return r;
    });
  }
  const mine = { count: countNode(taskId, opts), writes: opts.write !== false };
  counting.set(taskId, mine);
  void mine.count.finally(() => { if (counting.get(taskId) === mine) counting.delete(taskId); });
  return mine.count;
}

async function countNode(taskId: string, opts: BenchOpts): Promise<BenchResult> {
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return idle(taskId, 'follower');
    if (!(await threadBenchmarkOn())) return idle(taskId, 'off');
    if (homeWritesStopped()) return idle(taskId, 'stopped');
    const now = opts.now ?? Date.now();
    const all = opts.tasks ?? await (await import('../task-manager.js')).taskStoreSnapshot();
    const task = all.find((t) => t.id === taskId);
    const { keepsThreads } = await import('./keeps-threads.js');
    if (!task || !keepsThreads(task)) return idle(taskId, 'no_task');
    const threads = (await (await import('./threads-store.js')).readThreads(taskId)).threads;
    // His messages kept as chat (threads_chat_first) are on no thread: a node whose every message stayed chat is still counted.
    const chat = await (await import('./thread-chat-kept.js')).readChatKept(taskId);
    if (!threads.length && !chat.length) return idle(taskId, 'no_threads');
    const today = dayOf(now);
    const [file, audit] = await Promise.all([readBench(), (await import('./thread-audit-store.js')).readAudit()]);
    // Its first count, or one after days with none: the days before yesterday too, from what its threads still hold.
    const dates = nodeDates(file, taskId, now);
    const complaints = opts.complaints ?? await complaintsByDay(all, dates);
    const at = new Date(now).toISOString();
    const rows: BenchResult['rows'] = [];
    for (const [i, date] of dates.entries()) {
      const prev = file.days[date]?.[taskId];
      if (prev?.final) continue;
      const counts = dayCounts(threads, date, chat);
      if (emptyDay(counts) && !prev) continue;
      // A day before yesterday: what is still there.
      const backfilled = i >= 2;
      // Final once the day's late merges had time to land.
      const final = now >= dayWindow(date).to + SETTLE_MS;
      const found = audit.days[date]?.[taskId]?.found;
      const fixed = audit.days[date]?.[taskId]?.fixed;
      const sum = (r: Record<string, number> | undefined): number => Object.values(r ?? {}).reduce((a, b) => a + b, 0);
      const said = complaints.get(complaintKey(date, taskId));
      rows.push({
        date,
        row: {
          at, counts,
          ...(date === today ? { open: openNow(threads, now) } : prev?.open ? { open: prev.open } : {}),
          ...(found ? { audit: { found: sum(found), repeat: found.repeat ?? 0, fixed: sum(fixed) } } : {}),
          ...(said ? { complaints: said } : {}),
          verdict: dayVerdict(counts),
          ...(final ? { final: true } : {}),
          ...(backfilled ? { backfilled: true } : {}),
        },
      });
    }
    if (opts.write !== false && !homeWritesStopped()) await writeRows(rows.map((r) => ({ ...r, taskId })), now);
    return { taskId, ran: true, rows };
  } catch (err) {
    log.task.warn('thread benchmark: the count failed for a node', { taskId, error: err instanceof Error ? err.message : String(err) });
    return idle(taskId, 'failed');
  }
}

/** The nodes the benchmark counts: every task that keeps Threads, but a plugin's own record and a task completed over COMPLETE_KEPT_MS ago. Pure but for keepsThreads' switches. */
export function benchNodes(all: readonly Task[], now: number, keeps: (t: Task) => boolean): string[] {
  return all.filter((t) => keeps(t) && !t.plugin_only && (t.phase !== 'COMPLETE' || now - Date.parse(t.updated_at ?? '') < COMPLETE_KEPT_MS)).map((t) => t.id);
}

/** The nodes due a count now, the longest uncounted first: neither counted (a row of the last two days) nor tried within BENCH_EVERY_MS. Pure. */
export function dueNodes(ids: readonly string[], countedAt: ReadonlyMap<string, number>, tried: ReadonlyMap<string, number>, now: number): string[] {
  const seen = (id: string) => Math.max(countedAt.get(id) ?? 0, tried.get(id) ?? 0);
  return ids.filter((id) => now - seen(id) >= BENCH_EVERY_MS).sort((a, b) => seen(a) - seen(b));
}

let running = false;
/** When the clock last tried each node, in this process: a node with nothing to count waits its six hours too. */
const triedAt = new Map<string, number>();

/** One look of the clock: each node due a count (oldest first, at most NODES_PER_TICK), one at a time, their rows in one write. Returns the nodes counted. */
export async function runBenchmarkPass(now = Date.now()): Promise<string[]> {
  const done: string[] = [];
  if (running) return done;
  running = true;
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower() || homeWritesStopped() || !(await threadBenchmarkOn())) return done;
    const all = await (await import('../task-manager.js')).taskStoreSnapshot();
    const { keepsThreads } = await import('./keeps-threads.js');
    const file = await readBench();
    const dates = benchDates(now, 2);
    const countedAt = new Map<string, number>();
    for (const date of dates) for (const [id, row] of Object.entries(file.days[date] ?? {})) countedAt.set(id, Math.max(countedAt.get(id) ?? 0, Date.parse(row.at) || 0));
    const due = dueNodes(benchNodes(all, now, keepsThreads), countedAt, triedAt, now).slice(0, NODES_PER_TICK);
    if (!due.length) return done;
    const complaints = await complaintsByDay(all, benchDates(now, 2 + BACKFILL_DAYS));
    const rows: Array<{ date: string; taskId: string; row: BenchRow }> = [];
    for (const id of due) {
      // A leader switch's stop, or the switch turned off: the pass ends where it is, what it counted is written below unless the stop began.
      if (homeWritesStopped() || !(await threadBenchmarkOn())) break;
      const r = await benchNode(id, { now, tasks: all, complaints, write: false });
      triedAt.set(id, now);
      if (!r.ran) continue;
      done.push(id);
      for (const row of r.rows) rows.push({ ...row, taskId: id });
    }
    if (rows.length && !homeWritesStopped()) await writeRows(rows, now);
    log.task.info('thread benchmark: pass', { nodes: done.length, rows: rows.length });
  } catch (err) {
    log.task.warn('thread benchmark: the clock\'s pass failed', { error: err instanceof Error ? err.message : String(err) });
  } finally {
    running = false;
  }
  return done;
}

/** The clock running now, by the handle that started it. */
let clock: { first: ReturnType<typeof setTimeout>; every: ReturnType<typeof setInterval> } | null = null;

function stopClock(): void {
  if (!clock) return;
  clearTimeout(clock.first);
  clearInterval(clock.every);
  clock = null;
}

/**
 * The clock, on the leader; nothing on an ephemeral server (its threads are a copy) or with
 * WALNUT_THREAD_BENCHMARK=0. A start replaces a clock left running, and a handle's stop stops only
 * its own clock (as the thread check's: thread-audit.ts startThreadAudit).
 */
export function startThreadBenchmark(opts: { ephemeral?: boolean } = {}): { stop: () => void } {
  if (opts.ephemeral || process.env.WALNUT_THREAD_BENCHMARK === '0') return { stop: () => {} };
  stopClock();
  // After a wake it takes its turn behind every job a person reads (background-turns.ts TURN_LAST); a leader switch's stop may begin while it waits.
  const tick = () => { void withBackgroundTurn('thread-benchmark', async () => (homeWritesStopped() ? [] : runBenchmarkPass())); };
  const mine = { first: setTimeout(tick, FIRST_TICK_MS), every: setInterval(tick, TICK_MS) };
  mine.first.unref?.();
  mine.every.unref?.();
  clock = mine;
  return { stop: () => { if (clock === mine) stopClock(); } };
}

/** Tests: whether a clock runs; and forget when each node was tried. */
export function threadBenchmarkClockRuns(): boolean { return clock !== null; }
export function resetThreadBenchmarkForTests(): void { triedAt.clear(); counting.clear(); running = false; }
