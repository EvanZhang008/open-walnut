/**
 * The settled rows of a chat the answer reader (thread-answers.ts rowsSinceRead) already paged back
 * through, kept so its next read pages only the rows newer than them.
 *
 * A node's thread message still waiting for its answer sets how far back each read of its chat
 * goes (rowsFromFor), and every turn end of that node reads again: each older page is a range read
 * of up to 16 MB of transcript, parsed whole. 2026-12-12 07:35Z, the Mac: two leads with messages
 * waiting since the day before ended 11 turns each in the ten minutes after a restart, their reads
 * built 56 older pages, and one pass grew the server by 293 MB in 330 ms. The rows those pages give
 * do not change once written, so one read keeps them and the next joins them under its own
 * newest page.
 *
 * Only rows older than SPAN_SETTLED_MS before the read began are kept (a host may write a row a
 * little late: thread-answer-reach.ts), and an entry is dropped after REACH_KEEP_MS, as the reach
 * is read again then (a rewritten transcript). The text kept is capped; the least recently used
 * chat goes first.
 */
import { registerMemoryHolder, stringCharsOf } from '../observability/memory-ledger.js';
import { REACH_KEEP_MS, SPAN_SETTLED_MS } from './thread-answer-reach.js';
import type { AnswerRow } from './thread-row-words.js';

/**
 * One chat's kept rows, oldest first: every row stamped from `covers` up to (not including) `upTo`.
 * `bornMs`: when the read whose oldest rows these are ran (the entry goes REACH_KEEP_MS after it).
 * `limit`: where a read's page limit stopped, with older rows left unread. A read from further back
 * stops there too, cut: at these rows' start when they reach it, else after paging on below them.
 */
export interface HeldRows {
  rows: readonly AnswerRow[]; covers: string; upTo: string; bornMs: number; usedMs: number; chars: number; limit?: string
  /** The text cap took the read's oldest rows: that read held every row from this time on (its `covers`), and a read from there on joins these, paging only below them (thread-answers.ts rowsSinceRead). */
  trimmed?: string
}

/** What a read hands keepRows besides its rows. */
export interface KeepOpts {
  /** Every row stamped from here on is in the rows. */
  covers: string;
  /** When the read began: only rows older than SPAN_SETTLED_MS before it are kept. */
  startedMs: number;
  /** When the oldest of the rows were read (a read that joined kept rows passes their entry's time). */
  bornMs?: number;
  nowMs?: number;
  /** heldGeneration as the read began: a rewrite since then keeps nothing. */
  gen?: number;
  /** Where the page limit stopped this read, or the one whose rows it joined (HeldRows.limit). */
  limit?: string;
}

/** An entry nobody read for this long goes: the chats read again soon are the ones whose turns end. */
const IDLE_MS = 30 * 60_000;
/** The text kept for one chat and for all of them (characters of the rows' strings). */
export const CHAT_CHARS_MAX = 4_000_000;
export const TOTAL_CHARS_MAX = 12_000_000;

const held = new Map<string, HeldRows>();
let totalChars = 0;

registerMemoryHolder({
  name: 'thread-answer.rows',
  budgetBytes: TOTAL_CHARS_MAX * 2,
  read: () => ({ entries: held.size, chars: totalChars }),
});

/** The fields a kept row holds: every one AnswerRow names (a new one fails to compile until it is here). */
const KEPT_FIELDS = Object.keys({
  role: 1, text: 1, timestamp: 1, kind: 1, sentBy: 1, textWithoutContext: 1, personText: 1, about: 1,
  cliError: 1, hidden: 1, systemVariant: 1, msgId: 1, opensTurn: 1, afterStop: 1, wholeAgain: 1,
} satisfies Record<keyof AnswerRow, 1>) as Array<keyof AnswerRow>;

