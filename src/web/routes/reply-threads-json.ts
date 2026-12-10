/**
 * The thread line on a history route's rows (experiment reply_thread_line,
 * src/core/org/reply-thread-index.ts): `res.json` of a body with `messages` resolves their threads
 * first, within withReplyThreads' own deadline, else serves them as they are (a route touching the
 * threads store answers on time). One wrap per response; the first body with rows is the one resolved.
 *
 * A delta (reply_turn_threads): the route names the rows its slice was cut from (replyRowsBehind),
 * and the lines are placed over the slice and up to LINE_REACH_ROWS rows before it, so a turn whose
 * write and reply came in different reads still finds its reply, and the held rows of that span go
 * back as `rowLines` (ids and titles, src/core/org/row-lines.ts) for the client to fold in.
 */
import type { Response } from 'express';
import { withReplyThreads, type ReplyRow } from '../../core/org/reply-thread-index.js';
import { turnThreadsOn } from '../../core/org/turn-wrote.js';
import { rowLinesOf } from '../../core/org/row-lines.js';

/** How many rows before a delta's slice its lines are placed over: a turn's call row and its reply. */
export const LINE_REACH_ROWS = 400;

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
  const lo = Math.max(0, behind.start - LINE_REACH_ROWS);
  const span = behind.rows.slice(lo) as ReplyRow[];
  const held = behind.start - lo;
  if (span.length - held !== rows.length) return null;
  const placed = await withReplyThreads(span, { ...ctx, ...(lo === 0 && behind.fromStart ? { fromStart: true as const } : {}) });
  const messages = rows.map((r, i) => {
    const p = placed[held + i]!;
    return p.thread || p.wrote ? { ...r, ...(p.thread ? { thread: p.thread } : {}), ...(p.wrote ? { wrote: p.wrote } : {}) } : r;
  });
  const rowLines = rowLinesOf(placed.slice(0, held));
  return { ...body, messages, ...(rowLines.length ? { rowLines } : {}) };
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
