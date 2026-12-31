/**
 * The plain line at the head of a question he asked before threads_request_response was on
 * (core/org/request-asks-fill.ts):
 *
 *   POST /api/v1/tasks/:id/threads/:thread/question-lines { lines: [{ message: 'tm-...', asks, about? }], undo?: true }
 *     -> { task_id, thread, written: ['tm-...'], left: [{ message, why }] }
 *     why: no_question, empty, too_long (over 160 characters), has_line (its Request has one, never reworded), not_this_line (undo: it says something else now)
 *     about: its Request's description, one line of what is wanted and why.
 *     undo: true takes off exactly these lines, with the experiment off too: give it what a write answered as `written`.
 *
 * 409 request_response_off while the experiment is off (nothing is written), never for an undo; 404 for
 * a thread that is not there. 503 primary_only on every replica (leaderOnly).
 */
import { Router } from 'express'
import { log } from '../../logging/index.js'
import { THREAD_ID_RE, THREAD_MESSAGE_ID_RE } from '../../core/org/threads-model.js'
import { livesOn } from '../../core/org/thread-id-place.js'
import { requestResponseNow } from '../../core/org/request-response-switch.js'
import { writeQuestionLines, type QuestionLine } from '../../core/org/request-asks-fill.js'
import { body, param, RouteError } from './board-v1.js'
import { callerOf, leaderOnly, nodeTask, route } from './org-threads-v1.js'

import { livesOnNode, refuseKept } from './thread-kept-gate.js'

export const threadQuestionLinesV1Router = Router()
const LINES_MAX = 100

function linesOf(v: unknown): QuestionLine[] {
  const ok = Array.isArray(v) && v.length > 0 && v.length <= LINES_MAX
    && v.every((l) => l && typeof l === 'object' && typeof l.message === 'string' && THREAD_MESSAGE_ID_RE.test(l.message) && typeof l.asks === 'string' && (l.about === undefined || typeof l.about === 'string'))
  if (!ok) throw new RouteError(400, 'bad_request', `lines must list 1 to ${LINES_MAX} of { message: a tm- id of this thread, asks: its question in one plain line, about?: what is wanted and why }.`)
  return (v as QuestionLine[]).map(({ message, asks, about }) => ({ message, asks, ...(about !== undefined ? { about } : {}) }))
}

threadQuestionLinesV1Router.post('/tasks/:id/threads/:thread/question-lines', leaderOnly, route(async (req, res) => {
  const task = await nodeTask(req)
  const thread = param(req.params.thread)
  if (!THREAD_ID_RE.test(thread)) throw new RouteError(400, 'bad_request', `Not a thread id (th-...): ${thread}`)
  const b = body(req)
  const lines = linesOf(b.lines)
  if (b.undo !== undefined && typeof b.undo !== 'boolean') throw new RouteError(400, 'bad_request', 'undo must be true or false.')
  // Its undo works with the experiment off too: that is when it is wanted most.
  if (b.undo !== true && !requestResponseNow()) throw new RouteError(409, 'request_response_off', 'threads_request_response is off: nothing was written.')
  const { by } = await callerOf(req)
  const node = await livesOn(task.id, thread)
  // A message's question line is no plain message: a task the thread is kept from writes none (core/org/thread-kept-write.ts).
  await refuseKept(req, task.id, await livesOnNode(node, thread), thread, 'take')
  const out = await writeQuestionLines(node, thread, lines, b.undo === true)
  log.task.info('org thread question lines', { taskId: node, threadId: out.thread, undo: b.undo === true, written: out.written.length, left: out.left.length, by })
  res.json({ task_id: node, ...out })
}))
