/**
 * The write side of requests and replies (experiment threads_requests, thread-requests.ts): one pure
 * layer every write of a node's threads goes through (threads-store.ts mutateThreads), so no door is
 * missed. It reads what the write changed (the file before and after) and:
 *
 * 1. numbers: a thread without a number gets T<n>, every message or first post not in a request yet
 *    joins the request before it (his lines sent in a row before any reply) or starts a new one
 *    (#<n>, the next round letter of its thread). A thread written before the switch is numbered
 *    whole at its node's first write, oldest first, its answers becoming its replies. Numbers are
 *    per node and never reused: the high-water marks live beside the store (thread-numbers.ts).
 * 2. replies: an answer filed on a message, the node's summary, a decision put to him become ONE
 *    reply under ONE request per reply (the words of one turn written by several writes are one
 *    reply); a decision asked again while he has not answered it is that same reply, updated.
 * 3. acts: his reply typed in a box, his choice, and (named by the door, `acts`) his Acknowledge or
 *    close mark the replies he acted on. Nothing else reads a reply.
 *
 * Pure: the caller hands the marks it read and keeps the ones returned.
 */
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { exchangesOf } from './thread-view.js';
import { readsAsPlainReaction } from './plain-reaction.js';
import { descriptionOf } from './thread-reply-view.js';
import { THREAD_ANSWER_MAX } from './thread-answer-write.js';
import {
  answerKind, answerReply, FIRST_ROUND, higherKind, openerReply, replyPlace, roundLetter, REQUEST_REPLIES_MAX,
  type ReplyAct, type ReplyKind, type RequestFields, type ThreadReply,
} from './thread-requests.js';

/** The next numbers a node gives: a request's and a thread's. */
export interface NumberMarks { req: number; thread: number }
export const FIRST_MARKS: NumberMarks = { req: 1, thread: 1 };

/** His press on a card the door knows (an Acknowledge of some replies, or of the whole card). */
export interface RequestActs { thread: string; seen: ReadonlyArray<{ id: string; at?: string }> | 'all' }

/** Words written by one turn in several writes within this time are one reply. */
export const SAME_REPLY_MS = 2 * 60_000;

type Msg = ThreadMessage & RequestFields;
type Thread = OrgThread;
type Head = { replies?: ThreadReply[]; round?: string };

interface ReplyEvent { at: string; text: string; kind: ReplyKind; from: ThreadReply['from']; ask?: string; options?: string[]; askId?: string; sid?: string; host?: string; msgId?: string; for?: number[] }

const isPointer = (t: Thread) => !t.messages.length && !t.opener;
const own = (x: RequestFields, node: string) => !x.reqNode || x.reqNode === node;
const keyOf = (req: number, node?: string) => `${node ?? ''}#${req}`;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const CONTAINS_MIN = 40;

function sameAnswer(a: Msg['answer'], b: Msg['answer']): boolean {
  if (!a || !b) return !a && !b;
  return a.at === b.at && a.text === b.text;
}

function answerChanged(a: Msg['answer'], b: Msg['answer']): boolean {
  if (!b) return false;
  return !a || a.text !== b.text || a.at !== b.at || !!a.interim !== !!b.interim;
}

/** One holds the other (a turn's part and its whole reply), long enough to tell. */
function holds(a: string, b: string): boolean {
  const x = norm(a); const y = norm(b);
  if (x === y) return true;
  const [long, short] = x.length >= y.length ? [x, y] : [y, x];
  return short.length >= CONTAINS_MIN && long.includes(short);
}

/** A thread as an editable copy, made once. */
class Edit {
  t: Thread;
  private copied = false;
  constructor(t: Thread) { this.t = t; }
  get changed(): boolean { return this.copied; }
  private copy(): void {
    if (this.copied) return;
    this.t = { ...this.t, messages: [...this.t.messages], ...(this.t.opener ? { opener: { ...this.t.opener } } : {}) };
    this.copied = true;
  }
  setThread(patch: Partial<Thread>): void { this.copy(); this.t = { ...this.t, ...patch }; }
  setMessage(i: number, patch: Partial<Msg>): void { this.copy(); this.t.messages[i] = { ...this.t.messages[i]!, ...patch } as ThreadMessage; }
  setOpener(patch: Partial<RequestFields>): void { this.copy(); this.t.opener = { ...this.t.opener!, ...patch }; }
}

