/**
 * A task's thread pops up (experiment `threads_pop_up`; 2026-11-20, the user: "the thread can pop
 * up like the leader's thread can go up ... if we reply I think it should go directly to that
 * thread"). A thread is stored once, on the Threads of the task doing the work (its owner). The
 * leaders above it, its VP and Main read it as a VIEW: while it waits on him (needs), or while his
 * reply on it is still on its way, it is listed after their own threads, the same record with the
 * same id, carrying `owner` and `can_answer_now`; once it is neither it leaves every list above at
 * once. A result of it for him is listed only on a node whose own thread names that task on that
 * subject (`carries`, thread-subject-pairs.ts; carriedRows), in that thread's place, never on every
 * level: two nodes that both name it there (its VP and Main) both list the same record, and his
 * Acknowledge on either closes it for both. His reply on it at any level is written into that one
 * record and goes to the owner's session (thread-reply.ts).
 *
 * Who sees a task's thread (viewersOf): every task above it in its parent chain, and the Org
 * nodes it reports up through (thread-follow.ts orgNodesAbove: its lead, that lead's VP, Main).
 * Only the owner reads Needs you for it: a viewer counts it in `shown` and `below`, never in
 * `needs` (thread-view.ts threadCounts; user-status.ts taskThreadNeeds reads `needs`).
 *
 * An older phone that does not know `owner` lists such a thread as one of the node's own: its
 * Follow up (through the node's chat) and its snooze reach the owner's record all the same
 * (thread-capture.ts, the PATCH route), so its list, its count and its buttons agree.
 */
import { tasksByIdOf } from '../task-tree-index.js';
import type { SessionRecord, Task } from '../types.js';
import { log } from '../../logging/index.js';
import { keepsThreads } from './keeps-threads.js';
import { orgNodesAbove, orgPlaces, type OrgPlaces } from './thread-follow.js';
import { orgDisplayTitle } from './org-tree.js';
import { threadWhere, type ThreadWhere } from './thread-where.js';
import { movedAway, type OrgThread } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { aboveOn, DONE_TASK_REASONS, mayListAbove, sharedAnswers, watchedNow, type AboveReasonName } from './thread-view.js';
import { switchEpoch } from '../switch-epoch.js';
import { freezeReadForTests } from './frozen-read.js';
import { isReadOnlyThread, markReadOnly } from './thread-kept.js';
import { newestChangeFirst } from './thread-order.js';
import type { NodeViewReader } from './node-view-readers.js';
import { keptLocal } from '../private-tasks/visibility.js';

export { setThreadsPopUp, stampAskIds, threadsPopUpNow, threadsPopUpOn } from './thread-popup-rules.js';

/** A thread as a node above its owner reads it. */
export type PoppedThread = OrgThread & {
  owner: { task_id: string; title: string };
  /** A result of its owner on the subject of the listing node's own thread of this id (thread-subject-pairs.ts). */
  carries?: string;
  /** Its owner can take his reply now (a session, its host reachable); else it is kept and sent when it is back. */
  can_answer_now?: boolean;
  /** The decision it asks him (OrgThread.askId): a reply names it, so a reply to an older ask is marked. */
  ask_id?: string;
};

export const openTask = (t: Pick<Task, 'phase' | 'status'>): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';

/**
 * How long after it completed a task's threads are still read for a list above it (DONE_TASK_REASONS:
 * an unread answer to his reply typed there): the status pass reads every owner about once a second,
 * so a completed task is read only this long, never for the rest of the board's history (review F1).
 */
export const DONE_LISTED_MS = 3 * 24 * 60 * 60_000;

/**
 * The tasks whose threads are read for the lists above them, the ONE test (poppedIndex with and
 * without a viewer, findThreadOwner): an open task, or one completed within DONE_LISTED_MS (one with
 * no completed_at is not read). Pure.
 */
export function readForAbove(t: Pick<Task, 'phase' | 'status' | 'completed_at'>, now: number): boolean {
  if (openTask(t)) return true;
  const at = t.completed_at ? Date.parse(t.completed_at) : NaN;
  return Number.isFinite(at) && now - at <= DONE_LISTED_MS;
}

