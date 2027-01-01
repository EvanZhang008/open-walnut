/**
 * Per-thread message numbers and ids (stage 1 of his thread design,
 * docs/reference/org-and-inbox.md "Message numbers"; the fields: thread-message-fields.ts). Every
 * message of a thread carries a number `n` from 1 that its thread gave it: his (ThreadMessage), the
 * node's first post (the opener, normally #1) and the node's replies. The first post's copy the
 * request view keeps among its replies (`from: 'opener'`) is the same message: it has the post's id, and is never numbered again.
 * The thread keeps the high-water mark `nextN`, so a number is never given twice, whatever left
 * since (a message merged out). The node's messages also get an opaque id
 * (`rp-` and a hash of the write and its place, never its number), kept through every later write: `replyTo` names a message by its id (tm- or
 * rp-), never by its number, so a move keeps it.
 *
 * Run at the end of the one write funnel (thread-requests-write.ts withRequests), under the node's
 * lock, on what the write left:
 * - an item with no number gets the next one, oldest first (his and the node's together): a thread
 *   written before is numbered whole at its next write, and a second pass changes nothing;
 * - an item a merge or split of this write brought from another thread of the node takes the next
 *   number here and keeps where it was (`was: {thread, n}`); one that comes back to a thread it had a
 *   number in (a merge, a split or a move of it taken back) takes that number back, its
 *   `was` the hop before (a merge keeps the hop it wrote over: `was.was`), or gone; a thread that came from another node
 *   came whole, its numbers and its mark with it; two items holding one number: the oldest keeps
 *   it, the other takes the next and keeps the one it gave up (`was`);
 * - an item new in this write says who wrote it (`by`); a reply it filed, or one whose words a write
 *   acting on the thread changed in place, takes the thread's one line written with it (`tldr`) and no snooze of
 *   the words it replaced; his words typed in a card's box reply to what that box showed
 *   (`replyTo`); a `replyTo` whose target moved in this write follows it;
 * - the first post of a thread this write merged away is filed on the kept card as a reply of its own, so is
 *   the summary of each card of the merge that no message says, and a `replyTo` naming it (or a reply under it) names that reply;
 * - what a door names by id (`stamps`, routes/thread-items-v1.ts).
 * A thread this write did not touch whose every message already has its own number (below the mark)
 * and id, each field well-formed, is skipped.
 * A malformed field (a hand edit, a bad sync) is dropped, never thrown on. Pure but for the ids.
 */
import { NO_REPLY } from './box-ref.js';
import { newReplyId } from './thread-reply-id.js';
import { cardSays } from './thread-said.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { FIRST_ROUND, actedOn, decisionSettled, askStands, postAsk, postReplies, saysAsKept, standingAsk, type ThreadReply } from './thread-requests.js';
import { fileCarried, fileMergedWords, wasAsked } from './thread-requests-replies.js';
import { postInAsk, postInReply } from './thread-first-post-filed.js';
import { hisAnswer, postQuestions } from './undecided-write.js';
import { oneMessage } from './thread-one-body.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';
import type { Edit, Msg } from './thread-requests-edit.js';
import { cleanedItem, copyNamed, isOpenerCopy, REPLY_ID_RE, validItemRef, validN, validTldr, validWriter, artifactsAfter, artifactsOf, type ItemRec, type ItemStamps, type ItemWas, type ItemRef, type ReplyItemFields } from './thread-message-fields.js';

type Opener = NonNullable<OrgThread['opener']> & ReplyItemFields & { replies?: ThreadReply[] };
type Rec = ItemRec & { id?: string; at?: string; from?: ThreadReply['from']; filedAt?: string; kind?: ThreadReply['kind'] };

/** One message of a thread as this pass works on it: his (`msg`), the node's first post (`opener`) or a reply. */
interface Item {
  kind: 'msg' | 'opener' | 'reply';
  at: string;
  order: number;
  /** A reply's head: the message of his it hangs under (a move takes it along), or none under the first post. */
  head?: string;
  get: () => Rec;
  put: (x: Rec) => void;
}
const ofNode = (it: Item) => it.kind !== 'msg';

