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
 */
import type { Response } from 'express';
import { placeReplyThreads, withReplyThreads, type ReplyRow } from '../../core/org/reply-thread-index.js';
import { lineReach, turnThreadsOn, type TurnRow } from '../../core/org/turn-wrote.js';
import { firstRowId, rowLinesOf } from '../../core/org/row-lines.js';

/** At most how many rows before a delta's slice its lines are placed over: a long turn's write and its reply. */
export const LINE_REACH_ROWS = 3_000;

/** The rows a delta was cut from, and where its slice begins. */
interface Behind { rows: readonly unknown[]; start: number; fromStart: boolean }
/** Kept on the response itself (`res.locals`), so it ends with the response. */
const BEHIND = 'replyRowsBehind';

/** A delta's slice is `rows.slice(start)`; `fromStart`: `rows` begin at the session's first row. */
export function replyRowsBehind(res: Response, rows: readonly unknown[], start: number, fromStart: boolean): void {
  (res.locals as Record<string, unknown>)[BEHIND] = { rows, start, fromStart } satisfies Behind;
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
  const { lo, whole } = lineReach(behind.rows as readonly TurnRow[], behind.start, LINE_REACH_ROWS);
  const span = behind.rows.slice(lo) as ReplyRow[];
  const held = behind.start - lo;
  if (span.length - held !== rows.length) return null;
  const { rows: placed, turnPlaced } = await placeReplyThreads(span, { ...ctx, ...(lo === 0 && behind.fromStart ? { fromStart: true as const } : {}) });
  const messages = rows.map((r, i) => {
    const p = placed[held + i]!;
    return p.thread || p.wrote ? { ...r, ...(p.thread ? { thread: p.thread } : {}), ...(p.wrote ? { wrote: p.wrote } : {}) } : r;
  });
  // Rows before the turn's opening are read only so its first marks can be placed: their own turn is not whole here.
  const ownTurn = placed.slice(whole === undefined ? 0 : whole - lo, held);
  const rowLines = rowLinesOf(ownTurn);
  const from = whole !== undefined && turnPlaced ? firstRowId(ownTurn) : undefined;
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
