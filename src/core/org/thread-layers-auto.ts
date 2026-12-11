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
 *          A thread opened for his chat message that waits for the turn answering it (`forNow`,
 *          thread-for-now.ts) is read only once that turn placed it (noteTurnPlaced): the node's own
 *          word (its merge line, apart="...", branch_of) comes first and always wins; a later apart or
 *          branch_of of the node takes a placement of Walnut's off or replaces it. A thread this read
 *          judged is marked (`layersRead`), so the group read does not read it again.
 *   group  the threads he already has: from the six-hourly sweep (thread-answers.ts sweepAll), each
 *          node holding open threads no read has judged reads them once as a set (deadline
 *          GROUP_DEADLINE_MS), at most GROUP_NODES_PER_SWEEP nodes a sweep, the longest unread
 *          first; what it judged is marked (`layersRead`), so the same set is never read twice. A
 *          read with no answer marks nothing and is read again at a later sweep.
 *
 * Which nodes: the ones every background read of Walnut's looks at (thread-read-nodes.ts, shared
 * with the thread check): not a complete task, one with Threads off, a plugin's own record or a
 * stopped team; nothing while the org is off, on a replica, on an ephemeral server (its threads are
 * a copy), or once a leader switch's stop began (lib/leader-clocks.ts: asked before every node and
 * before every write, and no model read starts then, thread-audit-call.ts).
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
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { experimentCache } from '../experimental-cache.js';
import { auditRead, newMarker } from './thread-audit-call.js';
import { threadsLayersOn } from './thread-layers-switch.js';
import {
  agreedGroups, agreedUnder, applyAutoPlans, fileCandidates, fileInput, groupInput, groupSet, LAYERS_AUTO_SYSTEM, markRead, mayAutoPlace, planFile, planGroups, readable, readFileAnswer, readGroupAnswer,
} from './thread-layers-auto-rules.js';
import type { OrgThread } from './threads-model.js';
import { WALNUT_WRITER } from './thread-layers-view.js';
import { marksOnly } from '../../lib/threads-change.js';

export const layersAutoFlag = experimentCache('threads_layers_auto');

/** Both switches: Walnut's own placing runs only where threads hang under parents at all. */
export async function layersAutoOn(): Promise<boolean> {
  return (await layersAutoFlag.on()) && (await threadsLayersOn());
}

/** How long after a thread opened it is read (its opener's write is done), the read's deadline, and the group read's. */
export const FILE_SETTLE_MS = 3_000;
export const FILE_DEADLINE_MS = 20_000;
export const GROUP_DEADLINE_MS = 60_000;
/** How many nodes one sweep reads for groups at most (about 2.4 calls each): the first sweep after the switch is turned on is not hundreds of calls in a row. */
export const GROUP_NODES_PER_SWEEP = 12;
/** A change event that names no thread: the threads opened this recently are the new ones. */
const FILE_WINDOW_MS = 2 * 60_000;

const envMs = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** `waiting`: the thread waits for the turn that answers his message; it is read once that turn placed it. */
export type ReadOutcome = 'placed' | 'apart' | 'unread' | 'skipped' | 'waiting';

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

/** Reads may run here now: the leader, not an ephemeral server, no switch stop begun, both switches and the org on. */
async function readsMayRun(): Promise<boolean> {
  if (homeWritesStopped()) return false;
  const [{ IS_EPHEMERAL }, { isFollower }, { isOrgEnabled }] = await Promise.all([import('../../constants.js'), import('../server-role.js'), import('./org-enabled.js')]);
  return !IS_EPHEMERAL && !isFollower() && (await layersAutoOn()) && (await isOrgEnabled());
}

/** The watch log's rows (real use is watched by these strings): one a parent Walnut placed threads under, one a read that placed nothing. */
export const PLACED_LOG = 'thread layers auto: Walnut placed threads under a parent';
export const NOTHING_LOG = 'thread layers auto: a read placed nothing';

/**
 * One read's rows: each parent it placed threads under (node, read, parent, thread ids in full, the
 * read's reason), or, when it placed nothing, one row of counts only (how many threads it held, its
 * verdict: apart, not_placeable or unread).
 */
