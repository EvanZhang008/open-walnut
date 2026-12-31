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
 *
 * A row's `asides` (the transcript's lines no chat draws: a note for the model alone, the engine's
 * bookkeeping) go the same way, and one step further: the raw read serves them only while the
 * experiment chat_hidden_parts is on, so with it off no read at all holds a note written for the
 * model alone (tests/web/routes/history-asides-raw-only.test.ts).
 */
import type { NextFunction, Request, Response } from 'express';
import { assertNoRawFieldLeak, withoutAssistantRawText, withWholeAssistantRawText } from '../../lib/raw-reply.js';
import { getConfig } from '../../core/config-manager.js';
import { experimentalEnabled } from '../../core/experimental.js';

export { withoutAssistantRawText, withWholeAssistantRawText };

/** The one read that keeps assistant `rawText`: the history of a session, with `raw=1`. */
const RAW_READ = /^\/sessions\/[^/]+\/history\/?$/i;
export const isRawHistoryRead = (req: Pick<Request, 'method' | 'path' | 'query'>): boolean =>
  req.method === 'GET' && req.query.raw === '1' && RAW_READ.test(req.path);

/** Express middleware (mounted on `/api`): every answer's rows lose an assistant `rawText`, but the raw read's. */
export function assistantRawTextFilter(req: Request, res: Response, next: NextFunction): void {
  if (!isRawHistoryRead(req)) {
    assistantRawTextOnJson(res, false);
    next();
    return;
  }
  // The raw read: its rows keep their asides only for a chat that draws hidden parts. The answer
  // is wrapped now; whether they stay is known before the route runs.
  let asides = false;
  assistantRawTextOnJson(res, true, () => asides);
  void hiddenPartsShown().then((on) => {
    asides = on;
    next();
  });
}

/** Whether chats draw hidden parts (experiment chat_hidden_parts); a config that cannot be read says no. */
async function hiddenPartsShown(): Promise<boolean> {
  try {
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'chat_hidden_parts');
  } catch {
    return false;
  }
}

/** Tests and WALNUT_STRICT_RAW_FIELDS=1 scan every answer whole (lib/raw-reply.ts assertNoRawFieldLeak); off in production. */
const strictRawFields = (): boolean => process.env.VITEST === 'true' || process.env.WALNUT_STRICT_RAW_FIELDS === '1';

/** `asides`: on the raw read, whether its rows keep the lines no chat draws, asked when the answer is sent (said nothing: they do not). */
export function assistantRawTextOnJson(res: Response, raw: boolean, asides: () => boolean = () => false): void {
  const json = res.json.bind(res);
  const rowsOf = raw ? <T>(rows: readonly T[]): T[] => withWholeAssistantRawText(rows, { asides: asides() }) : withoutAssistantRawText;
  res.json = ((body: unknown) => {
    const b = body as { messages?: unknown; revisedMessages?: unknown } | null;
    if (!b || typeof b !== 'object') return json(body);
    const checked = (out: unknown): unknown => {
      if (strictRawFields()) assertNoRawFieldLeak(out, raw ? { asides: asides() } : false);
      return out;
    };
    const messages = Array.isArray(b.messages) ? rowsOf(b.messages) : undefined;
    const revised = Array.isArray(b.revisedMessages) ? rowsOf(b.revisedMessages) : undefined;
    // Nothing to change (no row holds a raw field): the body goes out as it is, never copied.
    if ((messages === undefined || messages === b.messages) && (revised === undefined || revised === b.revisedMessages)) return json(checked(body));
    return json(checked({ ...b, ...(messages ? { messages } : {}), ...(revised ? { revisedMessages: revised } : {}) }));
  }) as Response['json'];
}
