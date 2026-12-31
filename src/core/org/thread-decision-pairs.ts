/**
 * Step `decision_pairs`: one block of a turn that is stored twice, as a decision and again as an answer beside it, made the one
 * message a write stores now (thread-requests-replies.ts answerWith: a decision that answers his messages names them in `for`).
 * Found by the step itself, by what was stored of the two, never by likeness of words:
 *
 *  - `write`: both name one write or one chat message.
 *  - `moment`: no write is named on one of them, and both have the very time of one turn's end.
 *  - `end`: the same, at most a minute apart. A message names its write since 2026-12-23; before, a card's line stored the decision a
 *    second or so after the end of its turn, whose answer has the time of the chat's own row.
 *  - `turn`: a thread_update put the decision and the turn's end filed the answer, so each names its own door. One session said both,
 *    the answer is to what he had asked before the decision was put, and he asked nothing else on the card in between (his
 *    choice, or his words on that decision, may be: he often answers before the turn ends). Where the decision does not name the
 *    call that put it, that is no proof: the pair stays and is named (`unproven`).
 *
 * That says the two came from one turn, which may have said more than one block, so they are joined only when their words are the same to
 * the letter or one holds the other whole. Two other blocks are two messages, and are named (`other_words`; never for `turn`, where
 * nothing says the two belong together but their words).
 *
 * One decision stored twice in one write or at one time, with an id each (2026-12-29: the question of a report was put in one write and got
 * its id in the next), is one too, by `write` or `moment` and the very same words and question. The one he answered stays, else the one that
 * waits, else the one stored last, with what the other says of who wrote it. Of their two ids the one that his choice, the report or the
 * card itself names is kept.
 *
 * A decision and any other message of its card that hold the same words, the first post too, are never passed by in silence: with none
 * of these proofs they stay, named with how far apart they are and what speaks against it (`lacks`).
 *
 * The decision stays: its id, time, place, choices, his pick and his read mark. It takes the longer of the two texts, and the numbers of
 * his messages the answer was to. Nothing else he sees may change, now or after the next ordinary write; only an answer that stood
 * unread beside its own decision is one less to read. Any other pair stays and is named with why. Pure.
 */
