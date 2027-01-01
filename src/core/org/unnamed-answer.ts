/**
 * What an answer that names none of the user's Requests stands for. An agent often answers with a thread_update alone,
 * which names no message of the user's. While one Request waits, that answer is its answer, wherever it waits in the thread,
 * or the card says "No reply yet" for ever and can never close. While several wait nobody can tell which it answers: it
 * stands for none of them, and the write tells the agent which wait and how to name one (whichText). A choice the user pressed
 * that the agent has said nothing after waits too (pickSaidNothing): the first words after it may be about that choice
 * alone, and a question waiting beside it must not take them for its answer. What the user wrote on that choice after pressing
 * it is no such question: the choice and those words are one thing, answered together (addedTo). A decision the agent asks
 * for is an answer like any other: the Request it answers then waits for the user, and says Needs you.
 *
 * The same is told of words that did go under one of them while another still waits: a plain line answers the newest question
 * of its turn, and only the agent knows whether it meant the other, or both. Each waiting question is told of once
 * (ThreadReply.othersWaited), and those words said again on a line stand for exactly what that line names.
 *
 * Only questions that need an answer of their own Request count (ThreadMessage.ownAnswer, request-groups.ts answerStands). One
 * stored before that rule is such a one from the moment an answer comes while it says "No reply yet" (asItWaits, keepAsWaited);
 * one that does not say so then takes any answer, as it did: no card he has finished comes back. What waits is the status's own list (thread-status5.ts unansweredOf);
 * one out with a task waits for that task, so it is left out while another waits here.
 * Asked where a write files the words: the requests layer (thread-requests-replies.ts fileReplies) and the answer slots
 * (reply-part.ts itsRequestOnly). Pure, browser-safe.
 */
import { askedTogether, drawnRequests } from './request-groups.js';
import { eachMessageRead } from './reads-nothing.js';
import { NO_REPLY } from './box-ref.js';
import { answeredAsk, saidAgain } from './same-question.js';
import { unreadByNode } from './thread-requests-edit.js';
import { pickedOf, unansweredOf, withOthers, type Status5Thread } from './thread-status5.js';
import { reachedAt } from './thread-reply-standing.js';
import { requestKey, isTold, requestOn, validReplies, type RequestThread } from './thread-requests.js';

type His = { id: string; at: string; arrivedAt?: string; req?: number; reqNode?: string; reactsTo?: { req: number; reqNode?: string }; ownAnswer?: true; passedAt?: string; reactions?: readonly unknown[] };
/** What a message of his keeps of the question and the replies he wrote it on. */
type Picked = Parameters<typeof answeredAsk>[0] & { reReplies?: readonly string[] };
/** A Request that waits: its newest waiting message's number and id, with the node that gave the number when another. */
export interface WaitingRequest { req?: number; id?: string; node?: string; /** Its words, where the agent asked over them. */ words?: string }

export interface UnnamedAnswer {
  /** The messages of his it answers, oldest first; none: it answers nothing. */
  to: string[];
  /** The Requests that wait, when there are several, or one beside a choice of his the words may be about. */
  which: WaitingRequest[];
}

const asWaiting = (ms: readonly His[]): WaitingRequest => { const m = ms[ms.length - 1]!, on = requestOn(m); return { ...(on ? { req: on.req } : {}), id: m.id, ...(on?.reqNode ? { node: on.reqNode } : {}) }; };

/** `t` once the agent hands it back: while work goes on, a question an answer stands for reads as waiting for a moment. */
const handedBack = (t: Status5Thread): Status5Thread => (t.state === 'answered' || t.state === 'pending' ? t : { ...t, state: 'answered' });

/**
 * `t` as an answer written now finds it: a question of his stored before the rule that says "No reply yet" needs an answer of
 * its own Request too, or an answer to another would take it away. Not on a closed thread, nor where an answer the thread
 * has stands for it once it is handed back. `t` itself where nothing changes. Pure.
 */
export function asItWaits<T extends Pick<RequestThread, 'messages'>>(t: T): T {
  const s = t as unknown as Status5Thread, his = t.messages as unknown as readonly His[];
  if (!eachMessageRead() || s.closed || his.every((m) => m.ownAnswer)) return t;
  const now = new Set(unansweredOf(s));
  // One that never reached the agent is no question it can answer: it goes on as it was.
  const asks = (m: His): boolean => !m.ownAnswer && now.has(m.id) && !unreadByNode(m as never);
  if (!his.some(asks)) return t;
  const back = new Set(unansweredOf(handedBack(s))), waits = (m: His): boolean => asks(m) && back.has(m.id);
  return his.some(waits) ? { ...t, messages: his.map((m) => (waits(m) ? { ...m, ownAnswer: true as const } : m)) } as unknown as T : t;
}

