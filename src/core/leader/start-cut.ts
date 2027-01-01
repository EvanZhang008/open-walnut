/**
 * A start this companion was making on its own machine when a restart cut it, asked again under its op id.
 *
 * The ledger refuses a cut write for good, for it may have been saved in part. A start here is the one write of
 * which that is known afterwards: its session id comes from its op id, and what it owes is on disk (starts-owed.ts). It takes nothing out of that book.
 * So the start named in its cut row (ledger.ts noteOwnStart, said before the first write of it) is answered with that very
 * session once it is there, and made now when there is none: the same op id is the same session, never a second. Any
 * other session of the task is not its answer: then it hears that the task has one, and nothing says that its words
 * are in it. A `task_start` that was a message to the task's session is no start, and is refused as any cut write.
 * While the primary has it and has not said what became of it, the caller asks again in a moment.
 */
import { leaderAnswers } from '../server-role.js'
import { sessionExistsWords } from '../sessions/one-session-per-task.js'
import { ownStarted } from './own-started.js'
import { KEPT_ON, START_NOT_KNOWN_CODE, startNotKnownWords, startWay } from './start-kept.js'
import { isInHand } from './starts-owed.js'

/** `again`: the route makes it, under the same op id. */
export type AfterCut = 'again' | { status: number; body: Record<string, unknown> }

export async function startAfterCut({ taskId, sid, route }: { taskId: string; sid: string; route: string }): Promise<AfterCut> {
  const [{ getTask }, { companionTaskSessionRows }] = await Promise.all([import('../task-manager.js'), import('../companion-sessions.js')])
  await ownStarted().now()
  const task = await getTask(taskId).catch(() => null)
  const title = task?.id === taskId ? task.title : ''
  const rows = await companionTaskSessionRows(taskId)
  if (rows.some((r) => r.claudeSessionId === sid)) {
    return { status: route === 'POST /api/v1/sessions' ? 201 : 200, body: { taskId, sessionId: sid, title, started: true, duplicate: true } }
  }
  if (rows.length) {
    return { status: 409, body: { error: { code: 'session_exists', message: sessionExistsWords({ id: taskId, title }).message }, taskId, existing_session_id: rows[0]!.claudeSessionId } }
  }
  // The primary's to make or made by it already: a second ask there would be a second message to its session.
  if (leaderAnswers()) {
    const way = await startWay(taskId)
    if (isInHand(taskId) || way.owed || way.kept) {
      const message = way.owed || way.kept ? `What became of this start is being looked at: your Mac is back and has it. ${KEPT_ON}` : startNotKnownWords(taskId, true)
      return { status: 503, body: { error: { code: START_NOT_KNOWN_CODE, message }, taskId } }
    }
  }
  return 'again'
}