import { isCallId } from '../../lib/op-call-id.js';
import { answerMark } from './answer-mark.js';
import { askSaidKey } from './ask-in-words.js';
import { sameDoor, sameEnd, twoTurns, type FromWrite } from './one-reply.js';
import { isPointerThread, requestKey, requestsOf } from './thread-requests.js';
import { unansweredOf, type Status5Thread } from './thread-status5.js';
import { withIdsOf } from './thread-message-fields.js';
import { opened, outlastsNextWrite, seenAlike, seesOf, type Sees } from './thread-step-check.js';
import { standsIn } from './thread-text-stands.js';
import { isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { moreThan, namesIt, pressed, unread, type Placed, type ReadBy } from './thread-one-shape-once.js';

export const PAIR_FOUND = ['write', 'moment', 'end', 'turn'] as const;
export type PairFound = (typeof PAIR_FOUND)[number];
export const PAIR_STAYS = ['other_words', 'unproven', 'first_post', 'another_node', 'no_number', 'named', 'holds_more', 'still_to_read', 'other_question', 'would_change', 'next_write'] as const;
type Why = (typeof PAIR_STAYS)[number];
/** What keeps the same words from being one turn's: more than a minute apart, two sessions, two writes, his words in between, no name of the call that put the decision. */
type Lacks = 'time' | 'session' | 'write' | 'his_between' | 'call';
interface Pair { /** The decision, and the answer beside it. */ decision: string; answer: string; found: PairFound }
/** `holds`: the names of the fields the answer has and the decision has not, or otherwise. */
interface Stays { decision: string; answer: string; found: PairFound | 'none'; why: Why; /** Seconds from the decision to the answer. */ apart?: number; lacks?: Lacks[]; holds?: string[] }
export interface PairJoined extends Pair { /** The other is the same decision once more. */ again?: true; /** It waited for his choice too: the one that stays asks for both. */ waited?: true; /** Whose words are kept: the two were the same, or one held the other. */ words: 'same' | 'decision' | 'answer'; /** The answer stood unread beside its decision. */ unread: boolean; /** His other messages the decision names now. */ answers: number[] }
export interface DecisionPairs { made: Raw; done: PairJoined[]; joined: Joined[]; /** Characters kept once. */ characters: number; stays: Stays[] }

const isAsk = (r: Placed['r']): boolean => r.kind === 'ask' || !!r.ask;
/** What a decision holds beside its words: its question, its id and where it stands. */
const OF_ASK = ['ask', 'options', 'choices', 'userKind', 'askId', 'askSaid', 'askIdAlike', 'keptOpen', 'undecided', 'voidWhy'];
/** Of one decision stored twice, whether `x` is the one that stays: the one he answered, the one that waits, the one stored last. */
const standsBefore = (x: Placed['r'], y: Placed['r']): boolean => { const of = (r: Placed['r']): number => (pressed(r) ? 2 : r.acted ? 0 : 1); return of(x) !== of(y) ? of(x) > of(y) : x.filedAt > y.filedAt; };
const text = (r: Placed['r']): string => r.text.trim();
const numbers = (x: unknown): number[] => (Array.isArray(x) ? x.filter((n): n is number => typeof n === 'number') : []);
const holds = (whole: Placed['r'], part: Placed['r']): boolean => text(whole).includes(text(part)) && standsIn(text(part), text(whole));
const wordsOf = (d: Placed['r'], a: Placed['r']): PairJoined['words'] | null => (!text(a) || !text(d) ? null : text(d) === text(a) ? 'same' : holds(d, a) ? 'decision' : holds(a, d) ? 'answer' : null);

function placedOn(t: Raw): { heads: Raw[]; all: Placed[] } {
  const heads: Raw[] = [], all: Placed[] = [];
  withHeads(t, (head) => { heads.push(head); for (const r of repliesIn(head)) all.push({ head, r: r as Placed['r'] }); return head; });
  return { heads, all };
}

/** The write or the chat message it names. */
const named = (r: Placed['r']): string | undefined => (r as FromWrite).write ?? r.msgId;
/** What he said there between the two, but for his answer to this decision: it may have begun a turn of its own. */
const hisBetween = (d: Placed, a: Placed, heads: readonly Raw[]): boolean => {
  const [from, to] = [d.r.at, a.r.at].sort() as [string, string];
  return heads.some((h) => typeof h.req === 'number' && h.from !== 'node' && !h.reactsTo && String(h.at ?? '') > from && String(h.at) <= to && String(h.at) !== d.r.acted?.at);
};
/** What was stored says these two came from one turn. */
function foundBy(d: Placed, a: Placed, heads: readonly Raw[]): PairFound | null {
  if (sameDoor(d.r as FromWrite, a.r as FromWrite)) return 'write';
  if (d.r.sid && a.r.sid && d.r.sid !== a.r.sid) return null;
  if (!(named(d.r) && named(a.r)) && d.r.at === a.r.at) return 'moment';
  if (!(named(d.r) && named(a.r)) && sameEnd(d.r.at, a.r.at) && String(a.head.at ?? '') <= d.r.at && !hisBetween(d, a, heads) && wordsOf(d.r, a.r)) return 'end';
  // One that names a chat message was put by that turn's own end, so another end is another turn.
  if (!d.r.sid || d.r.sid !== a.r.sid || a.r.at < d.r.at || !(named(d.r) === undefined || isCallId(named(d.r)))) return null;
  const asked = String(a.head.at ?? '');
  return asked && asked <= d.r.at && !hisBetween(d, a, heads) && wordsOf(d.r, a.r) ? 'turn' : null;
}
/** What speaks against one turn for two that hold the same words. */
function lacksOf(d: Placed, a: Placed, heads: readonly Raw[]): Lacks[] {
  const x = d.r as FromWrite, y = a.r as FromWrite, on: Array<[Lacks, boolean]> = [
    ['time', !sameEnd(x.at, y.at)], ['session', !!d.r.sid && !!a.r.sid && d.r.sid !== a.r.sid], ['write', twoTurns(x, y) || (!!named(d.r) && !!named(a.r) && !sameDoor(x, y) && !isCallId(named(d.r)))],
    ['his_between', hisBetween(d, a, heads) || String(a.head.at ?? '') > d.r.at], ['call', !named(d.r) && !sameEnd(x.at, y.at)],
  ];
  return on.filter(([, is]) => is).map(([k]) => k);
}

/** What he sees without the message `gone`, which was `less` of what he had to read. */
const withoutIt = (was: Sees, gone: string, less: number, is: Sees): Sees => {
  const { [gone]: _gone, ...words } = was.words;
  return { ...was, words, ...(less && was.thread === 'read' ? { thread: is.thread } : {}) };
};

/** Whether anything stored on `t` but the two themselves holds this very id, whatever the field is called. A turn's mark is no such word: what it filed is found by the one that stays (withIdsOf). */
function namedBeside({ turnWrites: _marks, ...t }: Raw, id: unknown, ...but: readonly Raw[]): boolean {
  const want = typeof id === 'string' ? id.toLowerCase() : '';
  const holds = (x: unknown): boolean => (typeof x === 'string' ? x.toLowerCase() === want : !!x && typeof x === 'object' && !but.includes(x as Raw) && Object.values(x).some(holds));
  return !!want && holds(t);
}
/** A decision's id, with the word on how sure it is. */
const theirId = (r: Raw): Raw => ({ askId: r.askId, ...(r.askIdAlike !== undefined ? { askIdAlike: r.askIdAlike } : {}) });
const without = (r: Placed['r'], k: string): Placed['r'] => Object.fromEntries(Object.entries(r).filter(([x]) => x !== k)) as Placed['r'];

function joinTwo(t: Raw, d: Placed, a: Placed, heads: readonly Raw[], all: readonly Placed[], read: ReadBy, now: number, repliedTo: ReadonlySet<string>, found: PairFound): { made: Raw; joined: Joined; done: Omit<PairJoined, keyof Pair>; characters: number } | { why: Why; holds?: string[] } {
  const kept = wordsOf(d.r, a.r);
  if (a.r.from === 'opener' || d.r.from === 'opener') return { why: 'first_post' };
  if (!kept) return { why: 'other_words' };
  const one = d.head === a.head;
  if (!one && [d, a].some(({ head }) => typeof head.req !== 'number')) return { why: 'no_number' };
  if (!one && (d.head.reqNode ?? '') !== (a.head.reqNode ?? '')) return { why: 'another_node' };
  if (namesIt(a, d, all, heads, repliedTo)) return { why: 'named' };
  // What it holds beside its words, its place and his reading of it, and the decision does not. Of two TL;DRs the decision's stays.
  // `replaces` alone is the store's reading of a slot written again, and both are answers he was given; with `corrects` the agent said the older one was wrong, and that must stay beside it.
  const again = isAsk(a.r), ITS = ['for', 'noAnswer', 'othersWaited', 'byName', 'tldr', ...(a.r.corrects ? [] : ['replaces']), ...(again ? OF_ASK : [])];
  if (again && (kept !== 'same' || !same(a.r.ask, d.r.ask) || !same(a.r.options, d.r.options) || (!!pressed(a.r) && !!pressed(d.r) && !same(a.r.acted!.pick, d.r.acted!.pick)))) return { why: 'other_question' };
  // Something else on the card names the one that goes: his choice or the task's report the decision's id, the report's words the message they stand under.
  // The id that is named is the one that stays; where both are, or the message itself is, the two stay.
  const byIt = again && !same(a.r.askId, d.r.askId) && namedBeside(t, a.r.askId, d.r, a.r), bySelf = again && namedBeside(t, d.r.askId, d.r, a.r);
  if (namedBeside(t, a.r.id, d.r, a.r) || (byIt && bySelf)) return { why: 'named' };
  const more = moreThan(a.r).filter((k) => !ITS.includes(k) && !(k === 'by' && d.r[k] === undefined) && !same(a.r[k], d.r[k]));
  if (more.length) return { why: 'holds_more', holds: more };
  // A question that is over by no act of his says nothing of the words he has not read beside it.
  // Nor does his act on it, of words it did not hold then, or that a later turn may have said: his choice may have begun one, and only the very words tell it from this turn's end.
  // With no write named not even those: the same words said after his choice may be the answer to it.
  if (!again && unread(a.r) && d.r.acted && (!pressed(d.r) || kept === 'answer' || ((found === 'turn' || found === 'end') && kept !== 'same') || (found === 'end' && a.r.at > d.r.acted.at))) return { why: 'still_to_read' };

  const own = d.head.req as number | undefined, to = a.r.noAnswer ? [] : [...numbers(a.r.for), ...(typeof a.head.req === 'number' ? [a.head.req] : [])];
  const answers = [...new Set([...numbers(d.r.for), ...to])].filter((n) => n !== own).sort((x, y) => x - y);
  const { for: _for, noAnswer, askSaid, ...rest } = byIt ? without(d.r, 'askIdAlike') : d.r, words = kept === 'answer' ? a.r.text : d.r.text;
  const stays: Raw = {
    ...rest, text: words, ...(byIt ? theirId(a.r) : {}),
    ...(noAnswer && !to.includes(own as number) ? { noAnswer } : {}),
    // Its words still hold its question: marked for the words as they are now (ask-in-words.ts).
    ...(askSaid !== undefined ? { askSaid: d.r.ask && askSaid === askSaidKey(d.r.ask, d.r.text) ? askSaidKey(d.r.ask, words) : askSaid } : {}),
    ...Object.fromEntries(['by', 'tldr', 'sid', 'host', 'msgId', ...(again ? ['write', 'choices'] : []), ...(one && !again ? ['replaces'] : [])].filter((k) => d.r[k] === undefined && a.r[k] !== undefined).map((k) => [k, a.r[k]])),
    ...(answers.length ? { for: answers } : {}),
  };
  // The answer's words stand in the slot of his message too: marked as filed, or the next write files them there again.
  const asked = new Set(to.map((n) => requestKey(n, a.head.reqNode as string | undefined)));
  const filed = (h: Raw): Raw => (isRaw(h.answer) && !h.answerFiled && (h === a.head || (typeof h.req === 'number' && asked.has(requestKey(h.req, h.reqNode as string | undefined)))) && String(h.answer.text).trim() === text(a.r) ? { ...h, answerFiled: answerMark(h.answer as { at: string; text: string }) } : h);
  const made = withHeads(t, (h) => { const f = filed(h); return h === d.head || h === a.head ? { ...f, replies: (h.replies as unknown[]).filter((r) => r !== a.r).map((r) => (r === d.r ? withIdsOf(stays, [a.r]) : r)) } : f; });

  const [was, is] = [read(t), read(made)];
  if (!was || !is) return { why: 'would_change' };
  let less = false, waited = false;
  // A closed card as it is, and as his reopen would show it.
  for (const [x, y] of [[was, is], ...(was.closed ? [[opened(was), opened(is)]] : [])] as Array<[typeof was, typeof is]>) {
    const [before, after] = [seesOf(x, now), seesOf(y, now)], gone = before.words[String(a.r.id)] === 'read' ? 1 : 0;
    if (!seenAlike(withoutIt(before, String(a.r.id), gone, after), after, before.unread ? gone : 0)) return { why: 'would_change' };
    if (!outlastsNextWrite(x, y, now)) return { why: 'next_write' };
    if (x === was) { less = gone === 1 && !was.closed; waited = before.words[String(a.r.id)] === 'decide' && !was.closed; }
  }
  return { made, joined: { head: d.head.id, into: refOf(d.r), from: a.head.id, gone: refOf(a.r), unread: less }, done: { ...(again ? { again } : {}), ...(waited ? { waited } : {}), words: kept, unread: less, answers }, characters: a.r.text.length + (a.r.ask?.length ?? 0) + d.r.text.length - words.length };
}

/** The pairs of one thread, each made one or named. */
export function decisionPairs(kept: Raw, read: ReadBy, now: number, repliedTo: ReadonlySet<string>): DecisionPairs {
  const out: DecisionPairs = { made: kept, done: [], joined: [], characters: 0, stays: [] }, t = read(kept);
  if (!t || isPointerThread(t)) return out;
  const seen = new Set<string>();
  for (;;) {
    const { heads, all } = placedOn(out.made), asks = all.filter(({ r }) => isAsk(r) && !!r.id);
    const twice = asks.flatMap((d) => asks.filter((a) => a.r !== d.r && standsBefore(d.r, a.r) && !seen.has(`${d.r.id} ${a.r.id}`)).flatMap((a) => { const found = foundBy(d, a, heads); return (found === 'write' || found === 'moment') && text(d.r) === text(a.r) ? [{ d, a, found }] : []; }));
    const next = [...twice, ...asks.flatMap((d) => all.filter((a) => a.r !== d.r && !isAsk(a.r) && !!a.r.id && !seen.has(`${d.r.id} ${a.r.id}`)).flatMap((a) => { const found = foundBy(d, a, heads); return found ? [{ d, a, found }] : []; }))][0];
    if (!next) { out.stays.push(...unproven(heads, all, asks, seen)); return out; }
    const { d, a, found } = next, pair = { decision: String(d.r.id), answer: String(a.r.id), found };
    seen.add(`${d.r.id} ${a.r.id}`);
    const one = found === 'turn' && !named(d.r) ? { why: 'unproven' as const, lacks: ['call' as const], apart: secondsApart(d.r.at, a.r.at) } : joinTwo(out.made, d, a, heads, all, read, now, repliedTo, found);
    if ('why' in one) { out.stays.push({ ...pair, ...one }); continue; }
    out.made = one.made; out.joined.push(one.joined); out.characters += one.characters; out.done.push({ ...pair, ...one.done });
  }
}
const secondsApart = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 1000);

