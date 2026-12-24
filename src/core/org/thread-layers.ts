/**
 * Thread layers (experiment threads_layers): threads that branched out of one matter hang under one
 * parent (2026-12-02, the user chose variant A of three: the parent is one card, each branch a row in
 * it). This module is the store's half: what a thread records about its parent and how a write sets
 * it. What a list draws from it is thread-layers-view.ts. Pure but for the switch.
 *
 * A parent is a thread of the node (`branchOf` on the thread under it names it), and parents nest
 * without limit (2026-12-22, his design: a parent's status is the most urgent of everything below it).
 * The link is kept as written: `acyclic` drops only a link that closes a cycle, and a write that would
 * put a thread under itself or under anything below it is refused, saying why.
 * tests/core/org/thread-layers-one-level.test.ts drives every writer into the depth and cycle cases.
 *
 * A parent that only groups (a name given to sibling threads) is a closed thread with no message of
 * anyone's, marked `group` (groupThread): Done by itself, so its status is what is below it, and it
 * stays when its last thread leaves. Closed with a first post is a shape every older release already
 * opens, keeps and lists nowhere as open. Before it, such a parent was a name on its branches
 * (`tp-...`) and went with the last of them; the node's next write gives each its thread
 * (parentsKept), and the old id keeps naming it (`was`, as a merged thread's does).
 *
 * Who did it is recorded on every write (`by`, and `via`: `said` a session named it, `moved` the user
 * moved it, `split` it was split out of that thread, `walnut` Walnut read the meaning:
 * thread-layers-auto.ts). His word is final (rule 10): when he takes a thread out of its parent or
 * moves it elsewhere, withBranch records it on the thread (`branchRefused`): Walnut never places it
 * again and never groups it with the threads it hung beside (thread-layers-auto-rules.ts). So does a
 * take-out or move of a thread Walnut placed, by anyone (a session taking it out for him, the node
 * keeping it apart): Walnut's guess was undone, so it is not made again.
 *
 * Only Walnut's own writer and the Undo that puts its placement back write a parent that reads as
 * Walnut's (`via` walnut, or none with `by` Walnut): they pass WALNUT_PLACES, and withBranch refuses
 * any other such write, however it is spelled (tests/core/org/thread-layers-one-level.test.ts).
 *
 * An older Walnut reads a file with `branchOf` and keeps it (normalizeThread spreads unknown fields).
 * It keeps one level: its next write of a parent hangs every thread on the top of its chain, so going
 * back loses the depth and nothing else.
 */
import { newThreadId, ThreadError, threadIdNow, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { aboveOf, branchViaOf, isParentId, layerTree, parentIds, parentName, parentNames, PARENT_ID_RE, rootOf, takesThreads, WALNUT_WRITER, type BranchFrom, type BranchVia, type ThreadBranchOf } from './thread-layers-view.js';
import { REPLY_NAME } from './box-ref.js';

export { branchViaOf, PARENT_ID_RE, rootOf, WALNUT_WRITER, type BranchFrom, type BranchVia, type ThreadBranchOf };

import { branchKeepsParentNow, threadsLayersFlag, threadsLayersNow, threadsLayersOn } from './thread-layers-switch.js';
import { oneMatterOpenNow } from './thread-one-object-switch.js';
import { sharedObject } from './thread-one-object.js';
import { opensForLine, reopened } from './thread-closed-by.js';
import type { ThreadBranchRefused } from './thread-mark-types.js';
export type { ThreadBranchRefused } from './thread-mark-types.js';

export { threadsLayersFlag, threadsLayersNow, threadsLayersOn };

export const PARENT_NAME_MAX = 120;

/** The refusal of a parent's write while the experiment is off: the stored parents stay as they are. */
export const THREADS_LAYERS_OFF = 'Threads under a parent are off (experiment threads_layers): leave branch_of out; nothing was written.';

/** `branchOf` read from disk: kept only whole, else dropped. Pure. */
export function normalizeBranchOf(v: unknown, selfId: string): ThreadBranchOf | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Partial<ThreadBranchOf>;
  if (!isParentId(x.id) || x.id === selfId || typeof x.by !== 'string' || typeof x.at !== 'string') return undefined;
  const name = typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, PARENT_NAME_MAX) : undefined;
  if (PARENT_ID_RE.test(x.id) && !name) return undefined;
  const via = branchViaOf(x.via, x.by);
  const from = branchFromOf(x.from);
  return { id: x.id, ...(name ? { name } : {}), by: x.by, at: x.at, ...(via ? { via } : {}), ...(from ? { from } : {}) };
}

