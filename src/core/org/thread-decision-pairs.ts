/**
 * Step `decision_pairs`: one block of a turn that is stored twice, as a decision and again as an answer beside it, made the one
 * message a write stores now (thread-requests-replies.ts answerWith: a decision that answers his messages names them in `for`).
 * Found by the step itself, by what was stored of the two, never by likeness of words:
 *
 *  - `write`: both name one write or one chat message.
 *  - `moment`: no write is named on one of them, and both have the very time of one turn's end.
 *  - `turn`: a thread_update put the decision and the turn's end filed the answer, so each names its own door. One session said both,
 *    the answer is to what he had asked before the decision was put, and he asked nothing else on the card in between (his
 *    choice, or his words on that decision, may be: he often answers before the turn ends). Where the decision does not name the
 *    call that put it, that is no proof: the pair stays and is named (`unproven`).
 *
 * That says the two came from one turn, which may have said more than one block, so they are joined only when their words are the same to
 * the letter or one holds the other whole. Two other blocks are two messages, and are named (`other_words`; never for `turn`, where
 * nothing says the two belong together but their words).
 *
 * The decision stays: its id, time, place, choices, his pick and his read mark. It takes the longer of the two texts, and the numbers of
 * his messages the answer was to. Nothing else he sees may change, now or after the next ordinary write; only an answer that stood
 * unread beside its own decision is one less to read. Any other pair stays and is named with why. Pure.
 */
