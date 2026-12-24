/**
 * A card that asks him to read has something to read in view (experiment threads_request_response; 2026-12-24, the
 * user, of a card that said "Need you to read" over "Load earlier" alone: "need me to read but no message").
 *
 * The head goes by each reply (status5: one he never acted on is unread), and which boxes stand open by the old read
 * marks of his messages (thread-view.ts). The two differ on a reply that came after he read its message, or that no box
 * drew when he pressed: the head asked, and the words were behind the fold. Such a box stands open, and the card's own
 * Acknowledge reads it: the card has that key once no box carries one (cardAckKept). Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { cardBoxStatus, conversationsOf } from './conversation-status';
import { type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;

/** What reads them: the card's own Acknowledge, under a name no box has. */
export const CARD_KEY = 'card';

export function withUnreadInView(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const conv = t.closed ? null : conversationsOf(t);
  const served = conv?.of?.status5.messages;
  if (!served) return boxes;
  const replies = new Map((t.messages as ReadonlyArray<{ id: string; replies?: ThreadReply[] }>).map((m) => [m.id, m.replies ?? []]));
  const unread = (b: Box): boolean => b.messages.some((m) => (replies.get(m.id) ?? []).some((r) => !!r.id && served[r.id] === 'read'))
    || cardBoxStatus(conv!, boxes, b, { earlier: true, below: true })?.status === 'read';
  const back = boxes.earlier.filter(unread);
  // One in view already, with no key: the same card key is what reads it, so it says it is unread.
  const bare = boxes.open.filter((b) => !b.ack && !b.readBy && !b.live && !b.part && b.messages.length > 0 && unread(b));
  if (!back.length && !bare.length) return boxes;
  const asks = (b: Box): Box => ({ ...b, unread: true, readBy: { id: CARD_KEY, at: b.at } });
  return { ...boxes, open: [...boxes.open.map((b) => (bare.includes(b) ? asks(b) : b)), ...back.map(asks)], earlier: boxes.earlier.filter((b) => !back.includes(b)) };
}

/** The head's own line says words he has not read, whose row the card leaves out (thread-message-rows.ts): the one read a head keeps with no box saying it. Pure. */
export const headSaysUnread = (drawn: Pick<CardBoxes, 'open'>, rows: Pick<CardBoxes, 'open'>): boolean => drawn.open.some((b) => !!b.ack && !rows.open.some((x) => x.key === b.key));