/** `branchOf.from` read from disk: a request's number and a reply's name, else nothing. Pure. */
export function branchFromOf(v: unknown): BranchFrom | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Partial<BranchFrom>;
  if (typeof x.req !== 'number' || !Number.isSafeInteger(x.req) || x.req < 1) return undefined;
  return { req: x.req, ...(typeof x.name === 'string' && REPLY_NAME.test(x.name) ? { name: x.name } : {}) };
}

/** `branchRefused` read from disk: kept only whole, else dropped. Pure. */
export function normalizeBranchRefused(v: unknown): ThreadBranchRefused | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Partial<ThreadBranchRefused>;
  if (typeof x.at !== 'string' || !Array.isArray(x.apart)) return undefined;
  return { at: x.at, apart: x.apart.filter(isParentId).slice(-REFUSED_APART_MAX) };
}

const byIdOf = (threads: readonly OrgThread[]) => new Map(threads.map((t) => [t.id, t] as const));

/** Why a write of a parent is refused: its code and words, the fix named. */
export class LayerRefusal extends Error {
  constructor(public code: 'no_thread' | 'bad_input' | 'thread_closed', public status: number, message: string) {
    super(message);
    this.name = 'LayerRefusal';
  }
}

/** `fn`, its refusal as the ThreadError every thread route answers with its code. */
export function withLayerErrors<R>(fn: () => R): R {
  try {
    return fn();
  } catch (err) {
    if (err instanceof LayerRefusal) throw new ThreadError(err.code, err.status, err.message);
    throw err;
  }
}

export interface BranchTarget {
  /** The thread or named parent it goes under; '' or null takes it out. */
  id: string | null;
  /** A named parent's name when no branch carries it any more (an Undo that puts back the last one). */
  name?: string;
  via: BranchVia;
  /** Where in the parent it started (ThreadBranchOf.from): kept only when it hangs under the thread named itself. */
  from?: BranchFrom;
  /** An Undo that puts back the parent the thread had (`branch_was`): a parent closed since, or closed then, takes it back. */
  back?: boolean;
}

/**
 * The thread's parent as it will be stored, checked against the file: the thread named, read as it is
 * now (a merged thread's id, or a named parent's from before it was a thread), never the thread itself
 * or anything below it (no cycle), never a closed thread but one that only groups or one Walnut closed
 * by itself (a session's branch opens it again within the day of its close: openedForBranch;
 * thread-layers-view.ts takesThreads), unless an Undo puts it back (`back`), and with threads_one_matter_open on (its switch as last read) no agent's branch
 * under a thread about the same object, at any depth. Throws LayerRefusal.
 */
export function branchFor(file: Pick<ThreadsFile, 'threads'>, threadId: string, target: BranchTarget, by: ThreadWriter, at: string): ThreadBranchOf | null {
  if (!target.id) return null;
  if (!isParentId(target.id.trim())) throw new LayerRefusal('bad_input', 400, `branch_of must be a thread id (th-...), a named parent (tp-...), or "" to take it out; got ${JSON.stringify(target.id)}.`);
  const want = threadIdNow(file, target.id.trim());
  if (want === threadId) throw new LayerRefusal('bad_input', 400, `A thread cannot hang under itself: ${threadId}.`);
  const byId = byIdOf(file.threads);
  if (PARENT_ID_RE.test(want)) {
    const name = parentName(file.threads, want) ?? target.name?.trim().slice(0, PARENT_NAME_MAX);
    if (!name) throw new LayerRefusal('no_thread', 404, `No named parent ${want} on this node: thread_parent {"name":"...","threads":["${threadId}"]} makes one.`);
    return { id: want, name, by, at, via: target.via };
  }
  const parent = byId.get(want);
  if (!parent) throw new LayerRefusal('no_thread', 404, `No thread ${want} on this node to hang ${threadId} under.`);
  const above = aboveOf(parent, byId);
  if (above.includes(threadId)) throw new LayerRefusal('bad_input', 409, `${want} hangs under ${threadId} already${above[0] === threadId ? '' : ` (through ${above.slice(0, above.indexOf(threadId)).join(', ')})`}: a thread never hangs under its own branch. Take ${want} out first (branch_of "").`);
  // A split's source may close with it (nothing left open there): the new thread still came out of it.
  if (!takesThreads(parent) && target.via !== 'split' && !target.back) throw new LayerRefusal('thread_closed', 409, `Thread ${want} is closed: put ${threadId} under an open thread or a named parent.`);
  // threads_one_matter_open: an agent never makes one thread a sub-thread of another about the same object (thread-one-object.ts).
  const child = byId.get(threadId);
  if (target.via === 'said' && by !== 'human' && child && oneMatterOpenNow()) {
    for (const id of [want, ...above]) {
      const t = byId.get(id);
      const same = t ? sharedObject(child, t) : null;
      if (same) throw new LayerRefusal('bad_input', 409, `${threadId} and ${id} are about the same ${same.replace(/^[a-z]+:/, '')}: one matter is one thread. Write on ${id} (thread_update), or merge ${threadId} into it; a sub-thread is only for a separate question of his.`);
    }
  }
  return { id: want, ...(parent.title ? { name: parent.title.slice(0, PARENT_NAME_MAX) } : {}), by, at, via: target.via, ...(target.from ? { from: target.from } : {}) };
}

