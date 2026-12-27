/**
 * One answer to several of his messages is shown once and read once (experiment threads_request_response;
 * 2026-12-24, the user: "find any duplicate"). An answer belongs to one Request ("which request it answers is what
 * matters"), but the thread of an older server filed it under each message a turn had left open, so the same words stood
 * twice, each with its own Acknowledge. The one asked last has it, whatever is read (so no press moves the words to
 * another card), and its Acknowledge reads it in every place it is filed; the others show what else they were answered,
 * and name nothing. Pure.
 */
import type { OrgThreadMessage } from '@/api/org-threads';
import type { OrgThread } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { withAnswersInPlace } from './decision-answer';
import { withAnsweredAtHome, withDecidedQuestions, withoutPicks, withQuestionAtHome } from './request-decided';
import type { ThreadConversations } from './conversation-status';
import { withUnreadInView } from './request-unread-in-view';
import { lastAsked, withHisWords } from './request-reactions';
import { withUnnamed } from './request-unnamed';
import { moreBox, withMoreAnswers } from './request-more-answers';
import { ownPart, requestHeads, storedAlone, storedOwn, withOwnAnswers, withStoredReplies, withUpdatesUnder } from './request-runs';
import { asStored, ofTwoTurns } from './request-stored-words';
import { withAnsweredAt } from './request-answered-at';
import { withOlderWords } from './request-older-words';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;

/**
 * The boxes that say one answer, together. The same words at one turn's end (one-reply.ts) with no message of his sent in between are one answer: one reply
 * filed under two of his messages is dated a second or two apart when one is the chat's copy and the other the card's
 * (2026-12-24, QA on his threads: three drew it twice). The same words later, or after he wrote again, are a second answer.
 */
function saidOnce(all: readonly Box[], t?: OrgThread): Box[][] {
  const his = all.flatMap((b) => b.messages.map((m) => m.at));
  const same = new Map<string, Box[]>();
  for (const b of all) {
    // One drawn as the longer copy that holds it says more than its twin: it keeps its place.
    if ((b.kind !== 'answer' && b.kind !== 'holding') || b.more?.some((r) => r.whole) || b.live || b.part || !b.messages.length || !b.text?.trim()) continue;
    // Filed with the older words a write kept at its end, or without them: one reply.
    const k = flat(ownPart(b.text));
    same.set(k, [...(same.get(k) ?? []), b]);
  }
  return [...same.values()].flatMap((bs) => {
    const groups: Box[][] = [];
    for (const b of [...bs].sort((x, y) => x.at.localeCompare(y.at))) {
      const g = groups[groups.length - 1];
      // Two the card draws itself are two turns' replies, however close (one-reply.ts joined what is one of those).
      const one = g?.every((x) => x.at === b.at || (!!x.filed !== !!b.filed && sameEnd(x.at, b.at) && !his.some((at) => at > x.at && at <= b.at) && !(t && ofTwoTurns(t, x, b))));
      if (one) g!.push(b); else groups.push([b]);
    }
    // Words stored under one message as said at work, and at that moment or later under another as its answer, are that answer. One
    // that came before them is another message's: it stays there (2026-12-26: his next message took it, and its own stood empty).
    const work = (g: Box[]): boolean => g.every((b) => b.filed === 'work'), answers = groups.filter((g) => !work(g)), apart: Box[][] = [];
    for (const g of groups.filter(work)) (answers.find((a) => a.some((b) => b.at >= g[0]!.at || sameEnd(b.at, g[0]!.at))) ?? (apart.push([]), apart[apart.length - 1]!)).push(...g);
    return [...answers, ...apart];
  });
}