/** The working copy of one thread: its first post, its messages and their replies, written back once. */
class Work {
  msgs: Msg[];
  reps: Array<ThreadReply[] | undefined>;
  opener: Opener | undefined;
  openerReps: ThreadReply[] | undefined;
  dirtyMsg = new Set<number>();
  dirtyRep = new Set<number>();
  dirtyOpener = false;
  items: Item[] = [];
  constructor(readonly e: Edit) {
    this.msgs = [...e.msgs];
    this.reps = e.msgs.map((m) => (m.replies ? [...m.replies] : undefined));
    this.opener = e.opener as Opener | undefined;
    this.openerReps = this.opener?.replies ? [...this.opener.replies] : undefined;
    let order = 0;
    if (this.opener) this.items.push({ kind: 'opener', at: this.opener.at, order: order++, get: () => this.opener as unknown as Rec, put: (x) => { this.opener = x as unknown as Opener; this.dirtyOpener = true; } });
    (this.openerReps ?? []).forEach((r, j) => {
      if (isOpenerCopy(r)) return;
      this.items.push({ kind: 'reply', at: r.at, order: order++, get: () => this.openerReps![j]!, put: (x) => { this.openerReps![j] = x as ThreadReply; this.dirtyOpener = true; } });
    });
    this.msgs.forEach((m, i) => {
      this.items.push({ kind: 'msg', at: m.at, order: order++, get: () => this.msgs[i]!, put: (x) => { this.msgs[i] = x as Msg; this.dirtyMsg.add(i); } });
      (this.reps[i] ?? []).forEach((r, j) => this.items.push({ kind: 'reply', at: r.at, order: order++, head: m.id, get: () => this.reps[i]![j]!, put: (x) => { this.reps[i]![j] = x as ThreadReply; this.dirtyRep.add(i); } }));
    });
  }
  /** The first post's copy takes the post's own id (thread-message-fields.ts copyNamed). */
  nameCopy(): void {
    const named = this.opener && this.openerReps && copyNamed({ ...this.opener, replies: this.openerReps });
    if (named && named.replies !== this.openerReps) { this.openerReps = named.replies as ThreadReply[]; this.dirtyOpener = true; }
  }
  write(): void {
    for (const i of new Set([...this.dirtyMsg, ...this.dirtyRep])) this.e.replaceMessage(i, { ...this.msgs[i]!, ...(this.reps[i] ? { replies: this.reps[i] } : {}) });
    if (this.dirtyOpener && this.opener) this.e.replaceOpener({ ...this.opener, ...(this.openerReps ? { replies: this.openerReps } : {}) });
  }
}

const set = (it: Item, patch: Partial<Rec>): void => {
  const next = { ...it.get(), ...patch } as Rec;
  for (const k of Object.keys(patch) as Array<keyof Rec>) if (patch[k] === undefined) delete next[k];
  it.put(next);
};
const idOf = (it: Item): string | undefined => { const id = it.get().id; return typeof id === 'string' ? id : undefined; };

/**
 * Whether every message of `t` has its number and (the node's) its id, and the thread its mark: read
 * with no closure, stopping at the first one missing (a thread the write did not touch is skipped then).
 */
function complete(t: OrgThread): boolean {
  const mark = t.nextN;
  if (!validN(mark)) return false;
  // One number and one id per message, every field well-formed, each number below the mark.
  const ns = new Set<number>();
  const ids = new Set<string>();
  const ok = (x: Rec, node: boolean): boolean => {
    const n = x.n;
    if (!validN(n) || n >= mark || ns.has(n) || cleanedItem(x, node) !== x) return false;
    ns.add(n);
    if (!node) return true;
    if (!x.id || ids.has(x.id)) return false;
    ids.add(x.id);
    return true;
  };
  const o = t.opener as Opener | undefined;
  if (o && !ok(o as unknown as Rec, true)) return false;
  if (o?.replies) for (const r of o.replies) if (!isOpenerCopy(r) && !ok(r as unknown as Rec, true)) return false;
  for (const m of t.messages) {
    if (!ok(m as unknown as Rec, false)) return false;
    if (m.replies) for (const r of m.replies) if (!ok(r as unknown as Rec, true)) return false;
  }
  return true;
}

