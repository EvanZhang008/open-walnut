/**
 * An assistant row's `rawText` (the reply as the session wrote it, with the lines Walnut hides from
 * a reply: history-parse.ts) is read by one client, the session menu's "Raw input & output". The
 * history route leaves it off every assistant row unless the read says `raw=1`, so the chat, the
 * phone and every other reader get exactly the rows they always did, and no reply travels twice.
 * The row keeps the written reply compactly (`rawTail`, lib/raw-reply.ts); the raw read gets it whole as `rawText`.
 * A user row's `rawText` (the message as the model received it) has always been served and stays.
 *
 * One rule at one place: `assistantRawTextFilter` is mounted on every `/api` request ahead of every
 * router and of the host replica's own answers (web/server.ts), so no route that returns parsed rows
 * (both history reads, both subagent reads, the v1 history, a replica's stream-file answers) can
 * serve the field by omission, and a new route needs nothing. Only the one raw read passes it.
 * tests/web/raw-text-filter-guard.test.ts enumerates the routes that return rows.
 */
import type { NextFunction, Request, Response } from 'express';
import { rawTextOf } from '../../lib/raw-reply.js';

/** The one read that keeps assistant `rawText`: the history of a session, with `raw=1`. */
const RAW_READ = /^\/sessions\/[^/]+\/history\/?$/i;
export const isRawHistoryRead = (req: Pick<Request, 'method' | 'path' | 'query'>): boolean =>
  req.method === 'GET' && req.query.raw === '1' && RAW_READ.test(req.path);

/** Express middleware (mounted on `/api`): every answer's rows lose an assistant `rawText`, but the raw read's. */
export function assistantRawTextFilter(req: Request, res: Response, next: NextFunction): void {
  assistantRawTextOnJson(res, isRawHistoryRead(req));
  next();
}

type Row = { role?: unknown; text?: string; rawText?: string; rawTail?: string };

const isAssistantWithRaw = (r: unknown): r is Row =>
  !!r && typeof r === 'object' && (r as Row).role === 'assistant' && ((r as Row).rawText !== undefined || (r as Row).rawTail !== undefined);

/** The rows without an assistant row's raw fields; the same array when none has any. */
export function withoutAssistantRawText<T>(rows: readonly T[]): T[] {
  if (!rows.some(isAssistantWithRaw)) return rows as T[];
  return rows.map((r) => {
    if (!isAssistantWithRaw(r)) return r;
    const { rawText: _raw, rawTail: _tail, ...rest } = r as Row & Record<string, unknown>;
    return rest as T;
  });
}

/** The rows with an assistant row's written reply whole in `rawText` (the raw read), `rawTail` folded into it. */
export function withWholeAssistantRawText<T>(rows: readonly T[]): T[] {
  if (!rows.some(isAssistantWithRaw)) return rows as T[];
  return rows.map((r) => {
    if (!isAssistantWithRaw(r)) return r;
    const { rawText: _raw, rawTail: _tail, ...rest } = r as Row & Record<string, unknown>;
    return { ...rest, rawText: rawTextOf(r) } as T;
  });
}

export function assistantRawTextOnJson(res: Response, raw: boolean): void {
  const json = res.json.bind(res);
  const rowsOf = raw ? withWholeAssistantRawText : withoutAssistantRawText;
  res.json = ((body: unknown) => {
    const b = body as { messages?: unknown; revisedMessages?: unknown } | null;
    if (!b || typeof b !== 'object' || (!Array.isArray(b.messages) && !Array.isArray(b.revisedMessages))) return json(body);
    return json({
      ...b,
      ...(Array.isArray(b.messages) ? { messages: rowsOf(b.messages) } : {}),
      ...(Array.isArray(b.revisedMessages) ? { revisedMessages: rowsOf(b.revisedMessages) } : {}),
    });
  }) as Response['json'];
}
