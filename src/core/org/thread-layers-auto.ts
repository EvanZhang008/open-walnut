/**
 * Walnut puts threads of one matter under one parent by itself (experiment threads_layers_auto, its
 * own switch; it does nothing unless threads_layers is on too). The rules, what a wrong placement
 * costs him and why a model's reading may decide it are thread-layers-auto-rules.ts. Two reads:
 *
 *   file   a thread just opened on a node (any opener: a session's thread_create, his message
 *          filed as a new thread, a status line's new subject) is read against the node's threads
 *          open before it, after it is filed and off every reply's path: the change event starts
 *          it a moment later (FILE_SETTLE_MS), outside the request that opened it, with a deadline
 *          (FILE_DEADLINE_MS). No answer in time, or a model failure, places nothing.
 *   group  the threads he already has: from the six-hourly sweep (thread-answers.ts sweepAll), each
 *          node holding open threads this read has not judged reads them once as a set (deadline
 *          GROUP_DEADLINE_MS); what it judged is marked (`layersRead`), so the same set is never
 *          read twice. A read with no answer marks nothing and is read again at the next sweep.
 *
 * Each read is unanimous (unanimous below): the model asked twice at once, and a third time only
 * when those two agree on a placement; only what all three agree on stands (agreedGroups,
 * agreedUnder). Measured on the user's data: one answer alone moved about a third of its borderline
 * threads between runs, and two agreeing answers still put a new thread under an unrelated one in
 * single runs; unsure means apart. Both go through the thread check's one way to the
 * small model (thread-audit-call.ts auditRead:
 * its test seam, its refusals under a test run or with background AI off, its usage source), and
 * every write is planned again on the file as it is under the lock (applyAutoPlans), so a move of
 * his between the read and the write wins. Each read is logged (node, thread ids in full, verdict,
 * ms). The judged pairs are not put into the duplicate record (thread-dup-record.ts): that record
 * holds pairs judged one card told twice, and a branch is a different question of one matter, so
 * mixing them would show every placement as a duplicate. A placement's record is the branch itself
 * (`via` walnut, `by` Walnut, `at`), which every reader shows.
 *
 * Sessions hear nothing new: no hint rides any message. A session reads a thread's parent where it
 * already reads its threads (thread_list, thread_get, a write's receipt: ops/org-answer-shapes.ts).
 */
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { auditRead, newMarker } from './thread-audit-call.js';
import { threadsLayersOn } from './thread-layers-switch.js';
import {
  agreedGroups, agreedUnder, applyAutoPlans, fileCandidates, fileInput, groupInput, groupSet, LAYERS_AUTO_SYSTEM, markRead, mayAutoPlace, planFile, planGroups, readable, readFileAnswer, readGroupAnswer,
} from './thread-layers-auto-rules.js';
import type { OrgThread } from './threads-model.js';

export const layersAutoFlag = experimentCache('threads_layers_auto');

/** Both switches: Walnut's own placing runs only where threads hang under parents at all. */
export async function layersAutoOn(): Promise<boolean> {
  return (await layersAutoFlag.on()) && (await threadsLayersOn());
}

/** How long after a thread opened it is read (its opener's write is done), the read's deadline, and the group read's. */
export const FILE_SETTLE_MS = 3_000;
export const FILE_DEADLINE_MS = 20_000;
export const GROUP_DEADLINE_MS = 60_000;
/** A change event that names no thread: the threads opened this recently are the new ones. */
const FILE_WINDOW_MS = 2 * 60_000;

const envMs = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export type ReadOutcome = 'placed' | 'apart' | 'unread' | 'skipped';

/** No third read starts with less than this left of the deadline: no answer could come back in time. */
const THIRD_MIN_MS = 1_000;

/**
 * A unanimous read (2026-12-02, the coordinator after the measurement: a wrong placement must not
 * happen in any run): the model asked twice at once, and only when those two agree on a placement a
 * third time, inside what is left of the same deadline; only what all three agree on stands. The
 * third call is paid only for a candidate. `agreed` is null when any answer needed was missing
 * (failed, late, unreadable): nothing is placed and nothing is marked.
 */