export interface NumberItemsOpts {
  node: string;
  at: string;
  /** This write's own words on a thread (no move): only then does an item new here say who wrote it, and his box a reply-to. */
  acting: (e: Edit) => boolean;
  /** A thread record that holds a conversation (thread-requests-write.ts liveRecord). */
  live: (t: OrgThread) => boolean;
  /** Where each of his messages was among the live records before the write (thread-requests-write.ts curThreadOf); a reply goes with its head. */
  curThreadOf: ReadonlyMap<string, string>;
  /** Every message id the file held before the write. */
  curMsgs: ReadonlySet<string>;
  stamps?: ItemStamps | null;
  /** The thread of the other node the messages of a move came out of (a merge undone there), when it is not the one that moves. */
  outOf?: string;
  /** The write is an Undo: it puts words back where they were. */
  back?: true;
  /** The write is a merge that says the two ask one decision (threads-model.ts MergeOptions). */
  sameDecision?: true;
  /** What else this write files, once the first posts it carried stand on their card and before anything is numbered. */
  filed?: () => void;
  /** A new id for the node's message from its seed (default threads-model.ts newReplyId). */
  newId?: (seed: string) => string;
}

/**
 * Number the items of the live threads `edits` hold (see the header), in place on each Edit. `cur`:
 * the file as the write read it (the marks that never go back, the words a reply held). Answers how
 * many threads it numbered (walked whole).
 */
export function numberItems(edits: readonly Edit[], cur: ThreadsFile, o: NumberItemsOpts): { walked: number } {
  const curThreads = new Map(cur.threads.map((t) => [t.id, t]));
  const newId = o.newId ?? newReplyId;
  // Where a message this write moved is now (a merge, a split), or what took the place of one it ended (null: nothing).
  const repoint = new Map<string, ItemRef | null>();
  // First, before any number: the first post of a thread this write merged away, filed on the kept card.
  carryFirstPosts(edits, curThreads, repoint, newId, o);
  o.filed?.();
  const works = new Map<Edit, Work>();
  const workOf = (e: Edit) => works.get(e) ?? works.set(e, new Work(e)).get(e)!;
  const live = edits.filter((e) => o.live(e.t));
  // The threads this write touched, the one a door names, and any thread with a message short of its number or id.
  const due = live.filter((e) => e.changed || curThreads.get(e.t.id) !== e.t || o.stamps?.thread === e.t.id || !complete(e.t));
  const seenIds = new Set<string>();
  for (const e of due) numberThread(workOf(e), curThreads.get(e.t.id), seenIds, repoint, newId, o);
  // A reply-to naming one of them follows it, wherever the reply-to is (a merge or split: rare). A
  // thread holding none is read without a working copy.
  if (repoint.size) for (const e of live) {
    if (!namesAny(e.t, repoint)) continue;
    for (const it of workOf(e).items) {
      const ref = it.get().replyTo;
      if (!ref || !repoint.has(ref.id)) continue;
      const now = repoint.get(ref.id)!;
      if (!now) set(it, { replyTo: undefined });
      else if (now.thread !== ref.thread || now.id !== ref.id) set(it, { replyTo: now });
    }
  }
  for (const w of works.values()) w.write();
  return { walked: due.length };
}

/** Whether a message of `t` (his, its first post, a reply) has a reply-to naming one of `ids`. No closure per message. */
function namesAny(t: OrgThread, ids: ReadonlyMap<string, unknown>): boolean {
  const hit = (x: { replyTo?: ItemRef } | null | undefined) => !!x?.replyTo && ids.has(x.replyTo.id);
  const o = t.opener as Opener | undefined;
  if (hit(o)) return true;
  if (o?.replies) for (const r of o.replies) if (hit(r as Rec)) return true;
  for (const m of t.messages) {
    if (hit(m as Rec)) return true;
    if (m.replies) for (const r of m.replies) if (hit(r as Rec)) return true;
  }
  return false;
}

/**
 * A thread the node opened that this write merged into another (threads-model.ts mergeThreads, every
 * merge door): its first post goes onto the kept card's words and the closed record keeps none. The
 * write files it there as a reply of its own (from `summary`, its words the first post's, its id kept,
 * `was` naming where it was, read if he had read it), then each reply under it as it is (its id, its
 * words, his act on it), numbered next with the rest: a merge loses no message (2026-12-25, a reply he
 * had not read was gone when a newer one had taken its place in the summary). A reply-to that named one
 * of them points there in this same write. A first post that puts a question is one message with it (postAsk): it goes as
 * that question, once, so it is the decision's message where the decision went with it, and history (never an update to
 * acknowledge) where the same decision waits already or is over (2026-12-24). A kept card with no request to file it under: nothing (the reply-to goes).
 */