function logRead(taskId: string, read: 'file' | 'group', placed: Placed, c: { threads: number; candidates?: number; verdict: string; why?: string; ms: number; calls: number }): void {
  if (!placed.length) {
    log.task.info(NOTHING_LOG, { taskId, read, threads: c.threads, ...(c.candidates !== undefined ? { candidates: c.candidates } : {}), verdict: c.verdict, ms: c.ms, calls: c.calls });
    return;
  }
  for (const p of placed) log.task.info(PLACED_LOG, { taskId, read, parent: p.parent, ...(p.name ? { name: p.name } : {}), threads: p.threads, ...(c.why ? { why: c.why } : {}), ms: c.ms, calls: c.calls });
}

/** A switch stop began between the read and its write: nothing is written (lib/leader-clocks.ts). */
function stoppedBeforeWrite(base: Record<string, unknown>): boolean {
  if (!homeWritesStopped()) return false;
  log.task.info('thread layers auto: a leader switch stop began, nothing written', base);
  return true;
}

/** What one read placed, for the log: the parent and the threads, ids in full. */
type Placed = Array<{ parent: string; name?: string; threads: string[] }>;

/**
 * Read 1: the thread `threadId` just opened on `taskId`, against the threads open before it. Never
 * throws; writes only a placement.
 */
export async function fileUnderOpen(taskId: string, threadId: string, opts: { deadlineMs?: number } = {}): Promise<ReadOutcome> {
  try {
    if (!(await readsMayRun())) return 'skipped';
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    const made = file.threads.find((t) => t.id === threadId);
    // The turn that answers his message places it first (thread-for-now.ts); it is read after that turn.
    if (made?.forNow && readable(made)) return 'waiting';
    if (!mayAutoPlace(file, made)) return 'skipped';
    const open = fileCandidates(file, made);
    if (!open.length) return 'skipped';
    const capMs = opts.deadlineMs ?? envMs('WALNUT_LAYERS_AUTO_DEADLINE_MS', FILE_DEADLINE_MS);
    const byId = new Map(file.threads.map((t) => [t.id, t] as const));
    const rootIdOf = (n: number) => { const t = open[n - 1]!; return byId.get(t.id)?.branchOf?.id ?? t.id; };
    const read = await unanimous('file', (m) => fileInput(made, open, m), (text) => readFileAnswer(text, open.length),
      (x, y) => ({ under: agreedUnder(x.under, y.under, rootIdOf), why: x.why || y.why }), (x) => x.under === null, { taskId, maxTokens: 1024, capMs });
    const base = { taskId, read: 'file', threadId, threads: open.map((t) => t.id), ms: read.ms, calls: read.calls };
    const counts = { threads: 1, candidates: open.length, ms: read.ms, calls: read.calls };
    if (!read.agreed) {
      logRead(taskId, 'file', [], { ...counts, verdict: 'unread' });
      return 'unread';
    }
    const answer = read.agreed;
    const under = answer.under ? open[answer.under - 1]!.id : null;
    if (stoppedBeforeWrite(base)) return 'skipped';
    // threads_followup_joins: his message's thread read as of an open thread's matter joins that thread (thread-followup-joins.ts); a refused join places it as before.
    if (under && await followUpJoined(taskId, threadId, under)) return 'placed';
    const at = new Date().toISOString();
    // One write: the placement (planned again on the file as it is now) and the mark that this read
    // judged it, so the next sweep's group read does not read it a second time.
    const placed = await store.writeThreadsFor<Placed>(taskId, (cur) => {
      const plan = under ? planFile(cur, threadId, under, answer.why) : null;
      const r = plan ? applyAutoPlans(cur, [plan], at) : { file: cur, placed: [] };
      const marked = r.file.threads.some((t) => t.id === threadId) ? markRead(r.file, [threadId], at) : r.file;
      return { file: marked, out: r.placed, ...(r.placed.length ? { changed: { kind: 'updated' as const, threadId } } : {}) };
    });
    logRead(taskId, 'file', placed, { ...counts, verdict: under ? 'not_placeable' : 'apart', why: answer.why });
    return placed.length ? 'placed' : 'apart';
  } catch (err) {
    log.task.warn('thread layers auto: the read of a new thread failed, nothing placed', { taskId, threadId, error: err instanceof Error ? err.message : String(err) });
    return 'unread';
  }
}