/** What holds a decision's words with nothing stored that says they came from one turn: another message of the node, and a first post that has no message of its own. */
function unproven(heads: readonly Raw[], all: readonly Placed[], asks: readonly Placed[], seen: ReadonlySet<string>): Stays[] {
  const post = heads.find((h) => h.from === 'node' && !all.some((x) => x.head === h && x.r.from === 'opener'));
  const bare = post && typeof post.text === 'string' && post.id ? [{ head: post, r: { id: post.id, at: post.at, text: post.text, from: 'opener', kind: 'update' } as unknown as Placed['r'] }] : [];
  return asks.flatMap((d) => [...all.filter((a) => a.r !== d.r && !!a.r.id && (!isAsk(a.r) || (standsBefore(d.r, a.r) && !standsBefore(a.r, d.r)))), ...bare].filter((a) => !seen.has(`${d.r.id} ${a.r.id}`) && !!wordsOf(d.r, a.r)).map((a): Stays => {
    const found = bare.includes(a) ? foundBy(d, a, heads) : null;
    return { decision: String(d.r.id), answer: String(a.r.id), found: found ?? 'none', why: found ? 'first_post' : 'unproven', apart: secondsApart(d.r.at, a.r.at), lacks: lacksOf(d, a, heads) };
  }));
}

