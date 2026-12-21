/**
 * Per-thread message numbers and ids (experiment threads_requests; stage 1 of his thread design,
 * docs/reference/org-and-inbox.md "Message numbers"). Every message of a thread, his (ThreadMessage)
 * and the node's (ThreadReply, under a request's head or the first post), carries a number `n` from
 * 1 that its thread gave it. The thread keeps the high-water mark `nextN`, so a number is never given
 * twice, whatever left since (a reply over the cap, a message merged out). Each reply also gets an
 * id (`rp-...`), unique on its node and kept through every later write: `replyTo` names a message by
 * its id (tm- or rp-), never by its number, so a move keeps it.
 *
 * Run at the end of the one write funnel (thread-requests-write.ts withRequests), under the node's
 * lock, on what the write left:
 * - an item with no number gets the next one, oldest first (his and the node's together): a thread
 *   written before is numbered whole at its next write, and a second pass changes nothing;
 * - an item a merge or split of this write brought from another thread of the node takes the next
 *   number here and keeps where it was (`was: {thread, n}`); a thread that came from another node
 *   came whole, its numbers and its mark with it (a number taken twice there gives way);
 * - an item new in this write says who wrote it (`by`); the reply it filed takes the thread's one
 *   line written with it (`tldr`); his words typed in a card's box reply to what that box showed
 *   (`replyTo`); a `replyTo` whose target moved in this write follows it;
 * - what a door names by id (`stamps`, routes/thread-items-v1.ts): a reply's tldr, replyTo or
 *   snooze, a message's replyTo, the thread's artifacts.
 * A malformed field (a hand edit, a bad sync) is dropped, never thrown on. Additive fields only:
 * an older build spreads them through its rewrite untouched. Pure.
 */
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import type { ThreadReply } from './thread-requests.js';
import type { Edit, Msg } from './thread-requests-edit.js';

/** A message by its internal id (tm- his, rp- the node's) and the thread that held it when it was named. */
export interface ItemRef { thread: string; id: string }
/** Where a moved message was: that thread and its number there. */
export interface ItemWas { thread: string; n: number }
/** A reply put aside until a time (stored only: the status rule that reads it is stage 2). */
export interface ReplySnooze { until: string; at: string; by: ThreadWriter }
export const ARTIFACT_KINDS = ['link', 'file', 'cr'] as const;
export type ArtifactKind = typeof ARTIFACT_KINDS[number];
/** Something the thread produced or points at: a link, a file path, a code review. */
export interface ThreadArtifact { kind: ArtifactKind; ref: string; title?: string }
export const THREAD_ARTIFACTS_MAX = 20;
export const ARTIFACT_REF_MAX = 1000;
export const ARTIFACT_TITLE_MAX = 200;
export const ITEM_TLDR_MAX = 400;

/** On his message and on a reply. */
export interface ItemFields { n?: number; was?: ItemWas; by?: ThreadWriter; replyTo?: ItemRef }
/** On a reply only. */
export interface ReplyItemFields extends ItemFields { id?: string; tldr?: string; snoozed?: ReplySnooze }
/** On a thread. */
export interface ItemThreadFields { nextN?: number; artifacts?: ThreadArtifact[] }

/** What a door sets by id on one thread (null takes a field off). */
export interface ItemStamps {
  thread: string;
  by: ThreadWriter;
  artifacts?: ThreadArtifact[] | null;
  replies?: ReadonlyArray<{ id: string; tldr?: string | null; replyTo?: ItemRef | null; snooze?: { until: string } | null }>;
  messages?: ReadonlyArray<{ id: string; replyTo?: ItemRef | null }>;
}