export interface WithRequestsOpts {
  /** The node whose file this is. */
  node: string;
  /** The marks read before the write (thread-numbers.ts). */
  marks: NumberMarks;
  /** The write's time. */
  at: string;
  acts?: RequestActs | null;
}

/** `next` with its numbers, replies and acts (see the header), and the marks it leaves. Pure. */
export function withRequests(cur: ThreadsFile, next: ThreadsFile, o: WithRequestsOpts): { file: ThreadsFile; marks: NumberMarks } {
  const curThreads = new Map(cur.threads.map((t) => [t.id, t]));
  const curMsgs = new Map<string, Msg>();
  for (const t of cur.threads) for (const m of t.messages) curMsgs.set(m.id, m as Msg);
  const edits = next.threads.map((t) => new Edit(t));
  const live = edits.filter((e) => !isPointer(e.t));

  // A thread that came from another node keeps its requests' numbers, marked as that node's; it gets a thread number here.
  for (const e of live) {
    const from = e.t.movedFrom?.task;
    if (!from || curThreads.has(e.t.id) || from === o.node) continue;
    e.t.messages.forEach((m, i) => { const x = m as Msg; if (x.req !== undefined && !x.reqNode) e.setMessage(i, { reqNode: from }); });
    if (e.t.opener && (e.t.opener as RequestFields).req !== undefined && !(e.t.opener as RequestFields).reqNode) e.setOpener({ reqNode: from });
    if (e.t.tno !== undefined) e.setThread({ tno: undefined });
  }

  const marks = { ...o.marks };
  for (const e of live) {
    if (e.t.tno !== undefined) marks.thread = Math.max(marks.thread, e.t.tno + 1);
    for (const x of [e.t.opener as RequestFields | undefined, ...(e.t.messages as Msg[])]) if (x?.req !== undefined && own(x, o.node)) marks.req = Math.max(marks.req, x.req + 1);
  }

  for (const e of [...live].filter((x) => x.t.tno === undefined).sort((a, b) => a.t.createdAt.localeCompare(b.t.createdAt))) e.setThread({ tno: marks.thread++ });

  const reactions = numberRequests(live, marks);
  placeReactions(reactions, curMsgs);
  for (const e of live) fileReplies(e, curThreads.get(e.t.id), curMsgs, o.at);
  for (const e of live) actsOfNewMessages(e, curMsgs);
  if (o.acts) {
    const e = live.find((x) => x.t.id === o.acts!.thread);
    const before = curThreads.get(o.acts.thread);
    if (e && before && pressWritten(before, e.t)) actOn(e, o.acts.seen, o.at, e.t.closed ? 'close' : 'ack');
  }

  if (!edits.some((e) => e.changed)) return { file: next, marks };
  return { file: { ...next, threads: edits.map((e) => e.t) }, marks };
}

/** A group of items that will be one new request. */
interface NewGroup { e: Edit; at: string; msgs: number[]; opener: boolean }

/** His message that acts on a request instead of being one (reactsTo): placed once the requests have their numbers. */
interface Reaction { e: Edit; id: string; how: 'choice' | 'reaction' }

/**
 * His message is no request when it only acts on what the node said: a choice on a decision, or a
 * plain "ok, thanks" (plain-reaction.ts) after a reply he could react to, with no picture. One the
 * node answered is a request (it was treated as one).
 */
function reactionOf(t: Thread, i: number): Reaction['how'] | null {
  const m = t.messages[i] as Msg & { answers?: { ask_id: string } };
  if (m.answer) return null;
  if (m.answers?.ask_id) return 'choice';
  if (m.images?.length || !readsAsPlainReaction(m.text)) return null;
  const before = (t.messages as Msg[]).slice(0, i);
  return t.opener || before.some((x) => !!x.answer || !!x.replies?.length) ? 'reaction' : null;
}

