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
 * One level only (rule 1): a write stores the root of the thread it names, and a read resolves any
 * chain to its root (rootOf), so a branch of a branch hangs under the same parent. A parent never
 * hangs under its own branch: the write refuses it (no cycle, ever), and a read that meets one from
 * older or hand-edited data stops at the first repeat.
 *
 * Who did it is recorded on every write (`by`, and `via`: `said` a session named it, `moved` the user
 * moved it, `split` it was split out of that thread).
 *
 * An older Walnut reads a file with `branchOf` and keeps it (normalizeThread spreads unknown fields),
 * so going back and forth loses nothing and fails nothing.
 */
import crypto from 'node:crypto';
import { ThreadError, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { isParentId, parentName, PARENT_ID_RE, rootOf, type BranchVia, type ThreadBranchOf } from './thread-layers-view.js';

export { PARENT_ID_RE, rootOf, type BranchVia, type ThreadBranchOf };

import { threadsLayersFlag, threadsLayersNow, threadsLayersOn } from './thread-layers-switch.js';

export { threadsLayersFlag, threadsLayersNow, threadsLayersOn };

export const PARENT_NAME_MAX = 120;

export function newParentId(): string { return `tp-${crypto.randomBytes(6).toString('hex')}`; }

/** `branchOf` read from disk: kept only whole, else dropped. Pure. */
export function normalizeBranchOf(v: unknown, selfId: string): ThreadBranchOf | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Partial<ThreadBranchOf>;
  if (!isParentId(x.id) || x.id === selfId || typeof x.by !== 'string' || typeof x.at !== 'string') return undefined;
  const name = typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, PARENT_NAME_MAX) : undefined;
  if (PARENT_ID_RE.test(x.id) && !name) return undefined;
  const via = x.via === 'said' || x.via === 'moved' || x.via === 'split' ? x.via : undefined;
  return { id: x.id, ...(name ? { name } : {}), by: x.by, at: x.at, ...(via ? { via } : {}) };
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
}

/**
 * The thread's parent as it will be stored, checked against the file: the root of the named thread
 * (one level only), never the thread itself or one of its own branches (no cycle), never a closed
 * thread, and a named parent only one this node knows (or with its name given). Throws LayerRefusal.
 * Pure.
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
  // A split's source may close with it (nothing left open there): the new thread still came out of it.
  if (!root && parent.closed && target.via !== 'split') throw new LayerRefusal('thread_closed', 409, `Thread ${want} is closed: put ${threadId} under an open thread or a named parent.`);
  const title = root ? root.name : parent.title;
  return { id, ...(title ? { name: title.slice(0, PARENT_NAME_MAX) } : {}), by, at, via: target.via };
}

/** The file with one thread's parent set (or taken off: null). No clock moves: a move is no news. Pure. */
export function withBranch(file: ThreadsFile, threadId: string, branch: ThreadBranchOf | null): ThreadsFile {
  return {
    ...file,
    threads: file.threads.map((t) => {
      if (t.id !== threadId) return t;
      const { branchOf: _was, ...rest } = t;
      return branch ? { ...rest, branchOf: branch } : rest;
    }),
  };
}

/** A new named parent over these threads (each must be on the node). Pure; throws LayerRefusal. */
export function nameParent(file: ThreadsFile, name: string, ids: readonly string[], by: ThreadWriter, at: string, via: BranchVia, parentId = newParentId()): { file: ThreadsFile; parent: { id: string; name: string } } {
  const words = name.trim().slice(0, PARENT_NAME_MAX);
  if (!words) throw new LayerRefusal('bad_input', 400, 'A named parent needs a name of a few words.');
  if (!ids.length) throw new LayerRefusal('bad_input', 400, 'Name at least one thread to go under the new parent.');
  let next = file;
  for (const id of ids) {
    if (!file.threads.some((t) => t.id === id)) throw new LayerRefusal('no_thread', 404, `No thread ${id} on this node.`);
    next = withBranch(next, id, { id: parentId, name: words, by, at, via });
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
 * thread it merged into (rule 11's other half), and the kept thread never hangs under itself. Pure.
 */
export function branchesAfterMerge(threads: OrgThread[], fromId: string, intoId: string): OrgThread[] {
  if (!threads.some((t) => t.branchOf?.id === fromId)) return threads;
  return threads.map((t) => {
    if (t.branchOf?.id !== fromId) return t;
    if (t.id === intoId) { const { branchOf: _self, ...rest } = t; return rest; }
    return { ...t, branchOf: { ...t.branchOf, id: intoId } };
  });
}

/** A thread split out of `from` hangs under `from`'s parent, or under `from` (only with threads_layers on). Pure but for the switch. */
export function splitBranch(file: ThreadsFile, newId: string, fromId: string, by: ThreadWriter, at: string): ThreadsFile {
  if (!threadsLayersNow()) return file;
  try {
    return withBranch(file, newId, branchFor(file, newId, { id: fromId, via: 'split' }, by, at));
  } catch {
    // Nothing to hang it under (the source is gone): the new thread stays on its own.
    return file;
  }
}