/** The tasks that read `owner`'s threads above it. Pure. */
export function viewersOf(owner: Task, byId: ReadonlyMap<string, Task>, places: OrgPlaces | null): Set<string> {
  const out = new Set<string>();
  const seen = new Set([owner.id]);
  for (let id = owner.parent_task_id; id && !seen.has(id) && byId.has(id); id = byId.get(id)!.parent_task_id) {
    seen.add(id);
    out.add(id);
  }
  if (places) for (const n of orgNodesAbove(owner, places)) out.add(n);
  out.delete(owner.id);
  return out;
}

/** The tasks that keep Threads whose threads `viewerId` reads, the completed ones too (readForAbove picks which are read). Pure. */
export function keepersBelow(viewerId: string, all: readonly Task[], places: OrgPlaces | null, among?: ReadonlySet<string>, known?: ReadonlyMap<string, Task>): Task[] {
  const byId = known ?? tasksByIdOf(all);
  const pool = among ? [...among].map((id) => byId.get(id)).filter((t): t is Task => !!t) : all;
  return pool.filter((t) => t.id !== viewerId && keepsThreads(t) && viewersOf(t, byId, places).has(viewerId));
}

/**
 * The board's ids and org places, built once per task list (the store hands out one list per
 * version, read only): every Threads read of a node lists the threads below it through here, and
 * each built both for the whole board again (2026-12-14).
 */
interface Context {
  org: boolean; length: number; byId: ReadonlyMap<string, Task>; places: OrgPlaces | null;
  /** keepersByViewer's map, for the threads holders and the switches it was built with. */
  below?: { held: string; epoch: number; byViewer: ReadonlyMap<string, readonly Task[]> };
}
const contexts = new WeakMap<readonly Task[], Context>();
async function context(all?: readonly Task[]): Promise<{ all: readonly Task[]; byId: ReadonlyMap<string, Task>; places: OrgPlaces | null; kept: Context }> {
  const tasks = all ?? await (await import('./org-store.js')).orgTaskView();
  const { isOrgEnabled } = await import('./org-enabled.js');
  const org = await isOrgEnabled();
  let c = contexts.get(tasks);
  // A list grown in place (a test's push) is read again.
  if (!c || c.org !== org || c.length !== tasks.length) {
    c = { org, length: tasks.length, byId: tasksByIdOf(tasks), places: org ? orgPlaces(tasks) : null };
    contexts.set(tasks, c);
  }
  return { all: tasks, byId: c.byId, places: c.places, kept: c };
}

/** Where a thread sits in the org, as the Threads of `viewer` read it (thread-where.ts); none while the org is off. */
export async function wheresFor(viewer: string): Promise<(t: OrgThread) => ThreadWhere | undefined> {
  const { places } = await context();
  return (t) => (places ? threadWhere(t, places, viewer) : undefined);
}

let viewerMapBuilds = 0;
/** How many times keepersByViewer walked every holder of threads (the work-per-read guard). */
export const viewerMapsBuilt = (): number => viewerMapBuilds;

/**
 * Each viewer's keepersBelow among `held` (the tasks holding threads), in held's order: every holder's
 * viewers walked once per task list, threads holders and switches (keepsThreads reads two), not once
 * per read. A Threads read of any node walked every holder of the board to find the ones below it
 * (2026-12-14, his data: 196 holders, 16,000 project keys, 7 to 9 ms a read, the same for a small
 * lead as for Main).
 */
function keepersByViewer(c: { byId: ReadonlyMap<string, Task>; places: OrgPlaces | null; kept: Context }, held: ReadonlySet<string>): ReadonlyMap<string, readonly Task[]> {
  const key = [...held].join('\n');
  const epoch = switchEpoch();
  const had = c.kept.below;
  if (had && had.held === key && had.epoch === epoch) return had.byViewer;
  viewerMapBuilds++;
  const byViewer = keepersOfEachViewer(held, c.byId, c.places);
  c.kept.below = { held: key, epoch, byViewer };
  return byViewer;
}

