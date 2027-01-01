/**
 * Writes on a card which stored message each of its words kept outside one is (which-message.ts). Run at the end of every write of the store
 * (thread-requests-write.ts withRequests, threads-store.ts), and at each start over the cards that name none yet (thread-node-steps.ts).
 *
 *  - A write that puts a message's words in such a place says so on the message itself (ThreadReply `putOn`), and the place names it here, by the id it has now.
 *  - Words named before stay named, for as long as they stand and their messages are on the card with the words they had.
 *  - Words nobody named: of a card of before, or written by a version that does not know the field. These alone are told by the old rules
 *    (which-message-words.ts), once: whatever those say is stored, and no reader compares two texts.
 * It closes nothing, marks nothing read and answers nothing: what he has read stays with each message. Pure.
 */
import { newestWords } from './thread-one-wording.js';
import { isPointerThread, replyBox, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';
import { descriptionOf, markedAnswer } from './thread-said.js';
import { summaryUnsaid, type Status5Thread } from './thread-status5.js';
import { decisionMessage, inDecision } from './choice-reads.js';
import { splitEarlier } from './earlier-note.js';
import { idsStored, keepsSummaryAt, messageAt, messagesAt, messagesByName, namesStored, placesOn, POST_PLACE, whichMessageFor, whichMessageOf, storedOf, SUMMARY_PLACE, wordsKept, wordsOnCard, type NamingCard, type WhichMessage } from './which-message.js';
import { holdsSummary, keepersOf, saysHead, sayParts } from './which-message-words.js';

type Card = RequestThread & NamingCard & { last?: string; replyAt?: string };
type Kept = { text: string; at: string; clipped?: boolean };
const answerAt = (t: Card, place: string): Kept | undefined => (place === POST_PLACE ? t.opener as Kept | undefined : markedAnswer((messageAt(t, place) ?? {}) as { answer?: Kept }));

/** A message of the card, with what names it. */
interface On { r: ThreadReply; name: string; under: readonly string[] }
function messagesOn(t: Card): On[] {
  return requestsOf(t).flatMap((v) => v.replies.map((r) => ({
    r, under: v.messageIds.length ? v.messageIds : [POST_PLACE],
    name: v.derived ? (r.from === 'ask' ? SUMMARY_PLACE : v.messageIds.at(-1) ?? POST_PLACE) : r.id ?? replyBox({ req: v.no!, ...(v.node ? { node: v.node } : {}), name: r.name }),
  })));
}
/** The best of several messages that say the same words to name for them comes first: the question he is asked with them (`asks`), one that answers him, then `first`, one of the same time, the newest. */
const byChoice = (on: readonly On[], at: string, asks: ThreadReply | undefined, first: (x: On) => boolean): On[] =>
  on.map((x) => ({ x, rank: (x.r.id && x.r.id === asks?.id ? 8 : 0) + (x.r.noAnswer ? 0 : 4) + (first(x) ? 2 : 0) + (x.r.at === at ? 1 : 0) })).sort((a, b) => b.rank - a.rank || b.x.r.at.localeCompare(a.x.r.at)).map(({ x }) => x);

/** The messages the words at a place of `t` are, by the rules of before. What they read of the card is read once, when they are first asked. */
function oldRulesOf(t: Card): (place: string) => string[] {
  let read: OldRules | undefined;
  return (place) => {
    if (!read) { const now = newestWords(t) as Card, its = messagesOn(now); read = { one: decisionMessage(t as never), now, keepers: keepersOf(its, (x) => x.r), copies: copiesOf(its) }; }
    return byOldRules(t, place, read);
  };
}
interface OldRules { one: ReturnType<typeof decisionMessage>; now: Card; keepers: (kept: Kept) => On[]; copies: ReadonlyMap<string, On> }
const copyKey = (place: string, r: Kept): string => `${place} ${r.at} ${r.text}`;
/** The answers of a card by the place they stand under, their time and their words: the first byChoice names for such words, unless he is asked with them. No card of many messages is gone through for each. */
function copiesOf(on: readonly On[]): ReadonlyMap<string, On> {
  const out = new Map<string, On>();
  for (const x of on) if (!x.r.noAnswer) for (const u of x.under) { const k = copyKey(u, x.r); if (!out.has(k)) out.set(k, x); }
  return out;
}
function byOldRules(t: Card, place: string, { one, now, keepers, copies }: OldRules): string[] {
  if (place !== SUMMARY_PLACE) {
    const kept = answerAt(now, place)!, asked = !!one && inDecision(kept.text, kept.at, [{ id: place }], one), copy = asked ? undefined : copies.get(copyKey(place, kept));
    if (copy) return [copy.name];
    const its = keepers(kept), asks = asked ? one!.reply : undefined;
    const it = byChoice(its, kept.at, asks, (x) => x.under.includes(place))[0];
    return it ? [it.name] : [];
  }
  // A question read from the card's own summary is that summary (messagesAt), only while the card asks it: another message that says it is named first.
  const words = ((t.heldAsk ? t.heldAsk.reply : descriptionOf(t)) ?? ''), its = messagesOn(t), on = byChoice(its.filter((x) => x.name !== SUMMARY_PLACE), t.replyAt ?? '', one?.reply, (x) => !!t.last && x.r.id === t.last);
  const nameOf = new Map(on.map((x) => [x.r, x.name])), all = on.map(({ r }) => r), answers = all.filter((r) => !r.noAnswer);
  for (const some of answers.length < all.length ? [answers, all] : [all]) {
    const whole = some.find((r) => saysHead(words, r)), said = whole ? [whole] : sayParts(words, some);
    if (said.length) return said.map((r) => nameOf.get(r)!);
  }
  return its.length > on.length ? [SUMMARY_PLACE] : [];
}

/** How many times the old rules were asked of words (the guard that no write of today leaves it to them). */
let asked = 0;
export const oldRulesAsked = (): number => asked;

/** What one look at a card tells: the messages each of its places is, which of them stand as they were said before (`kept`), and which the old rules told (`old`). */
interface Told { among: () => string; ids: Map<string, string[]>; on: ReadonlyMap<string, ThreadReply>; kept: ReadonlySet<string>; old: ReadonlySet<string>; summary: WhichMessage }
/**
 * The messages the words at each of `places` are. `was`: the card before this write; a message whose words it changed is looked at again. `again`:
 * every place is, for a step over the cards of before, which puts a message back and says nothing of the words that are it. `others`: what the cards
 * of the node say of their own words, for those a write moves from one to another.
 */
function idsOf(t: Card, was: Card | undefined, again: boolean, places: readonly string[], others?: () => readonly WhichMessage[]): Told {
  const all = messagesOn(t), on = messagesByName(requestsOf(t)), before = was && was !== t ? messagesByName(requestsOf(was)) : undefined;
  const put = new Map<string, On[]>(), kept = new Set<string>(), old = new Set<string>();
  const asWas = (id: string): boolean => !before || before.get(id)?.text === on.get(id)!.text, there = (id: string): boolean => on.has(id) && (!before?.has(id) || asWas(id));
  const its = new Set(placesOn(t)), byRules = oldRulesOf(t);
  for (const x of all) for (const p of new Set(x.r.putOn)) (put.get(p) ?? put.set(p, []).get(p)!).push(x);
  let stood: boolean | undefined;
  const allAsWas = (): boolean => (stood ??= [...on.keys()].every(asWas));
  let here: string | undefined;
  const among = (): string => (here ??= wordsOnCard(t));
  const idsAt = (place: string): string[] => {
    if (!wordsKept(t, place).trim()) return [];
    const now = put.get(place) ?? [], had = again ? undefined : whichMessageOf(t, place);
    // A message read from a place with no number goes by that place, until a write gives it one.
    const said = [...new Set(had?.ids.flatMap((id) => (on.has(id) || id === place || !its.has(id) ? [id] : idsAt(id))) ?? [])];
    /** What was said of these very words elsewhere, its messages on the card. */
    const same = (s: WhichMessage | undefined): s is WhichMessage => !!s?.ids.length && storedOf(s, wordsKept(t, place)) && s.ids.every((id) => there(id) && !its.has(id));
    const stands = said.length > 0 && said.every(there);
    // One that answers none of his leaves the words the message they were, which may be an answer.
    if (now.length && !(stands && now.every((x) => x.r.noAnswer))) return now.map((x) => x.name);
    if (stands) { kept.add(place); return said.map((id) => on.get(id)!.id ?? id); }
    // One step of a write can take the message off and the next put it back: the words are it still.
    const then = before && !again ? whichMessageOf(was!, place) : undefined;
    if (same(then)) { kept.add(place); return [...then.ids]; }
    // Words of their own stand so until a write brings the card a message, or words to one there: that one may be them (an older note filed, a card's words a merge keeps).
    // An Undo puts back what was said of them before a message came that says them: the card it was done on named one.
    // Read from the store, with no card before it: an older version may have filed them since, so they stand while the card says what it said then.
    if (had && !had.ids.length && (before ? !whichMessageOf(was!, place)?.ids.length && allAsWas() : had.among === among())) { kept.add(place); return []; }
    // The first post and its copy among the replies are one message, by one id.
    const post = place === POST_PLACE ? (t.opener as { id?: string } | undefined)?.id : undefined;
    if (post && on.has(post)) return [post];
    // Words this write brought from another card, named there, with their messages (a merge, one taken back).
    const came = place === SUMMARY_PLACE ? others?.().find(same) : undefined;
    if (came) return [...came.ids];
    asked++;
    old.add(place);
    return byRules(place);
  };
  const ids = new Map(places.map((p) => [p, [...new Set(idsAt(p))]]));
  return { among, ids, on, kept, old, summary: whichMessageFor(t, SUMMARY_PLACE, ids.get(SUMMARY_PLACE) ?? []) };
}
/** What is to be stored of each place of `t` (idsOf). */
export function namesOf(t: Card, was?: Card, again = false, others?: () => readonly WhichMessage[]): Map<string, WhichMessage> {
  const { among, ids, on, kept, old, summary } = idsOf(t, was, again, placesOn(t), others), out = new Map<string, WhichMessage>();
  const put = (p: string, s: WhichMessage): unknown => out.set(p, s.ids.length ? s : { ...s, among: among() });
  for (const [p, its] of ids) {
    if (p === SUMMARY_PLACE) { put(p, summary); continue; }
    const alone = whichMessageFor(t, p, its), says = wordsKept(t, p), whole = its.length === 1 && storedOf(alone, on.get(its[0]!)?.text ?? '');
    // What was said of the two texts stands while both do, whatever message has them now. Of new words the ids tell it: one text put in both places, or the whole of a message there and a part of it here.
    const sums = keepsSummaryAt(t, p)
      || (old.has(p) || old.has(SUMMARY_PLACE) ? holdsSummary(wordsKept(t, SUMMARY_PLACE), says)
        : storedOf(summary, splitEarlier(says).head || says) ? 'same' as const : whole && summary.ids.length === 1 && summary.ids[0] === its[0] ? 'part' as const : undefined);
    put(p, sums ? whichMessageFor(t, p, its, sums) : alone);
  }
  return out;
}

const same = (a: WhichMessage | undefined, b: WhichMessage | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);
const withNow = <S extends { whichMessage?: WhichMessage }>(slot: S, s: WhichMessage | undefined): S => { if (same(slot.whichMessage, s)) return slot; const { whichMessage: _was, ...rest } = slot; return { ...rest, ...(s ? { whichMessage: s } : {}) } as S; };
/** `t` with the three places saying what `names` holds of them, and no other; `t` itself when they did. Pure. */
function withNames<T extends object>(t: T, names: ReadonlyMap<string, WhichMessage>): T {
  const { opener: post, messages: its } = t as { opener?: { whichMessage?: WhichMessage }; messages?: ReadonlyArray<{ id?: string; answer?: { whichMessage?: WhichMessage } }> };
  const opener = post && withNow(post, names.get(POST_PLACE)), messages = (its ?? []).map((m) => { const a = m?.answer, b = a && withNow(a, names.get(m.id ?? '')); return b === a ? m : { ...m, answer: b }; });
  const made = withNow(t as T & { whichMessage?: WhichMessage }, names.get(SUMMARY_PLACE));
  return made === t && opener === post && messages.every((m, i) => m === its![i]) ? t : { ...made, ...(opener !== post ? { opener } : {}), ...(its ? { messages } : {}) };
}
/** `t` with each of those places naming its messages. Pure. */
export const named = <T extends object>(t: T, was?: object, again = false, others?: () => readonly WhichMessage[]): T => withNames(t, namesOf(t as unknown as Card, was as Card | undefined, again, others));
/** What each of these cards says its summary is, for a write that moves one's words to another (idsOf `others`); read once, when first asked for. Pure. */
export function summaryNames(cards: readonly object[]): () => readonly WhichMessage[] {
  let names: readonly WhichMessage[] | undefined;
  return () => (names ??= cards.flatMap((t) => whichMessageOf(t as NamingCard, SUMMARY_PLACE) ?? []));
}
/** Every place of `t` says which message it is, for the words it keeps now, or that they are none of what stands on it now: nothing for a step to do. Pure. */
export function isNamed(t: object): boolean {
  if (isPointerThread(t as never)) return true;
  const card = t as NamingCard, on = idsStored(card);
  let among: string | undefined;
  return placesOn(card).every((place) => { const s = whichMessageOf(card, place); return !!s && (s.ids.length ? namesStored(card, place, on) : s.among === (among ??= wordsOnCard(card))); });
}
/** What makes `t`, as it is stored, name its messages; null: it does. Told once: the card it is put on is looked at again only where it says something else by then (thread-old-reads.ts). Pure. */
export function naming<T extends object>(t: T): ((is: T) => T) | null {
  if (isNamed(t)) return null;
  const card = t as unknown as Card, names = namesOf(card), said = wordsOnCard(card), head = wordsKept(card, SUMMARY_PLACE);
  const asRead = (is: NamingCard): boolean => wordsOnCard(is) === said && wordsKept(is, SUMMARY_PLACE) === head;
  return withNames(t, names) === t ? null : (is) => (asRead(is as unknown as NamingCard) ? withNames(is, names) : named(is));
}
/** `kept`, a stored card, with what `read` says of the same card named on it. Pure. */
export const keptNamed = <T extends object>(kept: T, read: object): T => withNames(kept, namesOf(read as Card, undefined, true));
/** `t` with what a write said of its own messages (ThreadReply.putOn) taken off. Pure. */
export function withoutPutOn<T extends object>(t: T): T {
  type Head = { replies?: ThreadReply[] };
  const { opener, messages } = t as { opener?: Head; messages: readonly Head[] }, its = (h: Head | undefined): boolean => !!h?.replies?.some((r) => r.putOn);
  const off = (h: Head): Head => (its(h) ? { ...h, replies: h.replies!.map(({ putOn: _on, ...r }) => r) } : h);
  return its(opener) || messages.some(its) ? { ...t, ...(opener ? { opener: off(opener) } : {}), messages: messages.map(off) } : t;
}
/** `t` as it is stored at the end of a write. Pure. */
export const asNamed = <T extends Card>(t: T, was?: Card, others?: () => readonly WhichMessage[]): T => withoutPutOn(named(t, was, false, others));
/**
 * The file a write makes of `stored`, every thread it changed naming its messages once more: the store puts words on a card before and after its
 * replies are filed too. `read`: what the write read, whose threads, where they stand in it still, it left alone. Pure.
 */
export function namedFile<F extends { threads: ReadonlyArray<{ id: string }> }>(stored: F, read: F, made: F): F {
  const was = new Map(stored.threads.map((t) => [t.id, t])), left = new Set<object>(read.threads);
  const threads = made.threads.map((t) => (left.has(t) || isPointerThread(t as never) ? t : asNamed(t as unknown as Card, was.get(t.id) as unknown as Card) as unknown as typeof t));
  return threads.every((t, i) => t === made.threads[i]) ? made : { ...made, threads };
}
/**
 * What a write read and what it makes of it: each card it changes, or gives its first number, that has a place nobody named yet is named as it was read, and
 * the same words on the changed card say the same. Words the write put there name their message at its end. A card that came whole is named as it came. Pure.
 */
export function namedFirst<F extends { threads: ReadonlyArray<{ id: string; tno?: number; messages: readonly object[] }> }>(cur: F, next: F): { cur: F; next: F } {
  type T = F['threads'][number];
  const read = new Map(cur.threads.map((t) => [t.id, t])), was = new Map<T, T>();
  const all = next.threads.map((t): T => {
    const before = read.get(t.id);
    if (t.tno !== undefined && before === t) return t;
    if (!before) return t.messages.some((m) => (m as { answer?: unknown }).answer) && !isNamed(t) ? named(t) : t;
    const now = isNamed(before) ? before : named(before);
    was.set(before, now);
    if (before === t || isPointerThread(t as never)) return before === t ? now : t;
    const its = (p: string): WhichMessage | undefined => whichMessageOf(t as NamingCard, p) ?? (wordsKept(t as NamingCard, p) === wordsKept(now as NamingCard, p) ? whichMessageOf(now as NamingCard, p) : undefined);
    return withNames(t, new Map(placesOn(t as NamingCard).flatMap((p) => { const s = its(p); return s ? [[p, s] as const] : []; })));
  });
  const same = (x: readonly T[], y: readonly T[]): boolean => x.every((t, i) => t === y[i]), kept = cur.threads.map((t) => was.get(t) ?? t);
  return { cur: same(kept, cur.threads) ? cur : { ...cur, threads: kept }, next: same(all, next.threads) ? next : { ...next, threads: all } };
}
/** As a write has the card in its hands: no message says its summary (thread-status5.ts summaryUnsaid), words of this very write told too. Pure. */
export function unsaidNow(t: object, was?: object, others?: () => readonly WhichMessage[]): boolean {
  const { summary } = idsOf(t as Card, was as Card | undefined, false, [SUMMARY_PLACE], others);
  return summaryUnsaid({ ...t, whichMessage: summary } as unknown as Status5Thread);
}
/**
 * One stored message says the summary of `t` whole, as a write has the card in its hands: a decision filed then asks with its question alone. Words that still
 * stand in a place with no message of their own are none yet, and a summary several messages say by parts is said whole by none. Pure.
 */
export function oneStoredSaysSummary(t: object): boolean {
  const card = t as Card, { summary: { ids } } = idsOf(card, undefined, false, [SUMMARY_PLACE]), places = placesOn(card);
  if (ids.length !== 1) return false;
  return !places.includes(ids[0]!) || messagesOn(card).some((x) => !places.includes(x.name) && saysHead(wordsKept(card, SUMMARY_PLACE), x.r));
}
/** `kept`, a stored card a step has put `reply` on for its summary, with the summary naming it. Pure. */
export const summaryNaming = <T extends object>(made: T, reply: string): T => ({ ...made, whichMessage: whichMessageFor(made as unknown as NamingCard, SUMMARY_PLACE, [reply]) });
/** For an Undo, which has the words of two cards and no message of the one that left: whether one of its messages says the summary of a card (thread-unmerge.ts). */
export { saysHead };
