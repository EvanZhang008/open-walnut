/**
 * Where his lines reached the running turn, against its messages (review step 2b r1, blocker and M2):
 * a line the CLI took mid-turn (SESSION_USER_LINE, its command_lifecycle `started`) was not read by the
 * messages written before it, nor by a thread write made before it. Each message of the turn and each
 * line taken gets the next number of one count, so their order is known without trusting two clocks
 * to differ; a take keeps its time too (the event's own, as the delivery ledger writes it), for the
 * writes, which only carry times. The rows written to the CLI before anything of the turn was seen
 * (SESSION_MESSAGES_DELIVERED into a window not opened yet) are the line that began the turn: the
 * CLI names a line only when it waits behind a turn, so that line has no take (review step 2b r2, M2).
 * Kept with the turn's window and emptied with it (derive/session.ts takeReplies). Pure.
 */
import type { TurnTake, TurnWindow } from '../turn-window.js';

/** The most lines a turn keeps marks of; the oldest go first (a turn that took more is rare). */
export const TAKES_MAX = 24;
/** The most messages a turn keeps numbers of (twice the window of messages: sent-back ones too); the oldest go first. */
export const MESSAGES_MAX = 24;

export interface TurnMarks {
  /** The last number given. */
  seq: number;
  /** Each message's number and when it began, by its window key (derive/session.ts noteTurnReply). At most MESSAGES_MAX. */
  messages: Map<string, { seq: number; at?: number }>;
  takes: TurnTake[];
  /** The queue rows of the line that began the turn: written before anything of it was seen. */
  opening: string[];
}

const rowIdsOf = (rowIds: unknown): string[] => (Array.isArray(rowIds) ? rowIds.filter((x): x is string => typeof x === 'string' && !!x) : []);

/** The window opens at the turn's first sign: a line written to it, a message, a tool call or a line taken. */
function opened(marks: TurnMarks | undefined): TurnMarks {
  return marks ?? { seq: 0, messages: new Map(), takes: [], opening: [] };
}

/** A message of the turn began (its first text): numbered once. */
export function markMessage(marks: TurnMarks | undefined, key: string, at?: number): TurnMarks {
  const out = opened(marks);
  if (!out.messages.has(key)) {
    out.messages.set(key, { seq: ++out.seq, ...(at !== undefined ? { at } : {}) });
    if (out.messages.size > MESSAGES_MAX) out.messages.delete(out.messages.keys().next().value as string);
  }
  return out;
}

/** The CLI took a line carrying `rowIds` (none: a line no queue row carried, which still orders the rest). */
export function markTake(marks: TurnMarks | undefined, rowIds: unknown, at: number): TurnMarks {
  const out = opened(marks);
  out.takes.push({ rowIds: rowIdsOf(rowIds), seq: ++out.seq, at });
  if (out.takes.length > TAKES_MAX) out.takes.shift();
  return out;
}

/**
 * Rows were written to the CLI. Into a window not opened yet: the line that begins the turn. Into an
 * open one: a line written mid-turn, which only its take places (a CLI that tells no takes: nowhere).
 */
export function markWritten(marks: TurnMarks | undefined, rowIds: unknown): TurnMarks {
  if (marks) return marks;
  const out = opened(undefined);
  out.opening = rowIdsOf(rowIds).slice(0, TAKES_MAX);
  return out;
}

/** The turn did something with no message (a tool call): the window is open, so a line written after it is mid-turn. */
export function markActive(marks: TurnMarks | undefined): TurnMarks {
  return opened(marks);
}

/** An event's own time (BusEvent.timestamp: a host fact keeps its own), unless missing or ahead of this clock, as the delivery ledger reads it. */
export function eventAt(event: { timestamp?: unknown }): number {
  const t = event.timestamp;
  return typeof t === 'number' && Number.isFinite(t) && t <= Date.now() ? t : Date.now();
}

/** The window the check before the turn's end reads, and its end's write (org/turn-arrivals.ts): the messages with their numbers (one with none reads as before every line taken: the safe side). */
export function windowOf(replies: ReadonlyMap<string, string> | undefined, marks: TurnMarks | undefined): TurnWindow {
  const messages = [...(replies ?? new Map<string, string>()).entries()]
    .filter(([, text]) => text.trim())
    .map(([key, text]) => ({ text, ...(marks?.messages.get(key) ?? { seq: 0 }) }));
  return { messages, takes: marks ? [...marks.takes] : [], opening: marks ? [...marks.opening] : [] };
}
