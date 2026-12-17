/**
 * What the thread reminder's next pass would send, counted and never sent
 * (core/org/thread-note-count.ts). Additive, read only: no note, no mark on a thread.
 *
 *   GET /api/v1/thread-note-count[?every=1][&totals=1][&at=<ISO time>]
 *       { at, reasons, nodes: [{ node, overdue, due, named, leftOver, target, wakes }], totals }
 *       `every`: each reason counted as if its switch were on (the look before a switch goes on);
 *       `totals`: no row per node; `at`: the pass counted as if it ran then (default now).
 *       Ids and counts only, never a title or a message.
 *
 * It answers on an ephemeral server too (the reminder itself never runs there): the count of a
 * copy of real data is the reason it exists. 503 primary_only on a replica. The count holds its
 * answer COUNT_HOLD_MS, then 202 { running: true }: it goes on, and the next read within
 * COUNT_KEPT_MS answers it.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { RouteError } from './board-v1.js'
import { TIMED_OUT, fail, primaryOnly, within } from './thread-audit-v1.js'
import type { NoteCount } from '../../core/org/thread-note-count.js'

export const threadNoteCountV1Router = Router()

/** How long a read waits for the count: a home with many nodes reads each node's Threads. */
export const COUNT_HOLD_MS = 20_000
/** How long a finished count answers the next read of the same kind. */
export const COUNT_KEPT_MS = 60_000

interface Kept { every: boolean; at?: number; run: Promise<NoteCount>; doneAt?: number }
let kept: Kept | null = null

/** The count of this kind that runs now or ended within COUNT_KEPT_MS, else a new one. */
function countOf(every: boolean, at: number | undefined, now: number): Promise<NoteCount> {
  if (kept && kept.every === every && kept.at === at && (kept.doneAt === undefined || now - kept.doneAt < COUNT_KEPT_MS)) return kept.run
  const mine: Kept = { every, ...(at !== undefined ? { at } : {}), run: import('../../core/org/thread-note-count.js').then((m) => m.countThreadNotes(at ?? Date.now(), { every })) }
  mine.run.then(() => { mine.doneAt = Date.now() }, (err: unknown) => {
    if (kept === mine) kept = null
    log.task.warn('thread note count failed', { error: err instanceof Error ? err.message : String(err) })
  })
  kept = mine
  return mine.run
}

/** Tests only. */
export function forgetNoteCount(): void { kept = null }

const flag = (v: unknown): boolean => v === '1' || v === 'true'

threadNoteCountV1Router.get('/thread-note-count', async (req: Request, res: Response) => {
  try {
    if (isFollower()) { primaryOnly(res); return }
    const at = typeof req.query.at === 'string' && req.query.at ? Date.parse(req.query.at) : undefined
    if (at !== undefined && !Number.isFinite(at)) throw new RouteError(400, 'bad_request', '`at` must be an ISO time')
    const out = await within(countOf(flag(req.query.every), at, Date.now()), COUNT_HOLD_MS)
    if (out === TIMED_OUT) { res.status(202).json({ running: true }); return }
    res.json(flag(req.query.totals) ? { at: out.at, reasons: out.reasons, totals: out.totals } : out)
  } catch (err) { fail(req, res, err) }
})
