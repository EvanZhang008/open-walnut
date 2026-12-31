/**
 * The Threads view of a node, computed (the shared view, node-view.ts, keeps it): each thread in
 * needs whose decision a task already asks carries that task (`askedIn`, thread-task-ask.ts), the
 * node's own ask reads on the thread that holds it (`heldAsk`, thread-report-ask.ts), and with
 * threads_pop_up the results of tasks below on the subjects of the node's own threads, which those
 * threads wait behind (`carried`, thread-subject-pairs.ts). Every reader of what waits on him reads
 * this one view, so they agree. A store Walnut cannot read leaves the threads as they are: a miss
 * shows an ask twice, never hides one.
 *
 * Besides the view, a computation says what it read (ViewInputs), so node-view.ts can tell whether
 * the view still holds later. Every input, and where it is kept:
 *   the node's threads          the list given (the shared view gives readThreads' own shared list)
 *   switches                    threadsPopUpNow and the ones the predicates below read: switch-epoch.ts
 *   the clock                   only through `clock` (view-clock.ts): `facts`
 *   the node's task row         `node` (taskByIdIn on the list, or none)
 *   the tasks around the node   `around` (treeAroundTasks with allOpen: its rows, whole, in order)
 *   other nodes' threads        `own`: the list read for each task a result may be linked to
 *   his word to those tasks     `personAt`: SessionRecord humanInputAt / chatInputAt of `quiet`
 * No other task row and no other store is read. A read that failed (a session read, another node's
 * threads) or threw sets `keep` false: such a view is never kept.
 * Only node-view.ts calls computeNodeView (tests/core/org/node-view-callers-ratchet.test.ts).
 */
import { threadsCopyNow } from './threads-copy-scope.js';
import { tasksByIdOf } from '../task-tree-index.js';
import type { SessionRecord, Task } from '../types.js';
import { rethrowFrozenWrite } from './frozen-read.js';
import { memoryOf } from '../ask-decision.js';
import type { OrgThread } from './threads-model.js';
import { askPointerView, pointerTaskIds, threadAskedIn, type AskPointerFacts } from './thread-task-ask.js';
import { namesRows, reportQuestionIds, spokeAt } from '../sessions/person-inputs.js';
import { asksDecision } from './undecided.js';
import type { PointsThere } from './undecided-write.js';
import { ownThreadTaskIds } from './thread-subject-pairs.js';
import { questionOnCards, withHeldAsk } from './thread-report-ask.js';
import { threadsPopUpNow } from './thread-popup-rules.js';
import { clockAt, recordingClock, type ClockFact, type ViewClock } from './view-clock.js';
import type { ThreadAskedIn, ThreadHeldAsk } from './thread-view.js';

/**
 * `carry: false`: a reader of the node's needs alone (the push, the threads below, owed waits) skips
 * the results below, which only ever hold threads that do not ask him (thread-subject-pairs.ts): no
 * read of the linked tasks' Threads for it. Every reader of what he sees in the node's list keeps it.
 */
export interface NodeViewOpts { carry?: boolean }

/** A result of a task below that answers the subject of one of the node's own threads (thread-subject-pairs.ts carriedResults). */
export interface CarriedBelow { thread: OrgThread; task: Task; carries: string }

export interface NodeViewOf<T extends OrgThread> { threads: Array<T & { askedIn?: ThreadAskedIn; heldAsk?: ThreadHeldAsk }>; carried: CarriedBelow[] }

/** What one computation read (see the file's comment). */
export interface ViewInputs {
  keep: boolean;
  facts: ClockFact[];
  /** The list the rows were read on; null: no task was read. */
  all: readonly Task[] | null;
  /** The node's row on `all` (null: none), when it was looked up. */
  node?: Task | null;
  /**
   * The rows treeAround gave, when it was read: treeAroundTasks' own list, shared by every reader of
   * that node on that task list and sealed (a kept view whose rows were swapped holds its own copy,
   * node-view.ts takeRows). Never sort, splice or rewrite it; copy it first.
   */
  around?: readonly Task[];
  own: Array<{ id: string; threads: readonly OrgThread[] }>;
  personAt?: { tasks: readonly Task[]; at: ReadonlyMap<string, string> };
}

