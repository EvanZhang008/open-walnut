/**
 * Pays the starts this companion owes (starts-owed.ts): each once, under the op id it was asked with, so its
 * session id is the one the first try named and the process manager starts it once however often it is asked.
 *
 *   this companion leads its machine     it starts it there, as its asker's own call (start-here.ts payHere)
 *   the primary answers again            it is asked to read the journal, which the start is then in (handOwedToPrimary)
 *   neither yet                          it waits
 *
 * A task that has a session, or is closed, deleted or kept for the primary already, is owed nothing. One this machine
 * does not start (no room, an older process manager) stays owed and is asked again, less and less often. Past
 * LATE_START_MS none is made by itself: its task says so (start-late.ts), and it stays owed only for the one who asks
 * for it again, and for the primary to hear of.
 *
 * Each is paid on its own, so one with no answer holds up no other; of one task, one at a time (takeInHand), and with
 * the one reader of whether its start is on its way (start-kept.ts startWay). Nothing runs while nothing is owed.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { leaderAnswers } from '../server-role.js'
import { isServerStopping } from '../server-stopping.js'
import { WALNUT_HOME } from '../../constants.js'
import { startSessionId } from '../../replica/start-core.js'
import { noteStartUnanswered } from '../offline-merge/ledger.js'
import { log } from '../../logging/index.js'
import { payHere } from './start-here.js'
import { journalOwedStart, keptForPrimary, startWay } from './start-kept.js'
import { isLate, sayNeverStarted } from './start-late.js'
import { endOwed, isInHand, noteLate, owedStarts, takeInHand, type OwedStart } from './starts-owed.js'

const ROUND_MS = 1_000
/** The longest between two tries of one start here; each waits twice as long as the one before. */
const MAX_TRY_GAP_MS = 2 * 60_000
/** How often one is looked at that this companion can do nothing for now: the primary answers, or it is past its time. */
const IDLE_LOOK_MS = 30_000

/** What this process knows of each, by op id: its tries, and when it is looked at again. `now`: a look at it runs. */
interface Look { tries: number; next: number; now?: true }
const looks = new Map<string, Look>()
function lookOf(s: OwedStart): Look {
  const have = looks.get(s.opId)
  if (have) return have
  const look: Look = { tries: 0, next: 0 }
  looks.set(s.opId, look)
  noteStartUnanswered(WALNUT_HOME, s.opId, { taskId: s.taskId, sid: startSessionId(s.opId, s.taskId) })
  return look
}

/** Why nothing is owed for the task any more, or null. */
async function settledWhy(s: OwedStart): Promise<string | null> {
  const [{ getTask }, { companionTaskSessionRows }] = await Promise.all([import('../task-manager.js'), import('../companion-sessions.js')])
  const task = await getTask(s.taskId).catch(() => null)
  if (task?.id !== s.taskId) return 'no such task'
  if (task.phase === 'COMPLETE' || task.status === 'done') return 'the task is closed'
  if ((await companionTaskSessionRows(s.taskId)).length) return 'the task has its session'
  return await keptForPrimary(s.taskId) ? 'kept for the primary' : null
}

/**
 * Before the primary reads the journal (companion-journal.ts drainCompanionJournal): what is owed is in it. One whose
 * call still waits for its answer here goes with the next read. One that went out with no answer goes as `sent`: this
 * companion leads that machine no more, so the primary asks it.
 */
export async function handOwedToPrimary(): Promise<void> {
  for (const s of await owedStarts()) {
    if (isInHand(s.taskId)) continue
    lookOf(s)
    const why = await settledWhy(s)
    if (why) { await endOwed(s.taskId, why, s.opId); continue }
    const { at } = await startWay(s.taskId, s.opId)
    if (at.state === 'session') { await endOwed(s.taskId, 'the task has its session', s.opId); continue }
    if (isInHand(s.taskId)) continue
    if (await journalOwedStart(s, at.state === 'may_have_started')) await endOwed(s.taskId, 'handed to the primary', s.opId)
  }
}

async function payOne(s: OwedStart, look: Look): Promise<void> {
  const release = takeInHand(s.taskId, s.opId)
  try {
    const { getBackupLeader } = await import('./backup-leader.js')
    if (!(await getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS)) return
    // Asked of its process manager, which alone says whether the first try got there; asked again, it is that same start.
    const { at } = await startWay(s.taskId, s.opId)
    if (at.state === 'session') { await endOwed(s.taskId, 'the task has its session', s.opId); return }
    if (at.state !== 'none' && at.state !== 'may_have_started') return
    look.tries++
    const answer = await payHere(s)
    look.next = Date.now() + Math.min(MAX_TRY_GAP_MS, ROUND_MS * 2 ** look.tries)
    const code = (answer?.body.error as { code?: unknown } | undefined)?.code
    if (answer && (answer.status < 300 || code === 'session_exists')) await endOwed(s.taskId, answer.status < 300 ? 'started' : 'the task has its session', s.opId)
    else log.leader.info('companion: a start it owes did not run on this machine yet', { taskId: s.taskId, opId: s.opId, tries: look.tries, code: code ?? null })
  } finally { release() }
}

/** Past its time: its task says so, once it is known that nothing of it is there. */
async function sayLate(s: OwedStart, look: Look): Promise<void> {
  look.next = Date.now() + IDLE_LOOK_MS
  if (s.late) return
  const { at } = await startWay(s.taskId, s.opId)
  if (at.state === 'session') { await endOwed(s.taskId, 'the task has its session', s.opId); return }
  if (s.sentAt !== undefined && at.state !== 'none') return
  await sayNeverStarted(s.taskId, s.body.message)
  await noteLate(s.taskId, s.opId)
  log.leader.warn('companion: a start it owed was not made in time; its task says so', { taskId: s.taskId, opId: s.opId, askedAt: new Date(s.at).toISOString() })
}

async function lookAt(s: OwedStart): Promise<void> {
  if (isServerStopping() || isInHand(s.taskId)) return
  const look = lookOf(s)
  if (look.now || Date.now() < look.next) return
  look.now = true
  try {
    const why = await settledWhy(s)
    if (why) await endOwed(s.taskId, why, s.opId)
    else if (leaderAnswers()) {
      look.next = Date.now() + IDLE_LOOK_MS
      void (await import('../companion-journal.js')).tellMacJournalDue('owed-start', true)
    } else if (isLate(s.at)) await sayLate(s, look)
    else await payOne(s, look)
  } catch (err) {
    log.leader.warn('companion: a start it owes could not be paid just now', { taskId: s.taskId, opId: s.opId, error: err instanceof Error ? err.message : String(err) })
  } finally { delete look.now }
}

/** One look at everything owed, each on its own; done when the last one is. */
export async function payOwedStarts(): Promise<void> {
  const all = await owedStarts()
  const open = new Set(all.map((s) => s.opId))
  for (const op of looks.keys()) if (!open.has(op)) looks.delete(op)
  await Promise.all(all.map(lookAt))
}

/** Looks each second while anything is owed (what is owed is in memory: an idle look reads nothing). */
export function startPayingOwed(): { stop: () => void } {
  // Never waits for the look before: one start with no answer would hold up the others (a look at one is never doubled).
  const timer = setInterval(() => {
    void payOwedStarts().catch((err: unknown) => log.leader.warn('companion: what it owes could not be looked at', { error: err instanceof Error ? err.message : String(err) }))
  }, ROUND_MS)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

/** Tests only: as a new process. */
export function _resetOwedPayingForTesting(): void { looks.clear() }