function numberRequests(live: Edit[], marks: NumberMarks): Reaction[] {
  const groups: NewGroup[] = [];
  const reactions: Reaction[] = [];
  for (const e of live) {
    const t = e.t;
    const op = t.opener as (RequestFields & NonNullable<Thread['opener']>) | undefined;
    if (op && op.req === undefined) groups.push({ e, at: op.at, msgs: [], opener: true });
    let pending: NewGroup | null = null;
    (t.messages as Msg[]).forEach((m, i) => {
      if (m.req !== undefined || m.reactsTo) { pending = null; return; }
      const how = reactionOf(e.t, i);
      if (how) { reactions.push({ e, id: m.id, how }); pending = null; return; }
      const prev = (e.t.messages as Msg[])[i - 1];
      if (prev && prev.req !== undefined && sameAnswer(prev.answer, m.answer) && (prev.answer || !hasReplies(e.t, prev.req, prev.reqNode))) {
        e.setMessage(i, { req: prev.req, ...(prev.reqNode ? { reqNode: prev.reqNode } : {}) });
        return;
      }
      if (pending && sameAnswer((t.messages[pending.msgs[pending.msgs.length - 1]!] as Msg).answer, m.answer)) { pending.msgs.push(i); return; }
      pending = { e, at: m.at, msgs: [i], opener: false };
      groups.push(pending);
    });
  }
  if (!groups.length) return reactions;
  // Oldest first, across the node: a thread written before the switch is numbered in the order he lived it.
  const known = new Map<Edit, ReturnType<typeof exchangesOf>>();
  for (const g of [...groups].sort((a, b) => a.at.localeCompare(b.at))) {
    const no = marks.req++;
    const round = nextRound(g.e.t, g);
    const xs = known.get(g.e) ?? known.set(g.e, exchangesOf(g.e.t)).get(g.e)!;
    if (g.opener) {
      const o = g.e.t.opener!;
      const read = !!xs.find((x) => x.opener)?.known;
      g.e.setOpener({ req: no, round, replies: [openerReply(o, round, read)] });
      continue;
    }
    g.msgs.forEach((i, k) => {
      const m = g.e.t.messages[i] as Msg;
      if (k > 0) { g.e.setMessage(i, { req: no }); return; }
      // An answer it already holds (a thread numbered now, a message brought here) is its first reply.
      const x = xs.find((y) => y.messages.some((n) => n.id === m.id));
      const replies = m.answer ? [answerReply(m.answer, round, !!x?.known, x?.messages.find((n) => n.readAt)?.readAt)] : [];
      g.e.setMessage(i, { req: no, round, ...(replies.length ? { replies } : {}) });
    });
  }
  return reactions;
}

/**
 * Each reaction names the request it acts on: a choice the request whose decision it answers (else
 * the newest before it), an "ok, thanks" (or a word typed in a box) the request of that box or the
 * newest before it that holds a reply. A new one acts on that request's replies; one read from
 * before the switch only names it (the rules then already read what it read).
 */
function placeReactions(reactions: readonly Reaction[], curMsgs: Map<string, Msg>): void {
  for (const r of reactions) {
    const msgs = r.e.t.messages as Array<Msg & { answers?: { ask_id: string }; re?: string }>;
    const i = msgs.findIndex((m) => m.id === r.id);
    if (i < 0) continue;
    const m = msgs[i]!;
    let key: string | null = null;
    if (m.answers?.ask_id) key = requestKeys(r.e).find((k) => headOf(r.e, k)?.get().replies?.some((x) => x.kind === 'ask' && x.askId === m.answers!.ask_id)) ?? null;
    if (!key && m.re) key = boxKey(r.e, m.re);
    if (!key) key = keyBefore(r.e, i, r.how === 'reaction');
    if (!key) continue;
    const [node, no] = splitKey(key);
    r.e.setMessage(i, { reactsTo: { req: no, ...(node ? { reqNode: node } : {}) } });
    if (curMsgs.has(m.id)) continue;
    if (r.how === 'choice') actOnAsk(r.e, m.answers!.ask_id, m.at);
    else stampRequest(r.e, key, m.at, m.at, 'reaction');
  }
}