/** Each box whose answer another box shows, with that box: the one asked last. */
function shownIn(all: readonly Box[], open: readonly Box[], t?: OrgThread): Map<Box, Box> {
  const out = new Map<Box, Box>();
  for (const twins of saidOnce(all, t)) {
    if (twins.length < 2) continue;
    const byAsked = [...twins].sort((a, b) => (a.asked ?? a.at).localeCompare(b.asked ?? b.at));
    // In a box the card itself draws, before one filled from the thread's store: that one may be read and behind Load earlier.
    // And on a message that asks, which has a Request to name; his "ok, thanks" has none.
    const asks = byAsked.filter((b) => !(b.messages as Array<OrgThreadMessage & { reactsTo?: unknown }>).every((m) => m.reactsTo));
    const from = asks.length ? asks : byAsked;
    const last = [...from].reverse().find((b) => !b.filed) ?? from[from.length - 1]!;
    // Words he has not read stand in view, never only behind Load earlier.
    const whole = open.includes(last) ? last : [...from].reverse().find((b) => (b.unread || b.ack) && open.includes(b)) ?? last;
    for (const b of twins) if (b !== whole) out.set(b, whole);
  }
  return out;
}

/** `b` without the words another box has: the last thing it was answered besides, else his words alone, waiting for nothing. */
export function without(b: Box): Box {
  const own = [...(b.more ?? [])].reverse().find((r) => !r.note);
  const more = b.more?.filter((r) => r !== own);
  const kept = { key: b.key, ackId: b.ackId, messages: b.messages, ...(b.asked ? { asked: b.asked } : {}), ...(b.handedTo ? { handedTo: b.handedTo } : {}), waits: false as const, ...(more?.length ? { more } : {}) };
  // Its files and pictures open from the session that wrote it (moreBox).
  return own ? { ...moreBox(b, own), ...kept, filed: 'reply' } : { ...kept, kind: 'waiting', at: b.asked ?? b.at, ack: null };
}

/** A card's boxes with each answer in one of them alone. `t`: its thread, whose replies say which are two turns' (`Done.` twice). */
export function oneAnswerOnce<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t?: OrgThread): B {
  const at = shownIn([...boxes.earlier, ...boxes.open], boxes.open, t);
  if (!at.size) return boxes;
  const also = new Map<Box, Array<{ id: string; at: string }>>();
  for (const [b, whole] of at) if (b.ack) also.set(whole, [...(also.get(whole) ?? []), b.ack]);
  const one = (b: Box): Box => {
    if (at.has(b)) return without(b);
    const its = also.get(b);
    if (!its) return b;
    // Read under this message, and not under the other: its key is that one's, so nothing is read without his press.
    if (!b.ack) return { ...b, ack: its[its.length - 1]!, ackId: its[its.length - 1]!.id, ...(its.length > 1 ? { also: its.slice(0, -1) } : {}) };
    return { ...b, also: its };
  };
  return { ...boxes, open: boxes.open.map(one), earlier: boxes.earlier.map(one) };
}

/**
 * A card's boxes as its Requests draw them: each reply where the thread keeps it (request-stored-words.ts), each of his messages with the answer of its own, each update in the question it answers, each read question with the
 * answer the thread keeps under it, what else it keeps under them, then each answer whole in one place, and what the card asks him to read in view. A read question the node only said "on it" to shows that. His short word on an answer goes last, into the box it is about. In this order: an answer put in after
 * the look for twins stood there a second time, beside the update that said it (2026-12-24, QA on his threads).
 * Words that name none of his messages are on none of them: each is a box of its own (request-unnamed.ts). Last, the older words a reply carries that none of these drew (request-older-words.ts), and where on the card the answer of each message that has none under it stands (request-answered-at.ts).
 */
