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

/**
 * A line of the transcript that no chat draws, kept beside the row it stands before (`asides`):
 * a note Walnut wrote for the model alone (lib/hidden-from-chat.ts), and the engine's own
 * bookkeeping (a turn's duration, a hook summary, the copies of its requests, a cache warm-up, a
 * background task's notice, a branch that was rewound). Like an assistant row's written reply it
 * is a raw field: only the raw read serves it (web/routes/raw-text-json.ts), for a chat that
 * draws hidden parts (experiment chat_hidden_parts). Every other reader gets rows without it, so
 * a note for the model alone is still in no chat by default, on any screen.
 */
export interface HistoryAside {
  /** Whose line it is: Walnut's own, or the engine's. */
  who: 'walnut' | 'engine';
  /** What it is, in the transcript's own words (`note`, `system:turn_duration`, `cli-line`, `rewound`;
   *  `lines`: the engine's state lines at one place, named and counted in `text`). */
  kind: string;
  /** The line as written, cut at ASIDE_TEXT_MAX; '' where only its count is kept. */
  text: string;
  /** Its whole length when `text` was cut. */
  cut?: number;
  /** How many lines this one stands for (the engine's state lines at one place, a rewound branch). */
  count?: number;
  /** It stands after its row, not before it: no row came after it in the stretch that was parsed
   *  (the transcript's end, or the end of a window of it). */
  after?: true;
  /** `lines` only: what each state line holds, in the order written (the first
   *  ASIDE_LINES_DETAIL_MAX different ones; `text` names and counts them all). */
  lines?: AsideLineDetail[];
}

/** One of the engine's state lines at a place: its name and its own fields as JSON. */
export interface AsideLineDetail {
  /** The engine's own name for it (`last-prompt`, `attachment:output_style`). */
  name: string;
  /** Its own fields as one line of JSON, the first ASIDE_LINE_TEXT_MAX characters; '' when nothing
   *  of it is kept (a request copy). */
  text: string;
  /** `text` is only the start of it (how much more there is was not read). */
  more?: true;
  /** The line's size, where nothing of it is kept. */
  size?: number;
  /** How many times it stands there in a row, written the same. */
  count?: number;
}

/** An aside keeps this much of its line: a background task's notice runs to tens of kilobytes. */
export const ASIDE_TEXT_MAX = 2000;
/** ...and this much of one of the engine's system lines, which every turn writes (a hook summary
 *  repeats each hook's command): measured on a day-long session the asides add about 4% to the parse. */
export const ASIDE_SYSTEM_TEXT_MAX = 600;

/** ...and this much of one of its state lines (a request's parameters, an attachment), several
 *  before every reply: measured on a day-long session (a 33 MB transcript, 2,300 such lines) they
 *  are 0.46 MB, 15% of its parsed rows. Only this much of a line is read (history-parse.ts
 *  ownFieldsHead): writing each line out whole first made that parse take half as long again;
 *  read this way it took 8% and 30% longer in two rounds of 16 runs on a busy host (78 ms without). */
export const ASIDE_LINE_TEXT_MAX = 300;
/** One place keeps the fields of this many different state lines; the rest are only named and counted. */
export const ASIDE_LINES_DETAIL_MAX = 12;

/** A kind is a short name: one taken from a transcript line (a system line's subtype) is cut to this. */
export const ASIDE_KIND_MAX = 80;
/** A row keeps at most this many asides; the rest are one counted aside (`more`). */
export const ASIDES_PER_ROW_MAX = 40;

/** One aside: its text cut to the cap, and never the body of an AI-only envelope. */
export function historyAside(who: HistoryAside['who'], kind: string, text: string, count?: number): HistoryAside {
  const whole = redactAiOnly(text);
  const max = kind.startsWith('system:') ? ASIDE_SYSTEM_TEXT_MAX : ASIDE_TEXT_MAX;
  return {
    who, kind: kind.length > ASIDE_KIND_MAX ? kind.slice(0, ASIDE_KIND_MAX) : kind,
    text: own(whole.length > max ? whole.slice(0, max) : whole),
    ...(whole.length > max ? { cut: whole.length } : {}),
    ...(count !== undefined && count > 1 ? { count } : {}),
  };
}