function carryFirstPosts(edits: readonly Edit[], curThreads: ReadonlyMap<string, OrgThread>, repoint: Map<string, ItemRef | null>, newId: (seed: string) => string, o: NumberItemsOpts): void {
  const here = new Set(edits.filter((x) => o.live(x.t)).map((x) => x.t.id));
  // What this write put into a thread is told by the ids it took in (`was`): a merge that leaves no record too (thread-tree-merge.ts).
  const went = edits.flatMap((kept) => {
    const cur = curThreads.get(kept.t.id);
    return cur !== kept.t && here.has(kept.t.id) ? (kept.t.was ?? []).filter((id) => !cur?.was?.includes(id) && !here.has(id)).map((gone) => ({ kept, gone })) : [];
  });
  for (const { kept, gone } of went) {
    const was = curThreads.get(gone);
    const first = was && !was.mergedInto && o.live(was) ? (was.opener as Opener | undefined) : undefined;
    if (!first || typeof first.text !== 'string' || !first.text.trim()) continue;
    const kids = (first.replies ?? []).filter((r) => !isOpenerCopy(r));
    const key = kept.latest();
    const head = key ? kept.head(key) : null;
    if (!key || !head) { for (const { id } of [first, ...kids]) if (typeof id === 'string') repoint.set(id, null); continue; }
    const id = first.id && REPLY_ID_RE.test(first.id) ? first.id : newId(`${o.node}|${kept.t.id}|${o.at}|carried|${gone}`);
    const under = postReplies(was as never, (first.replies ?? []) as ThreadReply[]);
    const its = postAsk(first.round ?? FIRST_ROUND, under, first.from);
    const inAsk = its ? postInAsk(first as Parameters<typeof postInAsk>[0]) : undefined;
    const said = postInReply(first as Parameters<typeof postInReply>[0], was!.messages);
    const copy = (first.replies ?? []).find((r) => isOpenerCopy(r) || oneMessage(first, r));
    // With its copy moved under what it answered (storedOnce), the post says itself that it is read.
    const read = copy ? actedOn(copy) : was!.entriesRead?.opener === first.at ? { at: o.at, how: 'legacy' as const } : undefined, waits = kept.t.reportAsk && kept.t.state !== 'needs' ? { ...kept.t, state: 'needs' as const, askId: kept.t.reportAsk.id } : kept.t, stands = standingAsk(head.replies(), waits);
    // The first post's questions as they read here: still asked, or over.
    // Each he has not decided waits on here, whatever this card asks and however many they are (undecided.ts).
    const waiting = postQuestions(was as never, under, kept.t as never, o.at, o.sameDecision);
    /** The mark of a question of the post that waits on here; undefined: `r` is none. */
    const leftAs = (r: { id?: string; name?: string; at?: string }) => {
      const w = waiting.find((x) => (r.id && x.id ? r.id === x.id : r.name === x.name && r.at === x.at));
      return w && { kind: 'ask' as const, undecided: true as const, keptOpen: w.keptOpen!, ...(w.askIdAlike ? { askIdAlike: true as const } : {}) };
    };
    const asIts = (r: Pick<ThreadReply, 'kind' | 'acted'> & { id?: string; name?: string; at?: string }) => leftAs(r) ?? ({ ...(stands && !hisAnswer(r as ThreadReply) ? { kind: 'update' as const } : { kind: r.kind }), ...(r.acted ? { acted: r.acted } : r.kind === 'ask' && (stands || !askStands(r as ThreadReply, waits)) ? { acted: { at: o.at, how: 'legacy' as const } } : {}) });
    const names = new Map<string, string>();
    // The post is the question itself (its copy); or words the question beside it does not say: part of it
    // still, over with it, never an update of their own; or words that ask nothing.
    const how: Pick<ThreadReply, 'kind' | 'acted'> = its && (!its.id || isOpenerCopy(its)) ? asIts(its)
      : { kind: 'update', ...(read ? { acted: read } : its ? { acted: { at: o.at, how: 'legacy' } } : {}) };
    if (!inAsk && !said) fileCarried(head, kept.round(key, FIRST_ROUND), {
      at: first.at, filedAt: o.at, from: 'summary', text: first.text.slice(0, THREAD_ANSWER_MAX), id,
      ...(validN(first.n) ? { was: { thread: gone, n: first.n } } : {}),
      ...(validWriter(first.by) ? { by: first.by } : {}),
      ...(validTldr(first.tldr) ? { tldr: first.tldr } : {}),
      ...(first.sid ? { sid: first.sid } : {}), ...(first.host ? { host: first.host } : {}),
      ...(its ? { ...(its.ask ? { ask: its.ask } : {}), ...(its.askId ? { askId: its.askId } : {}), ...(its.options?.length ? { options: its.options } : {}), ...(its.userKind ? { userKind: its.userKind } : {}) } : {}),
      ...how,
    });
    if (typeof first.id === 'string') repoint.set(first.id, { thread: kept.t.id, id: inAsk?.id ?? said?.id ?? id });
    // The replies under it are messages of their own: each as it is, read or not, under the name it gets there. A question
    // this thread does not ask is over, as one a newer question took over: its words stay his to read (wasAsked). Beside a
    // decision that waits here each is news: a result filed after it would read as what settled it (standingAsk). Not a question he
    // answered: it stays one, so the card goes on saying what he chose.
    for (const { name, n, replaces, was: before, ...r } of kids as Array<ThreadReply & Rec>) {
      const now = replaces === undefined ? undefined : names.get(replaces);
      const asked = r.kind === 'ask' && !decisionSettled(r) && (!!stands || !askStands({ ...r, name }, kept.t));
      const filed = fileCarried(head, kept.round(key, FIRST_ROUND), { ...(r.id && r.id === inAsk?.id ? { ...(first.tldr && validTldr(first.tldr) ? { tldr: first.tldr } : {}), ...r, ...asIts(r) } : leftAs({ ...r, name }) ? { ...r, ...leftAs({ ...r, name }) } : { ...(asked ? wasAsked({ ...r, name }, o.at) : r), ...(stands && !hisAnswer({ ...r, name }) ? { kind: 'update' as const } : {}) }), ...(now ? { replaces: now } : {}), ...(validN(n) ? { was: { thread: gone, n, ...hopBefore(before) } } : before ? { was: before } : {}) });
      names.set(name, filed.name);
      if (typeof r.id === 'string') repoint.set(r.id, { thread: kept.t.id, id: r.id });
    }
  }
  // Then the summary of each card a merge made one, where no message says it.
  for (const kept of new Set(went.map((x) => x.kept))) {
    const one = [kept.t.id, ...went.filter((x) => x.kept === kept).map((x) => x.gone)].flatMap((id) => curThreads.get(id) ?? []);
    fileMergedWords(kept, one.filter((t) => !t.mergedInto && o.live(t)), o.at, curThreads, o.back);
  }
}

