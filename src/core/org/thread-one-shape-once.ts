/**
 * A step of the one change of older threads (thread-one-shape.ts), on the thread as stored. Pure.
 *
 * `said_once`: words one write stored twice are one message. Which two is told by stored facts: one write (its chat row
 * or call, or the same time), in one Request, brought here by one merge, and the text of one stands whole in the other's
 * (thread-text-stands.ts). The fuller one stays as it is stored, to the letter; the copy goes, and only when the one that
 * stays has all the copy had: an act of his of the same kind, each field. Two he had both to read leave him one to read, and are told
 * (`unread`); nothing else he has to do changes. Words said again by a later write are said again: they stay, and every
 * two that stay are named with why.
 */
import { CUT_MIN, norm, standsIn } from './thread-text-stands.js';
import { hisOwnAct, isTold, type ThreadReply } from './thread-requests.js';
import { cameWith, sameWrite, wasQuestion } from './thread-requests-replies.js';
import { countThread, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { isSaid, mergeOf, messageAt, namesIt, OWED, requestOf, type Placed, type ReadBy, type WordsJoined } from './thread-one-shape-join.js';

export const SAID_TWICE = ['written apart', 'one is the first post', 'they stand in different Requests', 'they came by different merges', 'another message names the copy', 'he acted on the copy alone', 'the copy holds more than its words', 'it would change what he has to do'] as const;
type Why = (typeof SAID_TWICE)[number];

/** What a copy may take with it: how it was stored. Any other field stays unless the message that stays has the same. */
const ITS_OWN: ReadonlySet<string> = new Set(['name', 'id', 'n', 'at', 'filedAt', 'kind', 'told', 'text', 'from', 'sid', 'host', 'msgId', 'write', 'said', 'placed', 'acted', 'was']);
const more = (r: Raw): string[] => Object.keys(r).filter((k) => !ITS_OWN.has(k) && r[k] !== undefined);
const unread = (r: ThreadReply): boolean => !r.acted && !isTold(r);
const his = (r: ThreadReply): boolean => hisOwnAct(r.acted?.how);
/** `r` holds the act `copy` has: the same kind of act, and all that is noted on it (who pressed, his words that asked for it) but its time. */
const hasAct = (r: ThreadReply, copy: ThreadReply): boolean => { const { at: _at, ...act } = copy.acted ?? {}, of = r.acted as Raw | undefined; return Object.entries(act).every(([k, v]) => same(of?.[k], v)); };
/** Of the same words twice, the one that stays: what he acted on, then what he has to read, then the one that holds more. */
const rank = (r: Raw & ThreadReply): number => (his(r) ? 200 : unread(r) ? 100 : 0) + more(r).length;

/** Each message of `kept` that another of the same write says whole, taken out. `named`: namedOn its node. */
export function saidOnce(kept: Raw, read: ReadBy, now: number, named: ReadonlySet<string>): WordsJoined {
  const out: WordsJoined = { made: kept, joined: [], two: [], twice: 0 };
  const all: Array<Placed & { flat: string }> = [], heads: Raw[] = [];
  withHeads(kept, (h) => { heads.push(h); for (const r of repliesIn(h)) if (isSaid(r) && r.text.trim()) all.push({ head: h, r, flat: norm(r.text) }); return h; });
  if (all.length < 2) return out;
  // The fullest first: one that stays for another is never taken out after it.
  const list = [...all].sort((a, b) => b.flat.length - a.flat.length || rank(b.r) - rank(a.r));
  const gone = new Set<Raw>();
  // A later asking keeps the time of the first: two questions are of one write by that only when filed together.
  const questions = all.flatMap((x) => (wasQuestion(x.r) ? [x.r] : []));
  const oneWrite = (a: Placed, b: Placed): boolean => (wasQuestion(a.r) && wasQuestion(b.r) ? cameWith(a.r, b.r, questions) && cameWith(b.r, a.r, questions) : sameWrite(a.r, b.r));
  let t: ReturnType<ReadBy>, counts: ReturnType<typeof countThread> | undefined;
  list.forEach((copy, i) => {
    if (copy.r.from === 'opener') return;
    const start = copy.flat.slice(0, CUT_MIN);
    const holders = list.filter((x, j) => j < i && !gone.has(x.r) && (x.r.kind === 'ask') === (copy.r.kind === 'ask') && (copy.flat.length >= CUT_MIN || oneWrite(x, copy))
      && (x.flat.includes(start) || x.flat.includes(copy.flat)) && standsIn(copy.r.text, x.r.text));
    if (!holders.length) return;
    const why = (x: Placed): Why | null => (x.r.from === 'opener' ? 'one is the first post' : !oneWrite(x, copy) ? 'written apart' : requestOf(x.head) !== requestOf(copy.head) ? 'they stand in different Requests'
      : mergeOf(x.head) !== mergeOf(copy.head) ? 'they came by different merges' : namesIt(copy, x, all, heads, named) ? 'another message names the copy'
        : his(copy.r) && !hasAct(x.r, copy.r) ? 'he acted on the copy alone' : more(copy.r).some((k) => !same(copy.r[k], x.r[k])) ? 'the copy holds more than its words'
          : unread(copy.r) && (!unread(x.r) || (!!x.r.snoozed && !copy.r.snoozed)) ? 'it would change what he has to do' : null);
    const stays = holders.find((x) => !why(x));
    const two = (w: Why): void => { out.two.push({ reply: refOf(copy.r), why: w }); };
    // The nearest to one message says why they are two: one of the same write, if there is one.
    if (!stays) { two(why(holders.find((x) => x.r.from !== 'opener' && oneWrite(x, copy)) ?? holders.find((x) => x.r.from === 'opener') ?? holders[0]!)!); return; }
    t ??= read(kept);
    if (!t) return;
    counts ??= countThread(kept, t, now);
    const made = withHeads(out.made, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.filter((r: unknown) => r !== copy.r) } : h));
    const is = read(made), then = countThread(made, is, now), fewer = counts.unread - then.unread;
    if (!is || OWED.some((k) => then[k] !== counts![k]) || (fewer !== 0 && !(fewer === 1 && unread(copy.r)))) { two('it would change what he has to do'); return; }
    out.made = made; counts = then; gone.add(copy.r);
    out.joined.push({ head: stays.head.id, into: refOf(stays.r), from: copy.head.id, gone: refOf(copy.r), unread: fewer === 1 });
    out.twice += copy.r.text.length + (copy.r.ask?.length ?? 0);
  });
  return out;
}

/** The message that stays is as it was stored, to the letter, and says all the copy said. */
export const copiesStand = (kept: Raw, made: Raw, joined: readonly Joined[]): boolean => joined.every((j) => {
  const [was, is, copy] = [messageAt(kept, j.head, j.into), messageAt(made, j.head, j.into), messageAt(kept, j.from, j.gone)];
  return !!was && !!is && !!copy && same(was, is) && standsIn(String(copy.text), String(is.text));
});