/**
 * What the computation reads of a row around the node (not of the node itself), each read with the
 * fields it covers (a dotted name is a field inside one): askPointerView (thread-task-ask.ts,
 * ask-decision.ts decisionOf, memoryOf), the answers and withdrawals (same-ask.ts answersOf,
 * withdrawnAtOf), the subject pairs (thread-subject-pairs.ts), the quiet rows and personWroteAt here.
 * `phase` and `status` are read only as whether the task is done (phase COMPLETE or status done),
 * and `status_report` only through memoryOf and whether it is in needs. Membership and order of the rows around come from the
 * tree (task-tree-index.ts), checked apart. A read of a field none of these covers fails
 * tests/core/org/node-view-differential.test.ts, which records every field the computation reads off
 * such rows through its random run (a run that also moves phases and statuses among all their values).
 * 2026-12-18 on the Mac, after the reads were the raw fields: of 1,226 misses in ten minutes, 528
 * were a phase that moved between open phases and 394 a report's time with no ask.
 */
const AROUND_ROW_READS: ReadonlyArray<{ name: string; covers?: readonly string[]; of: (t: Task) => unknown }> = [
  { name: 'id', of: (t) => t.id },
  { name: 'title', of: (t) => t.title },
  { name: 'router_area_id', of: (t) => t.router_area_id },
  { name: 'parent_task_id', of: (t) => t.parent_task_id },
  { name: 'done', covers: ['phase', 'status'], of: (t) => t.phase === 'COMPLETE' || t.status === 'done' },
  { name: 'session_id', of: (t) => t.session_id },
  { name: 'session_ids', of: (t) => t.session_ids },
  { name: 'ask_answered', of: (t) => (t as { ask_answered?: unknown }).ask_answered },
  { name: 'asks_answered', of: (t) => (t as { asks_answered?: unknown }).asks_answered },
  { name: 'asks_withdrawn', of: (t) => (t as { asks_withdrawn?: unknown }).asks_withdrawn },
  { name: 'user_status.state', of: (t) => t.user_status?.state },
  { name: 'user_status.source', of: (t) => t.user_status?.source },
  { name: 'user_status.ask', of: (t) => t.user_status?.ask },
  { name: 'user_status.decision.id', of: (t) => (t.user_status as { decision?: { id?: string } } | undefined)?.decision?.id },
  { name: 'user_status.choice', of: (t) => (t.user_status as { choice?: unknown } | undefined)?.choice },
  {
    // Whether it asks too: askBehindPrompt (thread-task-ask.ts) reads memoryOf only of a report in needs.
    name: 'status_report', of: (t) => [memoryOf(t.status_report), t.status_report?.state === 'needs'],
    covers: ['status_report.state', 'status_report.ask', 'status_report.ask_id', 'status_report.ask_rev', 'status_report.ask_new',
      'status_report.at', 'status_report.ask_kind', 'status_report.ask_options', 'status_report.ask_legacy_key', 'status_report.last_ask'],
  },
];
/** Every field AROUND_ROW_READS covers (the differential test's guard reads it). */
export const AROUND_ROW_FIELDS: readonly string[] = AROUND_ROW_READS.flatMap((r) => r.covers ?? [r.name]);
/** The read's name at each place of an aroundRowReads text (the memory sample's aroundWhy). */
export const AROUND_ROW_READ_NAMES: readonly string[] = AROUND_ROW_READS.map((r) => r.name);

/** One text per stored row (rows are frozen): every kept view reading it shares the one string. */
const readsOfRow = new WeakMap<Task, string>();

/**
 * AROUND_ROW_READS of a row, as one text: a row that is a new object with the same text gives the
 * same view, unless the view returns that row (`carried`).
 * 2026-12-17 on the Mac: a lead's rows around are its whole team, and a status write to any of them
 * (a new row, its read fields unchanged) made the view compute again, 2,941 to 6,721 times in ten minutes.
 */
export function aroundRowReads(t: Task): string {
  const kept = readsOfRow.get(t);
  if (kept !== undefined) return kept;
  const text = JSON.stringify(AROUND_ROW_READS.map((r) => r.of(t) ?? null));
  if (Object.isFrozen(t)) readsOfRow.set(t, text);
  return text;
}