/** How many hops back a message keeps where it was. */
const WAS_HOPS = 8;
/** The hop a message keeps under a new one: where it was, whole and well-formed only, at most WAS_HOPS deep. */
function hopBefore(was: ItemWas | undefined, depth = 1): { was?: ItemWas } {
  if (!was || depth >= WAS_HOPS || typeof was.thread !== 'string' || !validN(was.n)) return {};
  return { was: { thread: was.thread, n: was.n, ...hopBefore(was.was, depth + 1) } };
}

/** The hop of `was` that says what number the message had in thread `tid`, however many moves ago. */
function hopTo(was: ItemWas | undefined, tid: string): ItemWas | undefined {
  for (let h = was, i = 0; h && i < WAS_HOPS; h = h.was, i++) if (h.thread === tid && validN(h.n)) return h;
  return undefined;
}

function numberThread(w: Work, was: OrgThread | undefined, seenIds: Set<string>, repoint: Map<string, ItemRef | null>, newId: (seed: string) => string, o: NumberItemsOpts): void {
  const e = w.e;
  const tid = e.t.id;
  for (const it of w.items) { const x = it.get(); const c = cleanedItem(x, ofNode(it)); if (c !== x) it.put(c); }
  const hadId = new Set(w.items.filter((it) => ofNode(it) && idOf(it)));
  // Where each item was: his message by its own record, a reply with its head; the first post never moves. One that
  // came from another node was in the thread the write names, when it was not in this one.
  const prevOf = (it: Item): string | undefined => { const id = it.kind === 'msg' ? it.get().id : it.head; return id === undefined ? undefined : o.curThreadOf.get(id) ?? o.outOf; };
  const due: Item[] = [];
  const from = new Map<Item, ItemWas>();
  const holders = new Map<number, Item[]>();
  for (const it of w.items) {
    let n = it.get().n;
    const prev = prevOf(it);
    if (prev !== undefined && prev !== tid && validN(n)) {
      // Back in a thread it had a number in: that number is its own again, for none is given twice.
      const home = hopTo(it.get().was, tid);
      if (!home) { due.push(it); from.set(it, { thread: prev, n, ...hopBefore(it.get().was) }); continue; }
      n = home.n;
      // Where it was before it came to this thread the first time (the hop it kept).
      set(it, { n, was: hopBefore(home.was).was });
      const id = it.kind === 'msg' ? it.get().id : idOf(it);
      if (id) repoint.set(id, { thread: tid, id });
    }
    if (!validN(n)) { due.push(it); continue; }
    (holders.get(n) ?? holders.set(n, []).get(n)!).push(it);
  }
  // Two holding one number: the oldest keeps it; each other takes the next and keeps the one it gave up.
  const claimed = new Set<number>();
  for (const [n, list] of holders) {
    claimed.add(n);
    if (list.length < 2) continue;
    const keep = list.reduce((a, b) => (b.at < a.at || (b.at === a.at && b.order < a.order) ? b : a));
    for (const it of list) if (it !== keep) { due.push(it); from.set(it, { thread: tid, n }); }
  }
  let next = Math.max(1, ...[e.t.nextN, was?.nextN].filter(validN), ...[...claimed].map((n) => n + 1));
  due.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order);
  for (const it of due) {
    const b = from.get(it);
    set(it, { n: next++, ...(b ? { was: b } : {}) });
    const id = it.kind === 'msg' ? it.get().id : idOf(it);
    if (b && b.thread !== tid && id) repoint.set(id, { thread: tid, id });
  }
  if (e.t.nextN !== next) e.setThread({ nextN: next });
  // The node's messages: an opaque id, kept once given; one with none (or a second holder of one) gets
  // its own, from the write and its place in the thread (the same step run again gives the same ids).
  for (const it of w.items) {
    if (!ofNode(it)) continue;
    const id = idOf(it);
    if (id && !seenIds.has(id)) { seenIds.add(id); continue; }
    const x = it.get();
    const seed = `${o.node}|${tid}|${o.at}|${it.kind}|${it.head ?? ''}|${it.order}|${(x as { name?: string }).name ?? ''}|${x.at ?? ''}`;
    let fresh = newId(seed);
    for (let k = 2; seenIds.has(fresh); k++) fresh = newId(`${seed}|${k}`);
    seenIds.add(fresh);
    set(it, { id: fresh });
  }
  // The first post's copy among its replies is the same message: it has the post's id, so whoever names a message by its id finds it there too.
  w.nameCopy();
  nameLast(w, was, repoint);
  // Words changed in place are new words only in a write that acts on this thread, read against the
  // thread as it stood here (never the stale copy a move away left, which a move back finds).
  const renewed = o.acting(e) && !was?.movedTo ? renewedReplies(w, was) : new Set<Item>();
  if (o.acting(e)) newWords(w, was, hadId, renewed, from, o);
  if (o.stamps && o.stamps.thread === tid) stamp(w, o.stamps, o.at);
}

