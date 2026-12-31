/**
 * The read step of the chat's thread line (experiment `reply_thread_line`, reply-thread.ts): each
 * history or transcript row a client is served gets the thread it belongs to as that thread is NOW.
 *
 *   his message  the thread its `threads` hint named when it was filed; if a merge or a split has
 *                put his message under another thread since, that one (the message is found by
 *                his words, as thread-answers.ts finds it); then any move is followed to the node
 *                holding it (thread-follow.ts). A thread swept after its closed week keeps the
 *                title it was filed under and opens nothing.
 *   the answer   only an answer to a message he sent on a thread: the thread that keeps this row
 *                as a message's answer (thread-answers.ts), else the thread of the message it
 *                answers (reply-thread.ts answerThreads).
 *
 * Each node's threads are read once and kept until one of them changes (`org-threads:changed`) or
 * a minute passes, so a chat read while a turn streams costs no read of the store. Only the
 * leader keeps Threads (threads-store.ts): a replica's rows get no line.
 */
import { log } from '../../logging/index.js';
import type { CarriedHint } from '../hints/hint-format.js';
import { experimentalEnabled } from '../experimental.js';
import { keepsThreads } from './keeps-threads.js';
import { answerThreads, threadOfHints, type ReplyThread } from './reply-thread.js';
import { ROW_AFTER_MS, ROW_BEFORE_MS, rowMatches } from './thread-answers.js';
import type { ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';
import type { FiledIds, TurnWrite } from './turn-write-mark.js';
import { turnReplyRows, turnThreadsOn, wholeTurns, type PlacedMark } from './turn-wrote.js';
import { answerTo } from './thread-said.js';

/** The fields of a served row this step reads. */
export interface ReplyRow {
  role: string;
  text: string;
  timestamp: string;
  msgId?: string;
  injected?: boolean;
  cliError?: boolean | true;
  hints?: CarriedHint[];
  textWithoutContext?: string;
  thread?: ReplyThread;
  /** An answer: the threads its turn wrote besides `thread` (experiment reply_turn_threads, turn-wrote.ts). */
  wrote?: ReplyThread[];
  /** The card lines a reply holds, taken out of `text`. */
  hidden?: string;
  /** A reply with card lines, said before its turn's last words: what the turn filed on each thread, for its cards. The line under a reply is the last words' alone. */
  within?: ReplyThread[];
}

/** A filed message of his, with its time read once. */
interface Kept { m: ThreadMessage; atMs: number }
interface Entry { id: string; title: string; closed: boolean; movedTo?: string; movedAtMs?: number; /** Merged where it moved to, into this thread there (thread-tree-merge.ts leaves no record of it there). */ mergedThere?: string; into?: string; messages: readonly Kept[]; writes?: ReadonlyArray<{ sid: string; atMs: number; op?: string; row?: string; call?: string } & FiledIds> }
/** An answer a thread keeps, by the time of its row: two rows of one moment are told apart by their words. */
interface KeptAnswer { thread: string; head: string; askedAt: number }
interface NodeIndex {
  byId: Map<string, Entry>;
  answers: Map<string, KeptAnswer[]>;
  /** Every filed message of the node by time, so a row looks only at the messages of its own window. */
  timeline: Array<Kept & { entry: Entry }>;
  at: number;
}

const KEEP_MS = 60_000;
/** A chat read waits at most this long for its threads, then is served as it is (a route answers on time). */
const DEADLINE_MS = 1_500;
/** An answer is kept clipped: its row is the one that begins with the same words. */
const HEAD_CHARS = 80;
const head = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, HEAD_CHARS);
const MAX_HOPS = 4;
const cache = new Map<string, Promise<NodeIndex>>();
/** Moves on whenever a node's threads change or are read again: a row's thread found before holds until then. */
let generation = 0;
/** A served row's thread, kept by the row (the parse keeps one row object while its read is cached). */
const rowThreads = new WeakMap<object, { generation: number; chat: string; thread: ReplyThread }>();
let watching = false;

