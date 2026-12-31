/**
 * One answer of the node that is stored twice, under two requests of his, made one message: each pair named one by one,
 * by the ids of the two (step `one_of_two` of thread-one-shape-run.ts). Writes store one answer once since 2026-12-26
 * (thread-requests-replies.ts storedOnce); this is for what was stored before, and it leaves what that rule leaves: the
 * message under the newest of the requests it answers, naming the others in `for`. (Step `said_once` goes over a whole node
 * for two of one Request, and leaves two of different Requests as they are.) One that corrects an answer stays by the answer it
 * corrects, also when the other is under a newer request: `replaces` names a reply of its own request alone, so under any
 * other the wrong answer would read as his current one again.
 *
 * The one that stays keeps its id, name, time and words. It is read as the two were: handled when he pressed on either,
 * else his to read when either was, else as it is. What only the other held of a TL;DR or a writer it takes. Pure.
 *
 * Two of one Request are such a pair when they stand under two lines of his (2026-12-27: a line's own write filed the answer
 * under the newest, its turn's end again under the older). The one under the newest line stays, with the session the other
 * names, and is his to read unless both were read. Said at two turns' ends they are two answers (`two_answers`).
 *
 * Refused, and named with why: one that is not on the thread, two whose words are not the same, a decision, the thread's
 * first post, two under one message of his (`same_request`), of two nodes' numbers, or with none, one that another message names, one
 * whose message that stays was itself corrected since (`corrected`: what he has as current would stand behind a correction), one
 * that holds more than its words (or two that each correct another answer), and a pair that would change anything else he reads, decides or waits for.
 */