/** `rp-<its first thread's id after th->-<its number there>` (a second holder of one: `-<k>` after it). */
export const REPLY_ID_RE = /^rp-[\w-]{3,80}-\d{1,9}$/;
// Shapes only: an id an older writer gave in another form still reads (never dropped, never given again).
const THREAD_RE = /^th-[\w-]{3,80}$/;
const MESSAGE_RE = /^tm-[\w-]{3,80}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));
export const validN = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
export const validItemRef = (v: unknown): v is ItemRef => isObj(v) && isStr(v.thread) && THREAD_RE.test(v.thread) && isStr(v.id) && (MESSAGE_RE.test(v.id) || REPLY_ID_RE.test(v.id));
const validWas = (v: unknown): v is ItemWas => isObj(v) && isStr(v.thread) && THREAD_RE.test(v.thread) && validN(v.n);
export const validWriter = (v: unknown): v is ThreadWriter => v === 'human' || v === 'agent' || (isStr(v) && /^task:\S{1,128}$/.test(v));
const validSnooze = (v: unknown): v is ReplySnooze => isObj(v) && isTime(v.until) && isTime(v.at) && validWriter(v.by);
const validTldr = (v: unknown): v is string => isStr(v) && !!v.trim() && v.length <= ITEM_TLDR_MAX;

/** A list of artifacts as kept: the well-formed ones, each cut to its caps, at most THREAD_ARTIFACTS_MAX; null when `v` is no list. Pure. */
export function artifactsOf(v: unknown): ThreadArtifact[] | null {
  if (!Array.isArray(v)) return null;
  const out: ThreadArtifact[] = [];
  for (const a of v) {
    if (!isObj(a) || !(ARTIFACT_KINDS as readonly unknown[]).includes(a.kind) || !isStr(a.ref) || !a.ref.trim()) continue;
    const title = isStr(a.title) && a.title.trim() ? a.title.trim().slice(0, ARTIFACT_TITLE_MAX) : undefined;
    out.push({ kind: a.kind as ArtifactKind, ref: a.ref.trim().slice(0, ARTIFACT_REF_MAX), ...(title ? { title } : {}) });
    if (out.length >= THREAD_ARTIFACTS_MAX) break;
  }
  return out;
}

type Rec = ItemFields & { id?: string; tldr?: string; snoozed?: ReplySnooze };
const CHECKS: Array<[keyof Rec, (v: unknown) => boolean, boolean]> = [
  ['n', validN, false], ['was', validWas, false], ['by', validWriter, false], ['replyTo', validItemRef, false],
  ['id', (v) => isStr(v) && REPLY_ID_RE.test(v), true], ['tldr', validTldr, true], ['snoozed', validSnooze, true],
];

/** `x` without its malformed fields of this module (a message holds no reply-only field: its `id` is its own tm- id). Pure. */
function cleaned<T extends Rec>(x: T, reply: boolean): T {
  let out = x;
  for (const [k, ok, replyOnly] of CHECKS) {
    if (replyOnly && !reply) continue;
    if (x[k] === undefined || ok(x[k])) continue;
    if (out === x) out = { ...x };
    delete (out as Record<string, unknown>)[k];
  }
  return out;
}

/** One message of a thread as this pass works on it: his (a message) or the node's (a reply). */
interface Item { reply: boolean; at: string; order: number; get: () => Rec & { from?: ThreadReply['from']; filedAt?: string; at?: string }; put: (x: Rec) => void }