function watch(): void {
  if (watching) return;
  watching = true;
  void import('../event-bus.js').then(({ bus, EventNames }) => {
    bus.subscribe('org-reply-thread-index', (event) => {
      if (event.name !== EventNames.ORG_THREADS_CHANGED) return;
      const d = event.data as { taskId?: string; owner?: string } | undefined;
      if (d?.taskId) cache.delete(d.taskId);
      if (d?.owner) cache.delete(d.owner);
      // A row whose thread moved here is kept under its chat's node: forget every kept row.
      generation += 1;
    }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] });
  }).catch(() => { watching = false; });
}

/**
 * What a turn's end filed on `t`, for its mark from before marks named the replies: those stored with its row (ThreadReply.write),
 * else, by order alone, those stored from the mark on up to the thread's next one that do not say another write, session or merge
 * brought them. One is the row's own; several stand beside each other, for nothing says which the row's own words are. Pure.
 */
function filedByOrder(t: OrgThread): (w: TurnWrite) => FiledIds {
  let all: Array<{ r: ThreadReply; ms: number }> | undefined;
  const marks = (t.turnWrites ?? []).map((w) => Date.parse(w.at));
  return (w) => {
    if (w.op || w.call) return {};
    all ??= ([t.opener, ...t.messages] as Array<{ replies?: ThreadReply[] } | undefined>).flatMap((h) => (h?.replies ?? []).filter((r) => r.id).map((r) => ({ r, ms: Date.parse(r.filedAt ?? r.at) })));
    const from = Date.parse(w.at), to = Math.min(...marks.filter((ms) => ms > from)), of = w.row ? all.filter((x) => x.r.write === w.row) : [];
    const its = of.length ? of : all.filter(({ r, ms }) => ms >= from && ms < to && !r.write && !r.mergeOf && (!r.sid || r.sid === w.sid)), ids = its.map((x) => x.r.id!);
    return ids.length > 1 ? { beside: ids } : ids.length ? { replies: ids } : {};
  };
}

async function readIndex(node: string): Promise<NodeIndex> {
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(node);
  const byId = new Map<string, Entry>();
  const answers = new Map<string, KeptAnswer[]>();
  const timeline: NodeIndex['timeline'] = [];
  for (const t of file.threads) {
    const messages = t.messages.map((m) => ({ m, atMs: Date.parse(m.at) }));
    const before = filedByOrder(t);
    const writes = t.turnWrites?.map((w) => ({ sid: w.sid, atMs: Date.parse(w.at), ...(w.op ? { op: w.op } : {}), ...(w.row ? { row: w.row } : {}), ...(w.call ? { call: w.call } : {}), ...(w.replies || w.beside ? { ...(w.replies ? { replies: w.replies } : {}), ...(w.beside ? { beside: w.beside } : {}) } : before(w)), ...(w.of ? { of: w.of } : {}) }));
    const entry: Entry = { id: t.id, title: t.title, closed: !!t.closed, ...(t.movedTo?.task && t.movedTo.task !== node ? { movedTo: t.movedTo.task, movedAtMs: Date.parse(t.movedTo.at), ...(t.movedTo.merged ? { mergedThere: t.movedTo.merged } : {}) } : {}), ...(t.closed && t.mergedInto && !t.movedTo ? { into: t.mergedInto.id } : {}), messages, ...(writes?.length ? { writes } : {}) };
    byId.set(t.id, entry);
    for (const k of messages) {
      if (Number.isFinite(k.atMs)) timeline.push({ ...k, entry });
      if (!k.m.answer?.at) continue;
      const list = answers.get(k.m.answer.at) ?? [];
      list.push({ thread: t.id, head: head(answerTo(k.m)!.text), askedAt: k.atMs });
      answers.set(k.m.answer.at, list);
    }
  }
  timeline.sort((a, b) => a.atMs - b.atMs);
  return { byId, answers, timeline, at: Date.now() };
}

