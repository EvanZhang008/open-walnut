/**
 * Pays the starts this companion owes (starts-owed.ts): each once, under the op id it was asked with, so its
 * session id is the one the first try named and the process manager starts it once however often it is asked.
 *
 *   this companion leads its machine     it starts it there, as its asker's own call (start-here.ts payHere)
 *   the primary answers again            it is asked to read the journal, which the start is then in too (handOwedToPrimary)
 *   neither yet                          it waits
 *
 * What the primary was handed is still owed here until the primary says what became of it, or this companion finds it
 * out: one that went away again having made no session leaves the start to this companion. How each leaves is
 * start-settle.ts's. One this machine does not start (no room, an older process manager) is asked again, less and less
 * often. Past LATE_START_MS none is made by itself: its task says what is known of it (start-late.ts), a machine that
 * cannot be asked holds nobody up longer, and it stays only for the one who asks for it again and for the primary to
 * hear of, KEPT_LATE_MS at most.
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
import { envTimerMs } from '../../providers/daemon-core.js'
import { payHere } from './start-here.js'
import { journalOwedStart, keptForPrimary, startWay } from './start-kept.js'
import { LATE_START_MS, LATE_WHY, UNKNOWN_WHY, isLate } from './start-late.js'
import { settleClosed, settleDeleted, settleInSession, settleOnTask } from './start-settle.js'
import { isInHand, noteHanded, owedStarts, takeInHand, type OwedStart } from './starts-owed.js'

const ROUND_MS = 1_000
/** The longest between two tries of one start here; each waits twice as long as the one before. */
const MAX_TRY_GAP_MS = 2 * 60_000
/** How often one is looked at that this companion can do nothing for now: the primary answers, or it is past its time. The env override is for tests. */
const IDLE_LOOK_MS = envTimerMs(process.env.WALNUT_LEADER_OWED_LOOK_MS, 30_000, 500)
/** The primary's own time for one past LATE_START_MS is some minutes (asked-starts.ts): with no word from it after this much more, the task is told here. */
const PRIMARY_WORD_MS = 30 * 60_000
/** Its task said so long ago: the primary that never came to hear of it is waited for no longer. */
const KEPT_LATE_MS = 7 * 24 * 60 * 60_000
/** Between this clock and the primary's, and for a list that was on its way: how much newer than the first miss of a task its list has to be. */
const LIST_AFTER_MS = 60_000

/** What this process knows of each, by op id: its tries, when it is looked at again, and since when its task is in no list here. `now`: a look at it runs. */
interface Look { tries: number; next: number; now?: true; missingSince?: number }
const looks = new Map<string, Look>()
function lookOf(s: OwedStart): Look {
  const have = looks.get(s.opId)
  if (have) return have
  const look: Look = { tries: 0, next: 0 }
  looks.set(s.opId, look)
  for (const op of [s.opId, ...(s.then ?? []).map((w) => w.opId)]) noteStartUnanswered(WALNUT_HOME, op, { taskId: s.taskId, sid: startSessionId(s.opId, s.taskId) })
  return look
}

/**
 * The record that its task was deleted, or null: a row that is not here is no delete. A list the primary made before it
 * took the task, and that arrives after, takes the row away for a moment.
 */
async function deleted(taskId: string, look: Look): Promise<Parameters<typeof settleDeleted>[1] | null> {
  const [{ hasDeleteTombstone, listQueuedOps }, { copyRoundAsOf }] = await Promise.all([import('../task-queue.js'), import('../replication/kind-follower.js')])
  if (hasDeleteTombstone(taskId) || (await listQueuedOps()).some((op) => op.type === 'delete' && op.id === taskId)) return 'deleted here'
  look.missingSince ??= Date.now()
  return (copyRoundAsOf('tasks') ?? 0) > look.missingSince + LIST_AFTER_MS ? 'not in a later list of the primary' : null
}

/**
 * Whether nothing of it is to be made any more, and it has left the book. `wait`: nothing is to be made, and what
 * became of it is not known yet: its task is not here, or has a session the primary may have made of its own copy of
 * this start, which says so at the next read.
 */
async function settled(s: OwedStart, look: Look): Promise<'yes' | 'wait' | 'no'> {
  const [{ getTask }, { companionTaskSessionRows }] = await Promise.all([import('../task-manager.js'), import('../companion-sessions.js')])
  const task = await getTask(s.taskId).catch(() => null)
  if (task?.id !== s.taskId) {
    const record = await deleted(s.taskId, look)
    if (!record) return 'wait'
    await settleDeleted(s, record)
    return 'yes'
  }
  delete look.missingSince
  const rows = await companionTaskSessionRows(s.taskId)
  const own = startSessionId(s.opId, s.taskId)
  const row = rows.find((r) => r.claudeSessionId === own) ?? rows.at(-1)
  if (row) {
    const { cliHostOf } = await import('../sessions/session-row-owner.js')
    return await settleInSession(s, row.claudeSessionId, cliHostOf(row)) ? 'yes' : 'wait'
  }
  if (task.phase === 'COMPLETE' || task.status === 'done') {
    await settleClosed(s)
    return 'yes'
  }
  return 'no'
}