let computations = 0;

/**
 * The view, computed now, and what it read. `tasks`: the list to read rows on (the store's
 * snapshot when none). `clock`: the one reader of the time; a recording one when none is given.
 */
export async function computeNodeView<T extends OrgThread>(taskId: string, threads: readonly T[], tasks: readonly Task[] | undefined, opts: NodeViewOpts = {}, given?: ViewClock): Promise<{ view: NodeViewOf<T>; inputs: ViewInputs }> {
  computations++;
  const rec = given ? { clock: given, facts: [] as ClockFact[] } : recordingClock(Date.now());
  const clock = rec.clock;
  const inputs: ViewInputs = { keep: true, facts: rec.facts, all: null, own: [] };
  const done = (view: NodeViewOf<T>) => ({ view, inputs });
  const plain = (list: readonly T[]): NodeViewOf<T> => ({ threads: [...list], carried: [] });
  const carry = opts.carry !== false && threadsPopUpNow() && threads.some((t) => !t.closed && t.state !== 'needs' && !!t.tasks?.some((id) => id !== taskId));
  // A result a linked task's own thread may hold (thread-subject-pairs.ts) is read like a needs thread.
  const results = threads.some((t) => clock.held(t)) || carry;
  const needs = threads.some((t) => !t.closed && t.state === 'needs') || results;
  if (!needs && !threads.some((t) => t.reportAsk && !t.closed)) return done(plain(threads));
  try {
    // The store's own rows, read only: a copy of every task per threads read was garbage the size of the board.
    const all = tasks ?? await (await import('../task-manager.js')).taskStoreSnapshot();
    inputs.all = all;
    const { treeAroundTasks, taskByIdIn } = await import('../same-ask-tree.js');
    const node = taskByIdIn(all, taskId);
    inputs.node = node ?? null;
    if (!node) return done(plain(threads));
    // The task's own ask reads on the thread that holds it (thread-report-ask.ts); a stored needs
    // thread is never one of those, so the pointers below read the same threads either way.
    if (!needs) return done({ threads: withHeldAsk(node, threads, clock), carried: [] });
    // Completed tasks can still hold an answered decision: membership counts every task open
    // (allOpen); the rows are the real ones, so a completion never revives the thread's old ask.
    // The rows alone, one sealed list per task list and node (task-tree-index.ts treeAroundTasks).
    const around = treeAroundTasks(taskId, all, { allOpen: true });
    inputs.around = around;
    // His own word to a task that stopped asking is the evidence it was settled there: one read of
    // the session records for those tasks only.
    const ids = pointerTaskIds(threads);
    const quiet = around.filter((t) => ids.has(t.id) && t.user_status?.state !== 'needs');
    const personAt = quiet.length ? await personWroteAt(quiet) : { at: new Map<string, string>(), ok: true };
    if (quiet.length) inputs.personAt = { tasks: quiet, at: personAt.at };
    const there = await wroteThere(quiet, personAt);
    if (!there.ok) inputs.keep = false;
    inputs.own.push(...there.read);
    // The Threads of the few tasks a result here is linked to (and of one under them that asks now).
    const own = new Map<string, readonly OrgThread[]>();
    // And of each task a card here is linked to: its own cards say whether the question named then waits on him still (thread-task-ask.ts).
    if (results || ids.size) {
      const ids = new Set([...pointerTaskIds(threads), ...(results ? ownThreadTaskIds(node, threads, around, clock, carry) : [])]);
      await prefetchPointerReads(ids);
      for (const id of ids) {
        const read = await threadsForPointers(id);
        if (!read.ok) inputs.keep = false;
        own.set(id, read.threads);
        inputs.own.push({ id, threads: read.threads });
      }
    }
    const view = askPointerView(node, threads, around, { clock, personAt: there.personAt, threadsOf: (id) => own.get(id), questionOf: (id, ask) => questionOnCards(own.get(id) ?? [], ask), carry });
    const byId = tasksByIdOf(around);
    const carried = view.carried.flatMap((c) => {
      const task = byId.get(c.task.id);
      return task ? [{ thread: c.thread as OrgThread, task, carries: c.carries }] : [];
    });
    return done({ threads: withHeldAsk(node, view.threads, clock), carried });
  } catch (err) {
    rethrowFrozenWrite(err);
    inputs.keep = false;
    return done(plain(threads));
  }
}