/** The working copy of one thread: its messages and their replies, written back once. */
class Work {
  msgs: Msg[];
  reps: Array<ThreadReply[] | undefined>;
  opener: ThreadReply[] | undefined;
  dirtyMsg = new Set<number>();
  dirtyRep = new Set<number>();
  dirtyOpener = false;
  items: Item[] = [];
  constructor(readonly e: Edit) {
    this.msgs = [...e.msgs];
    this.reps = e.msgs.map((m) => (m.replies ? [...m.replies] : undefined));
    this.opener = e.opener?.replies ? [...e.opener.replies] : undefined;
    let order = 0;
    (this.opener ?? []).forEach((r, j) => this.items.push({ reply: true, at: r.at, order: order++, get: () => this.opener![j]!, put: (x) => { this.opener![j] = x as ThreadReply; this.dirtyOpener = true; } }));
    this.msgs.forEach((m, i) => {
      this.items.push({ reply: false, at: m.at, order: order++, get: () => this.msgs[i]!, put: (x) => { this.msgs[i] = x as Msg; this.dirtyMsg.add(i); } });
      (this.reps[i] ?? []).forEach((r, j) => this.items.push({ reply: true, at: r.at, order: order++, get: () => this.reps[i]![j]!, put: (x) => { this.reps[i]![j] = x as ThreadReply; this.dirtyRep.add(i); } }));
    });
  }
  write(): void {
    const rows = new Set([...this.dirtyMsg, ...this.dirtyRep]);
    for (const i of rows) this.e.replaceMessage(i, { ...this.msgs[i]!, ...(this.reps[i] ? { replies: this.reps[i] } : {}) });
    if (this.dirtyOpener && this.e.opener) this.e.replaceOpener({ ...this.e.opener, replies: this.opener });
  }
}

const keyOf = (it: Item): string | undefined => { const x = it.get() as Rec & { id?: string }; return isStr(x.id) ? x.id : undefined; };
const set = (it: Item, patch: Partial<Rec>): void => {
  const x = it.get();
  const next = { ...x, ...patch } as Rec;
  for (const k of Object.keys(patch) as Array<keyof Rec>) if (patch[k] === undefined) delete next[k];
  it.put(next);
};

export interface NumberItemsOpts {
  node: string;
  at: string;
  /** This write's own words on a thread (no move): only then does an item new here say who wrote it, and his box a reply-to. */
  acting: (e: Edit) => boolean;
  stamps?: ItemStamps | null;
}

/**
 * Number the items of the live threads `edits` hold (see the header), in place on each Edit. `cur`:
 * the file as the write read it (where each item was, the marks that never go back). Pure.
 */
