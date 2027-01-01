/**
 * Which stored message the words kept outside one are. A card keeps words of the node in three places that are no message: the answer on
 * his message, the first post, the card's summary. Each says by id which message it is (`whichMessage`), so its state is that message's in every
 * rule, after an Undo too, and no reader compares two texts to find out. This is the one file that reads and writes it.
 *
 *  - Words that are no message name none: they are words of their own, read or not by their own marks. So are words of which a message says only
 *    a part: they are not that message. Several messages may say them together (the answers to several questions, joined for the card).
 *  - The ids are of the words they were written with (`of`). Other words in that place, written by a version that does not know the field, have
 *    none, and so has a place that version left without it: which message they are is written again by the next write of the card (which-message-name.ts).
 *    Words that were no message may have become one meanwhile, filed by such a version: a record of none counts only while the card holds what it held (`among`).
 *  - A message that left the card says nothing on it: with one of them gone the words stand alone again, and are that message once it is back.
 * Cards of before have their ids from the step at a start (thread-old-reads.ts), by the old rules (which-message-words.ts). Pure.
 */
import { splitEarlier } from './earlier-note.js';
import { answerTo, descriptionOf, replyKeyOf } from './thread-said.js';

/** What names the places that are no message of his (thread-status5.ts OPENER_KEY, SUMMARY_KEY). */
export const POST_PLACE = 'opener', SUMMARY_PLACE = 'description';
export interface WhichMessage {
  /** The words these ids are of (markOf). */
  of: string;
  /** The messages that are these words, together; none: they are no message. A message from before ids goes by its name (replyBox), one read from a place with no number by that place. */
  ids: readonly string[];
  /** With no ids: the node's words on the card these were held against (wordsOnCard). With others there, one of them may be these words: they are looked at again. */
  among?: string;
  /** On the other two places: the card's summary is these words (`of`: what the summary says), or with `part` a part of them. Written together, the two are one message to him (thread-reply-view.ts summaryHost), with a stored one or without. */
  sums?: { of: string; part?: true };
}
type Named = { whichMessage?: WhichMessage };
/** What is read of a card here. */
export interface NamingCard {
  opener?: ({ text?: string } & Named) | undefined; messages: ReadonlyArray<object>;
  reply?: string; whichMessage?: WhichMessage; heldAsk?: { reply?: string };
}

/** Any cut of a summary for the card's room (THREAD_REPLY_MAX, clipTo and cutTo) leaves these first characters as they were. */
const UNCUT = 1900;
/** Tells words from others put in their place (replyKeyOf). A long text goes by its beginning, so a reader that has the summary cut (heldAsk) and one that has it whole know it for one. */
const markOf = (text: string): string => replyKeyOf(text.trim().slice(0, UNCUT));

/** The card's own summary without the note under it. With the task's question read onto the card (heldAsk), the one that stood there before. Pure. */
export function summaryHead(t: NamingCard): string {
  const whole = (t.heldAsk ? t.heldAsk.reply : descriptionOf(t)) ?? '';
  return splitEarlier(whole).head || whole.trim();
}
/** The card's own summary as such words, with its record (isOfMessage). Pure. */
export const summaryKept = (t: NamingCard): { text: string } & Named => ({ text: summaryHead(t), ...(t.whichMessage ? { whichMessage: t.whichMessage } : {}) });
/** Where each of his messages stands in its list, so a card of many is not gone through once for each place. Looked at again at each use: a write changes a list in place. */
const standsAt = new WeakMap<readonly object[], ReadonlyMap<string, number>>();
/** His message `place` of `t`. Pure. */
export function messageAt(t: NamingCard, place: string): object | undefined {
  const idOf = (m: object | undefined): string | undefined => (m as { id?: string } | undefined)?.id;
  let at = standsAt.get(t.messages);
  if (!at) { const made = new Map<string, number>(); t.messages.forEach((m, i) => { const id = idOf(m); if (id !== undefined && !made.has(id)) made.set(id, i); }); standsAt.set(t.messages, at = made); }
  const m = t.messages[at.get(place) ?? -1];
  return idOf(m) === place ? m : t.messages.find((x) => idOf(x) === place);
}
/** The words kept at `place` of `t` ('' for none). Pure. */
export const wordsKept = (t: NamingCard, place: string): string =>
  (place === SUMMARY_PLACE ? summaryHead(t) : place === POST_PLACE ? t.opener?.text : answerTo((messageAt(t, place) ?? {}) as never)?.text) ?? '';
const fieldAt = (t: NamingCard, place: string): WhichMessage | undefined =>
  (place === SUMMARY_PLACE ? t.whichMessage : place === POST_PLACE ? t.opener?.whichMessage : (messageAt(t, place) as { answer?: Named } | undefined)?.answer?.whichMessage);