/** Every viewer's keepersBelow among `held`, from one walk of the holders. Pure. */
export function keepersOfEachViewer(held: Iterable<string>, byId: ReadonlyMap<string, Task>, places: OrgPlaces | null): Map<string, Task[]> {
  const byViewer = new Map<string, Task[]>();
  for (const id of new Set(held)) {
    const t = byId.get(id);
    if (!t || !keepsThreads(t)) continue;
    for (const v of viewersOf(t, byId, places)) {
      const list = byViewer.get(v);
      if (list) list.push(t); else byViewer.set(v, [t]);
    }
  }
  return byViewer;
}

/** The tasks that read `ownerId`'s threads above it (a change of them changes their lists and counts). */
export async function viewerIdsOf(ownerId: string, all?: readonly Task[]): Promise<string[]> {
  const c = await context(all);
  const owner = c.byId.get(ownerId);
  return owner ? [...viewersOf(owner, c.byId, c.places)] : [];
}

/** How many owners' files poppedIndex reads at once. */
const READ_AT_ONCE = 32;

/**
 * Completed owners whose stored version (threads-store.ts threadsVersion) has nothing listable
 * (mayListAbove, DONE_TASK_REASONS: pure on the stored threads): not read again while that version
 * holds. Bounded: an owner leaves it when it leaves the window (readForAbove) or reopens.
 */
const doneNothing = new Map<string, string>();
/** A completed owner whose file failed to read, per version: logged once. */
const doneFailed = new Map<string, string>();

/** Tests only. */
export function _forgetDoneOwnersForTesting(): void { doneNothing.clear(); doneFailed.clear(); }

type ThreadsRead = Awaited<ReturnType<typeof import('./threads-store.js')['readThreads']>>;

/** He watches it: the bar above its task keeps it (watchedBelow), also once that task is done. */
const hisWatch = (t: OrgThread): boolean => watchedNow(t) && t.watched?.by === 'human';

/**
 * One owner's file for poppedIndex, or null: nothing of it can be listed. A completed one is read
 * only when its version changed since it had nothing listable, and a failed read of it skips it
 * (logged once per owner and version); an open one reads and fails as before.
 */
async function ownerFile(store: typeof import('./threads-store.js'), owner: Task): Promise<ThreadsRead | null> {
  if (openTask(owner)) return store.readThreads(owner.id);
  const version = await store.threadsVersion(owner.id).catch(() => null);
  if (version !== null && doneNothing.get(owner.id) === version) return null;
  let file: ThreadsRead;
  try {
    file = await store.readThreads(owner.id);
  } catch (err) {
    const mark = version ?? 'unknown';
    if (doneFailed.get(owner.id) !== mark) {
      doneFailed.set(owner.id, mark);
      log.task.warn('threads above: a completed task\'s threads did not read; left out of the lists above it', { taskId: owner.id, version: mark, error: err instanceof Error ? err.message : String(err) });
    }
    return null;
  }
  doneFailed.delete(owner.id);
  if (file.threads.some((t) => mayListAbove(t, DONE_TASK_REASONS) || hisWatch(t))) { doneNothing.delete(owner.id); return file; }
  if (version !== null) doneNothing.set(owner.id, version);
  return null;
}

/** The memos keep only completed owners still in the window. */
function pruneDone(byId: ReadonlyMap<string, Task>, now: number): void {
  for (const memo of [doneNothing, doneFailed]) for (const id of memo.keys()) {
    const t = byId.get(id);
    if (!t || openTask(t) || !readForAbove(t, now)) memo.delete(id);
  }
}

export interface PoppedIndex {
  /** Viewer id → the threads of tasks below it, newest change first. */
  byViewer: Map<string, PoppedThread[]>;
  /** Every owner read (a change of one of them changes its viewers). */
  owners: string[];
}

