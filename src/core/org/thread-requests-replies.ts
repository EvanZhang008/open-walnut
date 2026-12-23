/**
 * Replies of the requests write layer (thread-requests-write.ts): the node's words a write put in a
 * thread become ONE reply under ONE request.
 *
 * - An answer slot on a message (or on his reaction, for the request it reacts to) not marked filed
 *   (RequestFields.answerFiled) and whose words no reply of that request holds is a new reply, on any
 *   write that is no move: so an answer written while the switch was off, or by an older release, is
 *   filed at the next write (review 2026-12-08, finding 3). The mark, never the words, says it was
 *   filed, so a split, a merge or the cap on replies never files it again (round 2, N3, N6, N7). One
 *   answer on several requests is one reply under the newest, naming the others.
 * - The node's summary, when this write changed it and it is not made only of the summaries of the
 *   threads a merge or split in this write moved messages between (a carried note is no new words),
 *   under the thread's newest request; a longer summary over a reply he acted
 *   on is a new reply (review round 2, N2).
 * - A decision put to him (entered, changed, or kept by no reply yet) as an ask reply; asked again
 *   while he has not answered it, that same reply; a new decision after he answered one is a new reply,
 *   whatever its words (finding 1).
 * - The first post's own words given again with it (thread-one-body.ts) are the first post: a decision
 *   takes the place of the post's copy, one reply; a result gives that copy its kind. Other words
 *   later never overwrite them: they are a reply of their own, and the old question is history (read).
 * - A different text is a reply of its own: nothing the node wrote is overwritten by what it wrote next
 *   (2026-12-23; a time window used to join them, and the first text was lost). One reply stays one: the
 *   same words, a text holding the other whole, or two doors of ONE write (sameWrite: the same stored
 *   time, chat message or op call), the longer text then followed by the other's own paragraphs. Never
 *   an ask absorbing a result (finding 9), nor the answers to two of his messages each other.
 * - The kind: the agent's own word when the write carries its line's (threads_reply_said, reply-said.ts
 *   SaidLine; the reply is marked `said`), for the words this write put there (an answer slot it wrote,
 *   the summary it changed); else, and for a decision, the rule as before (answerKind). A guess never
 *   moves a said reply between holding words and news, nor a said word a result or a decision down.
 * - The place: the request the line named (continues, replaces), as the server checked it
 *   (thread-requests-said.ts validateSaid), for those same words: under it, naming the other requests
 *   it continues (`for`), and the reply it corrects (`replaces`); a decision stays under his newest
 *   request. A place refused there, or none, is the rule as before.
 * Pure.
 */
import type { OrgThread } from './threads-model.js';
import { descriptionOf, EARLIER_LABEL } from './thread-reply-view.js';
import { THREAD_ANSWER_MAX } from './thread-answer-write.js';
import { answerKind, answerMark, actSettlesDecision, FIRST_ROUND, higherKind, replyPlace, requestKey, splitRequestKey, REQUEST_REPLIES_MAX, type ReplyKind, type ThreadReply } from './thread-requests.js';
import type { Edit, HeadRef, Msg } from './thread-requests-edit.js';
import type { SaidLine } from './reply-said.js';
import type { SaidPlace } from './thread-requests-said.js';
import { numbersKept } from './thread-readable.js';
import { exchangesOf, type ViewThread } from './thread-view.js';
import type { TurnWrite } from './turn-write-mark.js';
import { oneMessage, unsaid } from './thread-one-body.js';
import { isOpenerCopy } from './thread-message-fields.js';

/** Old threads only (one-record-look.ts): two replies of one session this near may be one. No filing here goes by minutes. */
export const SAME_REPLY_MS = 2 * 60_000;
const CONTAINS_MIN = 40;

interface ReplyEvent { at: string; text: string; kind: ReplyKind; from: ThreadReply['from']; ask?: string; options?: string[]; askId?: string; sid?: string; host?: string; msgId?: string; for?: number[]; replaces?: string; said?: true; write?: string }
/** `now`: this write put the words there (an older slot only filed now is no door of it). */
type Filing = ReplyEvent & { now?: true };

