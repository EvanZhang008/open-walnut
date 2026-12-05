/**
 * An assistant row's `rawText` (the reply as the session wrote it, with the lines Walnut hides from
 * a reply: history-parse.ts) is read by one client, the session menu's "Raw input & output". The
 * history route leaves it off every assistant row unless the read says `raw=1`, so the chat, the
 * phone and every other reader get exactly the rows they always did, and no reply travels twice.
 * A user row's `rawText` (the message as the model received it) has always been served and stays.
 * One wrap per response, like replyThreadsOnJson.
 */
import type { Response } from 'express';

type Row = { role?: unknown; rawText?: unknown };

/** The rows without an assistant row's `rawText`; the same array when none has one. */
export function withoutAssistantRawText<T>(rows: readonly T[]): T[] {
  const has = (r: unknown): boolean => !!r && typeof r === 'object' && (r as Row).role === 'assistant' && (r as Row).rawText !== undefined;
  if (!rows.some(has)) return rows as T[];
  return rows.map((r) => {
    if (!has(r)) return r;
    const { rawText: _raw, ...rest } = r as Row & Record<string, unknown>;
    return rest as T;
  });
}

export function assistantRawTextOnJson(res: Response, raw: boolean): void {
  if (raw) return;
  const json = res.json.bind(res);
  res.json = ((body: unknown) => {
    const b = body as { messages?: unknown; revisedMessages?: unknown } | null;
    if (!b || typeof b !== 'object' || (!Array.isArray(b.messages) && !Array.isArray(b.revisedMessages))) return json(body);
    return json({
      ...b,
      ...(Array.isArray(b.messages) ? { messages: withoutAssistantRawText(b.messages) } : {}),
      ...(Array.isArray(b.revisedMessages) ? { revisedMessages: withoutAssistantRawText(b.revisedMessages) } : {}),
    });
  }) as Response['json'];
}
