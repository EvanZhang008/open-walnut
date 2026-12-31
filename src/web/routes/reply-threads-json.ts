/**
 * The thread line on a history route's rows (experiment reply_thread_line,
 * src/core/org/reply-thread-index.ts): `res.json` of a body with `messages` resolves their threads
 * first, within withReplyThreads' own deadline, else serves them as they are (a route touching the
 * threads store answers on time). One wrap per response; the first body with rows is the one resolved.
 *
 * A delta (reply_turn_threads): the route names the rows its slice was cut from (replyRowsBehind)
 * when the delta brings rows, or when the client asks for its held rows' lines (`?lines=1`, the read a
 * turn's thread write causes); an empty delta that does not ask answers at once, as it always did.
 * The lines are then placed from the opening of the turn the client is in (turn-wrote.ts lineReach,
 * at most LINE_REACH_ROWS rows behind the slice), so a turn whose write and reply came in different
 * reads, however long, still finds its reply. The held rows of that span go back as `rowLines` (ids
 * and titles, src/core/org/row-lines.ts), and `rowLinesFrom` names the turn's first row: from it on,
 * a held row no line names lost its `wrote` (a line on a reply of a turn then still running moved to
 * its last words). Work of one read: the rows behind the slice, at most LINE_REACH_ROWS, walked once
 * by role to find the opening, then placed as a full read places them.
 *
 * The wide read (`?lines=wide`, asked when a change moved where lines point: a merge, a move or a
 * split, lib/threads-change.ts LINE_KINDS; a close or a reopen is not followed live): the lines are placed over the
 * LINE_REACH_ROWS rows behind the slice, so a reply of any earlier turn that listed the merged thread
 * names the one it went into. Rows of the turns whole in that span (turn-wrote.ts wideReach) go back
 * in `rowLines` too; a row before them, or one the placing gave no line, keeps what it has: the read
 * never takes a line away from a row it did not place whole. The same work as a full read of that many
 * rows: each node's index read once.
 */
import type { Response } from 'express';
import { placeReplyThreads, withReplyThreads, type ReplyRow } from '../../core/org/reply-thread-index.js';
import { lineReach, turnThreadsOn, wideReach, type TurnRow } from '../../core/org/turn-wrote.js';
import { firstRowId, rowLinesOf } from '../../core/org/row-lines.js';

/** At most how many rows before a delta's slice its lines are placed over: a long turn's write and its reply. */
export const LINE_REACH_ROWS = 3_000;

/** The rows a delta was cut from, and where its slice begins; `wide`: the wide read was asked. */
interface Behind { rows: readonly unknown[]; start: number; fromStart: boolean; wide?: boolean }
/** Kept on the response itself (`res.locals`), so it ends with the response. */
const BEHIND = 'replyRowsBehind';

/** A delta's slice is `rows.slice(start)`; `fromStart`: `rows` begin at the session's first row; `wide`: place over every row in reach. */
export function replyRowsBehind(res: Response, rows: readonly unknown[], start: number, fromStart: boolean, wide = false): void {
  (res.locals as Record<string, unknown>)[BEHIND] = { rows, start, fromStart, ...(wide ? { wide } : {}) } satisfies Behind;
}

/** The `lines` query of a delta: `1` the narrow read (the turn the client is in), `wide` every row in reach. */
export function linesAsked(q: unknown): 'narrow' | 'wide' | null {
  return q === 'wide' ? 'wide' : q === '1' ? 'narrow' : null;
}

/** The body serves every row from the first: an older page that reached the start, or all `total` rows of an unwindowed read. */
function fromStart(body: Record<string, unknown>, served: number): boolean {
  if (body.reachedStart === true) return true;
  return !body.windowed && !body.delta && typeof body.total === 'number' && body.total === served;
}

type Ctx = { chat: string; sid?: string; turnThreads?: true };

/** A delta's body with its lines placed over the span behind it; null to place the slice alone. */
async function linedDelta(body: Record<string, unknown>, rows: ReplyRow[], behind: Behind, ctx: Ctx): Promise<Record<string, unknown> | null> {
  if (!ctx.turnThreads || !ctx.sid || !(await turnThreadsOn())) return null;
  const turnRows = behind.rows as readonly TurnRow[];
  const narrow = lineReach(turnRows, behind.start, LINE_REACH_ROWS);
  const wide = behind.wide ? wideReach(turnRows, behind.start, LINE_REACH_ROWS, behind.fromStart) : undefined;
  const lo = wide ? Math.min(wide.lo, narrow.lo) : narrow.lo;
  const whole = narrow.whole;
  const span = behind.rows.slice(lo) as ReplyRow[];
  const held = behind.start - lo;
  if (span.length - held !== rows.length) return null;
  const { rows: placed, turnPlaced } = await placeReplyThreads(span, { ...ctx, ...(lo === 0 && behind.fromStart ? { fromStart: true as const } : {}) });
  const messages = rows.map((r, i) => {
    const p = placed[held + i]!;
    return p.thread || p.wrote || p.within ? { ...r, ...(p.thread ? { thread: p.thread } : {}), ...(p.wrote ? { wrote: p.wrote } : {}), ...(p.within ? { within: p.within } : {}) } : r;
  });
  // Rows before the first whole turn are read only so its first marks can be placed: their own turn is not whole here.
  // Narrow: the turn the client is in; wide: every turn whole in the span (only a line given is sent: a row keeps what it is not given).
  const first = wide?.from !== undefined ? Math.min(wide.from, whole ?? wide.from) : (whole ?? lo);
  const rowLines = rowLinesOf(placed.slice(first - lo, held));
  // From the opening of the turn the client is in, the lines are the whole answer for `wrote` (row-lines.ts applyRowLines): never earlier.
  const from = whole !== undefined && turnPlaced ? firstRowId(placed.slice(whole - lo, held)) : undefined;
  return { ...body, messages, ...(rowLines.length ? { rowLines } : {}), ...(from ? { rowLinesFrom: from } : {}) };
}

export function replyThreadsOnJson(res: Response, ctx: Ctx): void {
  const json = res.json.bind(res);
  let pending = false;
  res.json = ((body: unknown) => {
    const rows = (body as { messages?: unknown } | null)?.messages;
    const behind = (body as { delta?: unknown } | null)?.delta === true ? (res.locals as Record<string, unknown>)[BEHIND] as Behind | undefined : undefined;
    if (pending || !Array.isArray(rows) || (!rows.length && !behind)) return json(body);
    pending = true;
    let done = false;
    const send = (b: unknown) => { if (done || res.headersSent) return; done = true; json(b); };
    const b = body as Record<string, unknown>;
    // reply_turn_threads: rows that are the whole history begin at the session's first (turn-wrote.ts PlaceRows).
    const whole = !!ctx.turnThreads && fromStart(b, rows.length);
    const plain = async () => rows.length ? { ...b, messages: await withReplyThreads(rows as ReplyRow[], whole ? { ...ctx, fromStart: true } : ctx) } : b;
    const work = async () => (behind ? await linedDelta(b, rows as ReplyRow[], behind, ctx) : null) ?? await plain();
    void work().then(send, () => send(body));
    return res;
  }) as Response['json'];
}