/**
 * The kind of words this write put on the thread: the line's word when it gave one (`said`), else
 * `guess`. A decision is always the rule's (the ask's own fields go with it), and a said result never
 * makes a decision; holding words (`interim`) the line calls a result are words the turn could not
 * place (reply-part-answers.ts, fate unsure): the rule's too. Pure.
 */
function kindSaid(said: SaidLine | null, guess: ReplyKind, interim = false): { kind: ReplyKind; said?: true } {
  if (!said || said.kind === 'ask' || guess === 'ask' || (interim && said.kind === 'answer')) return { kind: guess };
  return { kind: said.kind, said: true };
}

const GUESSED: ReadonlySet<ReplyKind> = new Set(['working', 'update']);
/**
 * Two words on one reply, as one kind: a guess between holding words and news never changes the kind
 * an agent said, and a said word changes a guessed one; a result or a decision is never lowered. Pure.
 */
function mergedKindOf(r: { kind: ReplyKind; said?: true }, ev: { kind: ReplyKind; said?: true }): ReplyKind {
  if (ev.said && !r.said && GUESSED.has(r.kind)) return ev.kind;
  if (r.said && !ev.said && GUESSED.has(ev.kind)) return r.kind;
  return higherKind(r.kind, ev.kind);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** One holds the other (a turn's part and its whole reply), long enough to tell. */
function holds(a: string, b: string): boolean {
  const x = norm(a); const y = norm(b);
  if (x === y) return true;
  const [long, short] = x.length >= y.length ? [x, y] : [y, x];
  return short.length >= CONTAINS_MIN && long.includes(short);
}

/** Every reply that answers each request on the thread: its own, and those stored under another naming it (`for`). One pass. */
function repliesByRequest(e: Edit): Map<string, ThreadReply[]> {
  const out = new Map<string, ThreadReply[]>();
  const add = (key: string, rs: readonly ThreadReply[]) => { const l = out.get(key); if (l) l.push(...rs); else out.set(key, [...rs]); };
  for (const k of e.keys()) {
    const rs = e.head(k)?.replies() ?? [];
    add(k, rs);
    const { node } = splitRequestKey(k);
    for (const r of rs) for (const n of r.for ?? []) add(requestKey(n, node || undefined), [r]);
  }
  return out;
}

/**
 * Words made only of these summaries (a merge's carried note: one card's words, or several joined by
 * the "Earlier on this card" label): no new words of the node.
 */
function onlyCarried(words: string, sources: readonly string[]): boolean {
  let rest = norm(words);
  for (const s of [...sources].map(norm).filter(Boolean).sort((a, b) => b.length - a.length)) rest = rest.split(s).join(' ');
  for (const label of Object.values(EARLIER_LABEL)) rest = rest.split(label).join(' ');
  return !/[\p{L}\p{N}]/u.test(rest);
}

/**
 * `carried`: the summaries of the threads this write moved messages in from or out to (a merge or
 * split inside any write): a summary made only of them is no new words; any other summary is filed
 * (review round 3, R3-2).
 */
export function fileReplies(e: Edit, before: OrgThread | undefined, madeHere: boolean, at: string, carried: readonly string[] | null = null, said: SaidLine | null = null, saidOn = false, place: SaidPlace | null = null, turn: TurnWrite | null = null): void {
  const t = e.t;
  // The place the line named, checked (thread-requests-said.ts validateSaid): for the words this
  // write put there (a slot it wrote, the summary it changed), never a decision; else today's rule.
  const placed = (ev: Filing): Filing => (place ? { ...ev, ...(place.for ? { for: place.for } : {}), ...(place.replaces ? { replaces: place.replaces } : {}) } : ev);
  // The answer slots this write wrote (the line's words): an older slot filed now keeps the rule's kind.
  const slotBefore = new Map((before?.messages ?? []).map((m) => [m.id, m.answer?.text ? answerMark(m.answer) : '']));
  const wroteSlot = (m: Msg) => !!m.answer && slotBefore.get(m.id) !== answerMark(m.answer);
  const wrote = { now: true as const, ...(turn?.row ?? turn?.call ? { write: turn.row ?? turn.call } : {}) };
  const events = new Map<string, Filing[]>();
  const push = (key: string | null, ev: Filing) => { if (key) (events.get(key) ?? events.set(key, []).get(key)!).push(ev); };
  // Answer slots not filed yet, grouped by the answer: one answer on several requests is one reply.
  const byAnswer = new Map<string, { keys: string[]; at: number[]; ev: Filing; placed?: true }>();
  for (const m of [...e.msgs]) {
    if (t.state === 'needs' && m.req !== undefined && m.answer?.text?.trim() && wroteSlot(m) && m.answerFiled !== answerMark(m.answer)) askToItsQuestion(e, requestKey(m.req, m.reqNode), m.answer.text, m.at, { at: m.answer.at, msgId: m.answer.msgId, write: wrote.write });
  }
  const known = repliesByRequest(e);
  e.msgs.forEach((m, i) => {
    const own = m.req !== undefined ? requestKey(m.req, m.reqNode) : m.reactsTo ? requestKey(m.reactsTo.req, m.reactsTo.reqNode) : null;
    const a = m.answer;
    if (!own || !a?.text?.trim()) return;
    const here = !!place && wroteSlot(m);
    const key = here ? place!.key : own;
    const mark = answerMark(a);
    if (m.answerFiled === mark) return;
    const have = known.get(key) ?? [];
    // Held (a slot from before the mark): a reply already says all its words (the same words, or a
    // reply the turn's summary made longer). Marked now, so a split, a merge or the cap never files it
    // again. Words a reply holds only part of (a part replaced by its result) are filed: fileOne makes
    // them that reply's words.
    if (have.some((r) => norm(r.text).includes(norm(a.text)))) {
      e.setMessage(i, { answerFiled: mark });
      return;
    }
    const sig = `${a.at}\u0001${a.text}`;
    // The slot was filed before with other words (the node rewrote its answer: a correction): the
    // new reply replaces the one filed from it, found by the time the old mark keeps.
    const was = m.answerFiled ? m.answerFiled.slice(0, m.answerFiled.lastIndexOf('#')) : null;
    const replaced = was ? have.find((r) => r.from === 'answer' && r.kind !== 'ask' && r.at === was) : undefined;
    const one = byAnswer.get(sig) ?? byAnswer.set(sig, { keys: [], at: [], ...(here ? { placed: true as const } : {}), ev: { at: a.at, text: a.text, ...kindSaid(wroteSlot(m) ? said : null, answerKind(a), !!a.interim), from: 'answer', ...(a.sid ? { sid: a.sid } : {}), ...(a.host ? { host: a.host } : {}), ...(a.msgId ? { msgId: a.msgId } : {}), ...(replaced ? { replaces: replaced.name } : {}), ...(wroteSlot(m) ? wrote : {}) } }).get(sig)!;
    if (!one.keys.includes(key)) one.keys.push(key);
    one.at.push(i);
  });

  for (const { keys, at: idx, ev, placed: named } of byAnswer.values()) {
    const last = keys[keys.length - 1]!;
    // A request with no head on this thread (his reaction split off alone) files nothing here, and its
    // slot stays unmarked, so it is filed once it is under its head again (R3-4).
    if (!e.head(last)) continue;
    const node = splitRequestKey(last).node;
    const others = keys.slice(0, -1).filter((k) => splitRequestKey(k).node === node).map((k) => splitRequestKey(k).req);
    push(last, named ? placed(ev) : others.length ? { ...ev, for: others } : ev);
    for (const i of idx) e.setMessage(i, { answerFiled: answerMark(e.msgs[i]!.answer!) });
  }
  // The summary this write changed: under the line's checked place, else his newest request. Words another door filed
  // first (the chat's answer read) are never moved here: threads_reply_said acts only with the reply as the card, whose
  // part is the line's own write (reply-said-switch.ts).
  const base = before ?? (madeHere ? ({ messages: [] } as unknown as OrgThread) : null);
  const latest = e.latest();
  if (base && latest) {
    const words = descriptionOf(t);
    const prev = descriptionOf(base);
    if (words?.trim() && (t.reply !== base.reply || words !== prev) && !(carried && onlyCarried(words, carried))) {
      const guess: ReplyKind = t.state === 'needs' ? 'ask' : t.state === 'answered' ? 'answer' : answerKind({ interim: true, text: words });
      const told = kindSaid(said, guess);
      const kind = told.kind;
      const ev: Filing = { at: t.replyAt ?? at, text: words, ...told, from: 'summary', ...wrote, ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}), ...askOf(t, kind) };
      const again = !place && said?.answeredNone && kind === 'answer' ? restatedAnswer(e, prev, words) : null;
      if (place && kind !== 'ask') push(place.key, placed(ev));
      else if (again) push(again.key, { ...ev, replaces: again.name });
      else push(latest, ev);
    }
    const asks = t.state === 'needs' && !t.closed && (!!t.ask || !!t.options?.length);
    // Asked now, or asked while nothing kept it (a thread numbered now, a decision put while the switch was off).
    if (asks && (base.state !== 'needs' || base.askId !== t.askId || base.ask !== t.ask || optionsSig(base) !== optionsSig(t) || !holdsAsk(e))) {
      // A letter's or a Board choice's thread keeps no `needsAt`: asked when its first post was.
      push(latest, { at: t.needsAt ?? (before ? undefined : e.opener?.at) ?? at, text: descriptionOf(t) ?? t.ask ?? '', kind: 'ask', from: 'ask', ...wrote, ...askOf(t, 'ask') });
    }
  }
  for (const [key, evs] of events) {
    const head = e.head(key);
    const post = e.opener?.req !== undefined && requestKey(e.opener.req, e.opener.reqNode) === key ? e.opener : undefined;
    if (head) for (const ev of coalesce(evs)) fileOne(head, e.round(key, FIRST_ROUND), ev, at, saidOn, post);
  }
}