const splitKey = (key: string): [string, number] => { const k = key.lastIndexOf('#'); return [key.slice(0, k), Number(key.slice(k + 1))]; };

/** The request of a box his card drew: a message of his (its request), or the first post. */
function boxKey(e: Edit, box: string): string | null {
  if (box === 'opener' || box === 'description') {
    const o = e.t.opener as RequestFields | undefined;
    return box === 'opener' && o?.req !== undefined ? keyOf(o.req, o.reqNode) : null;
  }
  const m = (e.t.messages as Msg[]).find((x) => x.id === box);
  return m?.req !== undefined ? keyOf(m.req, m.reqNode) : null;
}

/** The newest request before message `i` (with a reply, when `replied`), the first post last. */
function keyBefore(e: Edit, i: number, replied: boolean): string | null {
  for (let k = i - 1; k >= 0; k--) {
    const m = e.t.messages[k] as Msg;
    if (m.req === undefined) continue;
    const key = keyOf(m.req, m.reqNode);
    if (!replied || headOf(e, key)?.get().replies?.length) return key;
  }
  const o = e.t.opener as RequestFields | undefined;
  return o?.req !== undefined ? keyOf(o.req, o.reqNode) : null;
}

/**
 * The round letter a new request takes in its thread: its place among the thread's requests (a first
 * post first, then his messages in order), moved past any letter the thread already uses.
 */
function nextRound(t: Thread, g: NewGroup): string {
  const used = new Set<string>();
  const op = t.opener as RequestFields | undefined;
  if (op?.round) used.add(op.round);
  const before = new Set<string>();
  t.messages.forEach((m, i) => {
    const x = m as Msg;
    if (x.round) used.add(x.round);
    if (!g.opener && i < g.msgs[0]! && x.req !== undefined) before.add(keyOf(x.req, x.reqNode));
  });
  let k = g.opener ? 0 : (t.opener ? 1 : 0) + before.size;
  while (used.has(roundLetter(k))) k++;
  return roundLetter(k);
}

function hasReplies(t: Thread, req: number, node?: string): boolean {
  const o = t.opener as RequestFields | undefined;
  if (o?.req === req && o.reqNode === node && o.replies?.length) return true;
  return (t.messages as Msg[]).some((m) => m.req === req && m.reqNode === node && !!m.replies?.length);
}

/** Where a request's replies live in its thread: the message that holds them, else its first message; a first post its opener. */
function headOf(e: Edit, key: string): { get: () => Head; set: (h: Head) => void } | null {
  const o = e.t.opener as RequestFields | undefined;
  if (o?.req !== undefined && keyOf(o.req, o.reqNode) === key) return { get: () => e.t.opener as Head, set: (h) => e.setOpener(h) };
  const msgs = e.t.messages as Msg[];
  let i = msgs.findIndex((m) => m.req !== undefined && keyOf(m.req, m.reqNode) === key && !!m.replies);
  if (i < 0) i = msgs.findIndex((m) => m.req !== undefined && keyOf(m.req, m.reqNode) === key);
  if (i < 0) return null;
  return { get: () => e.t.messages[i] as Msg, set: (h) => e.setMessage(i, h) };
}

function roundOf(e: Edit, key: string): string {
  const o = e.t.opener as RequestFields | undefined;
  if (o?.req !== undefined && keyOf(o.req, o.reqNode) === key) return o.round ?? FIRST_ROUND;
  return (e.t.messages as Msg[]).find((m) => m.req !== undefined && keyOf(m.req, m.reqNode) === key && m.round)?.round ?? FIRST_ROUND;
}