async function unanimous<A>(read: 'file' | 'group', input: (marker: string) => string, parse: (text: string | null) => A | null | undefined, agree: (x: A, y: A) => A, none: (a: A) => boolean, c: { taskId: string; maxTokens: number; capMs: number }): Promise<{ agreed: A | null; ms: number; called: boolean; calls: number }> {
  const started = Date.now();
  const ask = (capMs: number) => auditRead(read, { system: LAYERS_AUTO_SYSTEM, input: input(newMarker()), taskId: c.taskId, maxTokens: c.maxTokens, capMs });
  const two = await Promise.all([ask(c.capMs), ask(c.capMs)]);
  const called = two.some((r) => r.called);
  const [a, b] = two.map((r) => parse(r.text));
  if (a == null || b == null) return { agreed: null, ms: Date.now() - started, called, calls: 2 };
  const ab = agree(a, b);
  if (none(ab)) return { agreed: ab, ms: Date.now() - started, called, calls: 2 };
  const left = c.capMs - (Date.now() - started);
  if (left < THIRD_MIN_MS) return { agreed: null, ms: Date.now() - started, called, calls: 2 };
  const third = parse((await ask(left)).text);
  return { agreed: third == null ? null : agree(ab, third), ms: Date.now() - started, called, calls: 3 };
}

async function leader(): Promise<boolean> {
  const { isFollower } = await import('../server-role.js');
  return !isFollower();
}

/** What one read placed, for the log: the parent and the threads, ids in full. */
type Placed = Array<{ parent: string; name?: string; threads: string[] }>;

/**
 * Read 1: the thread `threadId` just opened on `taskId`, against the threads open before it. Never
 * throws; writes only a placement.
 */
export async function fileUnderOpen(taskId: string, threadId: string, opts: { deadlineMs?: number } = {}): Promise<ReadOutcome> {
  try {
    if (!(await leader()) || !(await layersAutoOn())) return 'skipped';
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    const made = file.threads.find((t) => t.id === threadId);
    if (!mayAutoPlace(file, made)) return 'skipped';
    const open = fileCandidates(file, made);
    if (!open.length) return 'skipped';
    const capMs = opts.deadlineMs ?? envMs('WALNUT_LAYERS_AUTO_DEADLINE_MS', FILE_DEADLINE_MS);
    const byId = new Map(file.threads.map((t) => [t.id, t] as const));
    const rootIdOf = (n: number) => { const t = open[n - 1]!; return byId.get(t.id)?.branchOf?.id ?? t.id; };
    const read = await unanimous('file', (m) => fileInput(made, open, m), (text) => readFileAnswer(text, open.length),
      (x, y) => ({ under: agreedUnder(x.under, y.under, rootIdOf), why: x.why || y.why }), (x) => x.under === null, { taskId, maxTokens: 1024, capMs });
    const base = { taskId, read: 'file', threadId, threads: open.map((t) => t.id), ms: read.ms, calls: read.calls };
    if (!read.agreed) {
      log.task.info('thread layers auto: no answer (failed, late or unreadable), nothing placed', { ...base, called: read.called });
      return 'unread';
    }
    const answer = read.agreed;
    const under = answer.under ? open[answer.under - 1]!.id : null;
    if (!under) {
      log.task.info('thread layers auto: a new thread read as its own matter', { ...base, verdict: 'apart', why: answer.why });
      return 'apart';
    }
    const at = new Date().toISOString();
    const placed = await store.writeThreadsFor<Placed>(taskId, (cur) => {
      const plan = planFile(cur, threadId, under, answer.why);
      if (!plan) return { file: cur, out: [] };
      const r = applyAutoPlans(cur, [plan], at);
      return { file: r.file, out: r.placed, ...(r.placed.length ? { changed: { kind: 'updated' as const, threadId } } : {}) };
    });
    log.task.info('thread layers auto: a new thread read as another question of an open one', { ...base, verdict: placed.length ? 'placed' : 'not_placeable', under, placed, why: answer.why });
    return placed.length ? 'placed' : 'apart';
  } catch (err) {
    log.task.warn('thread layers auto: the read of a new thread failed, nothing placed', { taskId, threadId, error: err instanceof Error ? err.message : String(err) });
    return 'unread';
  }
}

/**
 * Read 2: the node's open threads as one set, when it holds one this read has not judged. The
 * threads it judged are marked in the same write as its placements. Never throws.
 */