/** Each decision says all its answer said, to the letter, and answers what that answered. */
export function decisionsHold(kept: Raw, made: Raw, done: readonly PairJoined[]): boolean {
  const on = (t: Raw, id: string): Placed | undefined => placedOn(t).all.find(({ r }) => r.id === id);
  return done.every(({ decision, answer }) => {
    const [was, copy, is] = [on(kept, decision), on(kept, answer), on(made, decision)];
    return !!was && !!copy && !!is && !on(made, answer) && [was, copy].every(({ r }) => text(is.r).includes(text(r)))
      && (['ask', 'options', 'choices', 'acted', 'at', 'keptOpen'] as const).every((k) => same(was.r[k], is.r[k])) && [was, copy].some(({ r }) => !!r.askId === !!is.r.askId && same(r.askId, is.r.askId))
      && (copy.r.noAnswer ? [] : [copy.head.req, ...numbers(copy.r.for)]).every((n) => n === is.head.req || numbers(is.r.for).includes(n as number));
  });
}

/**
 * How many Requests of `is` say WIP and did not on `was` though a message in another Request answers them (ThreadRequestView.shared), no message of
 * his there is unanswered, and no question was put in them whose result may be still to come.
 */
export function backToWip(was: Status5Thread | undefined, is: Status5Thread | undefined): number {
  if (!was || !is) return 0;
  const before = new Map(requestsOf(was).map((r) => [r.no === undefined ? r.messageIds[0] : requestKey(r.no, r.node), r.status])), owed = new Set(unansweredOf(is));
  return requestsOf(is).filter((r) => r.status === 'working' && before.get(r.no === undefined ? r.messageIds[0] : requestKey(r.no, r.node)) !== 'working' && !!r.shared?.length && !r.replies.some((x) => x.kind === 'ask') && !r.messageIds.some((id) => owed.has(id))).length;
}

