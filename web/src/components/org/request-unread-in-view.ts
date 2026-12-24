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
 * His acts are the one truth for a key, as for the word and the head: a box whose words the thread keeps as replies has one
 * exactly while he has not acted on some of them, and only words no reply records go by the old marks. Each has its own: an
 * earlier summary a newer one replaced said nothing and had no key while its words stood there unread (2026-12-24, QA).
 *
 * Words the agent marked "on it" ask for no key, and still never go behind a fold before he acted on them (`keeps`).
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { isAnswerToHim, isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { ThreadConversations } from './conversation-status';
import { openerBoxOf } from './request-more-answers';
import { ownPart } from './request-runs';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Holds = { replies?: ThreadReply[] } | undefined;
const HIS: ReadonlySet<string> = new Set(['ack', 'reply', 'choice', 'reaction', 'close']);

/** `held`: the thread's conversations as its card holds them (ConversationStatus.tsx useConversations): through his stay, so his press takes no box away under his eyes. */
export function withUnreadInView(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const served = t.closed ? undefined : held?.of?.status5.messages;
  const replies = new Map((t.messages as ReadonlyArray<{ id: string } & NonNullable<Holds>>).map((m) => [m.id, m.replies ?? []]));
  const post = openerBoxOf(boxes);
  const all = [...((t.opener as Holds)?.replies ?? []), ...[...replies.values()].flat()];
  const holder = new Map([...replies].flatMap(([id, rs]) => rs.map((r) => [r, id] as const)));
  // One he put aside is still his to acknowledge, on the box it is stored under.
  const asksHim = (r: ThreadReply, b: Box): boolean => { const s = served?.[r.id ?? '']; return s === 'read' || s === 'decide' || (s === 'wait' && (!b.messages.length || b.messages.some((m) => m.id === holder.get(r)))); };
  /** The replies the box's words are kept as, under any message: the same words said twice stand in one box, and that one asks for them. None for words no reply records. */
  const kept = (b: Box): ThreadReply[] => { const words = flat(ownPart(b.text ?? '')); return words ? all.filter((r) => !!r.id && served?.[r.id] !== undefined && flat(ownPart(r.text)) === words) : []; };
  // A reply another box says is that box's to ask for: one unread message has one key.
  const saidBy = new Map<ThreadReply, Set<Box>>();
  if (served) for (const b of [...boxes.open, ...boxes.earlier]) for (const r of kept(b)) (saidBy.get(r) ?? saidBy.set(r, new Set()).get(r)!).add(b);
  const elsewhere = (r: ThreadReply, b: Box): boolean => { const at = saidBy.get(r); return !!at && ![...at].some((x) => x.key === b.key); };
  // A key by the old marks, on words he has acted on: none.
  const byActs = (b: Box): Box => {
    if (!served || !(b.ack || b.unread) || b.kind === 'decision' || b.live || b.part) return b;
    const its = kept(b);
    if (!its.length || [...its, ...b.messages.flatMap((m) => replies.get(m.id) ?? [])].some((r) => asksHim(r, b) && !elsewhere(r, b))) return b;
    const { unread: _unread, also: _also, readBy: _readBy, ...rest } = b;
    return { ...rest, ack: null };
  };
  const acted = { open: boxes.open.map(byActs), earlier: boxes.earlier.map(byActs) };
  // The newest time each message's keys name, and the key that does: what was said by then is read with it.
  const keyOf = new Map<string, NonNullable<Box['ack']>>();
  for (const b of acted.open) for (const a of b.ack ? [b.ack, ...(b.also ?? [])] : []) if ((keyOf.get(a.id)?.at ?? '') < a.at) keyOf.set(a.id, a);
  const one = (b: Box): Box => {
    if (b.kind === 'decision' || b.live || b.part) return b;
    const under: Array<[string, ThreadReply[]]> = [...(b === post ? [['opener', (t.opener as Holds)?.replies ?? []] as [string, ThreadReply[]]] : []), ...b.messages.map((m): [string, ThreadReply[]] => [m.id, replies.get(m.id) ?? []])];
    // Its words stored under a message it does not hold (news in a box of its own, one answer under two Requests): named by that message.
    for (const r of kept(b)) if (holder.has(r) && !b.messages.some((m) => m.id === holder.get(r))) under.push([holder.get(r)!, [r]]);
    // With no words of his drawn it waits, and a box that waits never folds.
    const keeps = (!!b.text || !!b.more?.length) && under.some(([, rs]) => rs.some((r) => isTold(r) && isAnswerToHim(r) && !rs.some((x) => x.at >= r.at && !!x.acted && HIS.has(x.acted.how))));
    const asks = !served || b.ack ? [] : under.flatMap(([id, rs]) => {
      const last = rs.filter((r) => r.kind !== 'ask' && !!r.id && served[r.id] === 'read' && !elsewhere(r, b)).map((r) => r.at).sort().pop();
      return last ? [{ id, at: last }] : [];
    });
    const ack = asks.pop();
    const by = ack && keyOf.get(ack.id);
    if (ack && by && by.at >= ack.at) return { ...b, unread: true, readBy: by, ...(keeps ? { keeps: true as const } : {}) };
    const { readBy: _readBy, ...bare } = b;
    return ack || keeps ? { ...(ack ? bare : b), ...(keeps ? { keeps: true as const } : {}), ...(ack ? { ack, ackId: ack.id, unread: true as const, ...(asks.length ? { also: asks } : {}) } : {}) } : b;
  };
  const earlier = acted.earlier.map(one);
  // Unread words another box's Acknowledge reads (`readBy`) have no key, and stand in view as well.
  const out = (b: Box): boolean => !!b.ack || (!!b.readBy && !!b.unread);
  const back = earlier.filter(out);
  const open = acted.open.map(one);
  if (!back.length && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i])) return boxes;
  // In its place by time: the card's one field files under the newest box, and that stays the newest.
  for (const b of back) { const i = open.findIndex((x) => (x.asked ?? x.at) > (b.asked ?? b.at)); open.splice(i < 0 ? open.length : i, 0, b); }
  return { ...boxes, open, earlier: earlier.filter((b) => !out(b)) };
}

/** The head's own line says words he has not read, whose row the card leaves out (thread-message-rows.ts): the one read a head keeps with no box saying it. Pure. */
export const headSaysUnread = (drawn: Pick<CardBoxes, 'open'>, rows: Pick<CardBoxes, 'open'>): boolean => drawn.open.some((b) => !!b.ack && !rows.open.some((x) => x.key === b.key));