/** The place names of `t` that keep words, the summary last. Pure. */
export const placesOn = (t: NamingCard): string[] =>
  [...(t.opener?.text?.trim() ? [POST_PLACE] : []), ...t.messages.flatMap((m) => (answerTo(m as never)?.text.trim() ? [(m as { id: string }).id] : [])), ...(summaryHead(t) ? [SUMMARY_PLACE] : [])];

const isStr = (v: unknown): v is string => typeof v === 'string';
const wellFormed = (x: unknown): x is WhichMessage => {
  const s = x as WhichMessage | undefined;
  return !!s && typeof s === 'object' && isStr(s.of) && Array.isArray(s.ids) && s.ids.every(isStr) && (s.among === undefined || isStr(s.among)) && (s.sums === undefined || isStr(s.sums?.of));
};
/** Tells what the node says on `t`, its messages by their ids, from any other: as long as it is the same, words that are none of it are none of it still. Pure. */
export function wordsOnCard(t: NamingCard): string {
  type Head = { id?: string; text?: string; answer?: { text?: string }; replies?: ReadonlyArray<{ id?: string; name?: string; text?: string }> };
  const said = (h: Head | undefined, own: string | undefined): string[] =>
    [...(own ? [h!.id ?? '', own] : []), ...(Array.isArray(h?.replies) ? h.replies.flatMap((r) => [r?.id ?? r?.name ?? '', r?.text ?? '']) : [])];
  const post = t.opener as Head | undefined;
  return replyKeyOf([...said(post, post?.text), ...(t.messages as readonly Head[]).flatMap((m) => said(m, m?.answer?.text))].join('\n'));
}
/** What is stored of the words at `place` as they stand now; undefined: nobody said yet which message they are. Pure. */
export function whichMessageOf(t: NamingCard, place: string): WhichMessage | undefined {
  const s = fieldAt(t, place);
  return wellFormed(s) && s.of === markOf(wordsKept(t, place)) ? s : undefined;
}

/** A message of the node on the card, as the reader of its Requests has it. */
export interface OnCard { id?: string; name: string; noAnswer?: true; from: string; kind: string; tookIds?: readonly string[]; putOn?: readonly string[] }
export interface OnCardRequest<R extends OnCard> { no?: number; node?: string; messageIds: readonly string[]; derived?: true; replies: readonly R[] }
/** What a message without an id goes by: its Request and its name there (thread-requests.ts replyBox). */
const byName = (v: { no?: number; node?: string }, r: { name: string }): string => `${v.node ?? ''}#${v.no} ${r?.name}`;
/**
 * The messages of a card by what names them. One read from a card with no numbers yet is made of the words of a place, and goes by that place; so
 * does one the write in hand puts there, until it is done (ThreadReply.putOn). Pure.
 */
export function messagesByName<R extends OnCard>(requests: readonly OnCardRequest<R>[]): ReadonlyMap<string, R> {
  const out = new Map<string, R>(), put = new Map<string, R>();
  for (const v of requests) for (const r of v.replies) {
    for (const p of r.putOn ?? []) put.set(p, r);
    if (v.derived) for (const p of r.from === 'ask' ? [SUMMARY_PLACE] : v.messageIds.length ? v.messageIds : [POST_PLACE]) out.set(p, r);
    else for (const id of [...(r.id ? [r.id, ...(r.tookIds ?? [])] : []), byName(v, r)]) if (!out.has(id)) out.set(id, r);
  }
  for (const [p, r] of put) out.set(p, r);
  return out;
}
/** The messages the words at `place` are, each on the card; none: they are words of their own. Pure. */
export function messagesAt<R extends OnCard>(t: NamingCard, place: string, on: ReadonlyMap<string, R>): readonly R[] {
  // Made of these very words: the message of a card with no number yet, or one this write puts here.
  const made = on.get(place), its = made ? [made] : whichMessageOf(t, place)?.ids.map((id) => on.get(id)) ?? [];
  return its.every((r) => !!r) ? (its as R[]) : [];
}
/** The words `w` (an answer, a first post, or a summary's own with its record) are the message `r`, alone or with others. `box`: what it goes by while it has no id (thread-requests.ts replyBox). Pure. */
export const isOfMessage = (w: { text: string } & Named, r: { id?: string; tookIds?: readonly string[] }, box?: string): boolean =>
  wellFormed(w.whichMessage) && storedOf(w.whichMessage, w.text) && w.whichMessage.ids.some((id) => id === (r.id ?? box) || !!r.tookIds?.includes(id));
