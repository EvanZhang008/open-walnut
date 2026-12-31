/**
 * The thread lines of chat rows a client already holds (experiments reply_thread_line and
 * reply_turn_threads; reply-thread-index.ts withReplyThreads). A history read serves each row with
 * the fields the threads store gives it (`thread`, `wrote`), but a delta read serves only the rows
 * after the client's cursor: a reply that came in an earlier read, or one whose turn's write was
 * recorded after it came, never learned its lines until a reload (2026-12-10). So a delta that
 * places the rows behind its slice (reply-threads-json.ts) also carries `rowLines`: for those held
 * rows, each row's id and those fields, ids and titles only (and an entry's `replies` and `turnAt`, which the chat's
 * card finds its answer by: a reply's part filed at its turn's end gets its Acknowledge with no
 * reload); and `rowLinesFrom`, the first of them
 * whose turn it placed whole, from which a held row no line names has no `wrote` any more (a line
 * placed on a reply of a turn still running moves to the turn's last words when it ends).
 * A correction to a row's own thread (`thread`, after a merge or a split) reaches a held row this way
 * only while reply_turn_threads is on: with reply_thread_line alone, it shows after a reload.
 * Both the server (which builds it) and the client (which folds it in, web/src/hooks/history-merge.ts)
 * use this one module. Pure.
 */
import type { ReplyThread } from './reply-thread.js';

/**
 * Every field the history route adds to a row from the threads store, and how it reaches a row a
 * client already holds. tests/web/history-row-lines.test.ts fails on a field of the row type
 * (reply-thread-index.ts ReplyRow) typed as a thread that is not named here.
 */
export const ROW_LINE_FIELDS = ['thread', 'wrote', 'within'] as const;

/**
 * One held row's lines: its message id and the fields it has now. `tools`: the row is a tool row.
 * A tool row and the reply may share one message id (one assistant message, its call and its words):
 * the line goes to the row of its own kind only, never to both.
 */
export interface RowLine { msgId: string; tools?: true; thread?: ReplyThread; wrote?: ReplyThread[]; within?: ReplyThread[] }

interface LinedRow { msgId?: string; tools?: readonly unknown[]; thread?: ReplyThread; wrote?: readonly ReplyThread[]; within?: readonly ReplyThread[] }

const keyOf = (msgId: string, tools: boolean): string => `${tools ? 't' : 'w'}|${msgId}`;
const rowKey = (r: LinedRow): string | undefined => (r.msgId ? keyOf(r.msgId, !!r.tools?.length) : undefined);

/** The lines of the placed rows that have any (and a message id). Pure. */
export function rowLinesOf(rows: readonly LinedRow[]): RowLine[] {
  const out: RowLine[] = [];
  for (const r of rows) {
    if (!r.msgId || (!r.thread && !r.wrote?.length && !r.within?.length)) continue;
    out.push({ msgId: r.msgId, ...(r.tools?.length ? { tools: true as const } : {}), ...(r.thread ? { thread: r.thread } : {}), ...(r.wrote?.length ? { wrote: [...r.wrote] } : {}), ...(r.within?.length ? { within: [...r.within] } : {}) });
  }
  return out;
}

/** The first placed row with a message id: where a delta's `rowLinesFrom` points. Pure. */
export function firstRowId(rows: readonly LinedRow[]): string | undefined {
  return rows.find((r) => r.msgId)?.msgId;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The held rows with the lines folded in, by message id and kind: a row named takes each field its
 * line holds (a field it leaves out stays as the row has it). From the first row with id `from` on,
 * the lines are the whole answer for `wrote` and `within`: a row there no line gives it loses it. The same array
 * when nothing changed. Pure.
 */
export function applyRowLines<R extends LinedRow>(rows: readonly R[], lines: readonly RowLine[] | undefined, from?: string): readonly R[] {
  if ((!lines?.length && !from) || !rows.length) return rows;
  const byKey = new Map((lines ?? []).map((l) => [keyOf(l.msgId, !!l.tools), l]));
  const fromAt = from ? rows.findIndex((r) => r.msgId === from) : -1;
  let changed = false;
  const out = rows.map((r, i) => {
    const key = rowKey(r);
    const line = key ? byKey.get(key) : undefined;
    const whole = fromAt >= 0 && i >= fromAt;
    let next: R | undefined;
    for (const f of ROW_LINE_FIELDS) {
      const v = line?.[f];
      if (v === undefined) {
        if (!(whole && f !== 'thread' && r[f] !== undefined)) continue;
        const copy: R = { ...(next ?? r) };
        delete copy[f];
        next = copy;
        continue;
      }
      if (same(r[f], v)) continue;
      next = { ...(next ?? r), [f]: v };
    }
    if (!next) return r;
    changed = true;
    return next;
  });
  return changed ? out : rows;
}