/**
 * The card names the message its words went into in this write (ThreadReply.onCard), by the id it has now. A name from before stays only with
 * the words it was given for, and follows its message where that took another id; the thread a message left names it no more.
 */
function nameLast(w: Work, was: OrgThread | undefined, repoint: ReadonlyMap<string, ItemRef | null>): void {
  const e = w.e, { last: named } = e.t;
  let last: string | undefined, held = false;
  const moved = named && repoint.has(named) ? repoint.get(named)?.id : named;
  for (const it of w.items) {
    if (!ofNode(it)) continue;
    const id = idOf(it);
    if (it.kind === 'reply' && (it.get() as ThreadReply).onCard) { last = id; set(it, { onCard: undefined } as Partial<Rec>); }
    held ||= !!moved && id === moved;
  }
  if (w.openerReps?.some((r) => r.onCard)) {
    last = w.opener!.id;
    w.openerReps = w.openerReps.map(({ onCard: _on, ...r }) => r);
    w.dirtyOpener = true;
  }
  const words = cardSays(e.t)?.text, kept = held && words && !(was && was.last === named && cardSays(was)?.text !== words) ? moved : undefined;
  if ((last ?? kept) !== named) e.setThread({ last: last ?? kept });
}

/** What a reply says, to tell whether a write changed it: the old name of words that only tell is no change. */
const saysKey = (r: { kind?: unknown; told?: unknown }): string => { const { kind, told } = saysAsKept(r); return `${String(kind)}${told ? ' told' : ''}`; };
/**
 * The replies whose words this write changed in place (thread-requests-replies.ts fileOne: a text that
 * grew, holding words into the result too, a second door of the same write): the same message, id and
 * number kept, but its snooze, TL;DR and writer were the old words',
 * so they go; the new words' come with this write.
 */
