/**
 * Whether he has seen a card: the ONE rule every surface that draws a thread's card reads (the chat's
 * cards today, web/src/components/sessions/chat-thread-card-grey.ts; the Threads page and its counts
 * next). 2026-12-14, the user, paraphrased: white is a card he has not seen, grey one he has; seen is
 * his Acknowledge, his choice or his reply; every card can be marked seen whatever its thread's state
 * (closed, needs him, replaced by a newer reply), and a mark never closes the thread nor changes it.
 *
 * The mark is kept on the server (card-seen-store.ts, route /api/v1/tasks/:id/card-seen), so a reload
 * and another browser read it too. It names ONE card by stable ids, never by its words: the thread
 * (`thread`, as it is now: the server resolves a merged id to the thread it lives in when it writes
 * and when it reads, and a moved thread keeps its id, so its new node reads it) and the chat row that
 * drew it (`row`: the reply row's own message id). A reply of the request layer records that row
 * (thread-requests.ts ThreadReply.msgId, when known), so the Threads page finds the same mark from a
 * reply (replySeenMarkOf). It records only his Acknowledge: his choice and his reply come from their own
 * stores (SeenFacts), never from a caller's word. Every mark records its writer (`by`): a session may
 * write one too (agent parity), and only his own (`by` human) greys his card.
 *
 * Pure, no imports: the web calls it as the server does.
 */

/** How he saw a card: his Acknowledge, his choice on its decision, his reply, or it held no words for him. */
export type SeenHow = 'acknowledged' | 'chose' | 'replied' | 'nothing';

/** One card: its thread (as it is now) and the chat row that drew it (its message id). */
export interface CardRef { thread: string; row: string }

/** A card's seen mark as the store keeps it: his Acknowledge, when (the server's clock) and by whom ("human" or "task:<id>"). */
export interface SeenMark extends CardRef { how: 'acknowledged'; at: string; by: string }

/** The writer of a mark that greys his card: he himself (a session's mark is kept, and greys nothing). */
export const HUMAN_BY = 'human';

/** How long a card's Undo is offered after its mark, on the web and on the server: as long as a press's Undo record lasts (thread-ack-undo.ts ACK_UNDO_MS). */
export const SEEN_UNDO_MS = 15 * 60_000;

/** The most a row id holds: an id, never words. */
export const CARD_REF_MAX = 200;
/** A thread id as the store writes it (threads-model.ts THREAD_ID_RE, repeated: this module imports nothing). */
const THREAD_RE = /^th-[a-f0-9]{6,32}$/;

/** One string for a card, the store's key. Pure. */
export const seenKeyOf = (c: CardRef): string => `${c.thread}\n${c.row}`;

/** A card named whole and in shape (the route's check of what it is sent), else null. Pure. */
export function cardRefOf(v: unknown): CardRef | null {
  const x = v as Partial<Record<keyof CardRef, unknown>> | null | undefined;
  if (!x || typeof x !== 'object') return null;
  const { thread, row } = x;
  if (typeof thread !== 'string' || !THREAD_RE.test(thread)) return null;
  if (typeof row !== 'string' || !row.trim() || row.length > CARD_REF_MAX || /[\r\n]/u.test(row)) return null;
  return { thread, row };
}

/** A mark as read from disk or the wire: kept only whole, else dropped. Pure. */
export function normalizeSeenMark(v: unknown): SeenMark | null {
  const ref = cardRefOf(v);
  const x = v as Partial<Record<keyof SeenMark, unknown>>;
  if (!ref || x.how !== 'acknowledged') return null;
  if (typeof x.at !== 'string' || !Number.isFinite(Date.parse(x.at)) || typeof x.by !== 'string' || !x.by) return null;
  return { ...ref, how: 'acknowledged', at: x.at, by: x.by };
}

/** The mark of the card `c` among `marks` (its thread as it is now, its row), the newest; null: none. Pure. */
export function seenMarkOf(marks: readonly SeenMark[] | null | undefined, c: CardRef): SeenMark | null {
  let best: SeenMark | null = null;
  for (const m of marks ?? []) {
    if (m.thread !== c.thread || m.row !== c.row) continue;
    if (!best || Date.parse(m.at) > Date.parse(best.at)) best = m;
  }
  return best;
}

/**
 * The mark of the card a reply of the request layer was drawn on in the chat (its `msgId`, the chat
 * row's message id, when the store knows it); null: none, or no row known (never matched by words). Pure.
 */
export function replySeenMarkOf(marks: readonly SeenMark[] | null | undefined, thread: string, reply: { msgId?: string | undefined }): SeenMark | null {
  return reply.msgId ? seenMarkOf(marks, { thread, row: reply.msgId }) : null;
}

/** What a surface knows of one card, each from its own store; absent: not so. */
export interface SeenFacts {
  /** The card's seen mark (seenMarkOf), or his press of it on its way to the store. */
  mark?: { by: string } | null | undefined;
  /**
   * The card has a box to read (the chat's `ack` standing): that box's read decides, and a mark on the
   * card is not read, so no surface says seen while the thread's store says unread.
   */
  boxToRead?: boolean | undefined;
  /** His own reply from the card is stored, or the server took the one on its way. */
  replied?: boolean | undefined;
  /** His choice on the card's decision is stored. */
  chose?: boolean | undefined;
  /** The thread's store records his read of the card's own box: by his Acknowledge, or another way. */
  read?: 'acknowledged' | 'read' | null | undefined;
  /** The card asks nothing of him: its words only say the work goes on. */
  nothingForHim?: boolean | undefined;
}

/** How a seen card was seen; `read`: a read the thread's store records another way than by his press. */
export type Seen = SeenHow | 'read';

/**
 * Is this card seen, and how: null is white (not seen), anything else grey. His reply first (the
 * newest thing he did on it), then his choice, then his own mark (on a card with no box to read), then
 * a read the thread's store records, then a card that held nothing for him. Pure.
 */
export function cardSeen(f: SeenFacts): Seen | null {
  if (f.replied) return 'replied';
  if (f.chose) return 'chose';
  if (f.mark && f.mark.by === HUMAN_BY && !f.boxToRead) return 'acknowledged';
  if (f.read) return f.read;
  if (f.nothingForHim) return 'nothing';
  return null;
}