/**
 * The view of exactly these threads, computed now and kept nowhere: for a test or a reader of a
 * list that is no node's stored threads. Every reader of a node's own Threads reads the shared
 * view instead (node-view.ts nodeThreadsView).
 */
export async function nodeView<T extends OrgThread>(taskId: string, threads: readonly T[], tasks?: readonly Task[], opts: NodeViewOpts = {}): Promise<NodeViewOf<T>> {
  return (await computeNodeView(taskId, threads, tasks, opts, clockAt(Date.now()))).view;
}

/**
 * For a write of the node's threads: whether a question that waits on one of them is only a pointer, by the rule the view
 * draws pointers with (thread-task-ask.ts threadAskedIn): a task asks him that decision, or asked it and he answered there
 * (undecided-write.ts endDecided). `threads`: as they are before the write. Undefined when none names a task, or nothing could
 * be read: a question then stays his.
 */
export async function pointersOf(taskId: string, threads: readonly OrgThread[]): Promise<PointsThere | undefined> {
  const asking = threads.filter(asksDecision).map((t) => ({ ...t, state: 'needs' as const }));
  const ids = pointerTaskIds(asking);
  if (!ids.size) return undefined;
  try {
    const all = await (await import('../task-manager.js')).taskStoreSnapshot();
    const { treeAroundTasks, taskByIdIn } = await import('../same-ask-tree.js');
    const node = taskByIdIn(all, taskId);
    if (!node) return undefined;
    const around = treeAroundTasks(taskId, all, { allOpen: true }), byId = tasksByIdOf(around);
    const quiet = around.filter((t) => ids.has(t.id) && t.user_status?.state !== 'needs');
    const { personAt } = await wroteThere(quiet, quiet.length ? await personWroteAt(quiet) : { at: new Map<string, string>(), ok: true });
    const own = new Map<string, readonly OrgThread[]>();
    for (const id of ids) own.set(id, (await threadsForPointers(id)).threads);
    return (t, r) => {
      // The owner it named is of the question the card itself asks, never of an older one left open beside it.
      const its = !r.askId || !t.askId || r.askId === t.askId;
      return its && !!threadAskedIn({ state: 'needs', closed: t.closed, askOwner: t.askOwner }, node, byId, { personAt, questionOf: (id, ask) => questionOnCards(own.get(id) ?? [], ask) });
    };
  } catch (err) {
    rethrowFrozenWrite(err);
    return undefined;
  }
}

/** nodeView's threads alone. */
export async function withTaskAsks<T extends OrgThread>(taskId: string, threads: readonly T[], tasks?: readonly Task[], opts: NodeViewOpts = {}): Promise<NodeViewOf<T>['threads']> {
  return (await nodeView(taskId, threads, tasks, opts)).threads;
}

/**
 * Another task's threads, for a pointer of this node. Kept two seconds, and dropped by every write
 * of that task's threads here (threads-store.ts mutateThreads, forgetPointerThreads): one page load
 * reads the same few files for every node it lists (the Board's thread states read up to 300
 * nodes). A failed read is kept nowhere and says so (`ok` false). A read that a write's forget
 * overtook is not kept either: it may hold the threads from before that write, and a kept view
 * checked against them would hold over it (review of 2026-12-14, F3).
 */