function indexOf(node: string): Promise<NodeIndex> {
  watch();
  const hit = cache.get(node);
  if (hit) return hit;
  const p = readIndex(node);
  generation += 1;
  cache.set(node, p);
  // A failed read is not kept; a kept one ages out.
  p.then(() => { setTimeout(() => { if (cache.get(node) === p) cache.delete(node); }, KEEP_MS).unref?.(); }, () => { if (cache.get(node) === p) cache.delete(node); });
  return p;
}

/** Is this filed message the row's (his words, his session, the row's time window)? */
function holds(row: ReplyRow, ts: number, k: Kept, sid: string | undefined): boolean {
  if (sid && k.m.sid && k.m.sid !== sid) return false;
  if (!Number.isFinite(ts) || !Number.isFinite(k.atMs) || ts < k.atMs - ROW_BEFORE_MS || ts > k.atMs + ROW_AFTER_MS) return false;
  return rowMatches(row, k.m);
}

/**
 * The threads that hold a message matching the row now. `only`: the one thread when exactly one
 * does (a short "yes" filed twice is no proof which); `best`: the nearest in time.
 */
function holdersOf(index: NodeIndex, row: ReplyRow, ts: number, sid: string | undefined): { only?: Entry; best?: Entry } {
  if (!Number.isFinite(ts)) return {};
  const list = index.timeline;
  // The window's first message: filed no earlier than ROW_AFTER_MS before the row.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]!.atMs < ts - ROW_AFTER_MS) lo = mid + 1; else hi = mid; }
  const found = new Set<Entry>();
  let best: Entry | undefined;
  let bestD = Infinity;
  for (let i = lo; i < list.length && list[i]!.atMs <= ts + ROW_BEFORE_MS; i++) {
    const k = list[i]!;
    if (!holds(row, ts, k, sid)) continue;
    found.add(k.entry);
    const d = Math.abs(ts - k.atMs);
    if (d < bestD) { bestD = d; best = k.entry; }
  }
  return { ...(found.size === 1 ? { only: best } : {}), ...(best ? { best } : {}) };
}

/**
 * The entry followed through the merges on its node: a merged thread's record names the thread it
 * went into (thread-merged-record.ts), which may be a record itself. `passed` gains each one reached.
 */
function mergedTo(index: NodeIndex, entry: Entry, passed?: Set<Entry>): Entry {
  let at = entry;
  for (let hop = 0; hop < MAX_HOPS && at.into; hop++) {
    const next = index.byId.get(at.into);
    if (!next || next === at) break;
    passed?.add(next);
    at = next;
  }
  return at;
}

/** The entry followed through its moves to the node that holds it: the thread itself, or the one it was merged into there. */
async function holderOf(node: string, entry: Entry): Promise<{ node: string; entry: Entry }> {
  let at = { node, entry };
  for (let hop = 0; hop < MAX_HOPS && at.entry.movedTo; hop++) {
    const there = (await indexOf(at.entry.movedTo)).byId;
    const next = there.get(at.entry.id) ?? (at.entry.mergedThere ? there.get(at.entry.mergedThere) : undefined);
    if (!next) break;
    at = { node: at.entry.movedTo, entry: next };
  }
  return at;
}

/** Where the thread is now: through its moves to the node that holds it, then through the merges there. `passed` gains each entry reached. */
async function landedAt(node: string, entry: Entry, passed?: Set<Entry>): Promise<{ node: string; entry: Entry }> {
  if (!entry.movedTo) return { node, entry };
  const at = await holderOf(node, entry);
  passed?.add(at.entry);
  return at.entry.into ? { node: at.node, entry: mergedTo(await indexOf(at.node), at.entry, passed) } : at;
}

function lineOf(at: { node: string; entry: Entry }, chat: string): ReplyThread {
  return { id: at.entry.id, title: at.entry.title, ...(at.node !== chat ? { node: at.node } : {}), ...(at.entry.closed ? { closed: true as const } : {}) };
}

