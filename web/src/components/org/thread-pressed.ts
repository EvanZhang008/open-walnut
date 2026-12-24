/**
 * What a card will be once his presses on it are written, and what is left for him on it then: the one
 * reading the card's head at his press and "is anything else on the card still his" both ask
 * (stay-head-part.ts). It judges nothing itself: the answers are read as thread-left.ts answersReadOn reads
 * them, his answer moves the thread as thread-drawn-now.ts heardOn draws his words, and the status is the
 * one list's (src/core/org/thread-status5.ts status5Of, statusItemsOf).
 */
import type { OrgThread } from '@/api/org-threads';
import { DECISION_KEY, messageStatus, status5Of, statusItemsOf, type Status5Thread, type ThreadStatus5 } from '../../../../src/core/org/thread-status5';
import { heardOn } from './thread-drawn-now';
import { answersReadOn, type AckSeen } from './thread-left';

/** His presses on a card: the boxes pressed, each by its id as the card gives it and the time it showed; `card`: the whole card, by his words on it. */
export type Pressed = ReadonlyArray<{ id: string; at?: string }> | 'card';

/** What his presses leave on a card: the thread's status then, and whether a message of it is still his (to read or to decide). */
export interface PressLeft { status: ThreadStatus5; his: boolean }

/**
 * `t` as it will be once his presses (`pressed`) are written: the answers read as answersReadOn reads them
 * (its close and its state with them), and each message the status list draws in a pressed box marked as
 * acted on, which answersReadOn's read marks do not say of a stored reply. His press on the decision's box,
 * or his words on the whole card, is his answer: the decision that stood is settled and the thread is the
 * node's work, as the store draws his words (thread-drawn-now.ts heardOn). The join is the status list's own (statusItemsOf: each message names the boxes it is drawn
 * in), so a box id is never taken apart here. A box the list does not draw (the summary's own, an approval's) marks
 * nothing: what the card's keys say of it stands (conversation-status.ts heldHeadStatus). Null when a pressed box holds
 * a message the list cannot name (a reply written before ids, unread by the old marks too): not known. Pure.
 */
export function pressedOn(t: OrgThread, pressed: Pressed, at: string): OrgThread | null {
  const card = pressed === 'card';
  const ids = new Set(card ? [] : pressed.map((p) => p.id));
  const items = statusItemsOf(t as unknown as Status5Thread);
  const hit = items.filter((x) => x.item.author === 'node' && !x.item.acted && (card || x.boxes?.some((b) => ids.has(b))));
  const answered = card || ids.has(DECISION_KEY);
  const reads = card ? [] : pressed.filter((p) => p.id !== DECISION_KEY);
  // A box with no time shown is read as it stands (the server's AckSeen: no `at`, no check).
  const marked = reads.length ? answersReadOn(t, reads as readonly AckSeen[], at) : null;
  // A reply with no id of its own is one the list derives from the answer's read mark, which answersReadOn wrote; the
  // decision's is settled by the thread's state below. Any other such one, unread: not known.
  if (hit.some((x) => !x.key && !(marked || x.boxes?.includes(DECISION_KEY)))) return null;
  const keys = new Set(hit.flatMap((x) => x.key ?? []));
  const read = marked ?? t;
  if (read.closed) return read;
  type Reply = { id?: string; from?: string; kind?: string; acted?: unknown };
  const openerId = (read.opener as { id?: string } | undefined)?.id;
  const act = <M extends object>(m: M): M => {
    const replies = (m as { replies?: Reply[] }).replies;
    if (!replies?.some((r) => keys.has(r.id ?? (r.from === 'opener' ? openerId ?? '' : '')))) return m;
    return { ...m, replies: replies.map((r) => (!r.acted && keys.has(r.id ?? (r.from === 'opener' ? openerId ?? '' : '')) ? { ...r, acted: { at, how: r.kind === 'ask' ? 'choice' : 'ack' } } : r)) };
  };
  const opener = read.opener ? act(read.opener) : undefined;
  const acted = { ...read, messages: read.messages.map(act), ...(opener ? { opener } : {}) } as OrgThread;
  // His answer makes it the node's move, as the store draws his words at once (thread-drawn-now.ts heardOn).
  return answered ? heardOn(acted, undefined, undefined, at) : acted;
}

/**
 * What his presses leave on the card `t`: the status of the thread as it will be once they are written
 * (pressedOn), read from the one status list (status5Of), and whether a message of it is still his there.
 * The one reading of "what is left for him" by the status list: the card's head at his press (conversation-status.ts
 * heldHeadStatus) and the settle of a stay his words from elsewhere reach (ack-stay-draw.ts partLeft) ask here. Null: not known. Pure.
 */
export function leftOnPress(t: OrgThread, pressed: Pressed, now: number = Date.now()): PressLeft | null {
  const after = pressedOn(t, pressed, new Date(now).toISOString());
  if (!after) return null;
  const s = after as unknown as Status5Thread;
  const his = !after.closed && statusItemsOf(s).some((x) => { const m = messageStatus(x.item, now); return m === 'read' || m === 'decide'; });
  return { status: status5Of(s, now).thread, his };
}