function renewedReplies(w: Work, was: OrgThread | undefined): Set<Item> {
  const out = new Set<Item>();
  if (!was) return out;
  // The file as read: a record a hand edit or a bad sync broke is skipped, never thrown on.
  const says = new Map<string, string>();
  const words = new Map<string, unknown>(), ats = new Map<string, unknown>();
  const each = (rs: unknown) => { if (Array.isArray(rs)) for (const r of rs as Array<Partial<ThreadReply> | null>) if (r && typeof r.id === 'string') { says.set(r.id, saysKey(r)); words.set(r.id, r.text); ats.set(r.id, r.at); } };
  each((was.opener as Opener | undefined)?.replies);
  for (const m of was.messages) if (m) each(m.replies);
  if (!says.size) return out;
  for (const it of w.items) {
    if (it.kind !== 'reply') continue;
    const x = it.get();
    const before = x.id ? says.get(x.id) : undefined;
    if (before === undefined || (before === saysKey(x) && words.get(x.id!) === (x as { text?: unknown }).text)) continue;
    out.add(it);
    // Older words of that very moment, filed into it only now, are no news (holding words that became the result are): what he put aside stays aside (2026-12-28: it came back unread, and the next summary took it for good).
    const { at, kind } = x as { at?: unknown; kind?: unknown }, aside = !!x.snoozed && kind !== 'ask' && at === ats.get(x.id!) && !(before.endsWith(' told') && !saysKey(x).endsWith(' told'));
    if (x.snoozed || x.tldr || x.by) set(it, { ...(aside ? {} : { snoozed: undefined }), tldr: undefined, by: undefined });
  }
  return out;
}

/** The writer of this write on the thread: its `by`, when this write set it (a change of time or writer). */
function writerOf(t: OrgThread, was: OrgThread | undefined): ThreadWriter | undefined {
  const changed = !was || was.updatedAt !== t.updatedAt || was.by !== t.by;
  return changed && validWriter(t.by) ? t.by : undefined;
}

/** Who wrote each item new in this write, the line its reply takes, and what his box words reply to. */
function newWords(w: Work, was: OrgThread | undefined, hadId: ReadonlySet<Item>, renewed: ReadonlySet<Item>, from: ReadonlyMap<Item, ItemWas>, o: NumberItemsOpts): void {
  const t = w.e.t;
  const writer = writerOf(t, was);
  const filed: Item[] = [];
  for (const it of w.items) {
    if (from.has(it) && from.get(it)!.thread !== t.id) continue;
    const x = it.get();
    if (it.kind === 'opener') {
      // A first post new in this write (a thread the node opened now): its writer is on it already.
      if (!hadId.has(it) && !was?.opener) filed.push(it);
      continue;
    }
    if (it.kind === 'reply') {
      if (!renewed.has(it) && (hadId.has(it) || x.filedAt !== o.at)) continue;
      filed.push(it);
      // The answer slot holds the node's own words, read from its chat; a summary its writer's.
      const by = x.from === 'answer' ? `task:${o.node}` as ThreadWriter : x.from === 'summary' && validWriter(t.reply_by) && t.replyAt === x.at ? t.reply_by : writer;
      if (by && !x.by) set(it, { by });
      continue;
    }
    const m = x as Msg & Rec;
    if (o.curMsgs.has(m.id)) continue;
    if (writer && !m.by) set(it, { by: writer });
    if (!m.replyTo && m.re) { const ref = boxTarget(w, m); if (ref) set(it, { replyTo: ref }); }
  }
  // The thread's one line written with this write is the TL;DR of the newest message of the node it filed.
  const line = (t as { latest?: unknown }).latest;
  if (validTldr(line) && (was as { latest?: unknown } | undefined)?.latest !== line && filed.length) {
    const last = filed.reduce((a, b) => (b.at >= a.at ? b : a));
    if (!last.get().tldr) set(last, { tldr: line });
  }
}

