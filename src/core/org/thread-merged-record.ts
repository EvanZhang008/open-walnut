/**
 * A merged thread stays on its node as a closed record (2026-11-29, the user, paraphrased: a merged
 * thread is closed, archived with a clear reason, and links to where it went; for every node).
 * Before, a merge (threads-model.ts mergeThreads) removed the merged thread from the file: its
 * messages went to the target and its id into the target's `was`, and nothing said what happened.
 *
 * The record is the merged thread's id, title and state, closed (`dropped`, told) at the merge, with
 * `mergedInto`: the thread it went into (its id and its title then), who merged it and when. Its
 * messages live in the target only, never twice. Every way in that takes a thread id still lands on
 * the target for a write (threadIdNow reads past a record as past a moved thread's pointer); the
 * record answers "what happened to it" (the thread routes, thread_get, thread_list, the closed fold).
 *
 * Stored so an older release is safe with it: no close kind of its own (an unknown `closed.how`
 * reads OPEN there), and no message and no opener, so an older JSON read leaves it out entirely
 * (as it was gone before this change) and an older database read keeps it as an ordinary closed
 * thread, swept after its week like the others. A merge across a task tree leaves the same record
 * on the pointer the thread left behind (threads-store.ts markMergedThere), so both read alike.
 *
 * Who opened it and why it was kept apart stay on the record too (2026-12-02: a day's audit counted 9
 * cards a node opened as his, and lost the reasons the node had kept 6 merged cards apart with):
 * `opened` says whether the node opened it (its first post) or a message of his did, when and how
 * that message came, never its words (an `opener` with text would make an older release read the
 * record as an open thread); `apart` is kept as the thread had it.
 *
 * The marks of the turns that wrote the thread (`turnWrites`, turn-wrote.ts) go to the thread it
 * went into (threads-model.ts mergeThreads), so the replies that listed it list that one for as long
 * as it lives (2026-12-10: a merge dropped them, and every such reply lost its line). They stay on
 * the record as well, for the marks the kept thread's cap pushed out: the chat reads them through
 * the record until its week is over (reply-thread-index.ts).
 *
 * Every merge can be taken back (thread-change-undo.ts, thread-unmerge.ts), so the record keeps what
 * taking it back needs and no other field holds: `mergeKept` (MergeKept below). It is one nested
 * field, so the record still has no message and no opener of its own, and an older release reads it
 * as the same closed record, carrying the field along untouched. Pure; no store import.
 */
import { markedMergeOf } from './merge-message.js';
import { asStored, changedFields, changedReplies } from './thread-kept-fields.js';
import type { ThreadWriter } from './thread-message-types.js';
import type { MergeKept, OrgThread, ThreadApart, ThreadsFile } from './thread-types.js';
import { keptFieldsOf } from './thread-undoable.js';
import { normalizeTurnWrites } from './turn-write-mark.js';
import type { ThreadMerged, ThreadOpened } from './thread-mark-types.js';
export type { ThreadMerged, ThreadOpened } from './thread-mark-types.js';

const isStr = (v: unknown): v is string => typeof v === 'string';

// What a merge keeps on its record (MergeKept, KeptField) is declared with the thread's own types
// (thread-types.ts): the web reads those, and this module reads the server's store.
export type { KeptField, MergeKept } from './thread-types.js';

/** What the record keeps of a merge: `from` and `into` as the file held them, `next` the kept thread as the merge leaves it, `home` the node `from` came here from. Pure. */
export function mergeKeptOf(from: OrgThread, into: OrgThread, next: OrgThread, branches: readonly string[], home?: string): MergeKept {
  const { messages, mergeKept: _older, ...rest } = from;
  const marks: NonNullable<MergeKept['marks']> = {};
  for (const m of messages) if (m.mergedFrom || m.arrivedAt) marks[m.id] = { ...(m.mergedFrom ? { mergedFrom: m.mergedFrom, ...(m.mergedAt ? { mergedAt: m.mergedAt } : {}) } : {}), ...(m.arrivedAt ? { arrivedAt: m.arrivedAt } : {}) };
  return {
    from: rest, ...(Object.keys(marks).length ? { marks } : {}), ...asStored(changedFields(into, next)), ...(branches.length ? { branches: [...branches] } : {}),
    ...(home ? { home } : {}), ...(from.state === 'needs' && next.state === 'needs' ? { asked: next.askId ?? '' } : {}),
  };
}

