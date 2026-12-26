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
 * drew it (`row`: the reply row's own message id). The thread is the one the card names (the reply's
 * own, as it was when drawn): two cards of one row stay two after a later merge (review r2 L3); the
 * server keeps it only while that id is one of the node's threads or in one's `was`. A reply of the
 * request layer records that row (thread-requests.ts ThreadReply.msgId, when known), so the Threads
 * page finds the same mark from a reply (replySeenMarkOf, by the thread's ids). It records only his
 * Acknowledge: his choice and his reply come from their own stores (SeenFacts), never from a caller's
 * word. Every mark records its writer (`by`): a session may write one too (agent parity), kept beside
 * his, never in place of it; only his own (`by` human) greys his card.
 *
 * A reply is seen by one rule on every surface (replySeen): the chat card calls it today, and the
 * Threads page, its counts and the phone must call it when they read these marks, never the box's own
 * read alone (owner, 2026-12-15). It reads
 * his recorded read of the reply's box (boxReadByHim), even once newer words replaced that box, so a box
 * he read anywhere is never asked of him again (review r2 M1); and his mark of the card made before its
 * box was filed (a card he marked while no box held its words, whose box the store filed later): the
 * box holds words he already saw, so it reads seen through that mark. No listener copies a mark into
 * the thread's store (the box's read stays unread there): a reader that asks the box alone says unread
 * where he saw it.
 *
 * Pure, no imports: the web calls it as the server does.
 */

/** How he saw a card: his Acknowledge, his choice on its decision, his reply, or it held no words for him. */
export type SeenHow = 'acknowledged' | 'chose' | 'replied' | 'nothing';

/** One card: its thread (as it is now) and the chat row that drew it (its message id). */
export interface CardRef { thread: string; row: string }

/**
 * A card's seen mark as the store keeps it: his Acknowledge, when (the server's clock) and by whom ("human" or "task:<id>").
 * `reply`: written beside a press that named the card's reply, so while that reply is on its thread, the thread's own record
 * of it says whether he read it, never this mark: his Undo on the Threads page takes back that record alone (2026-12-26).
 */
export interface SeenMark extends CardRef { how: 'acknowledged'; at: string; by: string; reply?: true }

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
  return { ...ref, how: 'acknowledged', at: x.at, by: x.by, ...(x.reply === true ? { reply: true } : {}) };
}

/** One string for a card's mark by one writer: a card keeps one mark per writer. Pure. */
export const seenWriterKeyOf = (m: CardRef & { by: string }): string => `${seenKeyOf(m)}\n${m.by}`;

/** Of two marks of one card, the one that answers for it: his own first, else the newer. Pure. */
const better = (a: SeenMark, b: SeenMark | null): boolean =>
  !b || ((a.by === HUMAN_BY) !== (b.by === HUMAN_BY) ? a.by === HUMAN_BY : Date.parse(a.at) > Date.parse(b.at));

/** The mark of the card `c` among `marks`: his own when there is one, else the newest; null: none. Pure. */
export function seenMarkOf(marks: readonly SeenMark[] | null | undefined, c: CardRef): SeenMark | null {
  let best: SeenMark | null = null;
  for (const m of marks ?? []) if (m.thread === c.thread && m.row === c.row && better(m, best)) best = m;
  return best;
}

/**
 * The mark of the card a reply of the request layer was drawn on in the chat (its `msgId`, the chat
 * row's message id, when the store knows it); null: none, or no row known (never matched by words). Pure.
 */
export function replySeenMarkOf(marks: readonly SeenMark[] | null | undefined, thread: { id: string; was?: readonly string[] | undefined }, reply: { msgId?: string | undefined }): SeenMark | null {
  if (!reply.msgId) return null;
  let best: SeenMark | null = null;
  // The card named the thread as it was then: its id now, or one merged into it since.
  for (const id of [thread.id, ...(thread.was ?? [])]) {
    const m = seenMarkOf(marks, { thread: id, row: reply.msgId });
    if (m && better(m, best)) best = m;
  }
  return best;
}

