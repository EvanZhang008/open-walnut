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
 * answer COUNT_HOLD_MS, then 202 { running: true }: it goes on, and the next read of the same
 * count within COUNT_KEPT_MS answers it. One count runs at a time: another kind asked meanwhile is
 * 503 busy. A count is the same one only while the switches of its reasons stand as they did.
 */
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { RouteError } from './board-v1.js'
import { sendV1Error } from './v1-control-relay.js'
import { TIMED_OUT, fail, primaryOnly, within } from './threads-read-hold.js'
import type { NoteCount } from '../../core/org/thread-note-count.js'

export const threadNoteCountV1Router = Router()

/** How long a read waits for the count: a home with many nodes reads each node's Threads. */
export const COUNT_HOLD_MS = 20_000
/** How long a finished count answers the next read of the same count. */
export const COUNT_KEPT_MS = 60_000
/** A count still running after this long holds the slot no more: the next read starts a new one. */
export const COUNT_MAX_MS = 5 * 60_000

interface Kept { key: string; run: Promise<NoteCount>; startedAt: number; doneAt?: number }
let kept: Kept | null = null

/**
 * The count named `key` (its kind, its time and the reasons on now): the one that runs or ended
 * within COUNT_KEPT_MS, else a new one; null while a count of another key still runs (one at a time).
 */
function countOf(key: string, every: boolean, at: number | undefined, now: number): Promise<NoteCount> | null {
  if (kept) {
    const running = kept.doneAt === undefined && now - kept.startedAt < COUNT_MAX_MS
    if (kept.key === key && (running || (kept.doneAt !== undefined && now - kept.doneAt < COUNT_KEPT_MS))) return kept.run
    if (running) return null
  }
  const mine: Kept = { key, startedAt: now, run: import('../../core/org/thread-note-count.js').then((m) => m.countThreadNotes(at ?? Date.now(), { every })) }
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
    const every = flag(req.query.every)
    // The reasons on now are part of the count's name: a switch flipped a moment ago is never answered from before it.
    const on = every ? '' : (await (await import('../../core/org/thread-recheck.js')).noteReasonsOn()).join(',')
    const run = countOf(`${every ? 'every' : `on:${on}`}@${at ?? 'now'}`, every, at, Date.now())
    if (!run) { sendV1Error(res, 503, 'busy', 'Another count of the thread reminder still runs: ask again when it ended.'); return }
    const out = await within(run, COUNT_HOLD_MS)
    if (out === TIMED_OUT) { res.status(202).json({ running: true }); return }
    res.json(flag(req.query.totals) ? { at: out.at, reasons: out.reasons, totals: out.totals } : out)
  } catch (err) { fail(req, res, err) }
})