/**
 * The node's unread answer that the description held before this write, when the new words state
 * the same result: the same numbers, at least one (thread-readable.ts numbersKept), AND most of the
 * same words (sameWords: shared numbers alone, "Found 2 leaks" then "Fixed 2 leaks", are news; review
 * r1, M2). That answer said again, in a turn that answered no message of his there and named no place
 * (QA 2026-12-10: a corrected result re-sent in a later turn was filed as a second card under his
 * newest request, and the card drew it beside the corrected answer). It is filed under that answer's
 * request, replacing it, so one card says the node's current word. Unread means he neither acted on
 * the reply nor read it on the old card (thread-view.ts exchangesOf `known`: his read mark, his
 * Acknowledge, a later message of his; review r1, M1): words he read are never moved under Earlier.
 * Anything else is news: today's place. Pure.
 */
function restatedAnswer(e: Edit, prev: string | undefined, words: string): { key: string; name: string } | null {
  if (!prev?.trim() || !/\d/.test(words) || !numbersKept(prev, words) || !sameWords(prev, words)) return null;
  let out: { key: string; name: string; at: string } | null = null;
  let readWords: string[] | null = null;
  const read = (r: ThreadReply): boolean => {
    readWords ??= exchangesOf(e.t as unknown as ViewThread).flatMap((x) => (x.known && x.answer?.text ? [x.answer.text] : []));
    return readWords.some((w) => holds(r.text, w));
  };
  for (const k of e.keys()) {
    const rs = e.head(k)?.replies() ?? [];
    for (const r of rs) {
      if (r.kind !== 'answer' || r.acted || !holds(r.text, prev) || rs.some((x) => x.replaces === r.name) || read(r)) continue;
      if (!out || r.at > out.at) out = { key: k, name: r.name, at: r.at };
    }
  }
  return out && { key: out.key, name: out.name };
}