/** The request the node's newest words on the thread belong to: its newest request. */
function latestKey(t: Thread): string | null {
  for (let i = t.messages.length - 1; i >= 0; i--) { const m = t.messages[i] as Msg; if (m.req !== undefined) return keyOf(m.req, m.reqNode); }
  const o = t.opener as RequestFields | undefined;
  return o?.req !== undefined ? keyOf(o.req, o.reqNode) : null;
}

function fileReplies(e: Edit, before: Thread | undefined, curMsgs: Map<string, Msg>, at: string): void {
  const t = e.t;
  const events = new Map<string, ReplyEvent[]>();
  const push = (key: string | null, ev: ReplyEvent) => { if (key) (events.get(key) ?? events.set(key, []).get(key)!).push(ev); };
  // One answer filed on the messages of several requests (lines he sent in a row, answered at once) is
  // one reply, under the newest of them, naming the others.
  const byAnswer = new Map<string, { keys: string[]; ev: ReplyEvent }>();
  for (const m of t.messages as Msg[]) {
    const target = m.req !== undefined ? keyOf(m.req, m.reqNode) : m.reactsTo ? keyOf(m.reactsTo.req, m.reactsTo.reqNode) : null;
    if (!target || !m.answer) continue;
    const b = curMsgs.get(m.id);
    if (!b || !answerChanged(b.answer, m.answer)) continue;
    const a = m.answer;
    const sig = `${a.at}\u0001${a.text}`;
    const one = byAnswer.get(sig) ?? byAnswer.set(sig, { keys: [], ev: { at: a.at, text: a.text, kind: answerKind(a), from: 'answer', ...(a.sid ? { sid: a.sid } : {}), ...(a.host ? { host: a.host } : {}), ...(a.msgId ? { msgId: a.msgId } : {}) } }).get(sig)!;
    if (!one.keys.includes(target)) one.keys.push(target);
  }
  for (const { keys, ev } of byAnswer.values()) {
    const last = keys[keys.length - 1]!;
    const [node] = splitKey(last);
    const others = keys.slice(0, -1).filter((k) => splitKey(k)[0] === node).map((k) => splitKey(k)[1]);
    push(last, others.length ? { ...ev, for: others } : ev);
  }
  // A thread made in this write by the node (not brought from elsewhere) is read like one that changed.
  const madeHere = !before && !t.movedFrom && t.messages.every((m) => !curMsgs.has(m.id));
  const base = before ?? (madeHere ? ({ messages: [] } as unknown as Thread) : null);
  if (base) {
    const words = descriptionOf(t);
    if (words && (t.reply !== base.reply || words !== descriptionOf(base))) {
      const kind: ReplyKind = t.state === 'needs' ? 'ask' : t.state === 'answered' ? 'answer' : answerKind({ interim: true, text: words });
      push(latestKey(t), { at: t.replyAt ?? at, text: words, kind, from: 'summary', ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}), ...askOf(t, kind) });
    }
    const asks = t.state === 'needs' && !t.closed && (!!t.ask || !!t.options?.length);
    // Asked now, or asked while nothing kept it (a thread numbered now, a decision put while the switch was off).
    if (asks && (base.state !== 'needs' || base.askId !== t.askId || base.ask !== t.ask || optionsSig(base) !== optionsSig(t) || !holdsAsk(t))) {
      push(latestKey(t), { at: t.needsAt ?? at, text: descriptionOf(t) ?? t.ask ?? '', kind: 'ask', from: 'ask', ...askOf(t, 'ask') });
    }
  }
  for (const [key, evs] of events) {
    const head = headOf(e, key);
    if (!head) continue;
    fileOne(head, roundOf(e, key), coalesce(evs), at);
  }
}

/** A reply on the thread keeps the decision it asks now (by its id, or any open ask when it has none). */
function holdsAsk(t: Thread): boolean {
  const all = [t.opener as RequestFields | undefined, ...(t.messages as Msg[])].flatMap((x) => x?.replies ?? []);
  return all.some((r) => r.kind === 'ask' && (t.askId ? r.askId === t.askId : !r.acted));
}