/**
 * One read of every task that holds threads (each owner's file once, however many viewers): the
 * threads listed above each viewer, by the one rule (thread-view.ts ABOVE_REASONS: the prefilter is
 * its `may`, the listing its `on`). A reason of every node lists a thread on each viewer; an unread
 * answer to his reply only on the node he typed it in. A completed task lists only that
 * (DONE_TASK_REASONS). `onlyViewer`: the owners below that one alone are read. `answerable`: each
 * says whether its owner takes a reply now (one session read per owner listed). `reader`: who asks, for the
 * shared view's counts (node-view-readers.ts: every call in src names one).
 */
export async function poppedIndex(opts: { all?: readonly Task[]; onlyViewer?: string; answerable?: boolean; now?: number; reader?: NodeViewReader } = {}): Promise<PoppedIndex> {
  const c = await context(opts.all);
  const store = await import('./threads-store.js');
  const held = new Set(await store.threadTaskIds());
  const now = opts.now ?? Date.now();
  const owners = (opts.onlyViewer
    ? [...keepersByViewer(c, held).get(opts.onlyViewer) ?? []]
    : [...held].map((id) => c.byId.get(id)).filter((t): t is Task => !!t && keepsThreads(t))).filter((t) => readForAbove(t, now));
  pruneDone(c.byId, now);
  const byViewer = new Map<string, PoppedThread[]>();
  // The owners' files read READ_AT_ONCE at a time (each a shared parse): the waits overlap instead of
  // queueing one after another, and a cold start never opens every file at once.
  const files: Array<ThreadsRead | null> = [];
  for (let i = 0; i < owners.length; i += READ_AT_ONCE) files.push(...await Promise.all(owners.slice(i, i + READ_AT_ONCE).map((o) => ownerFile(store, o))));
  for (const [i, owner] of owners.entries()) {
    const reasons = openTask(owner) ? undefined : DONE_TASK_REASONS;
    const file = files[i];
    if (!file || !file.threads.some((t) => mayListAbove(t, reasons))) continue;
    // A completed task's reason (an unread answer) reads no ask of it: its threads as stored.
    const read = reasons ? file.threads : (await (await import('./node-view.js')).nodeThreadsView(owner.id, { carry: false, tasks: c.all, reader: opts.reader })).threads;
    const shared = sharedAnswers(read);
    const listed = read.flatMap((t) => { const on = aboveOn(t, shared, now, reasons); return on ? [{ t, on }] : []; });
    if (!listed.length) continue;
    let answerable: boolean | undefined;
    const viewers = opts.onlyViewer ? [opts.onlyViewer] : [...viewersOf(owner, c.byId, c.places)];
    for (const v of viewers) {
      const here = listed.filter(({ on }) => on.every || on.lists.includes(v));
      if (!here.length) continue;
      if (opts.answerable && answerable === undefined) answerable = await canAnswerNow(owner);
      const list = byViewer.get(v) ?? [];
      for (const { t } of here) list.push(poppedRow(t, owner, answerable, reasons));
      byViewer.set(v, list);
    }
  }
  for (const [v, list] of byViewer) byViewer.set(v, newestChangeFirst(list));
  return { byViewer, owners: owners.map((o) => o.id) };
}

/**
 * The results of tasks below that answer the subjects of a node's own threads (threads-store.ts
 * nodeView `carried`), as that node lists them: each with its owner and the thread it `carries`,
 * leaving out one `below` already lists. `answerable`: whether each owner takes a reply now.
 */
export async function carriedRows(carried: ReadonlyArray<{ thread: OrgThread; task: Task; carries: string }>, below: readonly PoppedThread[] = [], opts: { answerable?: boolean } = {}): Promise<PoppedThread[]> {
  const listed = new Set(below.map((t) => t.id));
  const out: PoppedThread[] = [];
  const can = new Map<string, boolean>();
  for (const c of carried) {
    if (listed.has(c.thread.id)) continue;
    listed.add(c.thread.id);
    if (opts.answerable && !can.has(c.task.id)) can.set(c.task.id, await canAnswerNow(c.task));
    out.push({ ...poppedRow(c.thread, c.task, opts.answerable ? can.get(c.task.id) : undefined), carries: c.carries });
  }
  return out;
}