/**
 * One state line's detail: the start of its own fields (`more`: there is more of it), or its size
 * alone. The text is given as written out for this (never a slice of the line), so it is kept as it is.
 */
export function asideLineDetail(name: string, kept: { text: string; more?: boolean } | { size: number }): AsideLineDetail {
  if ('size' in kept) return { name, text: '', size: kept.size };
  return { name, text: kept.text, ...(kept.more ? { more: true as const } : {}) };
}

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

type Row = { role?: unknown; text?: string; rawText?: string; rawTail?: string; asides?: unknown };

const isAssistantWithRaw = (r: unknown): r is Row =>
  !!r && typeof r === 'object' && (r as Row).role === 'assistant' && ((r as Row).rawText !== undefined || (r as Row).rawTail !== undefined);
/** A row of any role that carries the lines no chat draws (HistoryAside). */
const hasAsides = (r: unknown): r is Row => !!r && typeof r === 'object' && (r as Row).asides !== undefined;

/** A copy of the row without its asides. */
function withoutAsides<T extends object>(row: T): T {
  const { asides, ...rest } = row as T & { asides?: unknown };
  void asides;
  return rest as T;
}

/** The rows without any row's asides, their raw text kept; the same array when none has any. */
export function withoutRowAsides<T>(rows: readonly T[]): T[] {
  if (!rows.some(hasAsides)) return rows as T[];
  return rows.map((r) => (hasAsides(r) ? withoutAsides(r as T & object) : r));
}

/**
 * The rows as every reader but the raw read gets them: no assistant row's raw fields, no row's
 * asides; the same array when none has any.
 */
export function withoutAssistantRawText<T>(rows: readonly T[]): T[] {
  if (!rows.some((r) => isAssistantWithRaw(r) || hasAsides(r))) return rows as T[];
  return rows.map((r) => {
    const plain = hasAsides(r) ? withoutAsides(r as T & object) : r;
    return isAssistantWithRaw(plain) ? (withoutRawFields(plain as Row & Record<string, unknown>) as T) : plain;
  });
}

/**
 * The rows with an assistant row's written reply whole in `rawText` (the raw read), `rawTail`
 * folded into it. Each row's asides come off unless `asides: true` says to keep them: they are
 * for a chat that draws hidden parts, and the raw read serves them only while that experiment is
 * on, so a caller that says nothing never serves a note written for the model alone.
 */
export function withWholeAssistantRawText<T>(rows: readonly T[], opts: { asides?: boolean } = {}): T[] {
  const dropAsides = opts.asides !== true;
  if (!rows.some((r) => isAssistantWithRaw(r) || (dropAsides && hasAsides(r)))) return rows as T[];
  return rows.map((r) => {
    const row = dropAsides && hasAsides(r) ? withoutAsides(r as T & object) : r;
    if (!isAssistantWithRaw(row)) return row;
    return { ...withoutRawFields(row as Row & Record<string, unknown>), rawText: redactAiOnly(rawTextOf(row) ?? '') } as T;
  });
}

/**
 * A scan of a whole answer for a raw field the filter did not take off, wherever a route put its
 * rows (`{ page: { messages } }` included): the path of the first one. The raw read may hold a whole
 * `rawText`, never a `rawTail`, and a row's `asides` only where `raw` says so (`{ asides: true }`:
 * the experiment that draws them is on).
 */
export function findLeakedRawField(value: unknown, raw: boolean | { asides: boolean }, at = '$', depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 12) return undefined;
  const asidesOk = typeof raw === 'object' && raw.asides;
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
  if (!asidesOk && o.asides !== undefined) return `${at}.asides`;
  for (const k of Object.keys(o)) {
    const hit = findLeakedRawField(o[k], raw, `${at}.${k}`, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}


/** Throws when an answer still carries a raw field (tests and strict runs: a new route with its own shape fails its own test). */
export function assertNoRawFieldLeak(body: unknown, raw: boolean | { asides: boolean }): void {
  const leak = findLeakedRawField(body, raw);
  if (leak) throw new Error(`an answer carries an assistant row's raw field at ${leak}: take it off where the route builds its rows (withoutAssistantRawText)`);
}