const optionsSig = (t: Thread) => (t.options ?? []).map((x) => x.label).join('\u0001');
function askOf(t: Thread, kind: ReplyKind): Partial<ReplyEvent> {
  if (kind !== 'ask') return {};
  return { ...(t.ask ? { ask: t.ask } : {}), ...(t.options?.length ? { options: t.options.map((x) => x.label) } : {}), ...(t.askId ? { askId: t.askId } : {}) };
}

/** A turn's words on one request, from its several slots, as one reply: the highest kind, the longest words. */
function coalesce(evs: ReplyEvent[]): ReplyEvent {
  let out = evs[0]!;
  for (const ev of evs.slice(1)) {
    out = {
      ...out, ...ev,
      kind: higherKind(out.kind, ev.kind),
      text: ev.text.length > out.text.length ? ev.text : out.text,
      from: out.from === 'answer' ? 'answer' : ev.from,
      at: out.from === 'answer' ? out.at : ev.at,
    };
  }
  return out;
}

function fileOne(head: { get: () => Head; set: (h: Head) => void }, round: string, whole: ReplyEvent, at: string): void {
  // Capped like an answer slot (the chat keeps the whole reply).
  const ev = whole.text.length > THREAD_ANSWER_MAX ? { ...whole, text: whole.text.slice(0, THREAD_ANSWER_MAX) } : whole;
  const replies = [...(head.get().replies ?? [])];
  const merge = (i: number) => {
    const r = replies[i]!;
    const text = holds(r.text, ev.text) ? (norm(ev.text).length > norm(r.text).length ? ev.text : r.text) : ev.text;
    replies[i] = { ...r, ...withoutUndef(ev), text, kind: higherKind(r.kind, ev.kind), name: r.name, filedAt: r.filedAt, at: ev.from === 'answer' ? ev.at : r.at };
  };
  const same = replies.findIndex((r) => norm(r.text) === norm(ev.text));
  if (same >= 0) {
    // The same words again (a part filed twice, a summary of an answer already here): one reply; it may now ask him.
    const r = replies[same]!;
    if (!r.acted && higherKind(r.kind, ev.kind) !== r.kind) merge(same);
    else return;
  } else {
    const lastAsk = ev.kind === 'ask' ? findLast(replies, (r) => r.kind === 'ask' && !r.acted) : -1;
    const last = replies.length - 1;
    const lr = replies[last];
    if (lastAsk >= 0) merge(lastAsk); // asked again: the decision is stored once
    else if (lr && !lr.acted && (lr.at === ev.at || holds(lr.text, ev.text) || (sameSession(lr, ev) && Date.parse(at) - Date.parse(lr.filedAt) <= SAME_REPLY_MS))) merge(last);
    else {
      const place = replies.reduce((n, r) => Math.max(n, replyPlace(r.name)), 0) + 1;
      replies.push({ name: `${round}${place}`, filedAt: at, ...withoutUndef(ev) } as ThreadReply);
    }
  }
  while (replies.length > REQUEST_REPLIES_MAX) {
    const i = replies.findIndex((r) => !!r.acted);
    replies.splice(i >= 0 ? i : 0, 1);
  }
  head.set({ replies });
}

function sameSession(a: { sid?: string }, b: { sid?: string }): boolean { return !a.sid || !b.sid || a.sid === b.sid; }
function findLast<T>(xs: readonly T[], f: (x: T) => boolean): number { for (let i = xs.length - 1; i >= 0; i--) if (f(xs[i]!)) return i; return -1; }
function withoutUndef<T extends object>(x: T): T { return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as T; }

/** His new messages that act on a card: a reply typed in a box (`re`), a choice (`answers`). */
function actsOfNewMessages(e: Edit, curMsgs: Map<string, Msg>): void {
  for (const m of e.t.messages as Msg[]) {
    if (curMsgs.has(m.id) || m.reactsTo) continue;
    const x = m as Msg & { re?: string };
    // A request typed in a box reads that box (and opens the next round).
    if (x.re) actOn(e, [{ id: x.re, at: m.at }], m.at, 'reply');
  }
}