/** The threads listed above `viewerId` (the route's read). */
export async function poppedThreadsFor(viewerId: string, opts: { answerable?: boolean; reader?: NodeViewReader } = {}): Promise<PoppedThread[]> {
  return (await poppedIndex({ onlyViewer: viewerId, ...opts })).byViewer.get(viewerId) ?? [];
}

/**
 * The open threads of tasks below `viewerId` that he watches, wherever they stand (threads_watch_bar): his bar keeps each one
 * until he stops watching it, also while nothing lists it above its task. As poppedRow; in no order.
 */
export async function watchedBelow(viewerId: string): Promise<PoppedThread[]> {
  const c = await context();
  const store = await import('./threads-store.js');
  const keepers = keepersByViewer(c, new Set(await store.threadTaskIds())).get(viewerId) ?? [];
  const out: PoppedThread[] = [];
  for (let i = 0; i < keepers.length; i += READ_AT_ONCE) {
    const some = keepers.slice(i, i + READ_AT_ONCE), files = await Promise.all(some.map((o) => ownerFile(store, o)));
    for (const [n, file] of files.entries()) for (const t of file?.threads ?? []) if (hisWatch(t)) out.push(poppedRow(t, some[n]!, undefined));
  }
  return out;
}

/**
 * Whether `ownerId`'s threads are kept from `viewerId`'s agent: it is kept local (any sync_hold, one not judged yet too), or a task
 * between it and the viewer is, a mark put on that one later included. A lead's own hold is not passed down, as hold-tending.ts
 * holdNeeds reads it. Without the viewer on its chain, every task above it counts. Pure.
 */
export function keptFrom(ownerId: string, viewerId: string, byId: ReadonlyMap<string, Pick<Task, 'id' | 'parent_task_id' | 'org_role' | 'sync_hold'>>): boolean {
  const seen = new Set<string>();
  for (let t = byId.get(ownerId); t && t.id !== viewerId && !seen.has(t.id); t = t.parent_task_id ? byId.get(t.parent_task_id) : undefined) {
    seen.add(t.id);
    if (keptLocal(t) && (t.id === ownerId || t.org_role !== 'lead')) return true;
  }
  return false;
}

/** keptFrom for `viewerId`, read against the tasks as they are now. */
export async function keptFromViewer(viewerId: string): Promise<(ownerId: string) => boolean> {
  const { byId } = await context();
  return (ownerId) => keptFrom(ownerId, viewerId, byId);
}

/** Every open thread of the tasks below `viewerId`, each with its owner; the stored thread itself, in no order (threads-held.ts: where a new matter may live already). */
export async function openBelow(viewerId: string): Promise<Array<OrgThread & { owner: { task_id: string; title: string } }>> {
  const c = await context();
  const store = await import('./threads-store.js');
  // A task kept local keeps its threads to itself: no title, line or id of them reaches another task (keptFrom).
  const keepers = (keepersByViewer(c, new Set(await store.threadTaskIds())).get(viewerId) ?? []).filter((o) => openTask(o) && !keptFrom(o.id, viewerId, c.byId));
  const out: Array<OrgThread & { owner: { task_id: string; title: string } }> = [];
  for (let i = 0; i < keepers.length; i += READ_AT_ONCE) {
    const some = keepers.slice(i, i + READ_AT_ONCE), files = await Promise.all(some.map((o) => ownerFile(store, o)));
    for (const [n, file] of files.entries()) for (const t of file?.threads ?? []) if (!t.closed && !t.movedTo) out.push({ ...t, owner: { task_id: some[n]!.id, title: orgDisplayTitle(some[n]!) } });
  }
  return out;
}

/**
 * The rows made of each thread, by what each was made of (an owner, its title, answerable, the
 * reasons): one object per thread and way of listing it while those hold, so the readings kept per
 * read-only thread (thread-kept.ts) hold for the rows a lead lists of the tasks below it, read after
 * read. Read only (frozen in a test run). At most ROWS_PER_THREAD per thread: an owner renamed often
 * leaves no trail.
 */
const rows = new WeakMap<OrgThread, Map<string, PoppedThread>>();
const ROWS_PER_THREAD = 8;

