/**
 * An Acknowledge on a card that draws one message reads that message alone (experiment threads_request_response;
 * 2026-12-25, a check at 390 wide: his press on the newest answer read the two older ones under the same question, which
 * the card had never shown him). Such a card (the one above a chat, a card under a chat reply, a reply's own card in the
 * chat) named his message at the answer's time, and the server reads by it every older word filed there. Here the key
 * names the replies whose words are drawn (request-each.ts), so one that is not drawn stays his to read. Words no reply
 * records go by the message as before. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import { replyStatusOf, type ThreadConversations } from './conversation-status';
import { standingAsk } from '../../../../src/core/org/thread-requests';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
export type DrawnKey = { id: string; at: string; words?: string };

/** One reply of the thread, by its own id, as a send from it names it (core/org/box-ref.ts `reply`). */
export type ReplyRef = { id: string; at: string };

/** The replies the words of `b` are, as a press names them: its own first, whether it is read or not, so the name of the key is the same before his press and after it. `unread`: one of them is his to read. None: no reply records them. `replies`: the same by their own ids, for a Reply. */
export function drawnKeys(t: OrgThread, b: Pick<Box, 'key' | 'ackId' | 'messages' | 'text' | 'at' | 'live' | 'more' | 'kind' | 'ack'>): { keys: DrawnKey[]; unread: boolean; replies: ReplyRef[] } {
  const { before, after } = besideOwn(b as Box);
  const each = [ownWords(b as Box), ...before, ...after].map((p) => eachOf(t, b, p));
  const keys = new Map(each.flatMap((e) => [...(e.own ? [e.own] : []), ...e.acks]).map((k) => [k.id, k]));
  return { keys: [...keys.values()], unread: each.some((e) => e.acks.length > 0), replies: each.flatMap((e) => e.reply ?? []) };
}

/** `boxes` with each open one's key naming what it draws. `held`: the thread's conversations as the card holds them through his stay, so his press takes no key's name away. */
export function namedAsDrawn(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const as = held?.of ? { ...t, status5: held.of.status5 } : t;
  const one = (b: Box): Box => {
    if (b.kind === 'decision' || b.live || b.part) return b;
    const { keys: [ack, ...also], unread } = drawnKeys(as, b);
    if (!ack || !(b.ack || unread)) return b;
    const { also: _also, readBy: _readBy, ...rest } = b;
    return { ...rest, ack, ackId: ack.id, ...(also.length ? { also } : {}) };
  };
  return { ...boxes, open: boxes.open.map(one) };
}

/** Some reply on the thread is his to read: with no key on a card that draws one message, it stands in none of its words, so the card has none that would read it unseen. */
export const holdsUnread = (held: ThreadConversations | null): boolean => !!held?.of && held.requests.some((v) => v.replies.some((r) => replyStatusOf(held.of!, r, standingAsk(v.replies, held.of!) === r) === 'read'));