/** The words at `place` are messages that stand on the card, read off the card itself: the quick answer of a list, before its Requests are read. Pure. */
export function namesStored(t: NamingCard, place: string, on: ReadonlySet<unknown> = idsStored(t)): boolean {
  const ids = whichMessageOf(t, place)?.ids;
  return !!ids?.length && ids.every((id) => on.has(id));
}
/** What names the messages of the node stored on `t`: the id of each, and what one goes by that has none yet (byName). Pure. */
export const idsStored = (t: NamingCard): ReadonlySet<unknown> =>
  new Set([t.opener, ...t.messages].flatMap((h) => {
    const { replies, req, reqNode } = (h ?? {}) as { replies?: unknown; req?: number; reqNode?: string };
    return Array.isArray(replies) ? replies.map((r: { id?: unknown; name: string }) => r?.id ?? byName({ no: req, node: reqNode }, r)) : [];
  }));
/** How the words `w` (an answer, a first post) are the summary of their card `t`: `same`, `part` (they say more), or not at all. `summary`: asked of these words of the card. Pure. */
export function keepsSummary(t: NamingCard, w: { text: string } & Named, summary: string = summaryHead(t)): 'same' | 'part' | undefined {
  const s = w.whichMessage, k = wellFormed(s) && storedOf(s, w.text) ? s.sums : undefined;
  return k && k.of === markOf(summary) ? (k.part ? 'part' : 'same') : undefined;
}
/** The same of the words at `place`. Pure. */
export const keepsSummaryAt = (t: NamingCard, place: string): 'same' | 'part' | undefined => keepsSummary(t, { text: wordsKept(t, place), whichMessage: fieldAt(t, place) });
/** The words `s` is of are `text`, to the letter. Pure. */
export const storedOf = (s: WhichMessage, text: string): boolean => s.of === markOf(text);
/** What to store of the words at `place`: the messages they are, and whether the summary is kept there. Pure. */
export const whichMessageFor = (t: NamingCard, place: string, ids: readonly string[], sums?: 'same' | 'part'): WhichMessage =>
  ({ of: markOf(wordsKept(t, place)), ids, ...(sums ? { sums: { of: markOf(summaryHead(t)), ...(sums === 'part' ? { part: true as const } : {}) } } : {}) });
/** `slot` with its text put otherwise by a reader (cut for a list, or the one text of a reply kept twice): the same words of the node, so the same message. Pure. */
export function putOtherwise<S extends { text: string } & Named>(slot: S, text: string): S {
  const s = slot.whichMessage;
  return { ...slot, text, ...(wellFormed(s) && s.of === markOf(slot.text) ? { whichMessage: { ...s, of: markOf(text) } } : {}) };
}
/** The card `now`, its summary put otherwise by a reader of `was`: every record of that summary goes with it. Pure. */
export function summaryPutOtherwise<T extends NamingCard>(was: NamingCard, now: T): T {
  const from = markOf(summaryHead(was)), to = markOf(summaryHead(now));
  if (from === to) return now;
  const sums = <S extends Named>(slot: S): S => (slot.whichMessage?.sums?.of === from ? { ...slot, whichMessage: { ...slot.whichMessage, sums: { ...slot.whichMessage.sums, of: to } } } : slot);
  const post = now.opener && sums(now.opener), messages = now.messages.map((m) => { const a = (m as { answer?: Named }).answer, b = a && sums(a); return b === a ? m : { ...m, answer: b }; });
  return {
    ...now, ...(now.whichMessage?.of === from ? { whichMessage: { ...now.whichMessage, of: to } } : {}), ...(post !== now.opener ? { opener: post } : {}), ...(messages.some((m, i) => m !== now.messages[i]) ? { messages } : {}),
  };
}
/**
 * `now`, a card put together from two readings: the summary it is drawn with is that of `was`, so each place that says the same words as there is
 * told by `was` how it is that summary. `record`: the reading whose summary the card's own record is of (the one under a task's question, heldAsk).
 * Without this a reader of one row's summary beside the other row's record takes the two for strangers. Pure.
 */
export function summaryAsIn<T extends NamingCard>(now: T, was: NamingCard, record: NamingCard = was): T {
  const asIn = <S extends Named & { text?: string }>(slot: S, then: (Named & { text?: string }) | undefined): S => {
    const sums = then?.whichMessage?.sums, its = slot.whichMessage;
    if (!sums || !its || slot.text !== then?.text || (its.sums?.of === sums.of && its.sums.part === sums.part)) return slot;
    return { ...slot, whichMessage: { ...its, sums } };
  };
  const answerOn = (m: object | undefined) => (m as { answer?: Named & { text?: string } } | undefined)?.answer;
  const post = now.opener && asIn(now.opener, was.opener), messages = now.messages.map((m) => { const a = answerOn(m), b = a && asIn(a, answerOn(messageAt(was, (m as { id?: string }).id ?? ''))); return b === a ? m : { ...m, answer: b }; });
  const { whichMessage: _now, ...rest } = now;
  return { ...rest, ...(record.whichMessage ? { whichMessage: record.whichMessage } : {}), ...(post ? { opener: post } : {}), messages: messages.some((m, i) => m !== now.messages[i]) ? messages : now.messages } as unknown as T;
}