import { answerMark } from './answer-mark.js';
import { sameEnd, twoTurns } from './one-reply.js';
import { norm } from './thread-text-stands.js';
import { withIdsOf } from './thread-message-fields.js';
import { requestKey } from './thread-requests.js';
import { status5Of, statusItemsOf, messageStatus, type Status5Thread } from './thread-status5.js';
import { countThread, isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { moreThan, namesIt, pressed, unread, type Placed, type ReadBy } from './thread-one-shape-once.js';

export interface PairItem { thread: string; reply: string; other: string }
export const STAY_TWO = ['not_found', 'not_the_same_words', 'a_decision', 'first_post', 'same_request', 'two_answers', 'another_node', 'no_number', 'named', 'corrected', 'holds_more', 'would_change_more'] as const;
type Why = (typeof STAY_TWO)[number];
export interface OnePair { /** The message that stays, and the one that went into it. */ stays: string; gone: string; /** Of his requests it answers, by number: the one it is under is the last. */ answers: number[]; read: 'unread' | 'handled' }
export interface Pairs { made: Raw; done: OnePair[]; joined: Joined[]; characters: number; /** How many fewer he has to read: two unread are one. */ fewer: number; refused: Array<{ reply: string; other: string; why: Why }> }

export function onePairs(kept: Raw, items: ReadonlyArray<Omit<PairItem, 'thread'>>, read: ReadBy, now: number, named: ReadonlySet<string>): Pairs {
  const out: Pairs = { made: kept, done: [], joined: [], characters: 0, fewer: 0, refused: [] };
  for (const { reply, other } of items) {
    const one = asOne(out.made, reply, other, read, now, named);
    if (typeof one === 'string') { out.refused.push({ reply, other, why: one }); continue; }
    out.made = one.made; out.done.push(one.done); out.joined.push(one.joined); out.characters += one.characters; out.fewer += one.fewer;
  }
  return out;
}

const numbers = (x: unknown): number[] => (Array.isArray(x) ? x.filter((n): n is number => typeof n === 'number') : []);
const keyOf = (h: Raw): string => requestKey(h.req as number, h.reqNode as string | undefined);
/** What each of these is judged by itself, not as a field the other must hold too. */
const JUDGED: ReadonlySet<string> = new Set(['for', 'noAnswer', 'othersWaited', 'byName', 'carried', 'snoozed', 'unread', 'replaces', 'corrects']);
/** What the one that stays takes when it has none. */
const TAKEN = ['by', 'tldr'] as const;
/** The session that said it: a line's own write names none, its turn's end does. */
const FROM = ['sid', 'host', 'msgId'] as const;
/** How far he is with it: pressed by him, his to read now, to read later, handled by another, only telling how the work goes. */
const standing = (r: Placed['r']): number => (pressed(r) ? 4 + pressed(r) : unread(r) ? (r.snoozed ? 3 : 4) : r.told ? 1 : 2);

function asOne(t: Raw, a: string, b: string, read: ReadBy, now: number, named: ReadonlySet<string>): { made: Raw; done: OnePair; joined: Joined; characters: number; fewer: number } | Why {
  const heads: Raw[] = [], all: Placed[] = [];
  withHeads(t, (head) => { heads.push(head); for (const r of repliesIn(head)) all.push({ head, r: r as Placed['r'] }); return head; });
  const [x, y] = [a, b].map((id) => all.find(({ r }) => r.id === id));
  if (!x || !y || x === y) return 'not_found';
  if ([x, y].some(({ r }) => r.kind === 'ask' || r.ask)) return 'a_decision';
  if ([x, y].some(({ r }) => r.from === 'opener')) return 'first_post';
  if (!norm(x.r.text) || norm(x.r.text) !== norm(y.r.text)) return 'not_the_same_words';
  if ([x, y].some(({ head }) => typeof head.req !== 'number')) return 'no_number';
  if ((x.head.reqNode ?? '') !== (y.head.reqNode ?? '')) return 'another_node';
  if (x.head === y.head) return 'same_request';
  const oneRequest = keyOf(x.head) === keyOf(y.head);
  if (oneRequest && (!sameEnd(x.r.at, y.r.at) || twoTurns(x.r, y.r))) return 'two_answers';

  // One that answers none of his says nothing of the request it is under.
  const place = ({ head, r }: Placed): number => (r.noAnswer ? 0 : heads.length) + (oneRequest ? heads.indexOf(head) : heads.findIndex((h) => typeof h.req === 'number' && keyOf(h) === keyOf(head)));
  // A name no reply of its request has now says nothing.
  const corrects = ({ head, r }: Placed): boolean => r.replaces !== undefined && all.some((o) => o.r !== r && o.r.name === r.replaces && typeof o.head.req === 'number' && keyOf(o.head) === keyOf(head));
  const [newest, older] = place(x) > place(y) ? [x, y] : [y, x];
  const [stay, gone] = corrects(older) && !corrects(newest) && !older.r.noAnswer === !newest.r.noAnswer ? [older, newest] : [newest, older];
  if (namesIt(gone, stay, all, heads, named)) return 'named';
  if (all.some((o) => corrects(o) && o.r.replaces === stay.r.name && keyOf(o.head) === keyOf(stay.head))) return 'corrected';
  if (corrects(gone) || moreThan(gone.r).some((k) => !JUDGED.has(k) && !((TAKEN as readonly string[]).includes(k) && stay.r[k] === undefined) && !same(gone.r[k], stay.r[k]))) return 'holds_more';

  const as = oneRequest ? (unread(gone.r) && !unread(stay.r) ? gone : stay) : standing(gone.r) > standing(stay.r) ? gone : stay;
  const others = [...new Set([...numbers(stay.r.for), ...(gone.r.noAnswer ? [] : [...numbers(gone.r.for), gone.head.req as number])])].filter((n) => n !== stay.head.req).sort((m, n) => m - n);
  const { for: _for, told: _told, acted: _acted, snoozed: _snoozed, unread: _unread, carried: _carried, ...rest } = stay.r;
  const one: Raw = {
    ...rest,
    kind: !as.r.told && [stay, gone].some(({ r }) => r.kind === 'answer') ? 'answer' : as.r.kind,
    ...Object.fromEntries(['told', 'acted', 'snoozed', 'unread'].filter((k) => as.r[k] !== undefined).map((k) => [k, as.r[k]])),
    ...Object.fromEntries([...TAKEN, ...(oneRequest ? FROM : [])].filter((k) => stay.r[k] === undefined && gone.r[k] !== undefined).map((k) => [k, gone.r[k]])),
    // The Undo that takes a merge's words off again takes this one only when both were that merge's.
    ...(stay.r.carried !== undefined && same(stay.r.carried, gone.r.carried) ? { carried: stay.r.carried } : {}),
    ...(others.length ? { for: others } : {}),
  };
  // Its words stand in the answer slot of his message too: marked as filed, or the next write files them there again.
  const filed = (h: Raw): Raw => (keyOf(h) === keyOf(gone.head) && isRaw(h.answer) && !h.answerFiled && norm(String(h.answer.text)) === norm(gone.r.text) ? { ...h, answerFiled: answerMark(h.answer as { at: string; text: string }) } : h);
  const made = withHeads(t, (h) => {
    if (h !== stay.head && h !== gone.head) return filed(h);
    const replies = (h.replies as unknown[]).filter((r) => r !== gone.r).map((r) => (r === stay.r ? withIdsOf(one, [gone.r]) : r));
    // The older reading has the answer in the slot of his message read by a mark there.
    return { ...filed(h), replies, ...(h === stay.head && as === gone && gone.r.acted && gone.head.readAt && !h.readAt ? { readAt: gone.head.readAt } : {}) };
  });

  const [was, is] = [read(t), read(made)];
  if (!was || !is) return 'would_change_more';
  const [before, after] = [countThread(t, was, now), countThread(made, is, now)], fewer = before.unread - after.unread;
  const unreadOf = [stay, gone].filter(({ r }) => unread(r)).length;
  if (fewer !== (was.closed ? 0 : unreadOf - (unread(as.r) ? 1 : 0)) || after.decisions !== before.decisions || after.unanswered !== before.unanswered
    || !same(restOf(was, [a, b], now), restOf(is, [a, b], now))) return 'would_change_more';
  return {
    made, fewer, characters: gone.r.text.length,
    joined: { head: stay.head.id, into: refOf(stay.r), from: gone.head.id, gone: refOf(gone.r), unread: fewer === 1 },
    done: { stays: String(stay.r.id), gone: String(gone.r.id), answers: [...others, ...(one.noAnswer ? [] : [stay.head.req as number])], read: unread(as.r) ? 'unread' : 'handled' },
  };
}

/** How every other message of the node reads, where the card stands, and which of his questions wait. */
function restOf(t: unknown, pair: readonly string[], now: number): unknown {
  const s = status5Of(t as Status5Thread, now);
  return [[...(s.unanswered ?? [])].sort(), statusItemsOf(t as Status5Thread).filter((x) => x.item.author === 'node' && !pair.includes(x.key ?? '')).map((x) => [x.key ?? x.boxes?.at(-1), messageStatus(x.item, now)])];
}

/** The message that stays says all the other said, and every request the two answered is on it. */
export const pairsStand = (kept: Raw, made: Raw, done: readonly OnePair[]): boolean => done.every(({ stays, gone, answers }) => {
  const at = (t: Raw, id: string): { r: Raw; no: unknown } | undefined => { let out: { r: Raw; no: unknown } | undefined; withHeads(t, (h) => { const r = repliesIn(h).find((x) => x.id === id); if (r) out = { r, no: h.req }; return h; }); return out; };
  const [was, is, copy] = [at(kept, stays), at(made, stays), at(kept, gone)];
  return !!was && !!is && !!copy && !at(made, gone) && was.r.text === is.r.text && norm(String(copy.r.text)) === norm(String(is.r.text))
    && [...(copy.r.noAnswer ? [] : [copy.no, ...numbers(copy.r.for)]), ...(was.r.noAnswer ? [] : [was.no])].every((n) => answers.includes(n as number));
});
