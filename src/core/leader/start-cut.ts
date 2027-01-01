/**
 * A start this companion was making on its own machine when a restart cut it, asked again under its op id.
 *
 * The ledger refuses a cut write for good, for it may have been saved in part. A start here is the one write of
 * which that is known afterwards: its session id comes from its op id, its task from its press, and what it owes
 * is on disk (starts-owed.ts). So the start named in its cut row (ledger.ts noteOwnStart) is answered with its
 * session once that is known, and made now when there is none: the same op id is the same session, never a second.
 * While the primary has it and has not said what became of it, the caller asks again in a moment.
 */
import { leaderAnswers } from '../server-role.js'
import { ownStarted } from './own-started.js'
import { START_NOT_KNOWN_CODE, keptForPrimary, startNotKnownWords } from './start-kept.js'
import { isInHand, owedStart } from './starts-owed.js'

/** `again`: the route makes it, under the same op id. */
export type AfterCut = 'again' | { status: number; body: Record<string, unknown> }

export async function startAfterCut(taskId: string, route: string): Promise<AfterCut> {
  const [{ getTask }, { companionTaskSessionRows }] = await Promise.all([import('../task-manager.js'), import('../companion-sessions.js')])
  await ownStarted().now()
  const task = await getTask(taskId).catch(() => null)
  const sessionId = (await companionTaskSessionRows(taskId))[0]?.claudeSessionId
  if (sessionId) {
    return { status: route === 'POST /api/v1/sessions' ? 201 : 200, body: { taskId, sessionId, title: task?.id === taskId ? task.title : '', started: true, duplicate: true } }
  }
  // The primary's to make or made by it already: a second ask there would be a second message to its session.
  if (leaderAnswers() && (isInHand(taskId) || await owedStart(taskId) || await keptForPrimary(taskId))) {
    return { status: 503, body: { error: { code: START_NOT_KNOWN_CODE, message: startNotKnownWords(taskId, true) }, taskId } }
  }
  return 'again'
}