const POINTER_THREADS_MS = 2_000;
const pointerThreads = new Map<string, { at: number; threads: readonly OrgThread[] }>();
/** How many forgets so far (any node): a read kept only when none came while it ran. */
let pointerForgets = 0;
const NO_THREADS: readonly OrgThread[] = Object.freeze([]);
export async function threadsForPointers(taskId: string): Promise<{ threads: readonly OrgThread[]; ok: boolean }> {
  const now = Date.now();
  // A host's copy is read in a scope of its own (threads-copy-scope.ts): never kept for a reader outside it, nor read from one.
  if (threadsCopyNow()) {
    const { readThreads } = await import('./threads-store.js');
    return readThreads(taskId).then((f) => ({ threads: f.threads, ok: true }), () => ({ threads: NO_THREADS, ok: false }));
  }
  const hit = pointerThreads.get(taskId);
  if (hit && now - hit.at < POINTER_THREADS_MS) return { threads: hit.threads, ok: true };
  const forgets = pointerForgets;
  const { readThreads } = await import('./threads-store.js');
  const read = await readThreads(taskId).catch(() => null);
  if (!read) return { threads: NO_THREADS, ok: false };
  if (pointerThreads.size > 500) pointerThreads.clear();
  if (forgets === pointerForgets) pointerThreads.set(taskId, { at: now, threads: read.threads });
  return { threads: read.threads, ok: true };
}

/**
 * The nodes a view is about to read through threadsForPointers, their file checks sent at once
 * (threads-store.ts prefetchThreadReads): one wait for the thread pool, not one per node, in a read
 * scope (read-scope.ts). Nodes whose threads are kept here are read from the copy and need none.
 */
export async function prefetchPointerReads(ids: Iterable<string>): Promise<void> {
  const now = Date.now();
  const due = [...ids].filter((id) => { const hit = pointerThreads.get(id); return !(hit && now - hit.at < POINTER_THREADS_MS); });
  if (!due.length) return;
  const { prefetchThreadReads } = await import('./threads-store.js');
  await prefetchThreadReads(due).catch(() => {});
}

/**
 * Its threads change: no pointer of another node reads the copy kept of them. Called as a write
 * begins and again once it is down (threads-store.ts mutateThreads), so neither a read kept before
 * it nor one that ran across it is read after it.
 */
export function forgetPointerThreads(taskId: string): void {
  pointerForgets++;
  pointerThreads.delete(taskId);
}

/**
 * The sessions a person wrote to (SessionRecord.humanInputAt, chatInputAt), by task and by session
 * id: one pass over the session store per generation of it, shared by every node's view. The
 * generation moves every few seconds on the leader, and a kept view whose quiet tasks it names is
 * checked again then (node-view.ts): a pass over all of the store's sessions per node and check was
 * about 195 of them for one read of Main (2026-12-14). Null when no generation tells (a host
 * replica's rows), or the store moved while it was read: personWroteAt reads the store itself.
 */
type WroteRow = Readonly<SessionRecord>;
interface WroteIndex {
  gen: number;
  /** The store's rows it was made of, in their order: a write puts a new object in its row's place. */
  rows: readonly WroteRow[];
  byTask: Map<string, WroteRow[]>;
  bySid: Map<string, WroteRow>;
}
let wroteIndex: WroteIndex | null = null;
let wroteIndexBuilds = 0;
/** Tests and the bench: passes over the session store made for personWroteAt so far. */
export function personIndexBuilds(): number { return wroteIndexBuilds; }

async function wroteIndexNow(): Promise<WroteIndex | null> {
  const st = await import('../session-tracker.js');
  const gen = await st.sessionStoreGenerationNow();
  if (gen === null) return null;
  if (wroteIndex?.gen === gen) return wroteIndex;
  const view = await st.sessionStoreView();
  if (st.sessionStoreGeneration() !== gen) return null;
  if (wroteIndex && fileChangedAgain(wroteIndex, view)) return (wroteIndex = { ...wroteIndex, gen, rows: [...view] });
  wroteIndexBuilds++;
  const byTask = new Map<string, WroteRow[]>();
  const bySid = new Map<string, WroteRow>();
  for (const rec of view) {
    if (!personWrote(rec)) continue;
    bySid.set(rec.claudeSessionId, rec);
    if (rec.taskId) (byTask.get(rec.taskId) ?? byTask.set(rec.taskId, []).get(rec.taskId)!).push(rec);
  }
  return (wroteIndex = { gen, rows: [...view], byTask, bySid });
}

