/**
 * What an agent, or Walnut, did to a thread that he can take back with one press (2026-12-24, the
 * user: merging and moving is done by the AI only, and can be undone). One function reads a thread and
 * the records of its node into those changes, newest first; the thread list serves them on each row
 * (`undoable`, additive), the card draws the newest with who did it and one Undo
 * (web ThreadUndoLine.tsx, ThreadParentLine.tsx), and the Undo's own door
 * (POST /tasks/:id/threads/:thread/undo, thread-change-undo.ts) asks this same function first.
 *
 *   merge   another thread went into this one (also on the closed record of the thread that went);
 *   split   this thread was taken out of another;
 *   take    messages of another thread were moved straight into this one (thread_split with merge_into);
 *   move    this thread came from another node's Threads (thread_move); one that followed its work there
 *           (a task handed on, a topic's new host) is no change to take back;
 *   group   it was put under a parent;
 *   out     it was taken out from under one.
 *
 * A split, a take and a move are offered for a week, as long as a merge's record is kept
 * (UNDO_SHOWN_MS). `group` has no end: with no menu, it is the only way out from under a parent.
 * Browser-safe and pure.
 */
import type { KeptField, ThreadKnown } from './thread-types.js';
import { WALNUT_WRITER, type BranchVia, type ThreadBranchOf } from './thread-layers-view.js';

export const UNDO_SHOWN_MS = 7 * 24 * 3600_000;

export type ChangeKind = 'merge' | 'split' | 'take' | 'move' | 'group' | 'out';
export const CHANGE_KINDS: readonly ChangeKind[] = ['merge', 'split', 'take', 'move', 'group', 'out'];

/** One change he can take back. `at` and `thread` name it in the Undo. */
export interface UndoableChange {
  kind: ChangeKind;
  at: string;
  /** Who did it (threads-model.ts ThreadWriter). */
  by: string;
  /** merge: the thread that went in; split, take: the thread the words came from. */
  thread?: string;
  /** The title of that thread, of the node it came from (move), or of the parent (group, out). */
  title: string;
  /** take: how many messages. */
  count?: number;
  /** group: how it was put there (thread-layers-view.ts). */
  via?: BranchVia;
}

/** Where a thread's words came from, as a split or a take records it on the thread that has them now. */
export interface TakenFrom {
  /** The thread they were in, and its title then. */
  id: string;
  title: string;
  at: string;
  by: string;
  messages: string[];
  /** That thread closed with the split, nothing being left open on it: the Undo opens it again. */
  closed?: true;
  /** The marks of the merges that had brought those messages there, by message, for the ones with any. */
  marks?: MergeMarks;
  /** The node whose Threads they were on: the thread that has them now may have moved since. */
  on?: string;
  /** The thread each of those messages began in, when that is another one than `id` (thread-home.ts). */
  homes?: Record<string, string>;
  /** What it changed of the thread that has them now (thread-kept-fields.ts). */
  into?: Record<string, KeptField>;
  edits?: Record<string, KeptField>;
  /** His seen mark on the thread they were in, when it stood on one of them. */
  known?: ThreadKnown;
}

/** Which merge brought a message where it is, and when it arrived there, as the message carries it. */
export type MergeMarks = Record<string, { mergedFrom?: string; mergedAt?: string; arrivedAt?: string }>;

/** The merge marks of `messages`, each message with its own (`{}`: none). Pure. */
export const mergeMarks = (messages: ReadonlyArray<{ id: string; mergedFrom?: string; mergedAt?: string; arrivedAt?: string }>): MergeMarks =>
  Object.fromEntries(messages.map((m) => [m.id, { ...(m.mergedFrom ? { mergedFrom: m.mergedFrom } : {}), ...(m.mergedAt ? { mergedAt: m.mergedAt } : {}), ...(m.arrivedAt ? { arrivedAt: m.arrivedAt } : {}) }]));

/** The parent a thread had before the one it has now (`to`, '' when it was taken out), so an Undo puts it back. */
export interface BranchBefore { to: string; was: ThreadBranchOf; at?: string; by?: string }

/** What the reader needs of a thread. */
export interface ChangedThread {
  id: string;
  title: string;
  closed?: unknown;
  movedTo?: unknown;
  opener?: unknown;
  messages: ReadonlyArray<{ id: string; mergedFrom?: string }>;
  mergedInto?: { id: string; title: string; at: string; by: string; task?: string };
  mergeKept?: { from: { opener?: unknown; forNow?: unknown; chatOnly?: unknown } };
  movedFrom?: { task: string; title: string; at: string; by: string; kind?: string };
  branchOf?: ThreadBranchOf;
  branchBefore?: BranchBefore;
  splitFrom?: TakenFrom;
  tookIn?: readonly TakenFrom[];
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const madeAt = (iso: string): number => Date.parse(iso) || 0;

const obj = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);

/** The fields a change keeps, as read from disk: each only whole. Pure. */
export function keptFieldsOf(v: unknown): Record<string, KeptField> {
  const edit = (e: unknown): KeptField['edit'] => (obj(e) && Number.isInteger(e.head) && Number.isInteger(e.tail) && isStr(e.text) && isStr(e.sig) ? { head: e.head as number, tail: e.tail as number, text: e.text, sig: e.sig } : undefined);
  return Object.fromEntries(Object.entries(obj(v) ? v : {}).flatMap(([k, f]) => {
    if (!obj(f) || !isStr(f.left) || (f.edit !== undefined && !edit(f.edit))) return [];
    return [[k, { ...(f.edit !== undefined ? { edit: edit(f.edit)! } : f.was !== undefined ? { was: f.was } : {}), left: f.left }] as const];
  }));
}