/** His message's thread now. `row`: the chat row of it, when there is one to follow through a merge or a split. */
async function userThread(row: ReplyRow | null, told: ReplyThread, chat: string, sid: string | undefined): Promise<ReplyThread> {
  const home = told.node ?? chat;
  const index = await indexOf(home);
  let entry = index.byId.get(told.id);
  if (row) {
    const ts = Date.parse(row.timestamp);
    // A merge or a split put his message under another thread since: that is where it is. While
    // the named thread is still kept, only a thread that alone holds his words takes its place.
    if (!entry) entry = holdersOf(index, row, ts, sid).best;
    else if (!entry.messages.some((k) => holds(row, ts, k, sid))) entry = holdersOf(index, row, ts, sid).only ?? entry;
  }
  // A merged thread's record: his message is in the thread it went into (thread-merged-record.ts).
  if (entry?.into) entry = mergedTo(index, entry);
  if (!entry) return { id: told.id, ...(told.title ? { title: told.title } : {}), ...(home !== chat ? { node: home } : {}), gone: true };
  return lineOf(await landedAt(home, entry), chat);
}

async function resolveReplyThreads<R extends ReplyRow>(rows: readonly R[], ctx: { chat: string; sid?: string }): Promise<R[]> {
  const out = [...rows];
  const own = await indexOf(ctx.chat);
  for (let i = 0; i < out.length; i++) {
    const row = out[i]!;
    if (row.role !== 'user' || row.injected) continue;
    const told = threadOfHints(row.hints);
    if (!told) continue;
    const kept = rowThreads.get(row);
    let thread = kept && kept.generation === generation && kept.chat === ctx.chat ? kept.thread : undefined;
    if (!thread) {
      const at = generation;
      thread = await userThread(row, told, ctx.chat, ctx.sid);
      // Only when no node was read meanwhile: one read later is the newer answer.
      if (at === generation) rowThreads.set(row, { generation, chat: ctx.chat, thread });
    }
    out[i] = { ...row, thread };
  }
  const carried = answerThreads(out, (r) => r.thread);
  for (let i = 0; i < out.length; i++) {
    const row = out[i]!;
    // Only the answer to a message he sent on a thread carries a line: an answer to words he only
    // typed in the chat is a plain answer, as his message is (reply-thread.ts threadOfHints).
    if (row.role !== 'assistant' || !carried.has(i)) continue;
    const words = head(row.text);
    const kept = own.answers.get(row.timestamp)?.filter((a) => a.head && a.head === words) ?? [];
    // One row answering two of his messages: the one the carry names (the later message), else the latest asked.
    const pick = kept.find((a) => a.thread === carried.get(i)?.id) ?? kept.reduce<KeptAnswer | undefined>((b, a) => (!b || a.askedAt > b.askedAt ? a : b), undefined);
    const entry = pick ? own.byId.get(pick.thread) : undefined;
    const thread = entry ? lineOf(await landedAt(ctx.chat, entry), ctx.chat) : carried.get(i);
    if (thread) out[i] = { ...row, thread };
  }
  return out;
}

/**
 * Each reply row with the threads its turn wrote (turn-wrote.ts): the marks of this session on the
 * chat's own threads, a moved or merged one followed to where it is now (every merge on the way: a
 * merged thread's record keeps its marks, and its replies list the thread kept in the end). Only this
 * session's marks are read, and a move is followed only when a mark needs it: the thread holds one of this session's,
 * or it moved after the first row served (a mark written there since may be this window's). A thread
 * that moved before the first row and was written at its new holder since has no line: finding it
 * would read every node a thread ever moved to on each chat read (docs/reference/threads.md). In place.
 */