/**
 * Before the primary reads the journal (companion-journal.ts drainCompanionJournal): what is owed is in it. One whose
 * call still waits for its answer here goes with the next read. One that went out with no answer goes as `sent`: this
 * companion leads that machine no more, so the primary asks it.
 */
export async function handOwedToPrimary(): Promise<void> {
  for (const s of await owedStarts()) {
    if (isInHand(s.taskId) || await settled(s, lookOf(s)) !== 'no') continue
    const { at } = await startWay(s.taskId, s.opId)
    if (at.state === 'session') { await settleInSession(s, at.sid); continue }
    if (isInHand(s.taskId)) continue
    const ops = await journalOwedStart(s, at.state === 'may_have_started')
    if (ops && ops.some((op) => !s.handed?.ops.includes(op))) await noteHanded(s.taskId, s.opId, { at: s.handed?.at ?? Date.now(), ops })
  }
}

async function payOne(s: OwedStart, look: Look): Promise<void> {
  // One of a session's kept for the primary first: the primary makes that one, and these words go in after.
  if (s.done || await keptForPrimary(s.taskId)) return
  const release = takeInHand(s.taskId, s.opId)
  try {
    const { getBackupLeader } = await import('./backup-leader.js')
    if (!(await getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS)) return
    // Asked of its process manager, which alone says whether the first try got there; asked again, it is that same start.
    const { at } = await startWay(s.taskId, s.opId)
    if (at.state === 'session') { await settleInSession(s, at.sid); return }
    // One on its way that is not this one, which never went out: its word first.
    if (at.state !== 'none' && (at.state !== 'may_have_started' || s.sentAt === undefined)) return
    look.tries++
    const answer = await payHere(s)
    look.next = Date.now() + Math.min(MAX_TRY_GAP_MS, ROUND_MS * 2 ** look.tries)
    if (answer && answer.status < 300 && typeof answer.body.sessionId === 'string') await settleInSession(s, answer.body.sessionId)
    else {
      const { code, why } = (answer?.body.error ?? {}) as { code?: unknown; why?: unknown }
      log.leader.info('companion: a start it owes did not run on this machine yet', { taskId: s.taskId, opId: s.opId, tries: look.tries, code: code ?? null, ...(why ? { why } : {}) })
    }
  } finally { release() }
}

/** Past its time: its task says what is known of it. One that went out and cannot be asked after may have started; nobody waits for that machine longer. */
async function sayLate(s: OwedStart, look: Look): Promise<void> {
  look.next = Date.now() + IDLE_LOOK_MS
  if (s.late) {
    if (Date.now() - s.at > KEPT_LATE_MS) await settleOnTask(s, s.sentAt === undefined ? 'never started' : 'may have started', s.sentAt === undefined ? LATE_WHY : UNKNOWN_WHY)
    return
  }
  const { at } = await startWay(s.taskId, s.opId)
  if (at.state === 'session') { await settleInSession(s, at.sid); return }
  const unknown = s.sentAt !== undefined && at.state !== 'none'
  await settleOnTask(s, unknown ? 'may have started' : 'never started', unknown ? UNKNOWN_WHY : LATE_WHY, { stays: true })
}

async function lookAt(s: OwedStart): Promise<void> {
  if (isServerStopping() || isInHand(s.taskId)) return
  const look = lookOf(s)
  if (look.now || Date.now() < look.next) return
  look.now = true
  try {
    const over = await settled(s, look)
    if (over === 'yes') return
    if (s.handed && Date.now() - Math.max(s.at + LATE_START_MS, s.handed.at) > PRIMARY_WORD_MS && await settleOnTask(s, 'may have started', 'your Mac was asked to make it, and never said what became of it')) return
    if (leaderAnswers()) {
      look.next = Date.now() + IDLE_LOOK_MS
      void (await import('../companion-journal.js')).tellMacJournalDue('owed-start', true)
    } else if (over === 'wait') return
    else if (isLate(s.at)) await sayLate(s, look)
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
  /** The last error said: a disk that cannot be read is said once, not each second. */
  let failed = ''
  // Never waits for the look before: one start with no answer would hold up the others (a look at one is never doubled).
  const timer = setInterval(() => {
    void payOwedStarts().then(() => { failed = '' }, (err: unknown) => {
      const error = err instanceof Error ? err.message : String(err)
      if (error !== failed) log.leader.warn('companion: what it owes could not be looked at; it is looked at again each second', { error })
      failed = error
    })
  }, ROUND_MS)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

/** Tests only: as a new process. */
export function _resetOwedPayingForTesting(): void { looks.clear() }