import { isCallId } from '../../lib/op-call-id.js';
import { answerMark } from './answer-mark.js';
import { askSaidKey } from './ask-in-words.js';
import { sameDoor, type FromWrite } from './one-reply.js';
import { isPointerThread, requestKey } from './thread-requests.js';
import { opened, outlastsNextWrite, seenAlike, seesOf, type Sees } from './thread-step-check.js';
import { standsIn } from './thread-text-stands.js';
import { isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { moreThan, namesIt, pressed, unread, type Placed, type ReadBy } from './thread-one-shape-once.js';

export const PAIR_FOUND = ['write', 'moment', 'turn'] as const;
export type PairFound = (typeof PAIR_FOUND)[number];
export const PAIR_STAYS = ['other_words', 'unproven', 'first_post', 'another_node', 'no_number', 'named', 'holds_more', 'still_to_read', 'would_change', 'next_write'] as const;
type Why = (typeof PAIR_STAYS)[number];
interface Pair { /** The decision, and the answer beside it. */ decision: string; answer: string; found: PairFound }
export interface PairJoined extends Pair { /** Whose words are kept: the two were the same, or one held the other. */ words: 'same' | 'decision' | 'answer'; /** The answer stood unread beside its decision. */ unread: boolean; /** His other messages the decision names now. */ answers: number[] }
export interface DecisionPairs { made: Raw; done: PairJoined[]; joined: Joined[]; /** Characters kept once. */ characters: number; stays: Array<Pair & { why: Why }> }

const isAsk = (r: Placed['r']): boolean => r.kind === 'ask' || !!r.ask;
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
/** What was stored says these two came from one turn. */
function foundBy(d: Placed, a: Placed, heads: readonly Raw[]): PairFound | null {
  if (sameDoor(d.r as FromWrite, a.r as FromWrite)) return 'write';
  if (d.r.sid && a.r.sid && d.r.sid !== a.r.sid) return null;
  if (!(named(d.r) && named(a.r)) && d.r.at === a.r.at) return 'moment';
  // One that names a chat message was put by that turn's own end, so another end is another turn.
  if (!d.r.sid || d.r.sid !== a.r.sid || a.r.at < d.r.at || !(named(d.r) === undefined || isCallId(named(d.r)))) return null;
  // What he said there between the two, but for his answer to this decision, may have begun a turn of its own.
  const asked = String(a.head.at ?? ''), between = heads.some((h) => typeof h.req === 'number' && !h.reactsTo && String(h.at ?? '') > d.r.at && String(h.at) <= a.r.at && String(h.at) !== d.r.acted?.at);
  return asked && asked <= d.r.at && !between && wordsOf(d.r, a.r) ? 'turn' : null;
}

/** What he sees without the message `gone`, which was `less` of what he had to read. */
const withoutIt = (was: Sees, gone: string, less: number, is: Sees): Sees => {
  const { [gone]: _gone, ...words } = was.words;
  return { ...was, words, ...(less && was.thread === 'read' ? { thread: is.thread } : {}) };
};

function joinTwo(t: Raw, d: Placed, a: Placed, heads: readonly Raw[], all: readonly Placed[], read: ReadBy, now: number, repliedTo: ReadonlySet<string>, found: PairFound): { made: Raw; joined: Joined; done: Omit<PairJoined, keyof Pair>; characters: number } | Why {
  const kept = wordsOf(d.r, a.r);
  if (a.r.from === 'opener' || d.r.from === 'opener') return 'first_post';
  if (!kept) return 'other_words';
  const one = d.head === a.head;
  if (!one && [d, a].some(({ head }) => typeof head.req !== 'number')) return 'no_number';
  if (!one && (d.head.reqNode ?? '') !== (a.head.reqNode ?? '')) return 'another_node';
  if (namesIt(a, d, all, heads, repliedTo)) return 'named';
  // What it holds beside its words, its place and his reading of it, and the decision does not.
  const ITS = ['for', 'noAnswer', 'othersWaited', 'byName'], TAKEN = ['by', 'tldr'];
  if (moreThan(a.r).some((k) => !ITS.includes(k) && !(TAKEN.includes(k) && d.r[k] === undefined) && !same(a.r[k], d.r[k]))) return 'holds_more';
  // A question that is over by no act of his says nothing of the words he has not read beside it.
  // Nor does his act on it, of words it did not hold then, or that a later turn may have said: his choice may have begun one, and only the very words tell it from this turn's end.
  if (unread(a.r) && d.r.acted && (!pressed(d.r) || kept === 'answer' || (found === 'turn' && kept !== 'same'))) return 'still_to_read';

  const own = d.head.req as number | undefined, to = a.r.noAnswer ? [] : [...numbers(a.r.for), ...(typeof a.head.req === 'number' ? [a.head.req] : [])];
  const answers = [...new Set([...numbers(d.r.for), ...to])].filter((n) => n !== own).sort((x, y) => x - y);
  const { for: _for, noAnswer, askSaid, ...rest } = d.r, words = kept === 'answer' ? a.r.text : d.r.text;
  const stays: Raw = {
    ...rest, text: words,
    ...(noAnswer && !to.includes(own as number) ? { noAnswer } : {}),
    // Its words still hold its question: marked for the words as they are now (ask-in-words.ts).
    ...(askSaid !== undefined ? { askSaid: d.r.ask && askSaid === askSaidKey(d.r.ask, d.r.text) ? askSaidKey(d.r.ask, words) : askSaid } : {}),
    ...Object.fromEntries([...TAKEN, 'sid', 'host', 'msgId'].filter((k) => d.r[k] === undefined && a.r[k] !== undefined).map((k) => [k, a.r[k]])),
    ...(answers.length ? { for: answers } : {}),
  };
  // The answer's words stand in the slot of his message too: marked as filed, or the next write files them there again.
  const asked = new Set(to.map((n) => requestKey(n, a.head.reqNode as string | undefined)));
  const filed = (h: Raw): Raw => (isRaw(h.answer) && !h.answerFiled && (h === a.head || (typeof h.req === 'number' && asked.has(requestKey(h.req, h.reqNode as string | undefined)))) && String(h.answer.text).trim() === text(a.r) ? { ...h, answerFiled: answerMark(h.answer as { at: string; text: string }) } : h);
  const made = withHeads(t, (h) => { const f = filed(h); return h === d.head || h === a.head ? { ...f, replies: (h.replies as unknown[]).filter((r) => r !== a.r).map((r) => (r === d.r ? stays : r)) } : f; });

  const [was, is] = [read(t), read(made)];
  if (!was || !is) return 'would_change';
  let less = false;
  // A closed card as it is, and as his reopen would show it.
  for (const [x, y] of [[was, is], ...(was.closed ? [[opened(was), opened(is)]] : [])] as Array<[typeof was, typeof is]>) {
    const [before, after] = [seesOf(x, now), seesOf(y, now)], gone = before.words[String(a.r.id)] === 'read' ? 1 : 0;
    if (!seenAlike(withoutIt(before, String(a.r.id), gone, after), after, before.unread ? gone : 0)) return 'would_change';
    if (!outlastsNextWrite(x, y, now)) return 'next_write';
    if (x === was) less = gone === 1 && !was.closed;
  }
  return { made, joined: { head: d.head.id, into: refOf(d.r), from: a.head.id, gone: refOf(a.r), unread: less }, done: { words: kept, unread: less, answers }, characters: a.r.text.length + d.r.text.length - words.length };
}

/** The pairs of one thread, each made one or named. */
export function decisionPairs(kept: Raw, read: ReadBy, now: number, repliedTo: ReadonlySet<string>): DecisionPairs {
  const out: DecisionPairs = { made: kept, done: [], joined: [], characters: 0, stays: [] }, t = read(kept);
  if (!t || isPointerThread(t)) return out;
  const seen = new Set<string>();
  for (;;) {
    const { heads, all } = placedOn(out.made), asks = all.filter(({ r }) => isAsk(r) && !!r.id);
    const next = asks.flatMap((d) => all.filter((a) => a.r !== d.r && !isAsk(a.r) && !!a.r.id && !seen.has(`${d.r.id} ${a.r.id}`)).flatMap((a) => { const found = foundBy(d, a, heads); return found ? [{ d, a, found }] : []; }))[0];
    if (!next) return out;
    const { d, a, found } = next, pair = { decision: String(d.r.id), answer: String(a.r.id), found };
    seen.add(`${d.r.id} ${a.r.id}`);
    const one = found === 'turn' && !named(d.r) ? 'unproven' as const : joinTwo(out.made, d, a, heads, all, read, now, repliedTo, found);
    if (typeof one === 'string') { out.stays.push({ ...pair, why: one }); continue; }
    out.made = one.made; out.joined.push(one.joined); out.characters += one.characters; out.done.push({ ...pair, ...one.done });
  }
}

/** Each decision says all its answer said, to the letter, and answers what that answered. */
export function decisionsHold(kept: Raw, made: Raw, done: readonly PairJoined[]): boolean {
  const on = (t: Raw, id: string): Placed | undefined => placedOn(t).all.find(({ r }) => r.id === id);
  return done.every(({ decision, answer }) => {
    const [was, copy, is] = [on(kept, decision), on(kept, answer), on(made, decision)];
    return !!was && !!copy && !!is && !on(made, answer) && [was, copy].every(({ r }) => text(is.r).includes(text(r)))
      && (['ask', 'askId', 'options', 'choices', 'acted', 'at', 'keptOpen'] as const).every((k) => same(was.r[k], is.r[k]))
      && (copy.r.noAnswer ? [] : [copy.head.req, ...numbers(copy.r.for)]).every((n) => n === is.head.req || numbers(is.r.for).includes(n as number));
  });
}

const listed = <T>(xs: readonly T[]): { count: number; first: T[]; more: number } => ({ count: xs.length, first: xs.slice(0, 50), more: Math.max(0, xs.length - 50) });
type On = { node: string; thread: string };
export interface PairsReport {
  /** Pairs that are one message after it: how many, on how many threads, by what told them, whose words stay, and how many stood unread beside their decision. */
  joined: number; threads: number; found: Record<PairFound, number>; words: Record<PairJoined['words'], number>; unread: number;
  /** Pairs that stay two, by why, and the first of them by id. */
  stay: number; why: Partial<Record<Why, number>>;
  pairs: { count: number; first: Array<On & PairJoined>; more: number }; stays: { count: number; first: Array<On & Pair & { why: Why }>; more: number };
}
export function pairsReportOf<T extends On>(threads: ReadonlyArray<{ at: T; is: { decided?: DecisionPairs } }>): PairsReport {
  const done = threads.flatMap(({ at, is }) => (is.decided?.done ?? []).map((x) => ({ ...at, ...x }))), stays = threads.flatMap(({ at, is }) => (is.decided?.stays ?? []).map((x) => ({ ...at, ...x })));
  const tally = <K extends string>(keys: readonly K[], of: (k: K) => number): Record<K, number> => Object.fromEntries(keys.map((k) => [k, of(k)])) as Record<K, number>;
  return {
    joined: done.length, threads: new Set(done.map((x) => `${x.node}/${x.thread}`)).size, found: tally(PAIR_FOUND, (k) => done.filter((x) => x.found === k).length),
    words: tally(['same', 'decision', 'answer'], (k) => done.filter((x) => x.words === k).length), unread: done.filter((x) => x.unread).length,
    stay: stays.length, why: Object.fromEntries(PAIR_STAYS.map((k) => [k, stays.filter((x) => x.why === k).length]).filter(([, n]) => n)), pairs: listed(done), stays: listed(stays),
  };
}