/** Read 1's placement of his message's thread made a join instead (thread-followup-joins.ts): true when joined. Never throws. */
async function followUpJoined(taskId: string, threadId: string, under: string): Promise<boolean> {
  const fj = await import('./thread-followup-joins.js');
  if (!(await fj.followUpJoinsOn())) return false;
  // Read on the file as it is now: a thread merged while the model read names the thread it went into (review r3, m2).
  let into: string | undefined;
  try {
    into = fj.followUpJoinTarget(await (await import('./threads-store.js')).readThreads(taskId), threadId, under)?.id;
    if (!into) return false;
    await fj.joinFollowUp({ taskId, threadId, into, by: WALNUT_WRITER, door: 'walnut', when: (cur) => mayAutoPlace(cur, cur.threads.find((t) => t.id === threadId)) });
    return true;
  } catch (err) {
    log.task.info('follow-up joins: Walnut\'s join was refused, the thread is placed as before', { taskId, threadId, into: into ?? under, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Read 2: the node's open threads as one set, when it holds one this read has not judged. The
 * threads it judged are marked in the same write as its placements. Never throws.
 */
export async function groupNode(taskId: string, opts: { deadlineMs?: number } = {}): Promise<ReadOutcome> {
  try {
    if (!(await readsMayRun())) return 'skipped';
    const store = await import('./threads-store.js');
    const set = groupSet(await store.readThreads(taskId));
    if (!set.fresh) return 'skipped';
    const ids = set.threads.map((t) => t.id);
    const capMs = opts.deadlineMs ?? envMs('WALNUT_LAYERS_AUTO_GROUP_DEADLINE_MS', GROUP_DEADLINE_MS);
    const read = await unanimous('group', (m) => groupInput(set.threads, m), (text) => readGroupAnswer(text, ids.length), agreedGroups, (g) => !g.length, { taskId, maxTokens: 3072, capMs });
    const base = { taskId, read: 'group', threads: ids, ms: read.ms, calls: read.calls };
    const groups = read.agreed;
    const counts = { threads: ids.length, ms: read.ms, calls: read.calls };
    if (!groups) {
      logRead(taskId, 'group', [], { ...counts, verdict: 'unread' });
      return 'unread';
    }
    if (stoppedBeforeWrite(base)) return 'skipped';
    const at = new Date().toISOString();
    const placed = await store.writeThreadsFor<Placed>(taskId, (cur) => {
      const r = applyAutoPlans(cur, planGroups(cur, groups, ids), at);
      return { file: markRead(r.file, ids, at), out: r.placed, ...(r.placed.length ? { changed: { kind: 'updated' as const, threadId: r.placed[0]!.threads[0]! } } : {}) };
    });
    // Each parent's row carries the reason of the group that put its threads there.
    const whyOf = (p: Placed[number]) => groups.find((g) => g.threads.some((n) => p.threads.includes(ids[n - 1]!)))?.why;
    if (!placed.length) logRead(taskId, 'group', [], { ...counts, verdict: groups.length ? 'not_placeable' : 'apart' });
    for (const p of placed) logRead(taskId, 'group', [p], { ...counts, verdict: 'placed', ...(whyOf(p) ? { why: whyOf(p)! } : {}) });
    return placed.length ? 'placed' : 'apart';
  } catch (err) {
    log.task.warn('thread layers auto: the group read failed, nothing placed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return 'unread';
  }
}

/** When each node's group read last ran in this process: the longest unread go first. */
const groupTriedAt = new Map<string, number>();

/** The nodes Walnut's reads look at that hold threads (thread-read-nodes.ts, the thread check's filter). */
async function nodesToRead(): Promise<string[]> {
  const [store, { listTasks }, { nodesWalnutReads }] = await Promise.all([import('./threads-store.js'), import('../task-manager.js'), import('./thread-read-nodes.js')]);
  const held = new Set(await store.threadTaskIds());
  return nodesWalnutReads(await listTasks()).filter((id) => held.has(id));
}

/**
 * The sweep's part (thread-answers.ts sweepAll): the nodes read for groups one at a time, at most
 * `max` (GROUP_NODES_PER_SWEEP) of them read, the longest unread first. A switch stop ends it at
 * the next node. Answers how many nodes got a placement.
 */
export async function groupAllNodes(opts: { max?: number } = {}): Promise<number> {
  if (!(await readsMayRun())) return 0;
  const max = opts.max ?? GROUP_NODES_PER_SWEEP;
  let placed = 0;
  let read = 0;
  for (const node of (await nodesToRead()).sort((a, b) => (groupTriedAt.get(a) ?? 0) - (groupTriedAt.get(b) ?? 0))) {
    if (read >= max) break;
    // A leader switch's stop: no node more (lib/leader-clocks.ts; each read asks again before its write).
    if (homeWritesStopped()) break;
    const r = await groupNode(node);
    if (r === 'skipped') continue;
    read++;
    groupTriedAt.set(node, Date.now());
    if (r === 'placed') placed++;
  }
  return placed;
}

/** Threads read 1 already took (one process): a second event about one opens no second read. */
const filed = new Set<string>();
const FILED_MAX = 2_000;
/** A node's threads waiting for their read: the ones named, and whether an event named none (`recent`: the ones opened in the last FILE_WINDOW_MS). */
interface Settling { timer: ReturnType<typeof setTimeout>; ids: Set<string>; recent: boolean }
const settling = new Map<string, Settling>();

/** The threads of `taskId` to read: the ones named, and with `recent` the ones opened in the last FILE_WINDOW_MS. */
async function openedNow(taskId: string, entry: Pick<Settling, 'ids' | 'recent'>, now: number): Promise<string[]> {
  if (!entry.recent) return [...entry.ids];
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  return [...new Set([...entry.ids, ...file.threads.filter((t: OrgThread) => readable(t) && now - Date.parse(t.createdAt) <= FILE_WINDOW_MS).map((t) => t.id)])];
}

/** A change event that opened threads on `taskId`: read them a moment later, outside the request that opened them. */
export function noteOpenedForLayers(taskId: string, threadId: string | undefined): void {
  const waiting = settling.get(taskId);
  if (waiting) {
    if (threadId) waiting.ids.add(threadId); else waiting.recent = true;
    return;
  }
  const entry: Settling = { ids: new Set(threadId ? [threadId] : []), recent: !threadId, timer: setTimeout(() => {
    settling.delete(taskId);
    void (async () => {
      const { withAnswerBy } = await import('../../lib/answer-by.js');
      // Outside the opener's request: no caller's deadline cuts this read, its own does.
      await withAnswerBy(undefined, async () => {
        // A switch stop, the switches, and the nodes Walnut's reads look at (a complete task, Threads off, a stopped team: none).
        if (homeWritesStopped() || !(await layersAutoOn()) || !(await nodesToRead()).includes(taskId)) return;
        for (const id of await openedNow(taskId, entry, Date.now())) {
          if (filed.has(id)) continue;
          if (filed.size >= FILED_MAX) filed.clear();
          filed.add(id);
          // Waiting for the turn that answers it: read again when that turn placed it (noteTurnPlaced).
          if ((await fileUnderOpen(taskId, id)) === 'waiting') filed.delete(id);
        }
      }, { fresh: true });
    })().catch((err) => log.task.warn('thread layers auto: a new thread was not read', { taskId, error: err instanceof Error ? err.message : String(err) }));
  }, envMs('WALNUT_LAYERS_AUTO_SETTLE_MS', FILE_SETTLE_MS)) };
  entry.timer.unref?.();
  settling.set(taskId, entry);
}

/**
 * The turn that answered his messages placed these threads (thread-for-now.ts writeMarks: their mark
 * went, none kept apart): each is read for a parent now, a moment later, as a new thread is.
 */
export async function noteTurnPlaced(taskId: string, ids: readonly string[]): Promise<void> {
  if (!(await layersAutoOn())) return;
  for (const id of ids) {
    filed.delete(id);
    noteOpenedForLayers(taskId, id);
  }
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
      // A turn's marks only (lib/threads-change.ts) open no thread.
      if (marksOnly(d)) return;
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
  groupTriedAt.clear();
}
