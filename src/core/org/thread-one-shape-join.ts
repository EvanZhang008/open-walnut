/**
 * A step of the one change of older threads (thread-one-shape.ts), on the thread as stored. Pure.
 *
 * `words_and_decision`: the words of a turn and the decision it put are one message that carries the choices (2026-12-24,
 * the user), as every write stores them now (thread-requests-replies.ts). Which words are a decision's is told by stored
 * facts alone: one write (its chat row or call, or the same time) in one Request; never by how alike they read. The
 * decision is the one that stays: its id, number, name, time and choice, with both texts, a paragraph both say once.
 *  - It waits on him: it waits as before, and words he had not read are read with it. Words he pressed on stay their own.
 *  - He chose: his choice stays. Words he never pressed on stay a message of their own.
 *  - It ended with no choice of his: words with a question that is over, as unread or as read as they were.
 * What would change anything else he has to do, or is named by another message, stays two. All that stay two are named.
 */
import { hisOwnAct, isTold, requestsOf, standingAsk, type RequestThread, type ThreadReply } from './thread-requests.js';
import { sameWrite, wordsThenAsk } from './thread-requests-replies.js';
import { countThread, isRaw, refOf, repliesIn, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { standsIn } from './thread-text-stands.js';
import type { OrgThread } from './threads-model.js';

export type ReadBy = (kept: unknown) => OrgThread | undefined;
/** Why words and a decision of one write stay two. */
export const STAY_TWO = ['he chose, and never pressed on the words', 'he pressed on the words, and the decision waits', 'they stand in different Requests', 'they came by different merges', 'another message names the words', 'it would change what he has to do'] as const;
/** The merge that brought a message here: what he had read by then is told by it, so it is never mixed with another's. */
const mergeOf = (h: Raw): string => JSON.stringify([h.mergedFrom ?? null, h.mergedAt ?? null]);
/** Which Request a head and what stands under it are of: the one place this change asks. */
const requestOf = (h: Raw): string => JSON.stringify([h.reqNode ?? null, h.req ?? h.id ?? null]);
export interface WordsJoined { made: Raw; joined: Joined[]; two: Array<{ reply: string; why: (typeof STAY_TWO)[number] }>; /** Characters both texts said, kept once. */ twice: number }

const isStr = (x: unknown): x is string => typeof x === 'string';
type Said = Raw & ThreadReply;
/** A message of the node as a reader takes it. */
const isSaid = (r: Raw): r is Said => isStr(r.text) && isStr(r.at) && isStr(r.name) && isStr(r.kind);
/** Every id a message of the node names as what it replies to. */
export function namedOn(threads: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  const see = (x: Raw): void => { const to = x.replyTo as { id?: unknown } | undefined; if (isStr(to?.id)) out.add(to.id); };
  for (const t of threads) if (isRaw(t)) withHeads(t, (h) => { see(h); repliesIn(h).forEach(see); return h; });
  return out;
}

const OWED = ['decisions', 'unanswered'] as const;
/** Each decision of `kept` joined with the words it came with. `named`: namedOn its node. */
export function wordsJoined(kept: Raw, read: ReadBy, now: number, named: ReadonlySet<string>): WordsJoined {
  const out: WordsJoined = { made: kept, joined: [], two: [], twice: 0 };
  const all: Array<{ head: Raw; r: Said }> = [], heads: Raw[] = [];
  withHeads(kept, (h) => { heads.push(h); for (const r of repliesIn(h)) if (isSaid(r) && r.from !== 'opener') all.push({ head: h, r }); return h; });
  const asks = all.filter((x) => x.r.kind === 'ask');
  let t = asks.length ? read(kept) : undefined;
  if (!t) return out;
  let counts = countThread(kept, t, now);
  const gone = new Set<Said>();
  // All the words of its write, the last first: a turn may have said more than one thing before it asked.
  while (asks.length) {
    const at = asks.shift()!, { head, r: ask } = at;
    const its = all.filter((x) => x.r.kind !== 'ask' && !!x.r.text.trim() && !gone.has(x.r) && sameWrite(x.r, ask)), here = its.filter((x) => requestOf(x.head) === requestOf(head));
    const from = [...here].filter((x) => !isTold(x.r)).pop() ?? here[here.length - 1];
    const two = (why: (typeof STAY_TWO)[number], of: Said = ask): void => { out.two.push({ reply: refOf(of), why }); };
    if (!from) { if (its.length && !out.joined.some((j) => j.head === head.id && j.into === refOf(ask))) two('they stand in different Requests'); continue; }
    const words = from.r;
    if (mergeOf(from.head) !== mergeOf(head)) { two('they came by different merges', words); continue; }
    const naming = heads.some((h) => Array.isArray(h.reReplies) && h.reReplies.includes(words.name) && !h.reReplies.includes(ask.name))
      || all.some((x) => x.r !== ask && x.r.replaces === words.name && requestOf(x.head) === requestOf(head));
    if (naming || (isStr(words.id) && named.has(words.id))) { two('another message names the words', words); continue; }
    const x = t as unknown as RequestThread;
    const stands = requestsOf(x).some((v) => { const a = standingAsk(v.replies, x); return !!a && a.name === ask.name && a.at === ask.at && a.askId === ask.askId; });
    const told = isTold(words), unread = !told && !words.acted, chose = hisOwnAct(ask.acted?.how);
    if (!stands && chose && unread) { two('he chose, and never pressed on the words', words); continue; }
    if (stands && hisOwnAct(words.acted?.how)) { two('he pressed on the words, and the decision waits', words); continue; }
    // A question that is over adds nothing to do: its words are read as they were.
    const over = !stands && !told && !chose;
    const { told: _told, acted: wordsActed, id: _id, n: _n, was: _was, snoozed, ...rest } = words, { acted: askActed, ...asked } = ask;
    const acted = over ? wordsActed : askActed;
    const one: Raw = { ...rest, ...asked, text: wordsThenAsk(words.text, ask.text), ...(over ? { kind: 'answer', from: words.from, ...(snoozed ? { snoozed } : {}) } : unread ? { from: 'answer' } : {}), ...(acted ? { acted } : {}) };
    const made = withHeads(out.made, (h) => (Array.isArray(h.replies) ? { ...h, replies: h.replies.flatMap((r: unknown) => (r === words ? [] : r === ask ? [one] : [r])) } : h));
    const is = read(made), then = countThread(made, is, now), open = stands && unread;
    if (!is || OWED.some((k) => then[k] !== counts[k]) || then.unread !== counts.unread - (open && !t.closed ? 1 : 0)) { two('it would change what he has to do'); continue; }
    out.made = made; t = is; counts = then; gone.add(words);
    at.r = one as Said;
    if (!over) asks.unshift(at);
    out.joined.push({ head: head.id, into: refOf(ask), from: from.head.id, gone: refOf(words), unread: open });
    out.twice += words.text.length + ask.text.length - (one.text as string).length;
  }
  return out;
}

/** Every paragraph of both texts stands in the one made of them. */
export function textsStand(kept: Raw, made: Raw, joined: readonly Joined[]): boolean {
  const at = (t: Raw, head: unknown, ref: string): string => { let text = ''; withHeads(t, (h) => { if (h.id === head) for (const r of repliesIn(h)) if (refOf(r) === ref) text = String(r.text); return h; }); return text; };
  return joined.every((j) => ([[j.head, j.into], [j.from, j.gone]] as const).every(([head, ref]) => at(kept, head, ref).split(/\n[^\S\n]*\n/).every((p) => !p.trim() || standsIn(p, at(made, j.head, j.into)))));
}