/** `v` as read from disk, or undefined when it is not one. Pure. */
export function validTaken(v: unknown): TakenFrom | undefined {
  const x = v as Partial<TakenFrom> | null | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.id) || !isStr(x.title) || !isStr(x.at) || !isStr(x.by) || !Array.isArray(x.messages)) return undefined;
  const messages = x.messages.filter(isStr);
  const marks = x.marks && typeof x.marks === 'object' && !Array.isArray(x.marks)
    ? mergeMarks(Object.entries(x.marks).flatMap(([id, m]) => (m && typeof m === 'object' && messages.includes(id) ? [{ id, ...(isStr(m.mergedFrom) ? { mergedFrom: m.mergedFrom } : {}), ...(isStr(m.mergedAt) ? { mergedAt: m.mergedAt } : {}), ...(isStr(m.arrivedAt) ? { arrivedAt: m.arrivedAt } : {}) }] : []))) : {};
  const homes = Object.fromEntries(Object.entries(obj(x.homes) ? x.homes : {}).filter((e): e is [string, string] => messages.includes(e[0]) && isStr(e[1])));
  const into = keptFieldsOf(x.into), edits = keptFieldsOf(x.edits), k = x.known;
  return messages.length ? {
    id: x.id, title: x.title, at: x.at, by: x.by, messages, ...(x.closed ? { closed: true } : {}), ...(Object.keys(marks).length ? { marks } : {}),
    ...(isStr(x.on) ? { on: x.on } : {}), ...(Object.keys(homes).length ? { homes } : {}), ...(Object.keys(into).length ? { into } : {}), ...(Object.keys(edits).length ? { edits } : {}),
    ...(obj(k) && isStr(k.through) && isStr(k.by) && isStr(k.at) ? { known: { through: k.through, by: k.by as ThreadKnown['by'], at: k.at } } : {}),
  } : undefined;
}

/**
 * The merge of `record` (a merged thread's closed record) that can still be taken back out of `kept`: it
 * holds something of it, and something else to stay a thread by. A kept thread he closed since gives it
 * back too; one that moved or was merged on has it elsewhere. Pure.
 */
function mergeStands(record: ChangedThread, kept: ChangedThread | undefined): boolean {
  if (!kept || kept.movedTo || kept.mergedInto || record.movedTo || record.mergedInto!.task) return false;
  if (!kept.opener && !kept.messages.some((m) => m.mergedFrom !== record.id)) return false;
  return kept.messages.some((m) => m.mergedFrom === record.id) || !!record.mergeKept?.from.opener;
}

/** The node's merge records by the thread each went into, and its threads by id: read once per list. */
export interface ChangeRecords { byId: ReadonlyMap<string, ChangedThread>; into: ReadonlyMap<string, readonly ChangedThread[]> }

export function changeRecords(threads: readonly ChangedThread[]): ChangeRecords {
  const into = new Map<string, ChangedThread[]>();
  for (const t of threads) if (t.closed && t.mergedInto) into.set(t.mergedInto.id, [...(into.get(t.mergedInto.id) ?? []), t]);
  return { byId: new Map(threads.map((t) => [t.id, t] as const)), into };
}

/**
 * The changes of `t` he can take back now, newest first. `layers`: threads_layers is on (a parent is
 * drawn at all). His chat message's own thread, placed on a card as its turn ended, is a filing and no
 * merge of two cards: it is offered on the closed record alone, never as a line on every card. Pure.
 */
export function undoableChanges(t: ChangedThread, records: ChangeRecords, opts: { now: number; layers: boolean }): UndoableChange[] {
  if (t.closed) {
    const m = t.mergedInto;
    return m && mergeStands(t, records.byId.get(m.id)) ? [{ kind: 'merge', at: m.at, by: m.by, thread: t.id, title: t.title }] : [];
  }
  const out: UndoableChange[] = [];
  const fresh = (at: string): boolean => opts.now - madeAt(at) < UNDO_SHOWN_MS;
  for (const r of records.into.get(t.id) ?? []) {
    if (!mergeStands(r, t) || r.mergeKept?.from.forNow || r.mergeKept?.from.chatOnly) continue;
    out.push({ kind: 'merge', at: r.mergedInto!.at, by: r.mergedInto!.by, thread: r.id, title: r.title });
  }
  const s = validTaken(t.splitFrom);
  if (s && fresh(s.at)) out.push({ kind: 'split', at: s.at, by: s.by, thread: s.id, title: s.title });
  for (const raw of t.tookIn ?? []) {
    const k = validTaken(raw);
    const here = k?.messages.filter((id) => t.messages.some((m) => m.id === id)).length ?? 0;
    if (k && here && fresh(k.at)) out.push({ kind: 'take', at: k.at, by: k.by, thread: k.id, title: k.title, count: here });
  }
  const m = t.movedFrom;
  if (m?.kind === 'hand' && fresh(m.at)) out.push({ kind: 'move', at: m.at, by: m.by, title: m.title });
  const named = (p: ThreadBranchOf): string => records.byId.get(p.id)?.title ?? p.name ?? '';
  const b = t.branchOf;
  const before = t.branchBefore;
  if (opts.layers && b) out.push({ kind: 'group', at: b.at, by: b.by, title: named(b), ...(b.via ? { via: b.via } : b.by === WALNUT_WRITER ? { via: 'walnut' as const } : {}) });
  else if (opts.layers && before?.to === '' && before.at && before.by && fresh(before.at)) out.push({ kind: 'out', at: before.at, by: before.by, title: named(before.was) });
  return out.sort((x, y) => y.at.localeCompare(x.at));
}