type Replying = { replies?: Array<{ id?: string; at?: string }> };
const replyIds = (t: OrgThread | undefined): string[] => (t ? [t.opener as Replying | undefined, ...t.messages as Replying[]].flatMap((h) => h?.replies ?? []).flatMap((r) => (r.id ? [r.id] : [])) : []);

/**
 * `made` with the note a merge left on the kept thread (thread-merge-left.ts) kept on that merge's
 * record as part of the merge: what it changed of the kept thread's fields, and the replies it filed
 * (thread-unmerge.ts withoutMergeNote takes it off again). `read`: the file as the note's write read it. Pure.
 */
export function withMergeNote(read: ThreadsFile, made: ThreadsFile, fromId: string, intoId: string, at: string): ThreadsFile {
  const record = made.threads.find((t) => t.id === fromId && t.mergeKept && t.mergedInto?.id === intoId);
  const [before, after] = [read.threads.find((t) => t.id === intoId), made.threads.find((t) => t.id === intoId)];
  if (!record || !before || !after) return made;
  const had = new Set(replyIds(before));
  const note = { at: after.replyAt && after.replyAt > at ? after.replyAt : at, replies: replyIds(after).filter((id) => !had.has(id)), ...asStored({ ...changedFields(before, after), ...changedReplies(before, after) }) };
  const mergeKept: MergeKept = { ...record.mergeKept!, note };
  // What it wrote last is the merge's message: what an older slot held may be filed beside it in the same write.
  const said = [after.opener as Replying | undefined, ...after.messages as Replying[]].flatMap((h) => h?.replies ?? []).filter((r) => r.id && !had.has(r.id)).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')).pop()?.id;
  return { ...made, threads: made.threads.map((t) => (t === record ? { ...t, mergeKept } : t === after && said ? markedMergeOf(t, said, fromId) : t)) };
}

/** `mergeKept` as read from disk on a record: kept only whole (the thread it is of, each field's signature), else dropped. Pure. */
export function validMergeKept(v: unknown, id: string): MergeKept | undefined {
  const x = v as Partial<MergeKept> | undefined;
  const obj = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o);
  if (!obj(x) || !obj(x.from) || x.from.id !== id || !obj(x.into)) return undefined;
  const into = keptFieldsOf(x.into), stored = (o: { edits?: unknown }) => { const edits = keptFieldsOf(o.edits); return Object.keys(edits).length ? { edits } : {}; };
  const marks: NonNullable<MergeKept['marks']> = {};
  for (const [k, m] of Object.entries(obj(x.marks) ? x.marks : {})) if (obj(m)) marks[k] = { ...(isStr(m.mergedFrom) ? { mergedFrom: m.mergedFrom, ...(isStr(m.mergedAt) ? { mergedAt: m.mergedAt } : {}) } : {}), ...(isStr(m.arrivedAt) ? { arrivedAt: m.arrivedAt } : {}) };
  const branches = Array.isArray(x.branches) ? x.branches.filter(isStr) : [];
  const cardsOff = Array.isArray(x.cardsOff) ? x.cardsOff.filter((c) => isStr(c?.id) && isStr(c.task)).map(({ id: card, task }) => ({ id: card, task })) : [];
  const { messages: _none, ...from } = x.from as Record<string, unknown>;
  const note = obj(x.note) && isStr(x.note.at) && Array.isArray(x.note.replies) && obj(x.note.into) ? { at: x.note.at, replies: (x.note.replies as unknown[]).filter(isStr), into: keptFieldsOf(x.note.into), ...stored(x.note) } : undefined;
  return {
    from: from as MergeKept['from'], ...(Object.keys(marks).length ? { marks } : {}), into, ...stored(x), ...(branches.length ? { branches } : {}),
    ...(isStr(x.home) ? { home: x.home } : {}), ...(isStr(x.asked) ? { asked: x.asked } : {}), ...(note ? { note } : {}),
    ...(Array.isArray(x.notesOff) && x.notesOff.some(isStr) ? { notesOff: x.notesOff.filter(isStr) } : {}), ...(cardsOff.length ? { cardsOff } : {}), ...(isStr(x.on) ? { on: x.on } : {}),
  };
}

/** A record's `mergedInto` as read from disk, or undefined when it is not one. Pure. */
export function validMerged(m: unknown): ThreadMerged | undefined {
  const x = m as Partial<ThreadMerged> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.id) || !isStr(x.title) || !isStr(x.at) || !isStr(x.by)) return undefined;
  return { id: x.id, title: x.title, at: x.at, by: x.by as ThreadWriter, ...(isStr(x.task) ? { task: x.task } : {}), ...(isStr(x.taskTitle) ? { taskTitle: x.taskTitle } : {}) };
}