export async function groupNode(taskId: string, opts: { deadlineMs?: number } = {}): Promise<ReadOutcome> {
  try {
    if (!(await leader()) || !(await layersAutoOn())) return 'skipped';
    const store = await import('./threads-store.js');
    const set = groupSet(await store.readThreads(taskId));
    if (!set.fresh) return 'skipped';
    const ids = set.threads.map((t) => t.id);
    const capMs = opts.deadlineMs ?? envMs('WALNUT_LAYERS_AUTO_GROUP_DEADLINE_MS', GROUP_DEADLINE_MS);
    const read = await unanimous('group', (m) => groupInput(set.threads, m), (text) => readGroupAnswer(text, ids.length), agreedGroups, (g) => !g.length, { taskId, maxTokens: 3072, capMs });
    const base = { taskId, read: 'group', threads: ids, ms: read.ms, calls: read.calls };
    const groups = read.agreed;
    if (!groups) {
      log.task.info('thread layers auto: no answer (failed, late or unreadable), nothing placed or marked', { ...base, called: read.called });
      return 'unread';
    }
    const at = new Date().toISOString();
    const placed = await store.writeThreadsFor<Placed>(taskId, (cur) => {
      const r = applyAutoPlans(cur, planGroups(cur, groups, ids), at);
      return { file: markRead(r.file, ids, at), out: r.placed, ...(r.placed.length ? { changed: { kind: 'updated' as const, threadId: r.placed[0]!.threads[0]! } } : {}) };
    });
    log.task.info('thread layers auto: a node\'s open threads read for groups', { ...base, verdict: placed.length ? 'placed' : 'apart', agreed: groups.map((g) => ({ threads: g.threads.map((n) => ids[n - 1]), root: g.root ? ids[g.root - 1] : null, name: g.name, why: g.why })), placed });
    return placed.length ? 'placed' : 'apart';
  } catch (err) {
    log.task.warn('thread layers auto: the group read failed, nothing placed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return 'unread';
  }
}

/** The sweep's part (thread-answers.ts sweepAll): every node read for groups, one at a time. Not on an ephemeral server (its threads are a copy). */
export async function groupAllNodes(): Promise<number> {
  const { IS_EPHEMERAL } = await import('../../constants.js');
  if (IS_EPHEMERAL || !(await leader()) || !(await layersAutoOn())) return 0;
  const store = await import('./threads-store.js');
  let placed = 0;
  for (const node of await store.threadTaskIds()) if ((await groupNode(node)) === 'placed') placed++;
  return placed;
}

/** Threads read 1 already took (one process): a second event about one opens no second read. */
const filed = new Set<string>();
const FILED_MAX = 2_000;
const settling = new Map<string, { timer: ReturnType<typeof setTimeout>; ids: Set<string> | null }>();

/** The threads of `taskId` a change event opened: the one it names, else the ones opened in the last FILE_WINDOW_MS. */
async function openedNow(taskId: string, ids: Set<string> | null, now: number): Promise<string[]> {
  if (ids?.size) return [...ids];
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  return file.threads.filter((t: OrgThread) => readable(t) && now - Date.parse(t.createdAt) <= FILE_WINDOW_MS).map((t) => t.id);
}

/** A change event that opened threads on `taskId`: read them a moment later, outside the request that opened them. */
export function noteOpenedForLayers(taskId: string, threadId: string | undefined): void {
  const waiting = settling.get(taskId);
  if (waiting) {
    if (threadId && waiting.ids) waiting.ids.add(threadId); else waiting.ids = null;
    return;
  }
  const entry: { timer: ReturnType<typeof setTimeout>; ids: Set<string> | null } = { ids: threadId ? new Set([threadId]) : null, timer: setTimeout(() => {
    settling.delete(taskId);
    void (async () => {
      const { withAnswerBy } = await import('../../lib/answer-by.js');
      // Outside the opener's request: no caller's deadline cuts this read, its own does.
      await withAnswerBy(undefined, async () => {
        if (!(await layersAutoOn())) return;
        for (const id of await openedNow(taskId, entry.ids, Date.now())) {
          if (filed.has(id)) continue;
          if (filed.size >= FILED_MAX) filed.clear();
          filed.add(id);
          await fileUnderOpen(taskId, id);
        }
      }, { fresh: true });
    })().catch((err) => log.task.warn('thread layers auto: a new thread was not read', { taskId, error: err instanceof Error ? err.message : String(err) }));
  }, envMs('WALNUT_LAYERS_AUTO_SETTLE_MS', FILE_SETTLE_MS)) };
  entry.timer.unref?.();
  settling.set(taskId, entry);
}

const BUS_NAME = 'org-thread-layers-auto';

/** On the leader: every change event that opened threads starts read 1 (started with the thread answers, thread-answers.ts). */
export function startLayersAuto(): { stop: () => void } {
  let stopped = false;
  void (async () => {
    const { bus, EventNames } = await import('../event-bus.js');
    if (stopped) return;
    bus.subscribe(BUS_NAME, (event) => {
      const d = event.data as { taskId?: string; threadId?: string; opened?: number } | undefined;
      if (d?.taskId && typeof d.opened === 'number' && d.opened > 0) noteOpenedForLayers(d.taskId, d.opened === 1 ? d.threadId : undefined);
    }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] });
  })();
  return {
    stop: () => {
      stopped = true;
      for (const s of settling.values()) clearTimeout(s.timer);
      settling.clear();
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe(BUS_NAME));
    },
  };
}

/** Tests: forget what was read. */
export function resetLayersAutoForTests(): void {
  for (const s of settling.values()) clearTimeout(s.timer);
  settling.clear();
  filed.clear();
}