function actOnAsk(e: Edit, askId: string, at: string): void {
  for (const key of requestKeys(e)) {
    const head = headOf(e, key);
    const replies = head?.get().replies;
    if (!head || !replies) continue;
    let hit = replies.findIndex((r) => r.kind === 'ask' && r.askId === askId && !r.acted);
    if (hit < 0 && key === latestKey(e.t)) hit = findLast(replies, (r) => r.kind === 'ask' && !r.acted && !r.askId);
    if (hit < 0) continue;
    const next = [...replies];
    next[hit] = { ...next[hit]!, acted: { at, how: 'choice' } };
    head.set({ replies: next });
  }
}

function requestKeys(e: Edit): string[] {
  const out = new Set<string>();
  const o = e.t.opener as RequestFields | undefined;
  if (o?.req !== undefined) out.add(keyOf(o.req, o.reqNode));
  for (const m of e.t.messages as Msg[]) if (m.req !== undefined) out.add(keyOf(m.req, m.reqNode));
  return [...out];
}

/**
 * His press reached the thread: the write changed what a press changes (a read mark on a message, a
 * first post or summary read, his Acknowledge or close). A press refused or that read nothing marks nothing.
 */
function pressWritten(before: Thread, after: Thread): boolean {
  if (!!before.closed !== !!after.closed || before.ackedAt !== after.ackedAt) return true;
  if (before.entriesRead?.opener !== after.entriesRead?.opener || before.entriesRead?.description !== after.entriesRead?.description) return true;
  const was = new Map(before.messages.map((m) => [m.id, m.readAt]));
  return after.messages.some((m) => was.has(m.id) && was.get(m.id) !== m.readAt);
}

/**
 * Mark the replies he acted on: `all` (the whole card), or each box he named: a message of his (its
 * request), `opener` (the first post's request), `description` (the summary's replies); only replies
 * said by the time he saw (`at`).
 */
function actOn(e: Edit, seen: RequestActs['seen'], at: string, how: ReplyAct): void {
  if (seen === 'all') { for (const key of requestKeys(e)) stampRequest(e, key, undefined, at, how); return; }
  for (const s of seen) {
    const upTo = s.at || undefined;
    if (s.id === 'description') { for (const key of requestKeys(e)) stampRequest(e, key, upTo, at, how, (r) => r.from === 'summary'); continue; }
    const m = (e.t.messages as Msg[]).find((x) => x.id === s.id);
    const key = s.id === 'opener' ? boxKey(e, 'opener') : m?.req !== undefined ? keyOf(m.req, m.reqNode) : m?.reactsTo ? keyOf(m.reactsTo.req, m.reactsTo.reqNode) : null;
    if (key) stampRequest(e, key, upTo, at, how);
  }
}

/**
 * Mark a request's replies acted on, those said by `upTo` (all when absent) that `only` keeps, the
 * replies stored under another request that answer this one too (ThreadReply.for) included.
 */
function stampRequest(e: Edit, key: string, upTo: string | undefined, at: string, how: ReplyAct, only?: (r: ThreadReply) => boolean): void {
  const [node, no] = splitKey(key);
  for (const k of requestKeys(e)) {
    const head = headOf(e, k);
    const replies = head?.get().replies;
    if (!head || !replies?.length) continue;
    const mine = k === key;
    if (!mine && (splitKey(k)[0] !== node || !replies.some((r) => r.for?.includes(no)))) continue;
    let changed = false;
    const next = replies.map((r) => {
      if (r.acted || (upTo && r.at > upTo) || (only && !only(r)) || (!mine && !r.for?.includes(no))) return r;
      changed = true;
      return { ...r, acted: { at, how } };
    });
    if (changed) head.set({ replies: next });
  }
}
