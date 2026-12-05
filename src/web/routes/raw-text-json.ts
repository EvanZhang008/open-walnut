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
import { withoutAssistantRawText, withWholeAssistantRawText } from '../../lib/raw-reply.js';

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

/**
 * In tests (and with WALNUT_STRICT_RAW_FIELDS=1) every answer is scanned whole for a raw field the
 * filter did not take off, wherever a route put its rows (`{ page: { messages } }` included): a new
 * route with its own shape fails its own route test instead of leaking. Off in production.
 */
const strictRawFields = (): boolean => process.env.VITEST === 'true' || process.env.WALNUT_STRICT_RAW_FIELDS === '1';

export function findLeakedRawField(value: unknown, raw: boolean, at = '$', depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 12) return undefined;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findLeakedRawField(value[i], raw, `${at}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  const o = value as Record<string, unknown>;
  if (o.rawTail !== undefined) return `${at}.rawTail`;
  if (!raw && o.role === 'assistant' && o.rawText !== undefined) return `${at}.rawText`;
  for (const k of Object.keys(o)) {
    const hit = findLeakedRawField(o[k], raw, `${at}.${k}`, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

export function assistantRawTextOnJson(res: Response, raw: boolean): void {
  const json = res.json.bind(res);
  const rowsOf = raw ? withWholeAssistantRawText : withoutAssistantRawText;
  res.json = ((body: unknown) => {
    const b = body as { messages?: unknown; revisedMessages?: unknown } | null;
    if (!b || typeof b !== 'object') return json(body);
    const checked = (out: unknown): unknown => {
      const leak = strictRawFields() ? findLeakedRawField(out, raw) : undefined;
      if (leak) throw new Error(`an answer carries an assistant row's raw field at ${leak}: take it off where the route builds its rows (lib/raw-reply.ts withoutAssistantRawText)`);
      return out;
    };
    const messages = Array.isArray(b.messages) ? rowsOf(b.messages) : undefined;
    const revised = Array.isArray(b.revisedMessages) ? rowsOf(b.revisedMessages) : undefined;
    // Nothing to change (no row holds a raw field): the body goes out as it is, never copied.
    if ((messages === undefined || messages === b.messages) && (revised === undefined || revised === b.revisedMessages)) return json(checked(body));
    return json(checked({ ...b, ...(messages ? { messages } : {}), ...(revised ? { revisedMessages: revised } : {}) }));
  }) as Response['json'];
}