/**
 * threads_branch_keeps_parent: a session's thread just hung under a card Walnut closed by itself as
 * settled, within the day of its close (thread-closed-by.ts opensForLine): that card opens again in the same write (the one reopen
 * write, `reopened`), so the new sub-card never hangs hidden under a closed one. 2026-12-12, a walk
 * with threads_followup_joins on: a second piece of work of his matter, put under its card by the
 * line's under= with apart=, became a sub-card while the matter card stayed closed. Only a session's
 * placement (`via` said) on an open thread; a card he closed himself never gets here (branchFor
 * refuses it); past the day the branch stands and the card stays closed (nothing is told: the
 * line was written as asked). Off: the branch stands under the closed card, as before. Returns the
 * file and the card opened, or null. Pure but for the switch.
 */
export function openedForBranch(file: ThreadsFile, threadId: string, at: string): { file: ThreadsFile; opened: string | null } {
  if (!branchKeepsParentNow()) return { file, opened: null };
  const t = file.threads.find((x) => x.id === threadId);
  const parent = t && !t.closed && t.branchOf?.via === 'said' ? file.threads.find((x) => x.id === t.branchOf!.id) : undefined;
  if (!parent?.closed || !opensForLine(parent, Date.parse(at))) return { file, opened: null };
  return { file: { ...file, threads: file.threads.map((x) => (x === parent ? reopened(x, at) : x)) }, opened: parent.id };
}

/** `t` under no parent. */
function top<T extends OrgThread>(t: T): T {
  const { branchOf: _was, ...rest } = t;
  return rest as T;
}

/**
 * The threads with no cycle: a chain is kept at any depth, and only the link that closes a cycle is
 * dropped (thread-layers-view.ts layerTree). Every writer of `branchOf` ends with it. Pure; the same
 * array when nothing changes.
 */
export function acyclic<T extends OrgThread>(threads: T[]): T[] {
  const { cut } = layerTree(threads);
  return cut.size ? threads.map((t) => (cut.has(t.id) ? top(t) : t)) : threads;
}

/** A parent that only groups: a closed thread whose first post is its name, read already, with no message (the note at the top). */
function groupThread(name: string, by: ThreadWriter, at: string, id = newThreadId()): OrgThread {
  return { id, title: name, titled: true, state: 'working', messages: [], opener: { text: name, at, from: 'node', by }, createdAt: at, updatedAt: at, ackedAt: at, by, closed: { how: 'acked', at, by }, group: true };
}

/**
 * What a write leaves of the node's parents, in one pass (threads-store.ts mutateThreads, every write).
 * A named parent from before (`tp-...`) becomes its thread, its old id kept in `was`. A closed thread
 * anything hangs under (parentIds) is marked `holds`, so the database's week never deletes it out of the
 * middle of a chain (threads-model.ts closedKept; prune reads the links themselves). When the last one
 * leaves, whichever way (moved, taken out, merged, deleted by its own week), its week starts then
 * (`heldUntil`, closedSinceMs), so an Undo of that finds it as it was; its close time stays its own.
 * `on` false (threads_layers off, or not read yet
 * at a boot): no named parent is changed; the marks are kept all the same, as a delete is for good.
 * `hidden`: the stored threads this write does not see (ask-threads.ts askThreadsWriteView): each still holds the parent it hangs under.
 * Pure; the same file when nothing changes.
 */