const personWrote = (rec: WroteRow): boolean => !!(rec.humanInputAt || rec.chatInputAt);
/** More changed rows than this, and the whole store is filed again. */
const FILED_AGAIN_MAX = 64;
/**
 * Bring the index's maps to `view` when it holds the same sessions in the same places, each on the
 * task it was on: only the rows that are new objects are filed again. False (nothing touched) when
 * a session was added, removed or moved to another task, or too many changed.
 */
function fileChangedAgain(index: WroteIndex, view: readonly WroteRow[]): boolean {
  if (view.length !== index.rows.length) return false;
  const changed: Array<{ was: WroteRow; now: WroteRow }> = [];
  for (let i = 0; i < view.length; i++) {
    const was = index.rows[i]!, now = view[i]!;
    if (was === now) continue;
    if (was.claudeSessionId !== now.claudeSessionId || was.taskId !== now.taskId || changed.length === FILED_AGAIN_MAX) return false;
    changed.push({ was, now });
  }
  for (const { was, now } of changed) {
    if (personWrote(now)) index.bySid.set(now.claudeSessionId, now); else index.bySid.delete(now.claudeSessionId);
    if (!now.taskId) continue;
    const others = (index.byTask.get(now.taskId) ?? []).filter((r) => r !== was);
    index.byTask.set(now.taskId, personWrote(now) ? [...others, now] : others);
  }
  return true;
}

/**
 * When he last wrote to one of `tasks`, by the time alone or in words that speak to one question of it (sessions/person-inputs.ts).
 * `read`: the Threads of those whose inputs name a row, for a kept view to check later.
 */
async function wroteThere(tasks: readonly Task[], wrote: Awaited<ReturnType<typeof personWroteAt>>): Promise<{ personAt: NonNullable<AskPointerFacts['personAt']>; read: Array<{ id: string; threads: readonly OrgThread[] }>; ok: boolean }> {
  const rows = new Map<string, readonly OrgThread[]>();
  let ok = wrote.ok;
  for (const { id } of tasks) {
    if (!namesRows(wrote.recs?.get(id) ?? [])) continue;
    const r = await threadsForPointers(id);
    if (r.ok) rows.set(id, r.threads); else ok = false;
  }
  return {
    ok, read: [...rows].map(([id, threads]) => ({ id, threads })),
    personAt: (id, asked) => (asked && rows.has(id) ? spokeAt(wrote.recs!.get(id)!, rows.get(id)!, reportQuestionIds(asked)) : wrote.at.get(id)),
  };
}

/** When a person last wrote to each task's sessions (SessionRecord.humanInputAt, chatInputAt); `ok` false on a failed read. */
export async function personWroteAt(tasks: readonly Task[]): Promise<{ at: Map<string, string>; ok: boolean; recs?: ReadonlyMap<string, WroteRow[]> }> {
  const out = new Map<string, string>(), of = new Map<string, WroteRow[]>();
  try {
    const ids = new Set(tasks.map((t) => t.id));
    const bySid = new Map<string, string>();
    for (const t of tasks) for (const sid of [t.session_id, ...(t.session_ids ?? [])]) if (sid) bySid.set(sid, t.id);
    const index = await wroteIndexNow();
    let recs: Iterable<Readonly<SessionRecord>>;
    if (index) {
      const linked = new Set<Readonly<SessionRecord>>();
      for (const id of ids) for (const rec of index.byTask.get(id) ?? []) linked.add(rec);
      for (const sid of bySid.keys()) { const rec = index.bySid.get(sid); if (rec) linked.add(rec); }
      recs = linked;
    } else {
      const { listSessionsForTasks } = await import('../session-tracker.js');
      recs = await listSessionsForTasks(ids, new Set(bySid.keys()));
    }
    for (const rec of recs) {
      const id = rec.taskId && ids.has(rec.taskId) ? rec.taskId : bySid.get(rec.claudeSessionId);
      if (id) of.set(id, [...(of.get(id) ?? []), rec]);
      for (const at of [rec.humanInputAt, rec.chatInputAt]) if (id && at && at > (out.get(id) ?? '')) out.set(id, at);
    }
    return { at: out, ok: true, recs: of };
  } catch {
    // No evidence read: the thread keeps its own ask.
    return { at: out, ok: false };
  }
}