/**
 * One thread of `owner` as a node above it lists it.
 * `reasons`: the only ones it may be listed for (a completed task's, DONE_TASK_REASONS), carried on
 * the row (`above`) so every reader of it judges it by them (thread-view.ts aboveReasonsOf). A row
 * that may not be listed as his decision (`his` not among them) leaves its `options` out, so a client
 * that does not read `above` (the phone, an older page) draws no choice to press there.
 */
export function poppedRow(t: OrgThread, owner: Task, answerable: boolean | undefined, reasons?: readonly AboveReasonName[]): PoppedThread {
  const title = orgDisplayTitle(owner);
  // Only a read-only thread's rows are kept (thread-kept.ts): a write's own thread is made into a row afresh.
  if (!isReadOnlyThread(t)) return rowOf(t, owner, title, answerable, reasons);
  const key = `${owner.id}\u0000${title}\u0000${answerable}\u0000${reasons ? reasons.join(',') : '-'}`;
  let made = rows.get(t);
  const had = made?.get(key);
  if (had) return had;
  const row = freezeReadForTests(rowOf(t, owner, title, answerable, reasons));
  markReadOnly(row);
  if (!made || made.size >= ROWS_PER_THREAD) rows.set(t, made = new Map());
  made.set(key, row);
  return row;
}

function rowOf(t: OrgThread, owner: Task, title: string, answerable: boolean | undefined, reasons?: readonly AboveReasonName[]): PoppedThread {
  const { options: _choices, userKind: _kind, ...noChoices } = t;
  return {
    ...(reasons && !reasons.includes('his') ? noChoices : t), owner: { task_id: owner.id, title },
    ...(reasons ? { above: [...reasons] } : {}),
    ...(answerable !== undefined ? { can_answer_now: answerable } : {}),
    ...(t.askId ? { ask_id: t.askId } : {}),
  };
}

/**
 * The owner's session a reply goes to, or null: none, or its host out of reach. A completed task
 * still takes it (his message reopens it, as any of his messages does).
 */
export async function ownerSession(owner: Task): Promise<SessionRecord | null> {
  if (owner.user_status?.state === 'waiting' && owner.user_status.kind === 'machine') return null;
  const { leadSession } = await import('./org-store.js');
  return leadSession(owner.id).catch(() => null);
}

export async function canAnswerNow(owner: Task): Promise<boolean> {
  return !!(await ownerSession(owner));
}

/** How far findThreadOwner looks: `below`, only the tasks it reads for `viewerId`'s list, never anywhere else, and only a live record (no merge's). */
export interface OwnerReach { below?: true }

/**
 * Where a thread `viewerId` names lives when it is not on its own Threads: a task below it that
 * owns it (any state: a card opened before it left needs still answers), else wherever it is now.
 */
export async function findThreadOwner(viewerId: string, threadId: string, reach: OwnerReach = {}): Promise<{ node: string; task?: Task; thread: OrgThread } | null> {
  const c = await context();
  const store = await import('./threads-store.js');
  const holders = new Set(await store.threadTaskIds());
  const tried = new Set<string>();
  // The owners poppedIndex lists (readForAbove), so a press on a completed task's card listed here finds it.
  const now = Date.now();
  for (const owner of keepersBelow(viewerId, c.all, c.places, holders, c.byId).filter((t) => readForAbove(t, now))) {
    tried.add(owner.id);
    // A completed owner's file that fails to read is skipped, as the list skips it (ownerFile); an open one's fails as before.
    const file = await store.readThreads(owner.id).catch((err: unknown) => { if (openTask(owner)) throw err; return null; });
    const t = file?.threads.find((x) => x.id === threadId && !movedAway(x) && !(reach.below && mergedAway(x)));
    if (t) return { node: owner.id, task: owner, thread: t };
  }
  // A result it carries (thread-subject-pairs.ts) lives on a task its own open threads name, often a
  // completed one: those few files before a read of every node.
  const named = new Set((await store.readThreads(viewerId)).threads.flatMap((x) => (x.closed ? [] : x.tasks ?? [])));
  for (const id of named) {
    if (tried.has(id) || id === viewerId || !holders.has(id)) continue;
    const t = (await store.readThreads(id)).threads.find((x) => x.id === threadId && !movedAway(x) && !(reach.below && mergedAway(x)));
    if (t) return { node: id, task: c.byId.get(id), thread: t };
  }
  if (reach.below) return null;
  const found = await locateThread(threadId, viewerId);
  return found ? { ...found, task: c.byId.get(found.node) } : null;
}

