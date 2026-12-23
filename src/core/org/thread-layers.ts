/**
 * Thread layers (experiment threads_layers): threads that branched out of one matter hang under one
 * parent (2026-12-02, the user chose variant A of three: the parent is one card, each branch a row in
 * it). This module is the store's half: what a thread records about its parent and how a write sets
 * it. What a list draws from it is thread-layers-view.ts. Pure but for the switch.
 *
 * A parent is either a real thread of the node (`th-...`, the one he first asked) or only a name
 * (`tp-...`) given to sibling threads. Both live on the branches themselves (`branchOf`), in the
 * node's threads file: a named parent is its id and name on each of its branches, so it needs no
 * record of its own, goes with its last branch (rule 7), and reads the same in the JSON file, the
 * Threads database (a thread's body keeps every field) and every replica that copies them.
 *
 * One level only (rule 1), kept physically: every write that sets a parent goes through oneLevel,
 * which hangs each branch on its root in the same write (a thread put under a new parent takes its
 * own branches with it), and a branch whose parent would be itself (a cycle, as a merge could make
 * one) loses its parent. A write naming one of its own branches is refused (no cycle, ever); a read
 * of older or hand-edited data still resolves a chain (rootOf) and stops at the first repeat.
 * tests/core/org/thread-layers-one-level.test.ts drives every writer into the cycle and chain cases.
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
 * An older Walnut reads a file with `branchOf` and keeps it (normalizeThread spreads unknown fields),
 * so going back and forth loses nothing and fails nothing.
 */
import crypto from 'node:crypto';
import { ThreadError, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { branchViaOf, isParentId, parentName, PARENT_ID_RE, rootOf, WALNUT_WRITER, type BranchFrom, type BranchVia, type ThreadBranchOf } from './thread-layers-view.js';
import { REPLY_NAME } from './box-ref.js';

export { branchViaOf, PARENT_ID_RE, rootOf, WALNUT_WRITER, type BranchFrom, type BranchVia, type ThreadBranchOf };

import { branchKeepsParentNow, threadsLayersFlag, threadsLayersNow, threadsLayersOn } from './thread-layers-switch.js';
import { oneMatterOpenNow } from './thread-one-object-switch.js';
import { sharedObject } from './thread-one-object.js';
import { opensForLine, reopened, settledByWalnut } from './thread-closed-by.js';
import type { ThreadBranchRefused } from './thread-mark-types.js';
export type { ThreadBranchRefused } from './thread-mark-types.js';

export { threadsLayersFlag, threadsLayersNow, threadsLayersOn };

export const PARENT_NAME_MAX = 120;

/** The refusal of a parent's write while the experiment is off: the stored parents stay as they are. */
export const THREADS_LAYERS_OFF = 'Threads under a parent are off (experiment threads_layers): leave branch_of out; nothing was written.';

export function newParentId(): string { return `tp-${crypto.randomBytes(6).toString('hex')}`; }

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
}

/**
 * The thread's parent as it will be stored, checked against the file: the root of the named thread
 * (one level only), never the thread itself or one of its own branches (no cycle), never a closed
 * thread but one Walnut closed by itself (a session's branch opens it again within the day of its close:
 * openedForBranch; thread-closed-by.ts), and a named parent only one this node knows (or with its name given), and with
 * threads_one_matter_open on (its switch as last read) no agent's branch of a thread about the same
 * object. Throws LayerRefusal.
 */