/** The thread a write is changing, and how a message of it is (thread-requests-edit.ts Edit). */
interface Changing { t: unknown; msgs: ReadonlyArray<{ id: string }>; setMessage(i: number, set: { ownAnswer?: true; passedAt?: string }): void }

/** The number a message of his is known by, else its id. */
const numberOf = (m: His): string => (m.req === undefined ? m.id : requestKey(m.req, m.reqNode));
/**
 * The time each of `ids` is noted as passed over at (ThreadMessage.passedAt), a time no other message of `msgs` has: two with one time are one
 * question to the next words that name none (request-groups.ts askedTogether). `of`: what goes together, those of one number where not said. Pure.
 */
function apartTimes(msgs: readonly His[], ids: ReadonlySet<string>, at: string, of: (m: His) => string = numberOf): Map<string, string> {
  const its = msgs.filter((m) => ids.has(m.id)), used = new Set(msgs.flatMap((m) => (m.passedAt && !ids.has(m.id) ? [m.passedAt] : []))), times = new Map<string, string>();
  let ms = Date.parse(at);
  const next = (): string => { for (;;) { const t = new Date(ms++).toISOString(); if (!used.has(t)) return t; } };
  return new Map(its.map((m) => [m.id, times.get(of(m)) ?? times.set(of(m), next()).get(of(m))!]));
}

/** `e`'s messages `ids`, left waiting by words at `at`, noted so: together, or `apart`, each number a question of its own, where those words named the message they answer. */
export function notePassed(e: Changing, ids: ReadonlySet<string>, at: string, apart: boolean): void {
  const msgs = e.msgs as unknown as readonly His[], alone = (m: His): boolean => !!m.passedAt && !msgs.some((x) => x.passedAt === m.passedAt && numberOf(x) !== numberOf(m));
  const its = new Set(msgs.filter((m) => ids.has(m.id) && (apart ? !alone(m) : !m.passedAt)).map((m) => m.id)), times = apart ? apartTimes(msgs, its, at) : undefined;
  msgs.forEach((m, i) => { if (its.has(m.id)) e.setMessage(i, { ownAnswer: true, passedAt: times?.get(m.id) ?? at }); });
}

/**
 * Noted on his questions by the write that filed words of the agent's on a thread, whatever door they came by (`before`: the
 * thread without them; `at`: the write's time). Each that waited needs an answer of its own Request from now on. One those words
 * leave waiting was passed over, when the agent had it before the turn that says them began (`readTo`: what its last ended turn
 * read; not known, none was): what he asks there after is another question (request-groups.ts askedTogether). One out with a task was not.
 * `apart`: those words named the message they answer (notePassed). Where they named none, one with the agent's emoji was not passed over, it is
 * owed: an answer of its Request is its too, also where his newest words are put in that Request only after this write.
 */
export function keepAsWaited(e: Changing, before: RequestThread, at: string, readTo: string | undefined, apart = false): void {
  if (!eachMessageRead()) return;
  const was = asItWaits(before) as unknown as Status5Thread, owed = new Set(unansweredOf(was));
  const waited = new Set((was.messages as unknown as readonly His[]).filter((m) => m.ownAnswer && owed.has(m.id) && !unreadByNode(m as never)).map((m) => m.id));
  if (!waited.size) return;
  const each = (is: (m: His) => boolean, set: { ownAnswer?: true; passedAt?: string }): void => e.msgs.forEach((m, i) => { if (waited.has(m.id) && is(m as His)) e.setMessage(i, set); });
  each((m) => !m.ownAnswer, { ownAnswer: true });
  if (!readTo) return;
  const out = new Set(withOthers(was)), still = new Set(unansweredOf(handedBack(e.t as Status5Thread)));
  notePassed(e, new Set((e.msgs as unknown as readonly His[]).filter((m) => waited.has(m.id) && still.has(m.id) && !out.has(m.id) && (apart || !m.reactions?.length) && reachedAt(m) <= readTo).map((m) => m.id)), at, apart);
}

