/**
 * What a session of an org node read, kept for its reflection: a question reported checked is taken only when its card or
 * task was read after the note that named it (core/org/reflection/asks-checked.ts). On the reads that show the question,
 * the ops thread_get and task_get; never `/api/v1/tasks/:id`, which other ops ask for a task's session alone. Kept after
 * the answer went out: it never holds or fails a read.
 */
import type { Request, RequestHandler, Response } from 'express'
import { noteOpened } from '../../core/org/reflection/asks-checked.js'
import { isFollower } from '../../core/server-role.js'
import { callerTaskOf } from '../../core/sessions/user-spoke.js'
import { log } from '../../logging/index.js'
import { wordsCallerSid } from './changed-by.js'

/** `place`: the whole id of what this request reads, a card's or a task's. */
export function openedByCaller(req: Request, res: Response, place: string): void {
  const sid = wordsCallerSid(req)
  if (!sid || isFollower()) return
  res.once('finish', () => {
    if (res.statusCode !== 200) return
    noteOpened(() => callerTaskOf(sid), place, Date.now())
      .catch((err) => log.web.warn('a read was not kept for the reflection', { sid, place, error: err instanceof Error ? err.message : String(err) }))
  })
}

/** The same, for a route whose `:thread` names the card. */
export const threadOpened: RequestHandler = (req, res, next) => { openedByCaller(req, res, String(req.params.thread)); next() }