async function withTurnThreads<R extends ReplyRow>(out: R[], ctx: { chat: string; sid: string; fromStart?: true }): Promise<void> {
  const own = await indexOf(ctx.chat);
  const firstMs = Date.parse(out[0]?.timestamp ?? '');
  // Each mark's value is its index here: the thread it lists, and what it says of the turn's write.
  const marks: Array<PlacedMark<number>> = [];
  const meta: TurnMark[] = [];
  const lines = new Map<string, ReplyThread>();
  const marksOf = (e: Entry) => (e.writes ?? []).filter((w) => w.sid === ctx.sid);
  for (const entry of own.byId.values()) {
    // Every entry the thread passed on its way to where it is now: each keeps the marks written while it was that one.
    const passed = new Set([entry]);
    let at = { node: ctx.chat, entry: mergedTo(own, entry, passed) };
    const movedLater = !!at.entry.movedTo && !(Number.isFinite(firstMs) && (at.entry.movedAtMs ?? Number.NaN) < firstMs);
    if (![...passed].some((e) => marksOf(e).length) && !movedLater) continue;
    at = await landedAt(ctx.chat, at.entry, passed);
    // Marked where it is now (a moved thread's marks went with it), here before it moved, or on the record a merge left of it.
    const writes = [...passed].flatMap((e) => marksOf(e).map((w) => ({ w, on: e.id })));
    if (!writes.length) continue;
    const line = lineOf(at, ctx.chat);
    lines.set(line.id, line);
    for (const { w, on } of writes) for (const x of [{ thread: on, replies: w.replies, beside: w.beside }, ...(w.of ?? [])]) {
      marks.push({ atMs: w.atMs, value: meta.length, op: w.op, row: w.row, call: w.call });
      meta.push({ id: line.id, ...(x.thread !== line.id ? { was: x.thread } : {}), atMs: w.atMs, row: w.row, byEnd: !w.op && !w.call, replies: x.replies, beside: x.beside });
    }
  }
  const placedOn = turnReplyRows(out, marks, { fromStart: !!ctx.fromStart }), froms = new Map(placedOn.size ? wholeTurns(out).map((t) => [t.reply, t.from + 1]) : []);
  // One message's words and its calls are rows of one id: its last stands for it.
  const rowAt = new Map(placedOn.size ? out.flatMap((r, i) => (r.role === 'assistant' && r.msgId ? [[r.msgId, i] as const] : [])) : []);
  for (const [i, placed] of placedOn) {
    const row = out[i]!, from = froms.get(i) ?? i;
    // The history may read two turns as one (a line of his that came while the first worked): each end's own row keeps what that end filed.
    const ends = new Map<number, TurnMark[]>();
    for (const m of placed.map((k) => meta[k]!)) { const at = (m.row && rowAt.get(m.row)) || i, end = at >= from && at < i ? at : i; ends.set(end, [...(ends.get(end) ?? []), m]); }
    const here = turnFiled(ends.get(i) ?? []), mergedHere = filedOnMerged(ends.get(i) ?? []);
    // `turnAt` only where it is not the row's own time (an answer filed from the row is found by that).
    const rowMs = Date.parse(row.timestamp);
    const entry = (base: ReplyThread): ReplyThread => ({ ...base, ...said(here.get(base.id), rowMs) });
    const wrote = [...new Set(placed.map((k) => meta[k]!.id))].filter((id) => id !== row.thread?.id).map((id) => entry(lines.get(id)!));
    // The row's own thread keeps its line as read (resolveReplyThreads), with what its turn filed there and when.
    const thread = row.thread && here.get(row.thread.id) ? entry(row.thread) : undefined;
    const apart = row.hidden ? [...mergedHere].map(([id, m]) => ({ id, ...said(m, rowMs) })) : [];
    if (wrote.length || thread || apart.length) out[i] = { ...row, ...(wrote.length ? { wrote } : {}), ...(thread ? { thread } : {}), ...(apart.length ? { within: apart } : {}) };
    // What the turn said before its last words has cards too: of its own end where a row has one, else of the next end below it.
    const within = new Map([...here, ...mergedHere].flatMap(([id, m]) => (m ? [[id, { id, ...said(m) }] as const] : [])));
    for (let j = i - 1; j >= from; j--) {
      const r = out[j]!;
      for (const [id, m] of [...turnFiled(ends.get(j) ?? []), ...filedOnMerged(ends.get(j) ?? [])]) if (m?.replies ?? m?.beside) within.set(id, { id, ...said(m) });
      if (r.role === 'assistant' && r.hidden && within.size) out[j] = { ...r, within: [...within.values()] };
    }
  }
}

