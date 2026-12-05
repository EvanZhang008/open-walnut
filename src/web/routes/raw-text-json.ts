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
import { assertNoRawFieldLeak, withoutAssistantRawText, withWholeAssistantRawText } from '../../lib/raw-reply.js';

export { withoutAssistantRawText, withWholeAssistantRawText };

/** The one read that keeps assistant `rawText`: the history of a session, with `raw=1`. */
const RAW_READ = /^\/sessions\/[^/]+\/history\/?$/i;
export const isRawHistoryRead = (req: Pick<Request, 'method' | 'path' | 'query'>): boolean =>
  req.method === 'GET' && req.query.raw === '1' && RAW_READ.test(req.path);

/** Express middleware (mounted on `/api`): every answer's rows lose an assistant `rawText`, but the raw read's. */
export function assistantRawTextFilter(req: Request, res: Response, next: NextFunction): void {
  assistantRawTextOnJson(res, isRawHistoryRead(req));
  next();
}

/** Tests and WALNUT_STRICT_RAW_FIELDS=1 scan every answer whole (lib/raw-reply.ts assertNoRawFieldLeak); off in production. */
const strictRawFields = (): boolean => process.env.VITEST === 'true' || process.env.WALNUT_STRICT_RAW_FIELDS === '1';

export function assistantRawTextOnJson(res: Response, raw: boolean): void {
  const json = res.json.bind(res);
  const rowsOf = raw ? withWholeAssistantRawText : withoutAssistantRawText;
  res.json = ((body: unknown) => {
    const b = body as { messages?: unknown; revisedMessages?: unknown } | null;
    if (!b || typeof b !== 'object') return json(body);
    const checked = (out: unknown): unknown => {
      if (strictRawFields()) assertNoRawFieldLeak(out, raw);
      return out;
    };
    const messages = Array.isArray(b.messages) ? rowsOf(b.messages) : undefined;
    const revised = Array.isArray(b.revisedMessages) ? rowsOf(b.revisedMessages) : undefined;
    // Nothing to change (no row holds a raw field): the body goes out as it is, never copied.
    if ((messages === undefined || messages === b.messages) && (revised === undefined || revised === b.revisedMessages)) return json(checked(body));
    return json(checked({ ...b, ...(messages ? { messages } : {}), ...(revised ? { revisedMessages: revised } : {}) }));
  }) as Response['json'];
}