/**
 * An answer its line names a message for is that one's alone: a question that waited (`before`) and that it stands for only as one write passed both over
 * is passed over by this one (`at`), so it goes on waiting, a question of its own. Words that name none stand for all that waited together, as said there. `filed`: the numbers
 * each of the agent's words is for now, `byLine` where its line said them itself and not Walnut, which keeps the words of one that names none (thread-requests.ts requestKey).
 */
export function namedAlone(e: Changing, before: RequestThread, filed: ReadonlyArray<{ keys: readonly string[]; byLine: boolean }>, at: string): void {
  if (!eachMessageRead() || (e.t as Status5Thread).closed || !filed.some((f) => f.byLine)) return;
  const made = e.t as RequestThread, still = new Set(unansweredOf(handedBack(made as unknown as Status5Thread)));
  const lost = waitsOnceBack(asItWaits(before), before.messages.map((m) => m.id)).filter((id) => !still.has(id));
  if (!lost.length) return;
  const under = (byLine: boolean): string[] => { const keys = new Set(filed.flatMap((f) => (f.byLine === byLine ? f.keys : []))); return (before.messages as unknown as readonly His[]).flatMap((m) => (keys.has(numberOf(m)) ? [m.id] : [])); };
  // One the agent said asks the same is answered with it.
  const of = askedTogether(before), own = askedAsOne(made, under(true)), all = new Set(under(false).map((id) => of.get(id))), alone = new Set(lost.filter((id) => !own.has(id) && !all.has(of.get(id))));
  const times = apartTimes(e.msgs as unknown as readonly His[], alone, at);
  e.msgs.forEach((m, i) => { if (alone.has(m.id)) e.setMessage(i, { ownAnswer: true, passedAt: times.get(m.id)! }); });
}

/** `ids` with every message of the same questions: of the same number, or that the agent said asks one of them again (same-question.ts saidAgain), either way. Pure. */
function askedAsOne(t: RequestThread, ids: readonly string[]): ReadonlySet<string> {
  const msgs = t.messages as unknown as readonly (His & { asksAgain?: readonly string[] })[], out = new Set(ids), number = (m: His): string => { const on = m.reactsTo ? null : requestOn(m as never); return on ? `${on.reqNode ?? ''}#${on.req}` : m.id; };
  const joined = msgs.flatMap((m) => [...saidAgain(msgs as never, m as never), ...msgs.filter((x) => x !== m && number(x) === number(m)).map((x) => x.id)].map((to) => [m.id, to] as const));
  for (let n = 0; ids.length && n !== out.size;) { n = out.size; for (const [a, b] of joined) if (out.has(a) || out.has(b)) out.add(a).add(b); }
  return out;
}

/**
 * `made`, which is `before` with his messages placed in other Requests (request-call.ts) at `at`, with the same ones waiting for an answer: where one
 * stands is no answer to it. One that an answer of its new Request would stand for goes on waiting, noted as passed over with all the agent said
 * ask the same (an answer to one stands for each of those); one whose answer
 * is in the Request it was in needs none of its own Request any more. Pure.
 */
export function waitsAsBefore(before: RequestThread, made: RequestThread, at: string): RequestThread {
  const owed = (t: RequestThread): Set<string> => new Set(unansweredOf(handedBack(t as unknown as Status5Thread)));
  const was = owed(before), is = owed(made), lost = [...was].filter((id) => !is.has(id)), set = (t: RequestThread, ids: ReadonlySet<string>, to: { ownAnswer?: true; passedAt?: string }): RequestThread =>
    (ids.size ? { ...t, messages: t.messages.map((m) => (ids.has(m.id) ? { ...m, ...to } : m)) } : t);
  // Those that were one question stay one, and two stay two.
  const of = askedTogether(before), times = apartTimes(made.messages as unknown as readonly His[], askedAsOne(made, lost), at, (m) => of.get(m.id) ?? numberOf(m));
  const own = set(made, new Set(lost), { ownAnswer: true }), kept = times.size ? { ...own, messages: own.messages.map((m) => (times.has(m.id) ? { ...m, passedAt: times.get(m.id)! } : m)) } : own;
  return set(kept, new Set([...owed(kept)].filter((id) => !was.has(id))), { ownAnswer: undefined });
}