export function parentsKept(file: ThreadsFile, on: boolean, at: string, hidden: readonly OrgThread[] = []): ThreadsFile {
  const here = (t: OrgThread) => !!t.branchOf && !t.mergedInto && !t.movedTo;
  let threads = file.threads;
  // Each named parent's thread: made here, or the one made before (a merge from then, taken back, brings the old id again).
  const named = new Map<string, string>();
  if (on && threads.some((t) => here(t) && PARENT_ID_RE.test(t.branchOf!.id))) {
    const names = parentNames(threads);
    const made: OrgThread[] = [];
    for (const t of threads) {
      const link = t.branchOf;
      if (!link || !here(t) || !PARENT_ID_RE.test(link.id) || named.has(link.id)) continue;
      const now = threadIdNow(file, link.id);
      if (now === link.id) made.push({ ...groupThread(names.get(link.id) ?? link.name ?? t.title, link.by as ThreadWriter, at), was: [link.id] });
      named.set(link.id, now === link.id ? made[made.length - 1]!.id : now);
    }
    threads = acyclic([...threads.map((t) => (t.branchOf && named.has(t.branchOf.id) ? { ...t, branchOf: { ...t.branchOf, id: named.get(t.branchOf.id)! } } : t)), ...made]);
  }
  const parents = parentIds(hidden.length ? [...threads, ...hidden] : threads);
  let changed = named.size > 0;
  const out = threads.map((t) => {
    const holds = !!t.closed && parents.has(t.id);
    if (holds === !!t.holds) return t;
    changed = true;
    const { holds: _held, heldUntil: _until, ...rest } = t;
    return holds ? { ...rest, holds: true as const } : rest.closed ? { ...rest, heldUntil: at } : rest;
  });
  return changed ? { ...file, threads: out } : file;
}

/**
 * The key to a parent that reads as Walnut's own (`via` walnut): held by Walnut's one writer
 * (thread-layers-auto-rules.ts applyAutoPlans) and by a PERSON's Undo of taking out a row Walnut
 * placed (threads-store.ts patchThread with `branch_was`). Any other write of such a parent is
 * refused, and only that Undo takes a refusal off (hisNo): nothing a session sends clears it.
 */
export const WALNUT_PLACES: unique symbol = Symbol('walnut places');

/** Who made a write of a parent, and when: his own (`human`) take-out or move is recorded (hisNo). `walnut`: the key above. */
export interface BranchActor { by: ThreadWriter; at: string; walnut?: typeof WALNUT_PLACES }

/** How many threads one refusal keeps apart from it at most (the parent and the rows beside it). */
export const REFUSED_APART_MAX = 40;

/** The parent reads as Walnut's own placement (an older version's copy with its via dropped too). Pure. */
const walnutsOwn = (b: Pick<ThreadBranchOf, 'via' | 'by'> | undefined): boolean => !!b && branchViaOf(b.via, b.by) === 'walnut';

/**
 * The thread's parent changed (rule 10): it had a parent and now has another or none, so Walnut
 * never places it again and never groups it with that parent or the threads that hung beside it
 * (`branchRefused.apart`). Recorded when what was taken away is Walnut's placement of this thread
 * (by anyone: him, or a session taking it out for him), or a parent someone else gave it that he
 * took away himself (a session's or a split's); never when he takes back a move of his own (his
 * Undo of putting it under a parent: 2026-12-02 review, a no he never said). A person's Undo that
 * puts back Walnut's own placement takes the refusal of that parent off again. Pure.
 */
