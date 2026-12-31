/**
 * A step of the one change of older threads (thread-one-shape.ts), on the thread as stored. Pure.
 *
 * `said_once`: a message of the node whose words another one of the same Request says whole is one said twice, by the one
 * rule (thread-said-twice.ts): the other is the same text or came later, and nothing of his stands between.
 * The fuller one stays as it is stored, to the letter, and with it whether he has read it: an unread copy of words he
 * handled is handled, and two he had both to read leave one (`unread` counts each message he has less to read). All that
 * stay two are named with why. His own messages, and the first post, are never taken for a copy.
 *
 * Of a question put twice the one he acted on stays, else the one filed last, and only when it holds the other's choices.
 */
import { CUT_MIN, norm, standsIn } from './thread-text-stands.js';
import { hisOwnAct, isTold, type ThreadReply } from './thread-requests.js';
import { withIdsOf } from './thread-message-fields.js';
import { wasQuestion } from './thread-requests-replies.js';
import { hisTimes, saidTwice } from './thread-said-twice.js';
import { countThread, isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import type { OrgThread } from './threads-model.js';

export type ReadBy = (kept: unknown) => OrgThread | undefined;
/** The merge that brought a message here: what he had read by then is told by it, so it is never mixed with another's. */
const mergeOf = (h: Raw): string => JSON.stringify([h.mergedFrom ?? null, h.mergedAt ?? null]);
/** Which Request a head and what stands under it are of: the one place this change asks. */
const requestOf = (h: Raw): string => JSON.stringify([h.reqNode ?? null, h.req ?? h.id ?? null]);
export interface WordsJoined { made: Raw; joined: Joined[]; two: Array<{ reply: string; why: string; question?: true }>; /** Characters both texts said, kept once. */ twice: number }

const isStr = (x: unknown): x is string => typeof x === 'string';
type Said = Raw & ThreadReply;
/** A message of the node, and the message of his (or first post) it stands under. */
export interface Placed { head: Raw; r: Said }
/** A message of the node as a reader takes it. */
const isSaid = (r: Raw): r is Said => isStr(r.text) && isStr(r.at) && isStr(r.name) && isStr(r.kind);
/** Every id a message of the node names as what it replies to. */
export function namedOn(threads: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  const see = (x: Raw): void => { const to = x.replyTo as { id?: unknown } | undefined; if (isStr(to?.id)) out.add(to.id); };
  for (const t of threads) if (isRaw(t)) withHeads(t, (h) => { see(h); repliesIn(h).forEach(see); return h; });
  return out;
}

/** Another message names `r` and not `stays`: by its name under one Request, by its id anywhere on the node (`named`), or by its time. */
export const namesIt = ({ head, r }: Placed, stays: Placed, all: readonly Placed[], heads: readonly Raw[], named: ReadonlySet<string>): boolean =>
  heads.some((h) => Array.isArray(h.reReplies) && h.reReplies.includes(r.name) && !h.reReplies.includes(stays.r.name))
  || all.some((x) => x.r !== stays.r && x.r !== r && ((x.r.replaces === r.name && requestOf(x.head) === requestOf(head)) || (x.r.acted?.in === r.at && stays.r.at !== r.at)))
  || (isStr(r.id) && named.has(r.id));

const OWED = ['decisions', 'unanswered'] as const;

export const SAID_TWICE = ['one is the first post', 'they stand in different Requests', 'they came by different merges', 'his_between', 'short_after_long', 'another message names the copy', 'the copy holds more than its words', 'it would change what he has to do'] as const;
type Why = (typeof SAID_TWICE)[number];

/** What a copy may take with it: how it was stored, and how he read it. Any other field stays unless the message that stays has the same. */
const ITS_OWN: ReadonlySet<string> = new Set(['name', 'id', 'n', 'at', 'filedAt', 'kind', 'told', 'text', 'from', 'sid', 'host', 'msgId', 'write', 'said', 'placed', 'acted', 'was', 'keptOpen', 'tookIds']);
export const moreThan = (r: Raw): string[] => Object.keys(r).filter((k) => !ITS_OWN.has(k) && r[k] !== undefined);
/** What a question holds beside its words: compared by `holdsAsk`, its id by who names it. */
const OF_ASK: ReadonlySet<string> = new Set(['ask', 'options', 'askId']);
type Listed = Placed & { flat: string; on: number };
export const unread = (r: ThreadReply): boolean => !r.acted && !isTold(r);
const his = (r: ThreadReply): boolean => hisOwnAct(r.acted?.how);
/** His own press, marked as such, before an act stored without who did it, before none. */
export const pressed = (r: ThreadReply): number => (his(r) ? (r.acted?.by === 'human' ? 2 : 1) : 0);
/** Of the same words twice, the one that stays: what he acted on, then what he has to read, then the one that holds more. */
const rank = (r: Raw & ThreadReply): number => (his(r) ? 200 * pressed(r) : unread(r) ? 100 : 0) + moreThan(r).length;
const isAsk = (r: ThreadReply): boolean => r.kind === 'ask';
/** The first of the list stay. Fullest first: one that stays for another is never taken out after it. Of the same text: `rank`, a question by his act and then the one filed last. */
const order = (a: Listed, b: Listed): number => Number(isAsk(b.r)) - Number(isAsk(a.r)) || b.flat.length - a.flat.length
  || (isAsk(a.r) ? pressed(b.r) - pressed(a.r) || Date.parse(b.r.filedAt) - Date.parse(a.r.filedAt) : rank(b.r) - rank(a.r)) || b.on - a.on;
/** All a question holds beside its words stands on the other: its line to decide and each of its choices. */
const holdsAsk = (copy: Raw & ThreadReply, stay: Raw & ThreadReply): boolean =>
  (!copy.ask || standsIn(copy.ask, `${stay.ask ?? ''}\n\n${stay.text}`)) && (copy.options ?? []).every((o) => !!stay.options?.includes(o));
/** When it was said. A question asked again keeps the time of the first, so it goes by when it was filed. */
const saidAt = (r: ThreadReply): { text: string; at: string } => ({ text: r.text, at: wasQuestion(r) ? r.filedAt : r.at });

/** Each message of `kept` that another says whole, taken out. `named`: namedOn its node. `only`: of these messages alone, by id. */
export function saidOnce(kept: Raw, read: ReadBy, now: number, named: ReadonlySet<string>, only?: ReadonlySet<unknown>): WordsJoined {
  const out: WordsJoined = { made: kept, joined: [], two: [], twice: 0 };
  const all: Listed[] = [], heads: Raw[] = [];
  withHeads(kept, (h) => { heads.push(h); for (const r of repliesIn(h)) if (isSaid(r) && r.text.trim()) all.push({ head: h, r, flat: norm(r.text), on: heads.length }); return h; });
  if (all.length < 2) return out;
  const times = hisTimes((Array.isArray(kept.messages) ? kept.messages : []).filter(isRaw), all.map((x) => x.r));
  const list = all.filter((x) => !only || only.has(x.r.id)).sort(order);
  const gone = new Set<Raw>();
  const without = (r: Raw): Raw => withHeads(out.made, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.filter((x: unknown) => x !== r) } : h));
  let t: ReturnType<ReadBy>, counts: ReturnType<typeof countThread> | undefined;
  // It took over an earlier asking of its own words: nothing more than the words again.
  const tookItself = (c: Listed): boolean => all.some((x) => x.r !== c.r && x.r.name === c.r.replaces && requestOf(x.head) === requestOf(c.head) && isAsk(x.r) && standsIn(x.r.text, c.r.text));
  list.forEach((copy, i) => {
    if (copy.r.from === 'opener') return;
    const start = copy.flat.slice(0, CUT_MIN), here = (x: Placed): boolean => requestOf(x.head) === requestOf(copy.head);
    // Of another Request only words long enough to be the same by more than chance are told.
    const holders = list.filter((x, j) => !gone.has(x.r) && (isAsk(x.r) === isAsk(copy.r) ? j < i : isAsk(copy.r) && x.r.from === 'opener') && (here(x) || copy.flat.length >= CUT_MIN)
      && (x.flat.includes(start) || x.flat.includes(copy.flat)) && standsIn(copy.r.text, x.r.text));
    if (!holders.length) return;
    const why = (x: Placed): Why | null => {
      if (!here(x)) return 'they stand in different Requests';
      if (x.r.from === 'opener') return 'one is the first post';
      const is = saidTwice(saidAt(copy.r), saidAt(x.r), times);
      if (is === 'his_between' || is === 'short_after_long') return is;
      if (mergeOf(x.head) !== mergeOf(copy.head)) return 'they came by different merges';
      if (namesIt(copy, x, all.filter((y) => !gone.has(y.r)), heads, named)) return 'another message names the copy';
      const asks = isAsk(copy.r), itsId = copy.r.askId;
      // The id his answer goes by: a question the thread, or a message of his, still names is no copy.
      if (asks && itsId && itsId !== x.r.askId && JSON.stringify(without(copy.r)).includes(JSON.stringify(itsId))) return 'another message names the copy';
      if ((asks && !holdsAsk(copy.r, x.r)) || moreThan(copy.r).some((k) => !(asks && (OF_ASK.has(k) || (k === 'replaces' && tookItself(copy)))) && !same(copy.r[k], x.r[k]))) return 'the copy holds more than its words';
      // What he has to read stays to read, unless he handled the fuller one. A decision keeps his answer to it.
      const lost = unread(copy.r) && (unread(x.r) ? !!x.r.snoozed && !copy.r.snoozed : !his(x.r));
      return lost || (asks && his(copy.r) && copy.r.acted!.how !== x.r.acted?.how) ? 'it would change what he has to do' : null;
    };
    const stays = holders.find((x) => !why(x));
    const two = (w: Why): void => { out.two.push({ reply: refOf(copy.r), why: w, ...(isAsk(copy.r) ? { question: true as const } : {}) }); };
    // The nearest to one message says why they are two: one of the same Request, the first post last.
    if (!stays) { two(why(holders.find((x) => here(x) && x.r.from !== 'opener') ?? holders.find(here) ?? holders[0]!)!); return; }
    t ??= read(kept);
    if (!t) return;
    counts ??= countThread(kept, t, now);
    const its = refOf(stays.r);
    const made = withHeads(without(copy.r), (h) => (h.id === stays.head.id && Array.isArray(h.replies) ? { ...h, replies: h.replies.map((r: unknown) => (isRaw(r) && refOf(r) === its ? withIdsOf(r, [copy.r]) : r)) } : h));
    const is = read(made), then = countThread(made, is, now), fewer = counts.unread - then.unread;
    if (!is || OWED.some((k) => then[k] !== counts![k]) || (fewer !== 0 && !(fewer === 1 && unread(copy.r)))) { two('it would change what he has to do'); return; }
    out.made = made; counts = then; gone.add(copy.r);
    out.joined.push({ head: stays.head.id, into: refOf(stays.r), from: copy.head.id, gone: refOf(copy.r), unread: fewer === 1, ...(isAsk(copy.r) ? { question: true as const } : {}) });
    out.twice += copy.r.text.length + (copy.r.ask?.length ?? 0);
  });
  return out;
}

/** The message that stays is as it was stored, to the letter, but for the ids of its copies (withIdsOf), and says all the copy said. */
export const copiesStand = (kept: Raw, made: Raw, joined: readonly Joined[]): boolean => joined.every((j) => {
  const [was, is, copy] = [messageAt(kept, j.head, j.into), messageAt(made, j.head, j.into), messageAt(kept, j.from, j.gone)];
  const copies = joined.filter((x) => x.head === j.head && x.into === j.into).map((x) => messageAt(kept, x.from, x.gone));
  return !!was && !!is && !!copy && same(withIdsOf(was, copies.filter((x) => !!x)), is) && standsIn(String(copy.text), String(is.text));
});
/** The message of the node `ref` names under `head`. */
function messageAt(t: Raw, head: unknown, ref: string): Raw | undefined {
  let out: Raw | undefined;
  withHeads(t, (h) => { if (h.id === head) out = repliesIn(h).find((r) => refOf(r) === ref) ?? out; return h; });
  return out;
}
