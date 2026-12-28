/**
 * An Acknowledge on a card that draws one message reads that message alone (experiment threads_request_response;
 * 2026-12-25, a check at 390 wide: his press on the newest answer read the two older ones under the same question, which
 * the card had never shown him). Such a card (the one above a chat, a card under a chat reply, a reply's own card in the
 * chat) named his message at the answer's time, and the server reads by it every older word filed there. Here the key
 * names the replies whose words are drawn (request-each.ts), so one that is not drawn stays his to read. Words no reply
 * records go by the message as before.
 *
 * And while such a card says he has something to read, a message he has not read stands on it (`withUnreadDrawn`): the older
 * answer to a question whose newest he acknowledged was in no box of it, so it said "Needs you" over nothing (2026-12-27). Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import { requestBoxes } from './request-one-answer';
import { replyStatusOf, type ThreadConversations } from './conversation-status';
import type { Status5 } from '../../../../src/core/org/thread-status5';
import { standingAsk } from '../../../../src/core/org/thread-requests';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
export type DrawnKey = { id: string; at: string; words?: string };

/** One reply of the thread, by its own id, as a send from it names it (core/org/box-ref.ts `reply`). */
export type ReplyRef = { id: string; at: string };

/** The replies the words of `b` are, as a press names them: its own first, whether it is read or not, so the name of the key is the same before his press and after it. `unread`: one of them is his to read. None: no reply records them. `through`: he is through with each of them. `replies`: the same by their own ids, for a Reply. */
export function drawnKeys(t: OrgThread, b: Pick<Box, 'key' | 'ackId' | 'messages' | 'text' | 'at' | 'live' | 'more' | 'kind' | 'ack'>): { keys: DrawnKey[]; unread: boolean; through: boolean; replies: ReplyRef[] } {
  const { before, after } = besideOwn(b as Box);
  const each = [ownWords(b as Box), ...before, ...after].map((p) => eachOf(t, b, p));
  const keys = new Map(each.flatMap((e) => [...(e.own ? [e.own] : []), ...e.acks]).map((k) => [k.id, k]));
  return { keys: [...keys.values()], unread: each.some((e) => e.acks.length > 0), through: each.every((e) => !e.own || e.status === 'acknowledged'), replies: each.flatMap((e) => e.reply ?? []) };
}

/** `boxes` with each open one's key naming what it draws. `held`: the thread's conversations as the card holds them through his stay, so his press takes no key's name away. */
export function namedAsDrawn(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const as: OrgThread & { status5?: Status5 } = held?.of ? { ...t, status5: held.of.status5 } : t;
  const one = (b: Box): Box => {
    if (b.kind === 'decision' || b.live || b.part) return b;
    const { keys: [ack, ...also], unread, through } = drawnKeys(as, b);
    // A summary the server asks nothing of (an answer says its words) keeps no key over the message it does ask him to read.
    if (!ack && b.ack?.id === 'description' && as.status5?.boxes?.description !== 'read' && threadHoldsUnread(held)) { const { also: _a, readBy: _r, unread: _u, ...was } = b; return { ...was, ack: null }; }
    if (!ack || !(b.ack || unread)) return b;
    const { also: _also, readBy: _readBy, unread: _unread, ...rest } = b;
    // The mark on his message is older than his act on its answer: a key there reads nothing, and stood over the one he has not read.
    if (through) return { ...rest, ack: null };
    if (b.unread) Object.assign(rest, { unread: true });
    return { ...rest, ack, ackId: ack.id, ...(also.length ? { also } : {}) };
  };
  return { ...boxes, open: boxes.open.map(one) };
}

const wordsOf = (b: Box): Box[] => { const { before, after } = besideOwn(b); return [...before, ownWords(b), ...after]; };

/**
 * The boxes of a card that does not draw his Requests whole, each open one's key naming what it draws, with a message he has not
 * read among them while there is one: with none in the boxes the card has, the newest of those the whole card draws (request-one-answer.ts
 * requestBoxes), under the message it answers, with the key it has there. So the word and what it is for come from one list.
 * `held`: as namedAsDrawn's, so the one he acknowledged stands greyed in its place, and the next comes with the card drawn anew.
 */
export function withUnreadDrawn(rows: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const named = namedAsDrawn(rows, t, held);
  if (t.closed || !held?.of || named.open.some((b) => b.ack && !b.live) || !(threadHoldsUnread(held) || held.of.status5.boxes?.description === 'read')) return named;
  const as = { ...t, status5: held.of.status5 };
  const next = requestBoxes(rows, t, held).open.filter((b) => b.kind !== 'decision' && !b.live && !b.part)
    .flatMap((b) => wordsOf(b).map((p) => ({ b, p, acks: eachOf(as, b, p).acks }))).filter((x) => x.acks.length > 0)
    .reduce<{ b: Box; p: Box; acks: DrawnKey[] } | null>((last, x) => (last && last.p.at > x.p.at ? last : x), null);
  if (!next) return named;
  const { more: _more, also: _also, readBy: _readBy, note: _note, unread: _unread, ...bare } = next.p, [ack, ...also] = next.acks;
  const box: Box = { ...bare, key: `${next.b.key}:${next.p.at}`, ack: ack!, ackId: ack!.id, ...(also.length ? { also } : {}) };
  const i = named.open.findIndex((x) => (x.asked ?? x.at) > (box.asked ?? box.at));
  return { ...named, open: i < 0 ? [...named.open, box] : [...named.open.slice(0, i), box, ...named.open.slice(i)] };
}

/** Some reply on the thread is his to read: with no key on a card that draws one message, it stands in none of its words, so the card has none that would read it unseen. */
export const threadHoldsUnread = (held: ThreadConversations | null): boolean => !!held?.of && held.requests.some((v) => v.replies.some((r) => replyStatusOf(held.of!, r, standingAsk(v.replies, held.of!) === r) === 'read'));

/**
 * Whether a message of box `b` is his to read, by the status of each as the server serves it, never by the key the box carries: an old
 * read mark gives a key to words he acknowledged long ago (2026-12-28: a Request whose two answers were both handled said "Needs you" in
 * By conversation, and the bar counted it). Null where nothing says so: an older server, words with no record, words being written. Pure.
 */
export function readsWait(t: OrgThread, b: Box): boolean | null {
  if (!(t as { status5?: Status5 }).status5?.messages || b.live) return null;
  const { before, after } = besideOwn(b), all = [...before, ownWords(b), ...after].filter((p) => !!p.text?.trim()).map((p) => eachOf(t, b, p));
  return all.some((e) => e.acks.length > 0) || (all.every((e) => !!e.status) ? false : null);
}