function hisNo(before: ThreadsFile, after: OrgThread[], threadId: string, actor: BranchActor): OrgThread[] {
  const was = before.threads.find((t) => t.id === threadId);
  const now = after.find((t) => t.id === threadId);
  if (!was || !now) return after;
  const from = was.branchOf?.id;
  const to = now.branchOf?.id;
  // Walnut's guess undone (taken out, or put elsewhere by a hand that is not Walnut's writer): final as his own move.
  const undone = walnutsOwn(was.branchOf) && !walnutsOwn(now.branchOf);
  // He took away a parent someone else gave it (a session, a split), not a move of his own.
  const hisOwnMove = was.branchOf?.by === 'human' && was.branchOf.via === 'moved';
  if (from && from !== to && (undone || (actor.by === 'human' && !hisOwnMove))) {
    const beside = before.threads.filter((t) => t.id !== threadId && t.branchOf?.id === from).map((t) => t.id);
    const apart = [...new Set([...(was.branchRefused?.apart ?? []), from, ...beside])].slice(-REFUSED_APART_MAX);
    return after.map((t) => (t.id === threadId ? { ...t, branchRefused: { at: actor.at, apart } } : t));
  }
  if (to && walnutsOwn(now.branchOf) && now.branchRefused && actor.walnut === WALNUT_PLACES && actor.by === 'human' && !walnutsOwn(was.branchOf)) {
    // The Undo of a take-out: the parent and its rows are no longer apart from it.
    const back = new Set([to, ...after.filter((t) => t.branchOf?.id === to).map((t) => t.id)]);
    const apart = now.branchRefused.apart.filter((id) => !back.has(id));
    return after.map((t) => {
      if (t.id !== threadId) return t;
      const { branchRefused: _undone, ...rest } = t;
      return apart.length ? { ...rest, branchRefused: { ...t.branchRefused!, apart } } : rest;
    });
  }
  return after;
}

/**
 * The file with one thread's parent set (or taken off: null), no cycle after it (acyclic); what is below the thread goes with it.
 * `actor`: who wrote it, on every write; a take-out or move by his hand, or of a parent Walnut
 * placed, records the no (hisNo, rule 10: tests/core/org/thread-layers-one-level.test.ts drives every
 * writer into it). A parent that reads as Walnut's needs the key (WALNUT_PLACES). No clock moves: a
 * move is no news. Pure; throws LayerRefusal.
 */
export function withBranch(file: ThreadsFile, threadId: string, branch: ThreadBranchOf | null, actor: BranchActor): ThreadsFile {
  if (walnutsOwn(branch ?? undefined) && actor.walnut !== WALNUT_PLACES) {
    throw new LayerRefusal('bad_input', 409, `Only Walnut's own reading puts a thread under a parent as Walnut's (via walnut): say it yourself (via said or moved).`);
  }
  const threads = acyclic(acyclic(file.threads).map((t) => (t.id !== threadId ? t : branch ? { ...top(t), branchOf: branch } : top(t))));
  return { ...file, threads: hisNo(file, threads, threadId, actor) };
}

/** The watch log's row of a Walnut placement taken out or moved by anyone (walnutPlacementsUndone). */
export const WALNUT_UNDONE_LOG = 'thread layers auto: a thread Walnut placed was taken out';

/** The threads a write took off a parent Walnut placed (out, or under another parent), for the watch log. Pure. */
export function walnutPlacementsUndone(before: readonly OrgThread[], after: readonly OrgThread[]): Array<{ threadId: string; parent: string; to: string | null }> {
  const now = new Map(after.map((t) => [t.id, t] as const));
  const out: Array<{ threadId: string; parent: string; to: string | null }> = [];
  for (const t of before) {
    const n = now.get(t.id);
    if (!n || !walnutsOwn(t.branchOf) || walnutsOwn(n.branchOf)) continue;
    out.push({ threadId: t.id, parent: t.branchOf!.id, to: n.branchOf?.id ?? null });
  }
  return out;
}

/** A new parent that only groups these threads (each must be on the node), `parentId` its thread. Pure; throws LayerRefusal. */
export function nameParent(file: ThreadsFile, name: string, ids: readonly string[], by: ThreadWriter, at: string, via: BranchVia, parentId = newThreadId(), walnut?: typeof WALNUT_PLACES): { file: ThreadsFile; parent: { id: string; name: string } } {
  const words = name.trim().slice(0, PARENT_NAME_MAX);
  if (!words) throw new LayerRefusal('bad_input', 400, 'A named parent needs a name of a few words.');
  if (!ids.length) throw new LayerRefusal('bad_input', 400, 'Name at least one thread to go under the new parent.');
  let next: ThreadsFile = { ...file, threads: [...file.threads, groupThread(words, by, at, parentId)] };
  for (const id of ids) {
    if (!file.threads.some((t) => t.id === id)) throw new LayerRefusal('no_thread', 404, `No thread ${id} on this node.`);
    next = withBranch(next, id, { id: parentId, name: words, by, at, via }, { by, at, ...(walnut ? { walnut } : {}) });
  }
  return { file: next, parent: { id: parentId, name: words } };
}