/** His questions on `t` that wait for the agent: by Request those that need an answer of their own (`away`: only ones out with a task are left), and those stored before that rule. */
function waitingOn(thread: RequestThread): { own: His[][]; away: boolean; before: string[] } {
  if (!eachMessageRead()) return { own: [], away: false, before: [] };
  const t = asItWaits(thread), s = t as unknown as Status5Thread, owed = new Set(unansweredOf(s));
  // One he is still sending is no question the agent answers.
  const waits = (t.messages as unknown as readonly His[]).filter((m) => owed.has(m.id) && !unreadByNode(m as never));
  const own = waits.filter((m) => m.ownAnswer), out = new Set(own.length ? withOthers(s) : []), here = own.filter((m) => !out.has(m.id));
  const groups = new Map<string | undefined, His[]>();
  if (own.length) {
    const of = askedTogether(t);
    for (const m of here.length ? here : own) groups.set(of.get(m.id), [...(groups.get(of.get(m.id)) ?? []), m]);
  }
  return { own: [...groups.values()], away: !here.length, before: waits.filter((m) => !m.ownAnswer).map((m) => m.id) };
}

/** Of `ids`, his messages a turn read, those it left with no answer. They are noted as passed over (request-words-write.ts). Pure. */
export function leftWaiting(t: RequestThread, ids: readonly string[]): string[] {
  const { own, away } = waitingOn(t), waits = new Set(away ? [] : own.flat().map((m) => m.id));
  return ids.filter((id) => waits.has(id));
}

/** The same, once the card is handed back: at work, one an answer stands for reads as waiting. Pure. */
export const waitsOnceBack = (t: RequestThread, ids: readonly string[]): string[] => leftWaiting(handedBack(t as unknown as Status5Thread) as unknown as RequestThread, ids);

/**
 * `t` as words of the agent's written at `at` find it: a question an ended turn had read (`readTo`, as in keepAsWaited) and left waiting, with no word on the
 * card, is passed over once he asked another in the same Request since: two questions, not one, so words that name none do not stand for both. One with the agent's emoji was not left without a word: it is owed,
 * and the answer of its Request stands for it as for all he wrote there before. `t` itself where there is none. Pure.
 */
export function leftBefore<T extends Pick<RequestThread, 'messages'>>(t: T, readTo: string | undefined, at: string): T {
  const his = t.messages as unknown as readonly His[], read = (m: His): boolean => reachedAt(m) <= readTo!;
  if (!readTo || !eachMessageRead() || (t as unknown as Status5Thread).closed || his.every(read)) return t;
  const waits = new Set(waitsOnceBack(t as unknown as RequestThread, his.map((m) => m.id))), of = askedTogether(asItWaits(t) as unknown as RequestThread);
  const newer = his.filter((m) => waits.has(m.id) && !read(m)), since = new Set(newer.map((m) => of.get(m.id))), numbers = new Set(newer.map(numberOf));
  // Those of one number stay one question.
  const left = (m: His): boolean => waits.has(m.id) && read(m) && !m.passedAt && !m.reactions?.length && since.has(of.get(m.id)) && !numbers.has(numberOf(m));
  return his.some(left) ? { ...t, messages: his.map((m) => (left(m) ? { ...m, ownAnswer: true as const, passedAt: at } : m)) } as unknown as T : t;
}

/** The same noted on `e`, for a write that files such words; answers `before` so. */
export function noteLeft<T extends Pick<RequestThread, 'messages'>>(e: Changing, before: T, readTo: string | undefined, at: string): T {
  const left = leftBefore(before, readTo, at), had = new Map(before.messages.map((m) => [m.id, m]));
  if (left === before) return before;
  const its = new Set(left.messages.flatMap((m) => (m === had.get(m.id) ? [] : [m.id])));
  e.msgs.forEach((m, i) => { if (its.has(m.id) && !(m as His).passedAt) e.setMessage(i, { ownAnswer: true, passedAt: at }); });
  return left;
}

/**
 * Whether each of his messages `waits` is what he added to his choice `pick`: sent after it, in the Request it was pressed in, and on no other
 * question there. Two things to answer else, and a reply that names neither would leave the card in progress for good after he
 * picks and adds a sentence. What he asked there before the choice, or in the box of other words, is a question of its own. Pure.
 */
function addedTo(t: RequestThread, pick: His & Picked, waits: readonly (His & Picked)[]): boolean {
  const ask = answeredAsk(pick);
  if (!ask) return false;
  // As the card draws them, so that a question kept under the first post is in a Request too.
  const its = drawnRequests(t).find((r) => r.ids.includes(pick.id)), names = new Set([t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => r.askId === ask).map((r) => r.name));
  // A box may hold the question and words beside it: written on both, it is on the question.
  const elsewhere = (m: His & Picked): boolean => { const on = (m.reReplies ?? []).filter((n) => n !== NO_REPLY); return (answeredAsk(m) ?? ask) !== ask || (on.length > 0 && !on.some((n) => names.has(n))); };
  return !!its && waits.every((m) => its.ids.includes(m.id) && reachedAt(m) >= reachedAt(pick) && !elsewhere(m));
}

