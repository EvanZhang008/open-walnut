/**
 * A card that asks him to read has the words in view, each with a key of its own (experiment threads_request_response;
 * 2026-12-24, the user, of a card that said "Need you to read" over "Load earlier" alone: "need me to read but no
 * message"; "at everything I see I should know what to do").
 *
 * The head goes by each reply (status5: one he never acted on is unread), and which boxes stand open by the old read
 * marks of his messages (thread-view.ts). The two differ on a reply that came after he read its message, or that no box
 * drew when he pressed: the head asked, and the words were behind the fold with nothing to press. Such a box stands
 * open in its place by time, and its Acknowledge names his message at the newest of those replies: the store reads the
 * replies by it (core/org/thread-press-replies.ts).
 *
 * Words the agent marked "on it" ask for no key, and still never go behind a fold before he acted on them (`keeps`).
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { isAnswerToHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { ThreadConversations } from './conversation-status';
import { openerBoxOf } from './request-more-answers';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Holds = { replies?: ThreadReply[] } | undefined;
const HIS: ReadonlySet<string> = new Set(['ack', 'reply', 'choice', 'reaction', 'close']);

/** `held`: the thread's conversations as its card holds them (ConversationStatus.tsx useConversations): through his stay, so his press takes no box away under his eyes. */
export function withUnreadInView(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const served = t.closed ? undefined : held?.of?.status5.messages;
  const replies = new Map((t.messages as ReadonlyArray<{ id: string } & NonNullable<Holds>>).map((m) => [m.id, m.replies ?? []]));
  const post = openerBoxOf(boxes);
  const own = new Set(boxes.open.flatMap((b) => (b.ack ? [b.ack.id, ...(b.also ?? []).map((a) => a.id)] : [])));
  const one = (b: Box): Box => {
    if (b.kind === 'decision' || b.live || b.part) return b;
    const under: Array<[string, ThreadReply[]]> = [...(b === post ? [['opener', (t.opener as Holds)?.replies ?? []] as [string, ThreadReply[]]] : []), ...b.messages.map((m): [string, ThreadReply[]] => [m.id, replies.get(m.id) ?? []])];
    // With no words of his drawn it waits, and a box that waits never folds.
    const keeps = (!!b.text || !!b.more?.length) && under.some(([, rs]) => rs.some((r) => r.kind === 'working' && isAnswerToHim(r) && !rs.some((x) => x.at >= r.at && !!x.acted && HIS.has(x.acted.how))));
    const asks = !served || b.ack || b.readBy ? [] : under.flatMap(([id, rs]) => {
      const last = own.has(id) ? undefined : rs.filter((r) => r.kind !== 'ask' && !!r.id && served[r.id] === 'read').map((r) => r.at).sort().pop();
      return last ? [{ id, at: last }] : [];
    });
    const ack = asks.pop();
    return ack || keeps ? { ...b, ...(keeps ? { keeps: true as const } : {}), ...(ack ? { ack, ackId: ack.id, unread: true as const, ...(asks.length ? { also: asks } : {}) } : {}) } : b;
  };
  const earlier = boxes.earlier.map(one);
  // Unread words another box's Acknowledge reads (`readBy`) have no key, and stand in view as well.
  const out = (b: Box): boolean => !!b.ack || (!!b.readBy && !!b.unread);
  const back = earlier.filter(out);
  const open = boxes.open.map(one);
  if (!back.length && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i])) return boxes;
  // In its place by time: the card's one field files under the newest box, and that stays the newest.
  for (const b of back) { const i = open.findIndex((x) => (x.asked ?? x.at) > (b.asked ?? b.at)); open.splice(i < 0 ? open.length : i, 0, b); }
  return { ...boxes, open, earlier: earlier.filter((b) => !out(b)) };
}

/** The head's own line says words he has not read, whose row the card leaves out (thread-message-rows.ts): the one read a head keeps with no box saying it. Pure. */
export const headSaysUnread = (drawn: Pick<CardBoxes, 'open'>, rows: Pick<CardBoxes, 'open'>): boolean => drawn.open.some((b) => !!b.ack && !rows.open.some((x) => x.key === b.key));