/**
 * The one live record of a thread, on any node but `skip` (only for a link to a thread no longer
 * below or where it was): thread-holder-find.ts findThreadHolder, which asks the node it found the
 * id on last and the rows that name it first, instead of parsing every node in turn.
 */
export async function locateThread(threadId: string, skip?: string): Promise<{ node: string; thread: OrgThread } | null> {
  return (await import('./thread-holder-find.js')).findThreadHolder(threadId, skip);
}

/** One thread as a viewer above its owner reads it: its owner, whether it takes a reply now, its ask id. */
export async function poppedOne(found: { node: string; task?: Task; thread: OrgThread }): Promise<PoppedThread> {
  const owner = found.task ?? (await (await import('../task-manager.js')).listTasksByIds([found.node]))[0];
  if (!owner) return { ...found.thread, owner: { task_id: found.node, title: found.node } };
  // The same row the list gives (poppedIndex): a completed task's with the only reasons it may be listed for.
  return poppedRow(found.thread, owner, await canAnswerNow(owner), openTask(owner) ? undefined : DONE_TASK_REASONS);
}

/**
 * A thread `viewerId` names that is not on its own Threads (a moved thread's pointer there is
 * followed: threads-store.ts threadHolder), under the experiment only: where it lives.
 */
export async function elsewhereThread(viewerId: string, threadId: string, reach: OwnerReach = {}): Promise<{ node: string; task?: Task; thread: OrgThread } | null> {
  const { threadsPopUpOn } = await import('./thread-popup-rules.js');
  if (!(await threadsPopUpOn())) return null;
  const store = await import('./threads-store.js');
  const here = (await store.readThreads(viewerId)).threads.find((t) => t.id === threadId);
  if (here && !movedAway(here) && !mergedAway(here)) return null;
  if (here && movedAway(here)) {
    const holder = await store.threadHolder(here.movedTo!.task, threadId).catch(() => null);
    if (holder && !movedAway(holder.thread)) return { node: holder.node, thread: holder.thread };
  }
  // The record a merge here left (it kept the id, thread-merged-record.ts) is no thread of this node's
  // list: a live thread of a task below with that id is the card that id names (2026-12-19: his
  // Acknowledge on such a card was written on the thread the record went into). Only below, only live.
  // A moved record whose holder moved it on (N -> T -> U, U not under N) is still found anywhere.
  return findThreadOwner(viewerId, threadId, (here && mergedAway(here)) || reach.below ? { below: true } : {});
}

/**
 * Where thread `threadId`, named by `viewerId`, is written when it is not one of the viewer's own:
 * where the viewer's views show it (elsewhereThread), else on whichever node holds it now, found by
 * its id alone (thread-holder-find.ts). Any node may write any thread, whoever holds it (2026-12-19,
 * the user: "every task can change the thread status"). Null for the viewer's own thread, or an id
 * no node holds. `reopens`: the write opens it again (reopen, watch), which a thread that moved away
 * from the viewer never is here (threads-model.ts updateThread: "changed there, never opened again
 * here"): null, so the viewer's moved copy refuses it naming where it lives.
 */
export async function threadWhereItLives(viewerId: string, threadId: string, reopens = false): Promise<{ node: string; task?: Task; thread: OrgThread } | null> {
  const there = await elsewhereThread(viewerId, threadId);
  if (there) return there;
  const here = (await (await import('./threads-store.js')).readThreads(viewerId)).threads.find((t) => t.id === threadId);
  if (here && (!movedAway(here) || reopens)) return null;
  return (await import('./thread-holder-find.js')).findThreadHolder(threadId, viewerId);
}