/** What a surface knows of one card, each from its own store; absent: not so. */
export interface SeenFacts {
  /** The card's seen mark (seenMarkOf), or his press of it on its way to the store (`at`: when the store took it). */
  mark?: { by: string; at?: string | undefined } | null | undefined;
  /**
   * The card has a box to read (the chat's `ack` standing): that box's read decides, and a mark on the
   * card is not read here (replySeen reads one made before the box was filed: markedBeforeBox).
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
  /** The card has no box to read and was drawn before the seen-mark store began (its `since`): an upgrade never turns it white. */
  earlier?: boolean | undefined;
}

/** How a seen card was seen; `read`: a read the thread's store records another way than by his press; `earlier`: before the store began. */
export type Seen = SeenHow | 'read' | 'earlier';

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
  if (f.earlier && !f.boxToRead) return 'earlier';
  if (f.nothingForHim) return 'nothing';
  return null;
}

/** What a thread's store records of his reads (OrgThread's own fields, by shape: this module imports nothing). */
export interface ThreadReads {
  ackUndo?: ReadonlyArray<{ boxes: readonly string[] }> | undefined;
  closed?: { how?: string | undefined; by?: string | undefined; reacted?: unknown; at: string } | undefined;
  ackedAt?: string | undefined;
}

/**
 * His Acknowledge read the box `boxId` filed at `filedAt` (ms): a press of his on it in reach of its
 * Undo, his Acknowledge of the card after it, or his own close of the card after it (a press that
 * closes the card stores only the close: `closed`, how 'acked', by 'human', with no read of the box
 * nor `ackedAt`: thread-answer-ack.ts). A close Walnut recorded from his reaction (`reacted`) is no
 * press of his. Whether the box is open now or newer words replaced it does not matter: he read it.
 * Pure.
 */
export function boxReadByHim(t: ThreadReads, boxId: string, filedAt: number): boolean {
  if (t.ackUndo?.some((r) => r.boxes.includes(boxId))) return true;
  const c = t.closed;
  if (c?.how === 'acked' && c.by === HUMAN_BY && !c.reacted && Number.isFinite(filedAt) && Date.parse(c.at) >= filedAt) return true;
  const acked = t.ackedAt ? Date.parse(t.ackedAt) : Number.NaN;
  return Number.isFinite(acked) && Number.isFinite(filedAt) && acked >= filedAt;
}

/** The reply's box on the thread's card: its ack id (absent: the caller read the box already), when its words were filed (ms), and whether it is still there to read. */
export interface ReplyBox { id?: string | undefined; filedAt: number; open: boolean }

/** His own mark of the card, taken before its box was filed: the box holds words he already saw. Pure. */
export function markedBeforeBox(mark: SeenFacts['mark'], box: ReplyBox | null | undefined): boolean {
  if (!mark || mark.by !== HUMAN_BY || !mark.at || !box) return false;
  const at = Date.parse(mark.at);
  return Number.isFinite(at) && Number.isFinite(box.filedAt) && box.filedAt > at;
}

/**
 * Is this reply (one card of a thread) seen, and how: the one rule every reader calls (the chat card,
 * chat-thread-card-grey.ts cardGreyOf; the Threads page, its counts and the phone next), never the box's
 * read alone. `box`: the reply's box on the thread's card; absent, no box holds its words. Seen by his
 * recorded read of that box wherever he made it (the Threads list too), replaced or not (`t`; or `read`,
 * when the caller read the box already); by his mark of the card made before the box was filed
 * (markedBeforeBox); else a mark counts only where no box is to read. Pure.
 */
export function replySeen(t: ThreadReads | null, f: Omit<SeenFacts, 'boxToRead'> & { box?: ReplyBox | null | undefined }): Seen | null {
  const boxRead = f.read ?? (t && f.box?.id && boxReadByHim(t, f.box.id, f.box.filedAt) ? 'acknowledged' : null);
  const read = boxRead ?? (markedBeforeBox(f.mark, f.box) ? 'acknowledged' : null);
  return cardSeen({ ...f, boxToRead: !!f.box?.open, read });
}
