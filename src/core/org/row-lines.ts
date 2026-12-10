/**
 * The thread lines of chat rows a client already holds (experiments reply_thread_line and
 * reply_turn_threads; reply-thread-index.ts withReplyThreads). A history read serves each row with
 * the fields the threads store gives it (`thread`, `wrote`), but a delta read serves only the rows
 * after the client's cursor: a reply that came in an earlier read, or one whose turn's write was
 * recorded after it came, never learned its lines until a reload (2026-12-10). So a delta also
 * carries `rowLines`: for the held rows of the span it placed, each row's id and those fields, ids
 * and titles only. Both the server (which builds it) and the client (which folds it in,
 * web/src/hooks/history-merge.ts) use this one module. Pure.
 */
import type { ReplyThread } from './reply-thread.js';

/**
 * Every field the history route adds to a row from the threads store, and how it reaches a row a
 * client already holds. tests/web/history-row-lines.test.ts fails on a field reply-thread-index.ts
 * sets on a row that is not named here.
 */
export const ROW_LINE_FIELDS = ['thread', 'wrote'] as const;
export type RowLineField = typeof ROW_LINE_FIELDS[number];

/** One held row's lines: its message id and the fields it has now. */
export interface RowLine { msgId: string; thread?: ReplyThread; wrote?: ReplyThread[] }

interface LinedRow { msgId?: string; thread?: ReplyThread; wrote?: readonly ReplyThread[] }

/** The lines of the placed rows that have any (and a message id). Pure. */
export function rowLinesOf(rows: readonly LinedRow[]): RowLine[] {
  const out: RowLine[] = [];
  for (const r of rows) {
    if (!r.msgId || (!r.thread && !r.wrote?.length)) continue;
    out.push({ msgId: r.msgId, ...(r.thread ? { thread: r.thread } : {}), ...(r.wrote?.length ? { wrote: [...r.wrote] } : {}) });
  }
  return out;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The held rows with the lines folded in, by message id: a row named takes each field its line
 * holds (a field it leaves out stays as the row has it). The same array when nothing changed. Pure.
 */
export function applyRowLines<R extends LinedRow>(rows: readonly R[], lines: readonly RowLine[] | undefined): readonly R[] {
  if (!lines?.length || !rows.length) return rows;
  const byId = new Map(lines.map((l) => [l.msgId, l]));
  let changed = false;
  const out = rows.map((r) => {
    const line = r.msgId ? byId.get(r.msgId) : undefined;
    if (!line) return r;
    let next: R | undefined;
    for (const f of ROW_LINE_FIELDS) {
      const v = line[f];
      if (v === undefined || same(r[f], v)) continue;
      next = { ...(next ?? r), [f]: v };
    }
    if (!next) return r;
    changed = true;
    return next;
  });
  return changed ? out : rows;
}