export function requestBoxes(drawn: CardBoxes<OrgThreadMessage>, t: OrgThread, conv: ThreadConversations | null = null): CardBoxes<OrgThreadMessage> {
  const { boxes: stands, kept, whole } = asStored(drawn, t), boxes = withAnsweredAtHome(stands, t);
  const stored = storedOwn(!!boxes.decision);
  const alone = storedAlone(!!boxes.decision, true);
  const said = new Set(boxes.open.map((b) => flat(b.text ?? '')));
  const filled: typeof stored = (m) => { const r = stored(m) ?? alone(m); return r?.atWork && said.has(flat(r.text)) ? undefined : r; };
  const heads = requestHeads(t);
  const out = withAnswersInPlace(withAnsweredAt(withOlderWords(waitingAsServed(withHisWords(withUnreadInView(withUnnamed(withoutPicks(withQuestionAtHome(withDecidedQuestions(oneAnswerOnce(withMoreAnswers(withStoredReplies(withUpdatesUnder(withOwnAnswers(boxes, kept, stored, heads), kept, { stored, requests: true, news: true }), kept, filled), kept, stored), t), t), t), t), whole), t, conv)), t), t), t), heads, t);
  return out.decision ? { ...out, asRequests: true } : out;
}

/** Whether the last of his words in a box, with nothing under them, is on the server's one list of what nobody answered (thread-status5.ts Status5.unanswered). Pure. */
function unansweredIn(t: OrgThread): (b: Box) => boolean {
  const waits = new Set((t as { status5?: { unanswered?: string[] } }).status5?.unanswered);
  return (b) => b.kind === 'waiting' && !b.text?.trim() && waits.has(lastAsked(b)?.id ?? '');
}

/**
 * His words with nothing under them wait or not by that list, in every view, never by the box
 * the card had them in: one box over two questions of his, cut where the next is another Request, told the first it waits for
 * nothing the moment the second was answered (2026-12-26: its "No reply yet" went, and nobody had answered it). Words that say
 * they answer none of his (ThreadReply.noAnswer), and any said after a question that list says waits ("Still at it" took its "No reply yet" away), stand beside such a question, with their own key, and never for its answer. Pure.
 */
export function waitingAsServed(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const owed = unansweredIn(t), off = (b: Box): boolean => b.waits === false && owed(b);
  const now = (b: Box): Box => { if (!off(b)) return b; const { waits: _waits, ...rest } = b; return rest; };
  const waits = new Set((t as { status5?: { unanswered?: string[] } }).status5?.unanswered);
  const of = (b: Box): Box => now(waits.has(lastAsked(b)?.id ?? '') ? besideNone(b, t) : b);
  return [...boxes.open, ...boxes.earlier].some((b) => of(b) !== b) ? { ...boxes, open: boxes.open.map(of), earlier: boxes.earlier.map(of) } : boxes;
}

/** Box `b`, whose question waits, with the words that are no answer to him beside it: its own words too, so its place for an answer is empty. Pure. */
function besideNone(b: Box, t: OrgThread): Box {
  const mine = new Set(b.messages.map((m) => m.id)), asked = lastAsked(b)?.at ?? '';
  const none = new Set((t.messages as ReadonlyArray<OrgThreadMessage & { replies?: ThreadReply[] }>).flatMap((m) => (mine.has(m.id) ? m.replies ?? [] : [])).filter((r) => r.noAnswer || r.at > asked).map((r) => flat(ownPart(r.text) || r.ask?.trim() || '')));
  const is = (text: string | undefined): boolean => !!text?.trim() && none.has(flat(ownPart(text)));
  if (!none.size || b.kind === 'decision' || b.live) return b;
  const more = b.more?.map((r) => (is(r.text) ? { ...r, none: true as const } : r));
  if (!is(b.text)) return more?.some((r) => r.none) ? { ...b, more } : b;
  const { text, at, filed: _filed, fromUpdate: _update, waits: _waits, more: _more, ...rest } = b, from = b.exchange?.answer as { sid?: string; host?: string } | undefined;
  const own = { at, text: text!, none: true as const, ...(from?.sid ? { sid: from.sid } : {}), ...(from?.host ? { host: from.host } : {}) };
  return { ...rest, kind: 'waiting', at: b.asked ?? at, more: [...(more ?? []), own].sort((x, y) => x.at.localeCompare(y.at)) };
}

/** What a box's Acknowledge reads: its answer in every place it is filed. */
export const acksOf = (b: Pick<Box, 'ack' | 'also'>): Array<NonNullable<Box['ack']>> => (b.ack ? [...(b.also ?? []), b.ack] : []);