export function branchFor(file: Pick<ThreadsFile, 'threads'>, threadId: string, target: BranchTarget, by: ThreadWriter, at: string): ThreadBranchOf | null {
  if (!target.id) return null;
  const want = target.id.trim();
  if (!isParentId(want)) throw new LayerRefusal('bad_input', 400, `branch_of must be a thread id (th-...), a named parent (tp-...), or "" to take it out; got ${JSON.stringify(target.id)}.`);
  if (want === threadId) throw new LayerRefusal('bad_input', 400, `A thread cannot hang under itself: ${threadId}.`);
  const byId = byIdOf(file.threads);
  if (PARENT_ID_RE.test(want)) {
    const name = parentName(file.threads, want) ?? target.name?.trim().slice(0, PARENT_NAME_MAX);
    if (!name) throw new LayerRefusal('no_thread', 404, `No named parent ${want} on this node: thread_parent {"name":"...","threads":["${threadId}"]} makes one.`);
    return { id: want, name, by, at, via: target.via };
  }
  const parent = byId.get(want);
  if (!parent) throw new LayerRefusal('no_thread', 404, `No thread ${want} on this node to hang ${threadId} under.`);
  // One level: the root of the thread named, never a branch of it.
  const root = rootOf(parent, byId);
  const id = root?.id ?? want;
  if (id === threadId) throw new LayerRefusal('bad_input', 409, `${want} hangs under ${threadId} already: a thread never hangs under its own branch. Take ${want} out first (branch_of "").`);
  // The thread it would hang under, named or reached through one of its branches, must be open. A
  // split's source may close with it (nothing left open there): the new thread still came out of it.
  const rootThread = byId.get(id);
  // One Walnut closed by itself takes the branch (thread-closed-by.ts); a session's branch opens it again (openedForBranch).
  if (rootThread?.closed && target.via !== 'split' && !settledByWalnut(rootThread)) throw new LayerRefusal('thread_closed', 409, `Thread ${id}${id === want ? '' : ` (the parent of ${want})`} is closed: put ${threadId} under an open thread or a named parent.`);
  // threads_one_matter_open: an agent never makes one thread a sub-thread of another about the same object (thread-one-object.ts).
  const child = byId.get(threadId);
  const same = target.via === 'said' && by !== 'human' && rootThread && child && oneMatterOpenNow() ? sharedObject(child, rootThread) : null;
  if (same) throw new LayerRefusal('bad_input', 409, `${threadId} and ${id} are about the same ${same.replace(/^[a-z]+:/, '')}: one matter is one thread. Write on ${id} (thread_update), or merge ${threadId} into it; a sub-thread is only for a separate question of his.`);
  const title = rootThread ? rootThread.title : root?.name ?? parent.title;
  // The point it started from is the named thread's: hung on that thread's root instead, it names no point there.
  const from = target.from && id === want ? { from: target.from } : {};
  return { id, ...(title ? { name: title.slice(0, PARENT_NAME_MAX) } : {}), by, at, via: target.via, ...from };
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

/**
 * The threads one level deep (rule 1, kept on disk): each branch hangs on the root of its chain, its
 * own `by`, `at` and `via` kept and a thread root's title as its name; a branch whose chain comes back
 * to itself loses its parent. Every writer of `branchOf` ends with it. Pure; the same array when
 * nothing changes.
 */
export function oneLevel<T extends OrgThread>(threads: T[]): T[] {
  const byId = new Map<string, T>(threads.map((t) => [t.id, t] as const));
  let changed = false;
  const out = threads.map((t) => {
    if (!t.branchOf) return t;
    const seen = new Set<string>([t.id]);
    let link: ThreadBranchOf = t.branchOf;
    for (let up = byId.get(link.id)?.branchOf; up && !seen.has(link.id); up = byId.get(link.id)?.branchOf) {
      seen.add(link.id);
      link = up;
    }
    if (link.id === t.id) {
      // Its chain comes back to itself: it hangs under nothing.
      changed = true;
      const { branchOf: _cycle, ...rest } = t;
      return rest as T;
    }
    if (link.id === t.branchOf.id) return t;
    changed = true;
    const rootThread = byId.get(link.id);
    const name = rootThread ? rootThread.title : link.name;
    // The point it started from was in the parent it left: hung on the root, it names none.
    const { from: _was, ...kept } = t.branchOf;
    return { ...t, branchOf: { ...kept, id: link.id, ...(name ? { name: name.slice(0, PARENT_NAME_MAX) } : {}) } };
  });
  // A root a cycle reached is in the cycle: once its own parent is gone, a second pass hangs the rest on it.
  return changed ? oneLevel(out) : threads;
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
  const byId = byIdOf(before.threads);
  const from = rootOf(was, byId)?.id;
  const to = now.branchOf?.id;
  // Walnut's guess undone (taken out, or put elsewhere by a hand that is not Walnut's writer): final as his own move.
  const undone = walnutsOwn(was.branchOf) && !walnutsOwn(now.branchOf);
  // He took away a parent someone else gave it (a session, a split), not a move of his own.
  const hisOwnMove = was.branchOf?.by === 'human' && was.branchOf.via === 'moved';
  if (from && from !== to && (undone || (actor.by === 'human' && !hisOwnMove))) {
    const beside = before.threads.filter((t) => t.id !== threadId && rootOf(t, byId)?.id === from).map((t) => t.id);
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
 * The file with one thread's parent set (or taken off: null), one level deep after it (oneLevel).
 * `actor`: who wrote it, on every write; a take-out or move by his hand, or of a parent Walnut
 * placed, records the no (hisNo, rule 10: tests/core/org/thread-layers-one-level.test.ts drives every
 * writer into it). A parent that reads as Walnut's needs the key (WALNUT_PLACES). No clock moves: a
 * move is no news. Pure; throws LayerRefusal.
 */
export function withBranch(file: ThreadsFile, threadId: string, branch: ThreadBranchOf | null, actor: BranchActor): ThreadsFile {
  if (walnutsOwn(branch ?? undefined) && actor.walnut !== WALNUT_PLACES) {
    throw new LayerRefusal('bad_input', 409, `Only Walnut's own reading puts a thread under a parent as Walnut's (via walnut): say it yourself (via said or moved).`);
  }
  const threads = oneLevel(oneLevel(file.threads).map((t) => {
    if (t.id !== threadId) return t;
    const { branchOf: _was, ...rest } = t;
    return branch ? { ...rest, branchOf: branch } : rest;
  }));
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

/** A new named parent over these threads (each must be on the node). Pure; throws LayerRefusal. */
export function nameParent(file: ThreadsFile, name: string, ids: readonly string[], by: ThreadWriter, at: string, via: BranchVia, parentId = newParentId(), walnut?: typeof WALNUT_PLACES): { file: ThreadsFile; parent: { id: string; name: string } } {
  const words = name.trim().slice(0, PARENT_NAME_MAX);
  if (!words) throw new LayerRefusal('bad_input', 400, 'A named parent needs a name of a few words.');
  if (!ids.length) throw new LayerRefusal('bad_input', 400, 'Name at least one thread to go under the new parent.');
  let next = file;
  for (const id of ids) {
    if (!file.threads.some((t) => t.id === id)) throw new LayerRefusal('no_thread', 404, `No thread ${id} on this node.`);
    next = withBranch(next, id, { id: parentId, name: words, by, at, via }, { by, at, ...(walnut ? { walnut } : {}) });
  }
  return { file: next, parent: { id: parentId, name: words } };
}

/** A named parent's new name, on every branch it has. Pure; throws LayerRefusal. */
export function renameParent(file: ThreadsFile, parentId: string, name: string, by: ThreadWriter, at: string): ThreadsFile {
  if (!PARENT_ID_RE.test(parentId)) throw new LayerRefusal('bad_input', 400, `Only a named parent (tp-...) is renamed here; a thread parent takes its title with thread_update.`);
  const words = name.trim().slice(0, PARENT_NAME_MAX);
  if (!words) throw new LayerRefusal('bad_input', 400, 'A named parent needs a name of a few words.');
  if (!file.threads.some((t) => t.branchOf?.id === parentId)) throw new LayerRefusal('no_thread', 404, `No named parent ${parentId} on this node.`);
  return { ...file, threads: file.threads.map((t) => (t.branchOf?.id === parentId ? { ...t, branchOf: { ...t.branchOf, name: words, by, at } } : t)) };
}

/**
 * After a merge (threads-model.ts mergeThreads): the branches of the merged thread hang under the
 * thread it merged into (rule 11's other half), and the kept thread never hangs under itself. So a
 * parent merged into one of its own branches leaves no branch out of its layer: that branch keeps the
 * matter and is its parent now (it hangs under nothing, the parent's other branches hang under it,
 * each with its own `by`, `at` and `via`), and a branch merged into its parent or into a sibling stays
 * in the layer as before (tests/core/org/thread-under.test.ts). Pure.
 */
export function branchesAfterMerge(threads: OrgThread[], fromId: string, intoId: string): OrgThread[] {
  // An older chain on disk (C->A->B) first hangs on its root, so the merged thread's branches are all of them.
  const flatBefore = oneLevel(threads);
  if (!flatBefore.some((t) => t.branchOf?.id === fromId)) return flatBefore;
  return oneLevel(flatBefore.map((t) => {
    if (t.branchOf?.id !== fromId) return t;
    if (t.id === intoId) { const { branchOf: _self, ...rest } = t; return rest; }
    return { ...t, branchOf: { ...t.branchOf, id: intoId } };
  }));
}

/**
 * After a merge is taken back (thread-unmerge.ts): the threads that hung under the merged thread
 * before the merge (`under`), and still hang under the thread it went into, hang under it again;
 * then one level, whatever was hung since. Pure.
 */
export function branchesAfterUnmerge(threads: OrgThread[], fromId: string, intoId: string, under: ReadonlySet<string>): OrgThread[] {
  return oneLevel(threads.map((t) => (under.has(t.id) && t.branchOf?.id === intoId ? { ...t, branchOf: { ...t.branchOf, id: fromId } } : t)));
}

/** A thread split out of `from` hangs under `from`'s parent, or under `from` (only with threads_layers on). Pure but for the switch. */
export function splitBranch(file: ThreadsFile, newId: string, fromId: string, by: ThreadWriter, at: string): ThreadsFile {
  if (!threadsLayersNow()) return file;
  try {
    return withBranch(file, newId, branchFor(file, newId, { id: fromId, via: 'split' }, by, at), { by, at });
  } catch {
    // Nothing to hang it under (the source is gone): the new thread stays on its own.
    return file;
  }
}