/**
 * What his words typed in a card's box reply to: the reply that box named (`reReplies`; the first
 * post's copy names the first post), else the newest reply of that box's request said by then, else
 * the box's own message (his message, or the first post). Pure.
 */
function boxTarget(w: Work, m: Msg): ItemRef | null {
  // Words on a text this thread does not hold: about no reply of it, never the newest one there.
  if (m.reReplies?.includes(NO_REPLY)) return null;
  const tid = w.e.t.id;
  const ref = (id: string | undefined): ItemRef | null => (id ? { thread: tid, id } : null);
  const said = (rs: readonly ThreadReply[] | undefined, ok: (r: ThreadReply) => boolean = () => true) => (rs ?? []).filter((r) => !isOpenerCopy(r) && !!r.id && r.at <= m.at && ok(r)).reduce<ThreadReply | null>((a, r) => (!a || r.at >= a.at ? r : a), null);
  const named = (rs: readonly ThreadReply[] | undefined): ThreadReply | 'opener' | null => {
    if (!m.reReplies?.length) return null;
    const hit = (rs ?? []).filter((r) => m.reReplies!.includes(r.name) && r.at <= m.at).pop();
    return hit ? (isOpenerCopy(hit) ? 'opener' : hit) : null;
  };
  if (m.re === 'opener') {
    const n = named(w.openerReps);
    if (n === 'opener') return ref(w.opener?.id);
    return ref((n ?? said(w.openerReps))?.id ?? w.opener?.id);
  }
  if (m.re === 'description') return ref(said(w.reps.flat().filter((x): x is ThreadReply => !!x), (x) => x.from === 'summary')?.id);
  const i = w.msgs.findIndex((x) => x.id === m.re);
  if (i < 0) return null;
  const box = w.msgs[i]!;
  const req = box.req ?? box.reactsTo?.req;
  const node = box.req !== undefined ? box.reqNode : box.reactsTo?.reqNode;
  // The request's replies, under any message of its number.
  const replies = req === undefined ? undefined : w.msgs.flatMap((x, k) => (x.req === req && x.reqNode === node ? w.reps[k] ?? [] : []));
  const n = named(replies);
  const r = n === 'opener' ? null : n ?? said(replies);
  return ref(r?.id ?? box.id);
}

/** What a door named by id on this thread (`stamps`): set, or taken off with null. A malformed value never takes one off (the door refused it already). */
function stamp(w: Work, s: ItemStamps, at: string): void {
  if (s.artifact || s.artifacts === null || (s.artifacts !== undefined && artifactsOf(s.artifacts))) {
    const list = artifactsAfter(w.e.t.artifacts, s);
    w.e.setThread({ artifacts: list.length ? list : undefined });
  }
  const byId = new Map<string, Item>();
  for (const it of w.items) { const id = it.kind === 'msg' ? it.get().id : idOf(it); if (id) byId.set(id, it); }
  for (const r of s.replies ?? []) {
    const it = byId.get(r.id);
    if (!it || !ofNode(it)) continue;
    if (r.tldr === null) set(it, { tldr: undefined }); else if (validTldr(r.tldr)) set(it, { tldr: r.tldr });
    if (r.replyTo === null) set(it, { replyTo: undefined }); else if (validItemRef(r.replyTo)) set(it, { replyTo: r.replyTo });
    if (r.snooze === null) set(it, { snoozed: undefined });
    else if (r.snooze && Number.isFinite(Date.parse(r.snooze.until))) set(it, { snoozed: { until: new Date(r.snooze.until).toISOString(), at, by: s.by } });
  }
  for (const m of s.messages ?? []) {
    const it = byId.get(m.id);
    if (!it || ofNode(it) || m.replyTo === undefined) continue;
    // Set by a door, it is no more the one he chose (ThreadMessage.pressedReply).
    const chosen = { pressedReply: undefined } as Partial<Rec>;
    if (m.replyTo === null) set(it, { replyTo: undefined, ...chosen }); else if (validItemRef(m.replyTo)) set(it, { replyTo: m.replyTo, ...(m.replyTo.id === it.get().replyTo?.id ? {} : chosen) });
  }
}