/** A closed record of a merge (here, or the pointer a merge across the tree left). */
export function mergedAway(t: Pick<OrgThread, 'closed' | 'mergedInto'>): boolean {
  return !!t.closed && !!t.mergedInto;
}

/**
 * The record `from` leaves when it goes into `into` (mergeThreads): its id, title and state, closed
 * at the merge, pointing at `into`, with the marks of the turns that wrote it. Never his words or
 * the node's (they are in `into`). Pure.
 */
export function mergedRecord(from: OrgThread, into: Pick<OrgThread, 'id' | 'title'>, by: ThreadWriter, at: string): OrgThread {
  const opened = openedOf(from);
  return {
    id: from.id, title: from.title, state: from.state, messages: [],
    createdAt: from.createdAt, updatedAt: at, by,
    closed: { how: 'dropped', at, by, told: true },
    mergedInto: { id: into.id, title: into.title, at, by },
    ...(opened ? { opened } : {}),
    ...(from.apart ? { apart: from.apart } : {}),
    ...(from.turnWrites?.length ? { turnWrites: from.turnWrites } : {}),
  };
}

/** The records of the threads merged into `id`, and into those: they are where the thread is, or its merges could not be taken back. Pure. */
export function recordsInto(threads: readonly OrgThread[], id: string): OrgThread[] {
  const out: OrgThread[] = [], names = new Set([id]);
  for (let more = true; more;) {
    more = false;
    for (const t of threads) if (t.mergeKept && mergedAway(t) && !t.mergedInto!.task && names.has(t.mergedInto!.id) && !names.has(t.id)) { names.add(t.id); out.push(t); more = true; }
  }
  return out;
}

/**
 * `threads` with those records on them, their thread having moved here from node `from`: each goes back to the node
 * it was merged on when that merge is taken back (MergeKept `home`), here when it is this one (`here`). A live
 * thread of one's id stays. Pure.
 */
export function recordsIn(threads: readonly OrgThread[], records: readonly OrgThread[], here: string, from: string): OrgThread[] {
  const live = new Set(threads.filter((t) => !t.closed).map((t) => t.id));
  const come = records.filter((r) => !live.has(r.id)).map((r): OrgThread => {
    const { home, ...kept } = r.mergeKept!;
    const back = home ?? from;
    return { ...r, mergeKept: { ...kept, ...(back === here ? {} : { home: back }) } };
  });
  const ids = new Set(come.map((r) => r.id));
  return [...threads.filter((t) => !ids.has(t.id)), ...come];
}

/** `threads` with each of those records only naming the node they went to with their thread. Pure. */
export function recordsOut(threads: readonly OrgThread[], records: readonly OrgThread[], to: { task: string; title: string }): OrgThread[] {
  const ids = new Set(records.map((r) => r.id));
  return threads.map((t) => {
    if (!ids.has(t.id) || !t.mergeKept || !t.mergedInto) return t;
    const { mergeKept: _went, ...rest } = t;
    const { id, at, by } = t.mergedInto;
    // The pointer a merge across nodes leaves (threads-store.ts markMergedThere): the thread may come back over it.
    return { ...rest, movedTo: { task: to.task, title: to.title, at, by, kind: 'hand', merged: id }, mergedInto: { ...t.mergedInto, task: to.task, taskTitle: to.title } };
  });
}

/** Who opened `t`, as its record keeps it (a record merged again keeps its own). Pure. */
export function openedOf(t: Pick<OrgThread, 'opener' | 'messages' | 'opened'>): ThreadOpened | undefined {
  if (t.opened) return t.opened;
  if (t.opener) return { by: 'node', at: t.opener.at };
  const first = t.messages[0];
  return first ? { by: 'him', at: first.at, ...(first.via ? { via: first.via } : {}) } : undefined;
}

/** `opened` as read from disk: kept only whole, else dropped. Pure. */
export function validOpened(v: unknown): ThreadOpened | undefined {
  const x = v as Partial<ThreadOpened> | undefined;
  if (!x || typeof x !== 'object' || (x.by !== 'node' && x.by !== 'him') || !isStr(x.at)) return undefined;
  return { by: x.by, at: x.at, ...(isStr(x.via) ? { via: x.via } : {}) };
}

/** `apart` as read from disk on a record: kept only whole, else dropped. Pure. */
const validApart = (v: unknown): ThreadApart | undefined => {
  const x = v as Partial<ThreadApart> | undefined;
  return x && typeof x === 'object' && isStr(x.reason) && isStr(x.at) && isStr(x.by) && Array.isArray(x.from) ? { reason: x.reason, at: x.at, by: x.by as ThreadWriter, from: x.from.filter(isStr) } : undefined;
};