/** A turn mark as `turnFiled` reads it: `byEnd`, it carries no op and no call (only the turn's end files a reply's part); `was`: filed on this thread, merged into `id` since. */
interface TurnMark extends Pick<FiledIds, 'replies' | 'beside'> { id: string; was?: string; atMs: number; row?: string | undefined; byEnd: boolean }

/** What the mark `m` says of its turn's write, for an entry of its thread; `ownMs`: the time the row has itself. Pure. */
const said = (m: TurnMark | undefined, ownMs?: number): Omit<ReplyThread, 'id'> => ({
  ...(m && Number.isFinite(m.atMs) && m.atMs !== ownMs ? { turnAt: new Date(m.atMs).toISOString() } : {}), ...(m?.replies ? { replies: m.replies } : {}), ...(m?.beside ? { beside: m.beside } : {}),
});

/**
 * Each thread a row's turn wrote, in the order their marks came, with the mark of its turn's end, the time it filed
 * its words at and as which replies: only the end files a reply's part as the answer (reply-card.ts), through a mark that names the row,
 * or one with no row when it found none; a mark that carries an op or a call never gives them (the
 * summary an op files may fall in its mark's millisecond: a wrong Acknowledge, 2026-12-11 review). The
 * thread's own mark over a merged one's, the named over the other, else the latest; undefined when only such marks are on the row. Pure.
 */
function turnFiled(marks: readonly TurnMark[]): Map<string, TurnMark | undefined> {
  const best = new Map<string, TurnMark | undefined>();
  for (const m of marks) {
    const was = best.get(m.id);
    if (!best.has(m.id)) best.set(m.id, undefined);
    if (!m.byEnd) continue;
    if (was && !m.was !== !was.was ? !m.was : !was || (m.row && !was.row) || (!m.row === !was.row && m.atMs > was.atMs)) best.set(m.id, m);
  }
  return best;
}

/** What a turn filed on threads merged since, by the thread its cards name: two of them are two answers (TurnWrite.of). Pure. */
const filedOnMerged = (marks: readonly TurnMark[]): Map<string, TurnMark | undefined> => turnFiled(marks.flatMap((m) => (m.was && m.byEnd && (m.replies ?? m.beside) ? [{ ...m, id: m.was }] : [])));

/** `work` within `ms`, else `fallback` (logged): a slow store never holds the rows past their deadline. */
async function within<T>(work: Promise<T>, ms: number, fallback: () => T, what: string, ctx: { chat: string; sid?: string | undefined }): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      log.session.warn(`reply threads: rows served without their ${what}, past the deadline`, { taskId: ctx.chat, sessionId: ctx.sid, withinMs: ms });
      resolve(fallback());
    }, Math.max(0, ms));
    timer.unref?.();
  });
  const done = work.catch((err) => {
    log.session.warn(`reply threads: rows served without their ${what}`, { taskId: ctx.chat, sessionId: ctx.sid, error: err instanceof Error ? err.message : String(err) });
    return fallback();
  });
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The rows with their `thread` (copies of the rows that get one; the others as they are). `chat`:
 * the task whose chat this is; `sid`: its session; `turnThreads`: the reply rows also get `wrote`, the
 * threads their turn wrote (a read that serves it opts in); `fromStart`: the rows begin at the
 * session's first (no turn before them could hold a mark). Never throws and never waits past
 * `withinMs`: a failure or a slow store serves the rows as they are.
 */
export async function withReplyThreads<R extends ReplyRow>(rows: readonly R[], ctx: { chat: string; sid?: string; turnThreads?: true; fromStart?: true }, withinMs = DEADLINE_MS): Promise<R[]> {
  return (await placeReplyThreads(rows, ctx, withinMs)).rows;
}

/**
 * withReplyThreads, and whether every row's `wrote` was placed (`turnPlaced`: the turn step ran to
 * its end in time), so a caller may treat a row with none as having none (reply-threads-json.ts).
 */