/** At least this many words of four letters or more are shared by a restatement. */
const SAME_WORDS_MIN = 4;
/**
 * Most of the same words: at least SAME_WORDS_MIN words of four letters or more (a plural folded),
 * and at least half of the shorter text's. Unsure is news (today's place, nothing moved). Pure.
 */
function sameWords(a: string, b: string): boolean {
  const words = (s: string) => new Set((s.toLowerCase().match(/\p{L}{4,}/gu) ?? []).map((w) => w.replace(/s$/, '')));
  const x = words(a); const y = words(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared >= SAME_WORDS_MIN && shared * 2 >= Math.min(x.size, y.size);
}

/**
 * A decision is filed under his newest request there. His question of the same turn joins a thread that
 * waits on him only once the decision stands (thread-chat-first.ts joinBeforeLines), so the decision was
 * filed under the request before it. When the words above that decision are then his question's answer (`words`,
 * asked at `asked`, before the decision, both of one turn: `from`), the decision goes under that question, as
 * filed (its id, its #n and its words): it is asked there, and the words stand once.
 */
function askToItsQuestion(e: Edit, key: string, words: string, asked: string, from: { at: string; msgId?: string; write?: string }): void {
  // Same words alone never move a reply: only its own turn names it (sameWrite).
  const to = e.head(key);
  for (const k of to ? e.keys() : []) {
    const under = k === key ? null : e.head(k);
    const replies = under?.replies() ?? [];
    const i = findLast(replies, (r) => r.kind === 'ask' && !r.acted && r.at >= asked && sameWrite(r, from) && norm(r.text) === norm(words));
    if (!to || !under || i < 0) continue;
    const { name: _n, ...ask } = replies[i]!;
    under.set({ replies: replies.filter((_, j) => j !== i) });
    fileCarried(to, e.round(key, FIRST_ROUND), ask);
    return;
  }
}

/** A reply on the thread keeps the decision it asks now (by its id, or an unanswered ask when it has none). */
function holdsAsk(e: Edit): boolean {
  const all = e.keys().flatMap((k) => e.head(k)?.replies() ?? []);
  return all.some((r) => r.kind === 'ask' && (e.t.askId ? r.askId === e.t.askId : !actSettlesDecision(r.acted?.how)));
}

const optionsSig = (t: OrgThread) => (t.options ?? []).map((x) => x.label).join('\u0001');
function askOf(t: OrgThread, kind: ReplyKind): Partial<ReplyEvent> {
  if (kind !== 'ask') return {};
  return { ...(t.ask ? { ask: t.ask } : {}), ...(t.options?.length ? { options: t.options.map((x) => x.label) } : {}), ...(t.askId ? { askId: t.askId } : {}) };
}

/** The longer of two texts whole, then the paragraphs only the other has: no word of either is lost. */
function bothTexts(a: string, b: string): string {
  const [long, short] = norm(b).length > norm(a).length ? [b, a] : [a, b];
  if (holds(long, short)) return long;
  // A paragraph cut short by a cap is still said when the longer text goes on from it.
  const rest = unsaid(short, [long]).split(/\n\n/).filter((p) => !holds(long, p)).join('\n\n');
  return rest ? `${long.trimEnd()}\n\n${rest}` : long;
}

/** Both texts fit in one reply: else they are two, for the cap would cut one. */
const fits = (a: { text: string }, b: { text: string }): boolean => bothTexts(a.text, b.text).length <= THREAD_ANSWER_MAX;

/** Two texts of one session, the later one the earlier with more after it (a part that grew), however short. */
const grew = (a: string, b: string): boolean => { const [x, y] = [norm(a), norm(b)].sort((p, q) => p.length - q.length) as [string, string]; return !!x && y.startsWith(x) && !/^[\p{L}\p{N}]/u.test(y.slice(x.length)); };

/** The answers to two messages of his: never one reply, whatever write they came in. One slot written again names the reply it replaces. */
const twoAnswers = (r: { from: string; name?: string }, ev: ReplyEvent): boolean => r.from === 'answer' && ev.from === 'answer' && !(r.name && ev.replaces === r.name);

/** Holding words ("On it") beside a result: a reply of their own, which draws no card, never a tail on the result. */
const heldBeside = (a: { kind: ReplyKind }, b: { kind: ReplyKind }): boolean => (a.kind === 'working') !== (b.kind === 'working');

/** Two doors of one write: the same stored time, or the same chat message or op call of the turn. Never minutes. */
function sameWrite(r: { at: string; write?: string; msgId?: string }, ev: { at: string; write?: string; msgId?: string }): boolean {
  if (r.at === ev.at) return true;
  const ids = [r.write, r.msgId].filter(Boolean);
  return ids.includes(ev.write ?? '') || ids.includes(ev.msgId ?? '');
}

/**
 * A write's words on one request, from its several slots, as the replies they are: one for the words
 * two doors hold together (the highest kind), one more for each answer to another message of his and
 * each older slot filed only now.
 */
function coalesce(evs: Filing[]): ReplyEvent[] {
  const out: Filing[] = [];
  for (const ev of evs) {
    let i = out.findIndex((o) => holds(o.text, ev.text));
    if (i < 0 && ev.now) i = findLast(out, (o) => !!o.now && !twoAnswers(o, ev) && !heldBeside(o, ev) && fits(o, ev));
    const was = out[i];
    if (!was) { out.push(ev); continue; }
    out[i] = {
      ...was, ...ev,
      kind: mergedKindOf(was, ev),
      ...(was.said || ev.said ? { said: true as const } : {}),
      text: bothTexts(was.text, ev.text),
      from: was.from === 'answer' ? 'answer' : ev.from,
      at: was.from === 'answer' ? was.at : ev.at,
    };
  }
  return out.map(({ now: _now, ...ev }) => ev);
}

const withoutUndef = <T extends object>(x: T): T => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as T;
const sameSession = (a: { sid?: string }, b: { sid?: string }) => !!a.sid && a.sid === b.sid;
function findLast<T>(xs: readonly T[], f: (x: T) => boolean): number { for (let i = xs.length - 1; i >= 0; i--) if (f(xs[i]!)) return i; return -1; }

/**
 * `saidOn`: threads_reply_said is on (the caller reads the switch). A stored reply's `said` mark acts
 * only then; with it off the mark is kept and ignored, so every kind follows today's rule. `post`: the
 * thread's first post, when this is its request.
 */
function fileOne(head: HeadRef, round: string, whole: ReplyEvent, at: string, saidOn: boolean, post?: { text: string; at: string }): void {
  const mergedKind = (r: { kind: ReplyKind; said?: true }, ev: { kind: ReplyKind; said?: true }): ReplyKind => mergedKindOf(saidOn ? r : { kind: r.kind }, ev);
  // Capped like an answer slot (the chat keeps the whole reply).
  const ev = whole.text.length > THREAD_ANSWER_MAX ? { ...whole, text: whole.text.slice(0, THREAD_ANSWER_MAX) } : whole;
  const replies = head.replies();
  // `again`: a decision asked again is stored once, in its new words.
  const merge = (i: number, how: 'kept' | 'both' | 'again') => {
    const r = replies[i]!;
    const text = how === 'kept' ? r.text : how === 'again' && !holds(r.text, ev.text) ? ev.text : bothTexts(r.text, ev.text);
    replies[i] = { ...r, ...withoutUndef(ev), text, kind: mergedKind(r, ev), name: r.name, filedAt: r.filedAt, at: ev.from === 'answer' ? ev.at : r.at };
    // Merged into the reply it replaces (its words grew): no reply replaces itself, and it keeps the
    // one it corrected before (a line's second door resolves its replaces to the reply its first filed).
    if (replies[i]!.replaces === r.name) { const { replaces: _self, ...rest } = replies[i]!; replies[i] = r.replaces ? { ...rest, replaces: r.replaces } : rest; }
  };
  const append = () => {
    const place = replies.reduce((n, r) => Math.max(n, replyPlace(r.name)), 0) + 1;
    replies.push({ name: `${round}${place}`, filedAt: at, ...withoutUndef(ev) } as ThreadReply);
  };
  const rewordsPost = (r: ThreadReply): boolean => !!post && oneMessage(post, r) && !holds(r.text, ev.text);
  if (ev.kind === 'ask') {
    // Asked again while he has not answered it: the decision is stored once. Any other: a reply of its own.
    const open = findLast(replies, (r) => r.kind === 'ask' && !actSettlesDecision(r.acted?.how) && (!r.askId || !ev.askId || r.askId === ev.askId));
    const first = open < 0 && post && oneMessage(post, ev) ? replies.findIndex((r) => isOpenerCopy(r) && !r.acted) : -1;
    if (first >= 0) merge(first, 'again');
    else if (open >= 0 && rewordsPost(replies[open]!)) {
      const { ask: _q, options: _o, askId: _i, ...old } = replies[open]!;
      replies[open] = { ...old, kind: 'update', acted: { at, how: 'legacy' } };
      append();
    } else if (open >= 0) merge(open, 'again');
    else append();
  } else {
    const same = replies.findIndex((r) => norm(r.text) === norm(ev.text));
    if (same >= 0) {
      // The same words again (a part filed twice): one reply; holding words may now be the result.
      const r = replies[same]!;
      if (r.acted || r.kind === 'ask' || (mergedKind(r, ev) === r.kind && ((saidOn && r.said) || !ev.said))) return;
      merge(same, 'kept');
      if (isOpenerCopy(r) && post && oneMessage(post, ev)) replies[same] = { ...replies[same]!, from: r.from };
    } else {
      const last = replies.length - 1;
      const open = (r: ThreadReply | undefined): r is ThreadReply => !!r && !r.acted && r.kind !== 'ask';
      // The last reply, its text grown; else the reply another door of this write filed.
      const lr = replies[last];
      const i = open(lr) && (holds(lr.text, ev.text) || (sameSession(lr, ev) && grew(lr.text, ev.text))) ? last
        : findLast(replies, (r) => open(r) && !rewordsPost(r) && !twoAnswers(r, ev) && !heldBeside(r, ev) && sameWrite(r, ev) && fits(r, ev));
      if (i >= 0) merge(i, 'both');
      else append();
    }
  }
  head.set({ replies: capped(replies) });
}

/** The cap drops the oldest replies he acted on first, never the newest answer (the request's result: R3-6). In place. */
function capped(replies: ThreadReply[]): ThreadReply[] {
  const result = findLast(replies, (r) => r.kind === 'answer');
  const kept = result >= 0 ? replies[result] : undefined;
  while (replies.length > REQUEST_REPLIES_MAX) {
    let i = replies.findIndex((r) => !!r.acted && r !== kept);
    if (i < 0) i = replies.findIndex((r) => r !== kept);
    replies.splice(i, 1);
  }
  return replies;
}

/**
 * Files `reply` as a reply of its own under `head` (named next in `round`, capped as every filing),
 * never merged into one before it: the first post of a thread a merge ended, carried onto the kept
 * card (thread-message-numbers.ts). Answers the reply as filed.
 */
export function fileCarried(head: HeadRef, round: string, reply: Omit<ThreadReply, 'name'>): ThreadReply {
  const replies = head.replies();
  const place = replies.reduce((n, r) => Math.max(n, replyPlace(r.name)), 0) + 1;
  const filed = { ...reply, name: `${round}${place}` } as ThreadReply;
  head.set({ replies: capped([...replies, filed]) });
  return filed;
}
