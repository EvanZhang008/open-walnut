/**
 * The emoji of a reply still being written, on his message at once: a history read brings it only when the reply is stored, and
 * an agent that goes on working after it would leave him with nothing on his message until its turn ends.
 *
 * Which message: the newest of his the running turn read. That is his bubble the CLI took (`delivered`) while no stored row
 * stands for it, else his newest row since the turn began (`from`). A row from before the turn never takes it: his new words are
 * no row yet then, and the emoji would stand on an older message.
 */
import { useMemo, useRef } from 'react';
import { hisNewestRow, reactionIn, type ReactedRow } from '../../../../src/core/history-reactions';
import { personWordsOf } from '../../../../src/core/sessions/transcript-sent-by';
import type { Reaction } from '../../../../src/lib/card-react';

interface LiveBlock { type: string; content?: string; parentToolUseId?: string }
type Row = ReactedRow & { msgId?: string };
type Sent = Row & { queueId: string; status: string; userUuid?: string };

/** The last emoji the blocks of the running turn put on his message, and which block says it. Pure. */
export function liveEmoji(blocks: readonly LiveBlock[], from: number): { emoji: string; no?: number; block: number } | undefined {
  for (let i = blocks.length - 1; i >= from; i--) {
    const b = blocks[i]!;
    if (b.type !== 'text' || b.parentToolUseId || !b.content?.includes('react="')) continue;
    const r = reactionIn(b.content, undefined);
    if (r) return { emoji: r.reaction.emoji, ...(r.no !== undefined ? { no: r.no } : {}), block: i };
  }
  return undefined;
}

/** One message of his, wherever it is drawn: its bubble while it is no stored row, its row after. */
interface His { text: string; id?: string; queueId?: string; /** A bubble's: the last row from before its turn, which its own row stands below. */ after?: string }
/** The message the running turn's emoji is for, or undefined. Pure. */
export function liveTarget(rows: readonly Row[], sent: readonly Sent[], from: number, no?: number): His | undefined {
  // A message its line names by number: its row, or nothing till the reply is stored (a bubble holds no number).
  if (no !== undefined) { const named = rows[hisNewestRow(rows, undefined, no)]; return named?.msgId ? { text: named.text.trim(), id: named.msgId } : undefined; }
  const bubble = sent.filter((m) => m.status === 'delivered').at(-1);
  if (bubble) return { text: bubble.text.trim(), queueId: bubble.queueId, ...(rows[from - 1]?.msgId ? { after: rows[from - 1]!.msgId! } : {}), ...(bubble.userUuid ? { id: bubble.userUuid } : {}) };
  const row = rows[hisNewestRow(rows)];
  return row && rows.indexOf(row) >= from ? { text: row.text.trim(), ...(row.msgId ? { id: row.msgId } : {}) } : undefined;
}

/** The row of that message, or -1 while it is none. A bubble whose row has another id (an engine that names its own): the newest row since the turn began that says its words, a note Walnut sent along with them left out. Pure. */
export function rowOfHis(rows: readonly Row[], his: His): number {
  const byId = his.id ? rows.findIndex((m) => m.msgId === his.id) : -1;
  if (byId >= 0 || !his.queueId) return byId;
  // By that row and no count: the turn's own mark moves as rows come (a first page, older ones above).
  const from = his.after ? rows.findIndex((m) => m.msgId === his.after) + 1 : 0;
  return rows.reduce((last, m, i) => (i >= from && m.role === 'user' && (m.text.trim() === his.text || personWordsOf(m) === his.text) ? i : last), -1);
}

/** `rows` and `sent` with `emoji` on that message: themselves where it is not drawn, or has one already. Pure. */
export function withLive<T extends Row, S extends Sent>(rows: T[], sent: S[] | undefined, emoji: string, his: His): { rows: T[]; sent: S[] | undefined } {
  const reactions: Reaction[] = [{ emoji, at: new Date(0).toISOString() }];
  const at = rowOfHis(rows, his);
  return {
    rows: at >= 0 && !rows[at]!.reactions ? rows.map((m, i) => (i === at ? { ...m, reactions } : m)) : rows,
    sent: his.queueId && sent?.some((m) => m.queueId === his.queueId) ? sent.map((m) => (m.queueId === his.queueId ? { ...m, reactions } : m)) : sent,
  };
}

interface Kept { emoji: string; block: number; his: His }
/**
 * The emoji a turn that ended put on `k.his`, while no read brought that message with one of its own. Its row, once found, is
 * named by its id, so the same words sent later never take it; the next turn's blocks may count from 0 again. Pure.
 */
export function afterTurn(k: Kept, rows: readonly Row[]): Kept | null {
  const row = rows[rowOfHis(rows, k.his)];
  if (row?.reactions) return null;
  return { ...k, block: -1, his: row?.msgId ? { ...k.his, id: row.msgId } : k.his };
}

/**
 * `rows` and `sent` with the running turn's emoji. It keeps the message it was put on, whatever he sends after it, and once the
 * turn ended it stays till a read brings his message with an emoji of its own: a read made while the reply was not stored yet has his row and
 * no emoji, and it would go for a moment.
 */
export function useLiveReaction<T extends Row, S extends Sent>(rows: T[], sent: S[] | undefined, blocks: readonly LiveBlock[], completedLen: number, from: () => number): { rows: T[]; sent: S[] | undefined } {
  const kept = useRef<Kept | null>(null);
  const live = useMemo(() => liveEmoji(blocks, completedLen), [blocks, completedLen]);
  const emoji = live?.emoji, block = live?.block, no = live?.no;
  return useMemo(() => {
    if (emoji && block !== undefined) {
      const his = kept.current?.block === block ? kept.current.his : liveTarget(rows, sent ?? [], from(), no);
      kept.current = his ? { emoji, block, his } : null;
    } else if (kept.current) {
      kept.current = afterTurn(kept.current, rows);
    }
    const k = kept.current;
    return k ? withLive(rows, sent, k.emoji, k.his) : { rows, sent };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `from` reads the turn's mark, a ref
  }, [rows, sent, emoji, block, no]);
}
