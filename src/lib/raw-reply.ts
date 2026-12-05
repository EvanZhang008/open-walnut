/**
 * An assistant row's reply as the session wrote it, for the raw view, kept small. A row holds the
 * reply the chat shows (`text`); what Walnut hides from it sits at its end in nearly every case (a
 * card line, a status report, a marker), so the row stores only what follows `text` (`rawTail`)
 * and the whole written reply (`rawText`) only when the display text is not its start (a version
 * tag cut off the front, a line taken from the middle). Measured on a session whose every reply
 * ends with a status report: the whole text per row added 76% to the parse's JSON, the tail adds
 * about 4% (tests/lib/raw-reply.test.ts holds the shape). The history route gives the raw view
 * the whole text (`rawTextOf`) and every other reader neither field (web/routes/raw-text-json.ts).
 * The raw view is a person's view too: a whole `rawText` never holds the body of an AI-only
 * envelope (lib/ai-only-envelope.ts), neither as stored nor as handed to the view.
 */
import { redactAiOnly } from './ai-only-envelope.js';

export interface RawFields { rawText?: string; rawTail?: string }

/** A copy that owns its characters: a slice of a long reply would keep the whole reply alive. */
const own = (s: string): string => (s.length < 13 ? s : Buffer.from(s, 'utf8').toString('utf8'));

/** The fields that keep `raw` for a row showing `shown`: none when they read the same. */
export function rawFields(shown: string, raw: string): RawFields {
  if (raw === shown) return {};
  if (raw.startsWith(shown)) return { rawTail: own(raw.slice(shown.length)) };
  return { rawText: redactAiOnly(raw) };
}

/** The reply as written, or undefined when it is what the row shows. */
export function rawTextOf(row: { text?: string } & RawFields): string | undefined {
  if (row.rawText !== undefined) return row.rawText;
  return row.rawTail !== undefined ? (row.text ?? '') + row.rawTail : undefined;
}

/** The row with its raw fields set to keep `raw` against its current `text` (a copy-free update of a row being built). */
export function keepRaw<T extends { text: string } & RawFields>(row: T, raw: string): T {
  delete row.rawText;
  delete row.rawTail;
  return Object.assign(row, rawFields(row.text, raw));
}

/** A copy of the row without its raw fields. */
export function withoutRawFields<T extends RawFields>(row: T): Omit<T, 'rawText' | 'rawTail'> {
  const { rawText, rawTail, ...rest } = row;
  void rawText; void rawTail;
  return rest;
}

type Row = { role?: unknown; text?: string; rawText?: string; rawTail?: string };

const isAssistantWithRaw = (r: unknown): r is Row =>
  !!r && typeof r === 'object' && (r as Row).role === 'assistant' && ((r as Row).rawText !== undefined || (r as Row).rawTail !== undefined);

/** The rows without an assistant row's raw fields; the same array when none has any. */
export function withoutAssistantRawText<T>(rows: readonly T[]): T[] {
  if (!rows.some(isAssistantWithRaw)) return rows as T[];
  return rows.map((r) => {
    return isAssistantWithRaw(r) ? (withoutRawFields(r as Row & Record<string, unknown>) as T) : r;
  });
}

/** The rows with an assistant row's written reply whole in `rawText` (the raw read), `rawTail` folded into it. */
export function withWholeAssistantRawText<T>(rows: readonly T[]): T[] {
  if (!rows.some(isAssistantWithRaw)) return rows as T[];
  return rows.map((r) => {
    if (!isAssistantWithRaw(r)) return r;
    return { ...withoutRawFields(r as Row & Record<string, unknown>), rawText: redactAiOnly(rawTextOf(r) ?? '') } as T;
  });
}

/**
 * A scan of a whole answer for a raw field the filter did not take off, wherever a route put its
 * rows (`{ page: { messages } }` included): the path of the first one. The raw read may hold a whole
 * `rawText`, never a `rawTail`.
 */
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


/** Throws when an answer still carries a raw field (tests and strict runs: a new route with its own shape fails its own test). */
export function assertNoRawFieldLeak(body: unknown, raw: boolean): void {
  const leak = findLeakedRawField(body, raw);
  if (leak) throw new Error(`an answer carries an assistant row's raw field at ${leak}: take it off where the route builds its rows (withoutAssistantRawText)`);
}