/** A frozen copy with AnswerRow's fields alone: a projected row carries more (a tool's output, what Walnut added), which filled the cap with text no reader of the answers asks for. */
function keptRow(r: AnswerRow): AnswerRow {
  const out: Record<string, unknown> = {};
  for (const k of KEPT_FIELDS) if (r[k] !== undefined) out[k] = r[k];
  return Object.freeze(out) as unknown as AnswerRow;
}

/** Every string a kept row holds. */
function rowChars(r: AnswerRow): number {
  return stringCharsOf(r, 3) + 64;
}

/** Moves for a session each time its kept rows are dropped for a rewrite: a read that began before keeps nothing. */
const generations = new Map<string, number>();

/** Forget `sid`'s kept rows (its transcript was rewritten in place: session-history.ts invalidateSessionHistoryCaches). */
export function dropHeldRows(sid: string): void {
  drop(sid);
  generations.set(sid, (generations.get(sid) ?? 0) + 1);
  if (generations.size > 1000) generations.delete(generations.keys().next().value!);
}

/** What a read notes as it begins and hands to keepRows (`gen`). */
export function heldGeneration(sid: string): number {
  return generations.get(sid) ?? 0;
}

function drop(sid: string): void {
  const e = held.get(sid);
  if (!e) return;
  held.delete(sid);
  totalChars -= e.chars;
}

/** The kept rows of `sid`'s chat, while still good. */
export function heldRows(sid: string, nowMs = Date.now()): HeldRows | undefined {
  const e = held.get(sid);
  if (!e) return undefined;
  if (nowMs - e.bornMs >= REACH_KEEP_MS || nowMs - e.usedMs >= IDLE_MS) { drop(sid); return undefined; }
  e.usedMs = nowMs;
  held.delete(sid);
  held.set(sid, e);
  return e;
}

/** Keep what a read of `sid`'s chat holds: `rows` (oldest first), as the read that began at `opts.startedMs` saw them. */
export function keepRows(sid: string, rows: readonly AnswerRow[], opts: KeepOpts): void {
  const { covers, startedMs, bornMs = startedMs, nowMs = Date.now(), gen, limit } = opts;
  // The transcript was rewritten while the read ran: its rows are of the abandoned turns.
  if (gen !== undefined && gen !== heldGeneration(sid)) return;
  const upToMs = startedMs - SPAN_SETTLED_MS;
  let end = rows.length;
  while (end > 0 && !(Date.parse(rows[end - 1]!.timestamp) < upToMs)) end--;
  let start = 0;
  let chars = 0;
  // A row kept before is already a frozen copy: kept again as it is.
  const slim = rows.slice(0, end).map((r) => (Object.isFrozen(r) ? r : keptRow(r)));
  for (const r of slim) chars += rowChars(r);
  // Too much text for one chat: its newest rows are the ones a later read joins under.
  while (start < end && chars > CHAT_CHARS_MAX) chars -= rowChars(slim[start++]!);
  // Never inside a run of rows of one time (one history message): a read paging on `before` that
  // time would leave out the whole run.
  while (start > 0 && start < end && rows[start]!.timestamp === rows[start - 1]!.timestamp) chars -= rowChars(slim[start++]!);
  drop(sid);
  if (start >= end) return;
  const kept = slim.slice(start);
  // Rows cut off the front: the entry holds every row only from after the newest of them (one
  // stamped out of order may be newer than the first row kept).
  let from = covers;
  for (let i = 0; i < start; i++) if (from < rows[i]!.timestamp) from = rows[i]!.timestamp;
  if (start > 0 && from < kept[0]!.timestamp) from = kept[0]!.timestamp;
  held.set(sid, { rows: kept, covers: from, upTo: new Date(upToMs).toISOString(), bornMs, usedMs: nowMs, chars, ...(limit !== undefined ? { limit } : {}), ...(start > 0 ? { trimmed: covers } : {}) });
  totalChars += chars;
  while (totalChars > TOTAL_CHARS_MAX && held.size > 1) drop(held.keys().next().value!);
}

/** Tests only. */
export function _resetHeldRowsForTesting(): void {
  held.clear();
  totalChars = 0;
}