/**
 * The threads after a merge: `from` leaves its record in its place (none when `record` is false: a
 * thread made only to carry one message on, splitMessageInto), and the target is `next`. Pure.
 */
export function threadsAfterMerge(threads: readonly OrgThread[], from: OrgThread, next: OrgThread, by: ThreadWriter, at: string, record = true): OrgThread[] {
  return threads.flatMap((t) => (t.id === from.id ? (record ? [mergedRecord(from, next, by, at)] : []) : [t.id === next.id ? next : t]));
}

/**
 * A record read from disk (threads-model.ts normalizeThread): closed, no message, no opener, a valid
 * `mergedInto`. Null when `x` is not one, so the caller reads it as any thread. Pure.
 */
export function normalizeMergedRecord(x: Partial<OrgThread>, messageCount: number): OrgThread | null {
  const into = validMerged(x.mergedInto);
  if (!into || messageCount || x.opener || x.movedTo || !x.closed || !isStr(x.id) || !isStr(x.title) || !isStr(x.updatedAt)) return null;
  const closedAt = isStr(x.closed.at) ? x.closed.at : x.updatedAt;
  // No record of his presses: a merged card is no card he can take a press back on (thread-ack-undo.ts).
  const { opened: rawOpened, apart: rawApart, ackUndo: _undo, turnWrites: rawMarks, mergeKept: rawKept, ...rest } = x;
  const mergeKept = validMergeKept(rawKept, x.id);
  const opened = validOpened(rawOpened);
  const apart = validApart(rawApart);
  const turnWrites = normalizeTurnWrites(rawMarks);
  return {
    ...rest, id: x.id, title: x.title, state: isStr(x.state) ? x.state : 'new', messages: [], createdAt: isStr(x.createdAt) ? x.createdAt : x.updatedAt, updatedAt: x.updatedAt,
    closed: { ...x.closed, how: 'dropped', at: closedAt, by: isStr(x.closed.by) ? x.closed.by : into.by }, mergedInto: into,
    ...(opened ? { opened } : {}), ...(apart ? { apart } : {}), ...(turnWrites ? { turnWrites } : {}), ...(mergeKept ? { mergeKept } : {}),
  } as OrgThread;
}

/**
 * Where a merged record's thread lives NOW, in the shape of its `mergedInto`: the record's own
 * target followed through every target that was itself merged on since (A into B, then B into C:
 * C, under C's title of today), so the link he presses opens the thread that still holds the words
 * in one step (2026-12-23, a walk on his data: an archived card said "Merged into" a card that was
 * merged away too, two presses to the live one). When and by whom stay the record's own. `byId`:
 * the records the read holds; a target on another task (`task`), one the read does not hold, or a
 * loop ends the walk at the last one found. The record's own `mergedInto` when nothing moved. Pure.
 */
export function mergedEnd(t: Pick<OrgThread, 'id' | 'mergedInto'>, byId: ReadonlyMap<string, Pick<OrgThread, 'id' | 'title' | 'closed' | 'mergedInto'>>): ThreadMerged | undefined {
  const own = t.mergedInto;
  if (!own || own.task) return own;
  const seen = new Set([t.id]);
  let end = own;
  for (let at = byId.get(own.id); at && !seen.has(at.id); at = byId.get(end.id)) {
    seen.add(at.id);
    if (!mergedAway(at)) { end = { ...end, title: at.title }; break; }
    const next = at.mergedInto!;
    end = { ...own, id: next.id, title: next.title, ...(next.task ? { task: next.task, ...(next.taskTitle ? { taskTitle: next.taskTitle } : {}) } : {}) };
    if (next.task) break;
  }
  return end.id === own.id && end.title === own.title ? own : end;
}

/** What happened to a merged thread, in one line for an agent: "merged into th-... "<title>" by <who>, <when>". Pure. */
export function mergedWords(t: Pick<OrgThread, 'id' | 'mergedInto'>): string {
  const m = t.mergedInto!;
  const who = m.by === 'human' ? 'the user' : m.by === 'agent' ? 'Walnut' : `the node (${m.by.slice('task:'.length)})`;
  return `${t.id} was merged into ${m.id} ${JSON.stringify(m.title)}${m.task ? ` on ${m.taskTitle ?? m.task} (${m.task})` : ''} by ${who}, ${m.at}`;
}