const times = (xs: readonly string[]): Record<string, number> => { const n: Record<string, number> = {}; for (const x of xs) n[x] = (n[x] ?? 0) + 1; return n; };
const listed = <T>(xs: readonly T[]): { count: number; first: T[]; more: number } => ({ count: xs.length, first: xs.slice(0, 50), more: Math.max(0, xs.length - 50) });
type On = { node: string; thread: string };
export interface PairsReport {
  /** Pairs that are one message after it: how many, on how many threads, by what told them, whose words stay, and how many stood unread beside their decision. */
  joined: number; threads: number; /** Of those, one decision stored twice. */ again: number; found: Record<PairFound, number>; words: Record<PairJoined['words'], number>; unread: number;
  /** Pairs that stay two, by why, and the first of them by id. */
  stay: number; why: Partial<Record<Why, number>>;
  pairs: { count: number; first: Array<On & PairJoined>; more: number }; stays: { count: number; first: Array<On & Stays>; more: number };
  /** Of the pairs that stay: how many times each field held one back, and each lack of proof. */
  holds: Record<string, number>; lacks: Record<string, number>;
}
export function pairsReportOf<T extends On>(threads: ReadonlyArray<{ at: T; is: { decided?: DecisionPairs } }>): PairsReport {
  const done = threads.flatMap(({ at, is }) => (is.decided?.done ?? []).map((x) => ({ ...at, ...x }))), stays = threads.flatMap(({ at, is }) => (is.decided?.stays ?? []).map((x) => ({ ...at, ...x })));
  const tally = <K extends string>(keys: readonly K[], of: (k: K) => number): Record<K, number> => Object.fromEntries(keys.map((k) => [k, of(k)])) as Record<K, number>;
  return {
    joined: done.length, again: done.filter((x) => x.again).length, threads: new Set(done.map((x) => `${x.node}/${x.thread}`)).size, found: tally(PAIR_FOUND, (k) => done.filter((x) => x.found === k).length),
    words: tally(['same', 'decision', 'answer'], (k) => done.filter((x) => x.words === k).length), unread: done.filter((x) => x.unread).length,
    stay: stays.length, why: Object.fromEntries(PAIR_STAYS.map((k) => [k, stays.filter((x) => x.why === k).length]).filter(([, n]) => n)), pairs: listed(done), stays: listed(stays), holds: times(stays.flatMap((x) => x.holds ?? [])), lacks: times(stays.flatMap((x) => x.lacks ?? [])),
  };
}