/** A grouping parent's new name, on its thread and on every branch it has. Pure; throws LayerRefusal. */
export function renameParent(file: ThreadsFile, parentId: string, name: string, by: ThreadWriter, at: string): { file: ThreadsFile; parent: { id: string; name: string } } {
  const id = threadIdNow(file, parentId);
  const group = file.threads.find((t) => t.id === id);
  if (group && !group.group) throw new LayerRefusal('bad_input', 400, `Only a named parent is renamed here; ${id} is a thread and takes its title with thread_update.`);
  const words = name.trim().slice(0, PARENT_NAME_MAX);
  if (!words) throw new LayerRefusal('bad_input', 400, 'A named parent needs a name of a few words.');
  if (!group && !(PARENT_ID_RE.test(id) && file.threads.some((t) => t.branchOf?.id === id))) throw new LayerRefusal('no_thread', 404, `No named parent ${parentId} on this node.`);
  const threads = file.threads.map((t) => (t === group ? { ...t, title: words } : t.branchOf?.id === id ? { ...t, branchOf: { ...t.branchOf, name: words, by, at } } : t));
  return { file: { ...file, threads }, parent: { id, name: words } };
}

/**
 * After a merge (threads-model.ts mergeThreads): the branches of the merged thread hang under the
 * thread it merged into (rule 11's other half), each with its own `by`, `at` and `via`. A parent
 * merged into a thread below it, at any depth, leaves that thread its own place: it keeps the matter
 * and is the parent now, so nothing falls out of the tree and nothing hangs under itself. A branch
 * merged into its parent or into a sibling stays where it is (tests/core/org/thread-under.test.ts). Pure.
 */
export function branchesAfterMerge(threads: OrgThread[], from: Pick<OrgThread, 'id' | 'branchOf'>, intoId: string): OrgThread[] {
  const before = acyclic(threads);
  const byId = byIdOf(before);
  const into = byId.get(intoId);
  const takesPlace = !!into && aboveOf(into, byId).includes(from.id);
  return acyclic(before.map((t) => {
    if (t.id === intoId && takesPlace) return from.branchOf ? { ...t, branchOf: from.branchOf } : top(t);
    return t.branchOf?.id === from.id ? { ...t, branchOf: { ...t.branchOf, id: intoId } } : t;
  }));
}

/**
 * After a merge is taken back (thread-unmerge.ts): the threads that hung under the merged thread
 * before the merge (`under`), and still hang under the thread it went into, hang under it again, at
 * their own depth; a link that closes a cycle with what was hung since is dropped (acyclic). Its own
 * parent may have been merged since: it hangs under that one as it is named now (threadIdNow). Pure.
 */
export function branchesAfterUnmerge(threads: OrgThread[], fromId: string, intoId: string, under: ReadonlySet<string>): OrgThread[] {
  return acyclic(threads.map((t) => {
    if (t.id === fromId && t.branchOf) {
      const id = threadIdNow({ threads }, t.branchOf.id);
      return id === fromId ? top(t) : id === t.branchOf.id ? t : { ...t, branchOf: { ...t.branchOf, id } };
    }
    return under.has(t.id) && t.branchOf?.id === intoId ? { ...t, branchOf: { ...t.branchOf, id: fromId } } : t;
  }));
}

/** A thread split out of `from` hangs under `from` (only with threads_layers on). Pure but for the switch. */
export function splitBranch(file: ThreadsFile, newId: string, fromId: string, by: ThreadWriter, at: string): ThreadsFile {
  if (!threadsLayersNow()) return file;
  try {
    return withBranch(file, newId, branchFor(file, newId, { id: fromId, via: 'split' }, by, at), { by, at });
  } catch {
    // Nothing to hang it under (the source is gone): the new thread stays on its own.
    return file;
  }
}