/** He pressed a choice the agent has read, a letter's too (which pickedOf leaves to the letter), and nothing the agent said on the thread, more than "on it", came after it; `waits`, his messages that wait, are not all words he added to it. Pure. */
function pickSaidNothing(t: RequestThread, waits: readonly His[]): boolean {
  const picks = new Set([...pickedOf(t as unknown as Status5Thread), ...(t.messages as unknown as ReadonlyArray<His & { via?: string; picked?: true }>).flatMap((m) => (m.via === 'letter' && m.picked ? [m.id] : []))]);
  if (!picks.size) return false;
  const said = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).filter((r) => !isTold(r) && !r.mergeOf && (r as { by?: string }).by !== 'human').map((r) => r.at).sort().pop() ?? '';
  return (t.messages as unknown as readonly His[]).some((m) => picks.has(m.id) && !unreadByNode(m as never) && reachedAt(m) >= said && !addedTo(t, m, waits));
}

/** What an answer naming none stands for on `t`, as `t` was before it; null: no Request the rule is for waits, so it goes where it went. `onPress`: it is known to be said to a choice he pressed. `none`: it is for no question, whatever waits. */
export function unnamedAnswer(t: RequestThread, onPress = false, none = false): UnnamedAnswer | null {
  const { own, before } = waitingOn(t);
  if (!own.length) return null;
  return own.length === 1 && !onPress && !none && !pickSaidNothing(t, own[0]!) ? { to: own[0]!.map((m) => m.id), which: [] } : { to: none ? [] : before, which: own.map(asWaiting) };
}

/** When the agent was last told of Requests that wait on `t`, '' for never. `since`: what the same turn's end told a moment ago is left out, for it is said again, whole, in that one's place. */
export const toldAt = (t: RequestThread, since?: string): string => [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies))
  .flatMap((r) => (r.othersWaited && !(since && r.othersWaited >= since) ? [r.othersWaited] : [])).sort().pop() ?? '';

/** The Requests that wait on the agent now. `told` (toldAt): those that waited then are left out, for each is told once. `apart`: each number by itself, as an answer to one named message leaves them (notePassed). */
export function stillWaiting(t: RequestThread, told = '', apart = false): WaitingRequest[] {
  const { own, away } = waitingOn(t);
  if (!own.length || away) return [];
  const each = apart ? own.flatMap((ms) => [...new Set(ms.map(numberOf))].map((no) => ms.filter((m) => numberOf(m) === no))) : own;
  return each.filter((ms) => reachedAt(ms[ms.length - 1]!) > told).map(asWaiting);
}

/** What a write says of the Requests that wait: its words answer none of them (`none`), ask him again over them (`asked`), went under those (`on`), stood there before and were not filed again (`again`), or an emoji of a turn of no words settled none of them (`idle`). */
export interface WaitingSaid { which: WaitingRequest[]; how: 'none' | 'asked' | 'again' | 'idle' | { on: number[]; /** How the card stands: a line that says more of them says the same. */ cardIs?: string | undefined } }

/**
 * The line that says the waiting messages ask nothing, to copy: an emoji that names them by id marks each of them, and no other, in any
 * later turn that leaves him no words. Pure.
 */
function reactIt(thread: string, which: readonly WaitingRequest[]): string {
  const ids = which.flatMap((w) => (w.id ? [w.id] : []));
  return ids.length < which.length ? 'react to it.' : `end a turn of no words with <walnut-card thread="${thread}" react="\u{1F44D}" request="${ids.join(' ')}"/>.`;
}

/** The most Requests a line names; the rest are counted. */
const NAMED_MAX = 3;
/** How the agent names a Request, on the line above which its answer stands: by his message's id, which is no other's (request-by-id.ts), else its number. */
export const nameIt = (w: { req?: number; id?: string }): string => `request="${w.id ?? `#${w.req}`}"`;
const all = (nos: readonly WaitingRequest[]): string => nos.slice(0, NAMED_MAX).map((w) => (w.id ? `#${w.req} (${w.id})` : `#${w.req}`)).join(', ') + (nos.length > NAMED_MAX ? ` and ${nos.length - NAMED_MAX} more` : '');
/** How a line says the state a card is in. A decision goes on waiting for him beside one at work. */
const stateWord = (state: string | undefined): string => (state === 'waiting' || state === 'pending' ? 'snoozed' : state === 'working' || state === 'needs' ? 'wip' : 'done');
/**
 * What the write's answer says of the Requests that wait, and the way out, which holds for each and for both: a line's
 * request with the id of the one the words answer. It gives no line to copy: only the agent knows which. 190 to 225 bytes with a thread id, 23 more for each Request over two. Pure.
 */