export async function placeReplyThreads<R extends ReplyRow>(rows: readonly R[], ctx: { chat: string; sid?: string; turnThreads?: true; fromStart?: true }, withinMs = DEADLINE_MS): Promise<{ rows: R[]; turnPlaced: boolean }> {
  const t0 = Date.now();
  const lined = await within(resolveReplyThreads(rows, ctx), withinMs, () => [...rows], 'threads', ctx);
  // reply_turn_threads, only where the rows are served with it (`turnThreads`): its own step, in the
  // time left, so running out of it keeps every row's `thread` and only drops `wrote`.
  if (!ctx.turnThreads || !ctx.sid) return { rows: lined, turnPlaced: false };
  const sid = ctx.sid;
  const step = async (): Promise<{ rows: R[]; turnPlaced: boolean }> => {
    if (!(await turnThreadsOn())) return { rows: lined, turnPlaced: false };
    const out = [...lined];
    await withTurnThreads(out, { chat: ctx.chat, sid, ...(ctx.fromStart ? { fromStart: true as const } : {}) });
    return { rows: out, turnPlaced: true };
  };
  return within(step(), withinMs - (Date.now() - t0), () => ({ rows: lined, turnPlaced: false }), 'turn threads', ctx);
}

/**
 * The thread a message not yet in the chat's rows went to (a send just made, a row still in the
 * queue): the one its `threads` hint names, as it is now. Null when it carried none. Never throws.
 */
export async function threadOfSent(hints: readonly CarriedHint[] | undefined, ctx: { chat: string; sid?: string }): Promise<ReplyThread | null> {
  const told = threadOfHints(hints);
  if (!told) return null;
  try {
    return await userThread(null, told, ctx.chat, ctx.sid);
  } catch {
    return told;
  }
}

/**
 * The thread a send just made went to (threadOfSent), for the session record it went to. A send whose
 * hints name no thread, most of them, answers null before reading the config or the task: this runs
 * between the row being stored and the send's answer, which the composer's speed budget waits for.
 */
export async function threadOfSentTo(hints: readonly CarriedHint[] | undefined, record: { taskId?: string; claudeSessionId?: string } | null | undefined): Promise<ReplyThread | null> {
  if (!threadOfHints(hints)) return null;
  const chat = await replyThreadChat(record);
  return chat ? threadOfSent(hints, chat) : null;
}

/** Do served rows get thread lines here: the experiment on, and the leader (only it keeps Threads)? */
async function replyThreadsOn(): Promise<boolean> {
  const [{ getConfig }, { isFollower }] = await Promise.all([import('../config-manager.js'), import('../server-role.js')]);
  return !isFollower() && experimentalEnabled((await getConfig({ view: true })).experimental, 'reply_thread_line');
}

/** The chat this session's rows are read for, when they get thread lines: the experiment on, a task that keeps Threads, on the leader. */
export async function replyThreadChat(record: { taskId?: string; claudeSessionId?: string } | null | undefined): Promise<{ chat: string; sid?: string } | null> {
  if (!record?.taskId) return null;
  try {
    if (!(await replyThreadsOn())) return null;
    const { listTasksByIds } = await import('../task-manager.js');
    const task = (await listTasksByIds([record.taskId]))[0];
    if (!keepsThreads(task)) return null;
    return { chat: record.taskId, ...(record.claudeSessionId ? { sid: record.claudeSessionId } : {}) };
  } catch {
    return null;
  }
}

/**
 * The session's queue rows with the thread each went to (`message`: the composed text, hints and
 * all). The rows as they are when the experiment is off: no session read then. Never throws.
 */
export async function withQueueThreads<R extends { message?: unknown }>(rows: R[], sid: string): Promise<Array<R & { thread?: ReplyThread }>> {
  try {
    if (!rows.length || !(await replyThreadsOn())) return rows;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const chat = await replyThreadChat(await getSessionByClaudeId(sid));
    if (!chat) return rows;
    const { parseHinted } = await import('../hints/hint-format.js');
    return await Promise.all(rows.map(async (r) => {
      const thread = typeof r.message === 'string' ? await threadOfSent(parseHinted(r.message).hints, chat) : null;
      return thread ? { ...r, thread } : r;
    }));
  } catch {
    return rows;
  }
}

export function _resetReplyThreadIndexForTesting(): void { cache.clear(); generation += 1; }
