/**
 * Steps `waiting_wordings` and `older_wordings`: what a question said before, stored as messages of its own beside it, goes into the
 * list of the ONE message that asks it, the newest one (ask-wordings.ts), text and time. Writes store it so since 2026-12-29. Which
 * question a message is of is told by the decision's id it was stored with, never by its words:
 *
 *  - `report`: words a task's report said under the question (`stoodUnder`, `explains`), older than the question's newest asking.
 *  - `asked_again`: the question itself, asked again since under its id. A question line or choices that were others then go into the
 *    list with the text.
 *
 * `waiting_wordings` takes those alone that he has not read or that still ask him, so the newest is all that waits for him on a card;
 * `older_wordings` takes the ones he is through with too. Neither deletes a text.
 *
 * A message stays, named with why, that he acted on, replied to or marked unread himself, that came to him as an answer he never acted
 * on, or is the first asking under a message of his that told him nothing else (it may hold a result the newest words do not say), whose question no message asks, that a report said after the question and he
 * has not read, that is the first post, that another message names, that the decision's box opens (ask-earlier.ts), and one that waits
 * while the newest asking is over. Nothing else he sees changes, now or after the next ordinary write
 * (thread-step-check.ts). Pure.
 */
import { earlierAsksOf } from './ask-earlier.js';
import { toldAlone, validWordings, withWordings, wordingOf } from './ask-wordings.js';
import type { AskWording } from './thread-reply-fields.js';
import { carriesWords, decisionSettled, hisOwnAct, isAnswerToHim, isPointerThread, replyPlace } from './thread-requests.js';
import { isRaw, refOf, repliesIn, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { namesIt, type Placed, type ReadBy } from './thread-one-shape-once.js';
import { opened, outlastsNextWrite, seenAlike, seesOf } from './thread-step-check.js';
import { personsReply } from './thread-answer-facts.js';
import { norm, standsIn } from './thread-text-stands.js';

export const WORDING_FOUND = ['report', 'asked_again'] as const;
type Found = (typeof WORDING_FOUND)[number];
export const WORDING_STAYS = ['his_act', 'an_answer', 'no_question', 'question_over', 'newer_words', 'first_post', 'named', 'shown_earlier', 'would_change', 'next_write'] as const;
type Why = (typeof WORDING_STAYS)[number];
/** How he stood to it: not read yet, still asked by it, or through with it. */
type Was = 'unread' | 'asks' | 'read';
/** `reply` is what `question` said before. */
interface Older { question: string; reply: string; found: Found; was: Was; characters: number }
interface Stays { reply: string; found: Found; was: Was; why: Why; characters: number }
/** `twice`: characters stored once now that stood twice: a question's line, and a text the message or its list says already. */
export interface OlderWordings { made: Raw; done: Older[]; joined: Joined[]; twice: number; stays: Stays[] }

function placedOn(t: Raw): { heads: Raw[]; all: Placed[] } {
  const heads: Raw[] = [], all: Placed[] = [];
  withHeads(t, (head) => { heads.push(head); for (const r of repliesIn(head)) if (typeof r.text === 'string' && typeof r.at === 'string') all.push({ head, r: r as Placed['r'] }); return head; });
  return { heads, all };
}
const isAsk = (r: Placed['r']): boolean => r.kind === 'ask' && !!r.askId;
/** The newest asking of the question `id`, by when it was filed: a question asked again may keep the time of the first. */
const asking = (all: readonly Placed[], id: string): Placed | undefined => all.filter(({ r }) => isAsk(r) && r.askId === id).reduce<Placed | undefined>((a, b) => (a && a.r.filedAt > b.r.filedAt ? a : b), undefined);
/** By the page's own word for each message; of a closed card as his reopen would show it. */
const wordsOf = (t: Raw, readBy: ReadBy, now: number): Record<string, string> => { const x = readBy(t); return x ? seesOf(opened(x), now).words : {}; };
const WAS: Readonly<Record<string, Was>> = { decide: 'asks', read: 'unread' };

/** What may be an older wording on these, the newest first: one asked again names the one before it. */
function olderOn(all: readonly Placed[]): Array<{ x: Placed; on: Placed | undefined; found: Found }> {
  return all.flatMap((x): Array<{ x: Placed; on: Placed | undefined; found: Found }> => {
    const under = x.r.stoodUnder ?? x.r.explains;
    if (typeof under === 'string') { const on = asking(all, under); return [{ x, on, found: 'report' }]; }
    if (!x.r.askId || (x.r.kind !== 'ask' && x.r.acted)) return [];
    const on = asking(all, x.r.askId);
    return on && on.r !== x.r && x.r.filedAt <= on.r.filedAt ? [{ x, on, found: 'asked_again' }] : [];
  }).sort((a, b) => b.x.r.filedAt.localeCompare(a.x.r.filedAt));
}

/** `t` with the message `x` in the list of `on`. */
function into(t: Raw, x: Placed, on: Placed): { made: Raw; twice: number } {
  const had = validWordings(on.r.wordings) ? on.r.wordings : [], its: AskWording[] = [...(validWordings(x.r.wordings) ? x.r.wordings : []), wordingOf(x.r, on.r)];
  const { replaces, ...rest } = withWordings(on.r, its), stays = { ...rest, ...(replaces !== undefined && !(replaces === x.r.name && same(x.head, on.head)) ? { replaces } : {}) } as Placed['r'];
  const size = (ws: readonly AskWording[] | undefined): number => (ws ?? []).reduce((n, w) => n + w.text.length + (w.ask?.length ?? 0), 0);
  const made = withHeads(t, (h) => {
    if (!Array.isArray(h.replies) || (h !== x.head && h !== on.head)) return h;
    // Its name is given to no other message (thread-requests-edit.ts drop).
    const gone = h === x.head ? { namedTo: Math.max(typeof h.namedTo === 'number' ? h.namedTo : 0, replyPlace(x.r.name)) } : {};
    return { ...h, ...gone, replies: h.replies.filter((r) => r !== x.r).map((r) => (r === on.r ? stays : r)) };
  });
  return { made, twice: size(had) + size(its) - size(stays.wordings) + (x.r.ask?.length ?? 0) };
}
const same = (a: Raw, b: Raw): boolean => a.req === b.req && a.reqNode === b.reqNode;

/** The asking `x` is all he was told under his message, before its question was asked there again. */
const answersThere = (x: Placed, all: readonly Placed[]): boolean => x.head.via !== undefined && personsReply(x.head as Parameters<typeof personsReply>[0])
  && toldAlone(x.r as never, all.flatMap((y) => (y.head === x.head && y.r !== x.r && !(((y.r.askId ?? y.r.stoodUnder ?? y.r.explains) === x.r.askId) && y.r.filedAt > x.r.filedAt) ? [y.r as never] : [])));

/** Why `x` stays, by what is stored of it. */
function staysFor(x: Placed, on: Placed | undefined, was: Was, all: readonly Placed[], heads: readonly Raw[], named: ReadonlySet<string>): Why | null {
  if (x.r.from === 'opener') return 'first_post';
  if (x.r.unread?.by === 'human' || (x.r.acted && hisOwnAct(x.r.acted.how) && !x.r.unread)) return 'his_act';
  if (!on) return 'no_question';
  // Said after the question, and still his to read: newer than what its message says.
  if ((x.r.explains || (x.r.stoodUnder && was !== 'read')) && x.r.at >= on.r.filedAt) return 'newer_words';
  // One he never acted on, though the page asks him for the newest alone.
  if ((was !== 'read' || !x.r.acted) && (x.r.kind !== 'ask' ? isAnswerToHim(x.r) && !x.r.explains : carriesWords(x.r)) && !standsIn(x.r.text, on.r.text)) return 'an_answer';
  // The first asking under a message of his, which told him nothing else: its words may answer him, and he has not read them.
  if (was !== 'read' && isAsk(x.r) && answersThere(x, all) && !standsIn(x.r.text, on.r.text)) return 'an_answer';
  // The page asks him by the newest alone, so an older one that is not over may read as nothing there.
  if ((was !== 'read' || (x.r.kind === 'ask' && !decisionSettled(x.r))) && decisionSettled(on.r)) return 'question_over';
  return namesIt(x, on, all, heads, named) ? 'named' : null;
}
/** What he sees is the same without it, but that it waits for him no more, now and after the next write, of a closed card as his reopen shows it too. */
function unseen(kept: Raw, made: Raw, id: string, readBy: ReadBy, now: number): Why | null {
  const [was, is] = [readBy(kept), readBy(made)];
  if (!was || !is) return 'would_change';
  // The decision's box opens it: he wrote between the two, or it answered him and he never read it.
  if (earlierAsksOf(opened(was)).length !== earlierAsksOf(opened(is)).length) return 'shown_earlier';
  for (const [a, b] of [[was, is], ...(was.closed ? [[opened(was), opened(is)]] : [])] as Array<[typeof was, typeof is]>) {
    const before = seesOf(a, now), after = seesOf(b, now), { [id]: word, ...words } = before.words, less = word === 'read' ? 1 : 0;
    if (!seenAlike({ ...before, words, ...(less && before.thread === 'read' ? { thread: after.thread } : {}) }, after, before.unread ? less : 0)) return 'would_change';
    if (!outlastsNextWrite(a, b, now)) return 'next_write';
  }
  return null;
}

/** Each older wording of one thread in its question's list, or named with why it stays. `waiting`: of those alone that he has not read or that still ask him. */
export function olderWordings(kept: Raw, readBy: ReadBy, now: number, named: ReadonlySet<string>, waiting = false): OlderWordings {
  const out: OlderWordings = { made: kept, done: [], joined: [], twice: 0, stays: [] }, t = readBy(kept);
  if (!t || isPointerThread(t)) return out;
  const seen = new Set<string>();
  for (;;) {
    const { heads, all } = placedOn(out.made), next = olderOn(all).find(({ x }) => !seen.has(refOf(x.r)));
    if (!next) return out;
    const { x, on, found } = next, reply = refOf(x.r), was = WAS[wordsOf(out.made, readBy, now)[reply] ?? ''] ?? 'read', of = { reply, found, was, characters: x.r.text.length };
    seen.add(reply);
    if (waiting && was === 'read') continue;
    const stays = staysFor(x, on, was, all, heads, named), one = stays || !on ? null : into(out.made, x, on);
    const why = stays ?? unseen(out.made, one!.made, reply, readBy, now);
    if (why) { out.stays.push({ ...of, why }); continue; }
    out.made = one!.made; out.twice += one!.twice;
    out.joined.push({ head: on!.head.id, into: refOf(on!.r), from: x.head.id, gone: reply, unread: was === 'unread' && !t.closed });
    out.done.push({ question: refOf(on!.r), ...of });
  }
}

/** Every text that went stands in the message it was a wording of, in its list or in its words, with its time in the list. */
export function wordingsHold(kept: Raw, made: Raw, done: readonly Older[]): boolean {
  const by = (t: Raw): Map<string, Raw> => new Map(placedOn(t).all.map(({ r }) => [refOf(r), r]));
  const [was, is] = [by(kept), by(made)];
  return done.every(({ question, reply }) => {
    const x = was.get(reply), q = is.get(question), list = isRaw(q) && validWordings(q.wordings) ? q.wordings : [];
    const kept = (key: 'tldr' | 'choices' | 'options'): boolean => [q, ...list].some((w) => JSON.stringify((w as Raw)[key]) === JSON.stringify(x![key]));
    return !!x && !!q && !is.has(reply) && (!x.tldr || kept('tldr')) && (!(x.choices as unknown[] | undefined)?.length || kept('choices')) && (!(x.options as unknown[] | undefined)?.length || kept('options')) && (list.some((w) => norm(w.text) === norm(String(x.text))) || standsIn(String(x.text), String(q.text)));
  });
}