export function whichText(thread: string, { which, how }: WaitingSaid): string {
  const wait = `${all(which)} ${which.length > 1 ? 'wait' : 'waits'}`;
  const name = 'say them over a line with request="<its id>", one for each.';
  // The line quotes the waiting message, so the agent sees what it passed over.
  if (how === 'asked') return `${thread}: your question is up, and he still waits for an answer to ${which.slice(0, NAMED_MAX).map((w) => `"${w.words}" (${w.id})`).join(', ')}${which.length > NAMED_MAX ? ` and ${which.length - NAMED_MAX} more` : ''}: he reads it as his words being ignored. Answer first, on a card line there with request="<its id>", then ask again what is still open.`;
  if (how === 'none') return `${thread}: ${wait} for an answer; these words name none, so they answer none. If they answer any, ${name}`;
  if (how === 'idle') return `${thread}: ${wait} for an answer; your emoji settled none of it. To answer it, write them over a line with request="<its id>", one for each. If it asks nothing, ${reactIt(thread, which)}`;
  if (how === 'again') return `${thread}: these words were there already and are not filed again; ${wait} for an answer. If they answer it, ${name}`;
  // Never to write them again: a line of no words that names both (answers-too.ts).
  // Of one number, only the message's id tells which waits: the words are said over it.
  if (which.some((w) => w.req !== undefined && !w.node && how.on.includes(w.req))) return `${thread}: these words answer what he asked before; ${wait} for an answer. If they answer it too, ${name}`;
  const [w] = which, too = which.length > 1 ? '<its number>' : w!.node || w!.req === undefined ? w!.id : `#${w!.req}`;
  return `${thread}: these words went to ${all(how.on.map((req) => ({ req })))}; ${wait} for an answer. If they answer ${which.length > 1 ? 'one' : 'it'} too, end with a line there of no words: state="${stateWord(how.cardIs)}" request="#${how.on[0]} ${too}".`;
}

/** Those of his messages `ids` that still wait on `t`, each as its own Request, for a telling that names them (an emoji that settled none of them). Pure. */
export function waitingOf(t: RequestThread, ids: readonly string[]): WaitingRequest[] {
  const waits = new Set(unansweredOf(t as unknown as Status5Thread)), mine = new Set(ids);
  return (t.messages as unknown as readonly His[]).filter((m) => mine.has(m.id) && waits.has(m.id)).map((m) => asWaiting([m]));
}

/** The same as the turn's end tells it (thread-requests-said.ts SaidRefusal). */
export const waitsSaid = (thread: string, w: WaitingSaid) => ({ thread, what: 'answers' as const, text: whichText(thread, w), ...(w.how === 'asked' ? { code: 'asked' as const, his: w.which.flatMap((x) => x.id ?? []) } : { code: 'which' as const }) });

type Told = { thread: string; what: string };
/**
 * A turn's end files its words in two writes, the line's and then its answers': what the later one says of the Requests that
 * wait on a thread it answered (`answered`) takes the place of what the first said, or takes it off. Everything else it refused (`more`) is added. Changes `out`.
 */
export function toldAnew<T extends Told>(out: T[], answered: readonly string[], more: readonly T[]): void {
  if (answered.length) out.splice(0, out.length, ...out.filter((x) => x.what !== 'answers' || !answered.includes(x.thread)));
  out.push(...more);
}

/** Takes off `out` what was told of Requests that wait on a thread where none does once the whole turn is written. Changes `out`. */
export async function dropAnswered<T extends Told>(out: T[], threads: () => Promise<ReadonlyArray<RequestThread & { id: string }>>): Promise<void> {
  const now = new Map((await threads()).map((t) => [t.id, t]));
  const waits = (id: string): boolean => { const t = now.get(id); return !t || stillWaiting(t).length > 0; };
  out.splice(0, out.length, ...out.filter((x) => x.what !== 'answers' || waits(x.thread)));
}