export function numberItems(edits: readonly Edit[], cur: ThreadsFile, o: NumberItemsOpts): void {
  const live = (t: OrgThread) => !!(t.messages.length || t.opener) && !(t.closed && t.movedTo);
  const curThreads = new Map(cur.threads.map((t) => [t.id, t]));
  // Where each numbered item was before the write, among the node's live threads.
  const before = new Map<string, ItemWas>();
  const curMsgs = new Set<string>();
  for (const t of cur.threads) {
    for (const m of t.messages) curMsgs.add(m.id);
    if (!live(t)) continue;
    // The file as read: a record a hand edit or a bad sync broke is skipped, never thrown on.
    const put = (x: unknown) => { if (isObj(x) && isStr(x.id) && validN(x.n)) before.set(x.id, { thread: t.id, n: x.n }); };
    const each = (rs: unknown) => { if (Array.isArray(rs)) for (const r of rs) put(r); };
    each((t.opener as { replies?: unknown } | undefined)?.replies);
    for (const m of t.messages as unknown[]) { put(m); if (isObj(m)) each(m.replies); }
  }
  const works = edits.filter((e) => live(e.t)).map((e) => new Work(e));
  // Every reply id on the node after cleaning: a new id never takes one, and a second holder of one gets its own.
  const ids = new Map<string, number>();
  for (const w of works) for (const it of w.items) {
    const x = it.get();
    const c = cleaned(x, it.reply);
    if (c !== x) it.put(c);
    const id = it.reply ? keyOf(it) : undefined;
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  const seenIds = new Set<string>();
  /** Items a merge or split of this write moved: their id and the thread they are in now. */
  const movedTo = new Map<string, string>();
  for (const w of works) numberThread(w, before, curThreads.get(w.e.t.id), ids, seenIds, movedTo, curMsgs, o);
  // A reply-to whose target this write moved names the thread it is in now.
  if (movedTo.size) for (const w of works) for (const it of w.items) {
    const ref = it.get().replyTo;
    const now = ref ? movedTo.get(ref.id) : undefined;
    if (ref && now && now !== ref.thread) set(it, { replyTo: { thread: now, id: ref.id } });
  }
  for (const w of works) w.write();
}

function numberThread(w: Work, before: ReadonlyMap<string, ItemWas>, was: OrgThread | undefined, ids: Map<string, number>, seenIds: Set<string>, movedTo: Map<string, string>, curMsgs: ReadonlySet<string>, o: NumberItemsOpts): void {
  const e = w.e;
  const tid = e.t.id;
  const hadId = new Set(w.items.filter((it) => it.reply && keyOf(it)));
  // Numbers kept: first by the items that were here, then by those that came whole with the thread;
  // a number taken twice gives way. An item a merge or split brought from another thread is renumbered.
  const claimed = new Set<number>();
  const due: Item[] = [];
  const from = new Map<Item, ItemWas>();
  const stay: Item[] = [];
  const whole: Item[] = [];
  for (const it of w.items) {
    const x = it.get();
    const k = keyOf(it);
    const b = k ? before.get(k) : undefined;
    if (b && b.thread !== tid) { due.push(it); from.set(it, b); continue; }
    if (!validN(x.n)) { due.push(it); continue; }
    (b ? stay : whole).push(it);
  }
  for (const it of [...stay, ...whole]) { const n = it.get().n!; if (claimed.has(n)) due.push(it); else claimed.add(n); }
  const marks = [e.t.nextN, was?.nextN].filter(validN);
  let next = Math.max(1, ...marks, ...[...claimed].map((n) => n + 1));
  due.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  for (const it of due) {
    const b = from.get(it);
    set(it, { n: next++, ...(b ? { was: b } : {}) });
    if (b) movedTo.set(keyOf(it)!, tid);
  }
  if (e.t.nextN !== next) e.setThread({ nextN: next });
  // Reply ids: kept once given; a reply with none (or a second holder of one) gets its own.
  const hex = tid.slice(3);
  for (const it of w.items) {
    if (!it.reply) continue;
    const id = keyOf(it);
    if (id && !seenIds.has(id)) { seenIds.add(id); continue; }
    let fresh = `rp-${hex}-${it.get().n}`;
    for (let k = 2; ids.has(fresh) || seenIds.has(fresh); k++) fresh = `rp-${hex}-${it.get().n}-${k}`;
    seenIds.add(fresh);
    ids.set(fresh, 1);
    set(it, { id: fresh });
  }
  if (o.acting(e)) newWords(w, was, hadId, from, curMsgs, o);
  if (o.stamps && o.stamps.thread === tid) stamp(w, o.stamps, o.at);
}

/** The writer of this write on the thread: its `by`, when this write set it (a change of time or writer). */
function writerOf(t: OrgThread, was: OrgThread | undefined): ThreadWriter | undefined {
  const changed = !was || was.updatedAt !== t.updatedAt || was.by !== t.by;
  return changed && validWriter(t.by) ? t.by : undefined;
}

/** Who wrote each item new in this write, the line its reply takes, and what his box words reply to. */
function newWords(w: Work, was: OrgThread | undefined, hadId: ReadonlySet<Item>, from: ReadonlyMap<Item, ItemWas>, curMsgs: ReadonlySet<string>, o: NumberItemsOpts): void {
  const t = w.e.t;
  const writer = writerOf(t, was);
  const filed: Item[] = [];
  for (const it of w.items) {
    if (from.has(it)) continue;
    const x = it.get();
    if (it.reply) {
      if (hadId.has(it) || x.filedAt !== o.at) continue;
      filed.push(it);
      // The answer slot holds the node's own words, read from its chat; a summary its writer's.
      const by = x.from === 'answer' ? `task:${o.node}` as ThreadWriter : x.from === 'summary' && validWriter(t.reply_by) && t.replyAt === x.at ? t.reply_by : writer;
      if (by && !x.by) set(it, { by });
      continue;
    }
    const m = x as Msg & Rec;
    if (curMsgs.has(m.id)) continue;
    if (writer && !m.by) set(it, { by: writer });
    if (!m.replyTo && m.re) { const ref = boxTarget(w, m); if (ref) set(it, { replyTo: ref }); }
  }
  // The thread's one line written with this write's reply is that reply's TL;DR (the newest one filed).
  const line = (t as { latest?: unknown }).latest;
  if (validTldr(line) && (was as { latest?: unknown } | undefined)?.latest !== line && filed.length) {
    const last = filed.reduce((a, b) => (b.at >= a.at ? b : a));
    if (!last.get().tldr) set(last, { tldr: line });
  }
}

/**
 * What his words typed in a card's box reply to: the reply that box named (`reReplies`), else the
 * newest reply of that box's request said by then, else his message itself; the first post's newest
 * reply for `opener`, the newest summary for `description`. Pure.
 */
function boxTarget(w: Work, m: Msg): ItemRef | null {
  const tid = w.e.t.id;
  const said = (rs: readonly ThreadReply[] | undefined, ok: (r: ThreadReply) => boolean = () => true) => (rs ?? []).filter((r) => isStr(r.id) && r.at <= m.at && ok(r)).reduce<ThreadReply | null>((a, r) => (!a || r.at >= a.at ? r : a), null);
  if (m.re === 'opener') { const r = said(w.opener); return r ? { thread: tid, id: r.id! } : null; }
  if (m.re === 'description') { const r = said(w.reps.flat().filter((x): x is ThreadReply => !!x), (x) => x.from === 'summary'); return r ? { thread: tid, id: r.id! } : null; }
  const i = w.msgs.findIndex((x) => x.id === m.re);
  if (i < 0) return null;
  const box = w.msgs[i]!;
  const req = box.req ?? box.reactsTo?.req;
  const node = box.req !== undefined ? box.reqNode : box.reactsTo?.reqNode;
  const head = req === undefined ? -1 : w.msgs.findIndex((x, k) => x.req === req && x.reqNode === node && !!w.reps[k]?.length);
  const replies = head >= 0 ? w.reps[head] : undefined;
  const named = m.reReplies?.length ? said(replies, (r) => m.reReplies!.includes(r.name)) : null;
  const r = named ?? said(replies);
  return { thread: tid, id: r ? r.id! : box.id };
}

/** What a door named by id on this thread (`stamps`): set, or taken off with null. */
function stamp(w: Work, s: ItemStamps, at: string): void {
  if (s.artifacts !== undefined) {
    const list = s.artifacts === null ? null : artifactsOf(s.artifacts);
    w.e.setThread({ artifacts: list?.length ? list : undefined });
  }
  const byId = new Map<string, Item>();
  for (const it of w.items) { const id = keyOf(it); if (id) byId.set(id, it); }
  for (const r of s.replies ?? []) {
    const it = byId.get(r.id);
    if (!it?.reply) continue;
    if (r.tldr !== undefined) set(it, { tldr: r.tldr !== null && validTldr(r.tldr) ? r.tldr : undefined });
    if (r.replyTo !== undefined) set(it, { replyTo: r.replyTo !== null && validItemRef(r.replyTo) ? r.replyTo : undefined });
    if (r.snooze !== undefined) set(it, { snoozed: r.snooze !== null && isTime(r.snooze.until) ? { until: new Date(r.snooze.until).toISOString(), at, by: s.by } : undefined });
  }
  for (const m of s.messages ?? []) {
    const it = byId.get(m.id);
    if (!it || it.reply || m.replyTo === undefined) continue;
    set(it, { replyTo: m.replyTo !== null && validItemRef(m.replyTo) ? m.replyTo : undefined });
  }
}
