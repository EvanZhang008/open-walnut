/**
 * Where his lines reached the running turn, against its messages (review step 2b r1, blocker and M2):
 * a line the CLI took mid-turn (SESSION_USER_LINE, its command_lifecycle `started`) was not read by the
 * messages written before it, nor by a thread write made before it. Each message of the turn and each
 * line taken gets the next number of one count, so their order is known without trusting two clocks
 * to differ; a take keeps its time too (the event's own, as the delivery ledger writes it), for the
 * writes, which only carry times. Kept with the turn's window and emptied with it
 * (derive/session.ts takeReplies). Pure.
 */
import type { TurnTake, TurnWindow } from '../turn-window.js';

/** The most lines a turn keeps marks of; the oldest go first (a turn that took more is rare). */
export const TAKES_MAX = 24;

export interface TurnMarks {
  /** The last number given. */
  seq: number;
  /** When the window opened: its first message or line taken, ms. */
  openedAt: number;
  /** Each message's number, by its window key (derive/session.ts noteTurnReply). */
  messages: Map<string, number>;
  takes: TurnTake[];
}

function opened(marks: TurnMarks | undefined, at: number): TurnMarks {
  return marks ?? { seq: 0, openedAt: at, messages: new Map(), takes: [] };
}

/** A message of the turn began (its first text): numbered once. */
export function markMessage(marks: TurnMarks | undefined, key: string, at: number): TurnMarks {
  const out = opened(marks, at);
  if (!out.messages.has(key)) out.messages.set(key, ++out.seq);
  return out;
}

/** The CLI took a line carrying `rowIds` (none: a line no queue row carried, which still orders the rest). */
export function markTake(marks: TurnMarks | undefined, rowIds: unknown, at: number): TurnMarks {
  const out = opened(marks, at);
  const ids = Array.isArray(rowIds) ? rowIds.filter((x): x is string => typeof x === 'string' && !!x) : [];
  out.takes.push({ rowIds: ids, seq: ++out.seq, at });
  if (out.takes.length > TAKES_MAX) out.takes.shift();
  return out;
}

/** An event's own time (BusEvent.timestamp: a host fact keeps its own), unless missing or ahead of this clock, as the delivery ledger reads it. */
export function eventAt(event: { timestamp?: unknown }): number {
  const t = event.timestamp;
  return typeof t === 'number' && Number.isFinite(t) && t <= Date.now() ? t : Date.now();
}

/** The window the check before the turn's end reads: the messages with their numbers (one with none reads as before every line taken: the safe side). */
export function windowOf(replies: ReadonlyMap<string, string> | undefined, marks: TurnMarks | undefined): TurnWindow {
  const messages = [...(replies ?? new Map<string, string>()).entries()]
    .filter(([, text]) => text.trim())
    .map(([key, text]) => ({ text, seq: marks?.messages.get(key) ?? 0 }));
  return { messages, takes: marks ? [...marks.takes] : [], ...(marks ? { openedAt: marks.openedAt } : {}) };
}
