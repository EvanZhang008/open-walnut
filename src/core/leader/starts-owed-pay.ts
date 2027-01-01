/**
 * Pays the starts this companion owes (starts-owed.ts): each once, under the op id it was asked with, so its
 * session id is the one the first try named and the process manager starts it once however often it is asked.
 *
 *   this companion leads its machine     it starts it there, as its asker's own call (start-here.ts payHere)
 *   the primary answers again            it is asked to read the journal, which the start is then in (handOwedToPrimary)
 *   neither yet                          it waits
 *
 * A task that has a session, or is closed, deleted or kept for the primary already, is owed nothing. One this machine
 * does not start (no room, an older process manager) stays owed: asked again a few times, then it is the
 * primary's. Nothing runs while nothing is owed.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { leaderAnswers } from '../server-role.js'
import { isServerStopping } from '../server-stopping.js'
import { WALNUT_HOME } from '../../constants.js'
import { LOCAL_HOST, lookupApplied, recordApplied } from '../offline-merge/ledger.js'
import { log } from '../../logging/index.js'
import { ownStarted, startMarked, taskStarted } from './own-started.js'
import { payHere } from './start-here.js'
import { journalOwedStart, keptForPrimary } from './start-kept.js'
import { endOwed, isInHand, owedStarts, type OwedStart } from './starts-owed.js'

const ROUND_MS = 1_000
/** Tries of one start here, each after twice the wait of the one before; past them it is left to the primary. */
const MAX_TRIES = 8
/** How often one is looked at that this companion can do nothing for now: the primary answers, or its tries are spent. */
const IDLE_LOOK_MS = 30_000
/** A start that went out with no answer may still be coming up there this long: no one else is asked for it meanwhile. */
const COMING_UP_MS = 50_000
/** As a start kept for the primary (offline-merge/asked-starts.ts MAX_ASK_AGE_MS): its asker has moved on. */
const MAX_AGE_MS = 7 * 24 * 60 * 60_000

/** What this process knows of each, by op id: since when it is open here, its tries, and when it is looked at again. */
interface Look { since: number; tries: number; next: number }
const looks = new Map<string, Look>()
function lookOf(s: OwedStart): Look {
  const have = looks.get(s.opId)
  if (have) return have
  const look = { since: Date.now(), tries: 0, next: 0 }
  looks.set(s.opId, look)
  noteUnanswered(s)
  return look
}

/** Nobody was told what became of it, so the same press asked again is looked up by its task (start-cut.ts), whoever makes its session. */
function noteUnanswered(s: OwedStart): void {
  const key = { hostKey: LOCAL_HOST, home: WALNUT_HOME, opId: s.opId, rev: 1 }
  if (!lookupApplied(key)) recordApplied(key, { outcome: 'cut', source: 'http', taskId: s.taskId })
}

/** Why nothing is owed for the task any more, or null. */
async function settledWhy(s: OwedStart): Promise<string | null> {
  const [{ getTask }, { companionTaskSessionRows }] = await Promise.all([import('../task-manager.js'), import('../companion-sessions.js')])
  const task = await getTask(s.taskId).catch(() => null)
  if (task?.id !== s.taskId) return 'no such task'
  if (task.phase === 'COMPLETE' || task.status === 'done') return 'the task is closed'
  if ((await companionTaskSessionRows(s.taskId)).length) return 'the task has its session'
  if (await keptForPrimary(s.taskId)) return 'kept for the primary'
  return Date.now() - s.at > MAX_AGE_MS ? 'asked too long ago' : null
}

/** Before the primary reads the journal (companion-journal.ts drainCompanionJournal): what is owed is in it. */
export async function handOwedToPrimary(): Promise<void> {
  for (const s of await owedStarts()) {
    if (isInHand(s.taskId)) continue
    lookOf(s)
    const why = await settledWhy(s)
    if (why) { await endOwed(s.taskId, why, s.opId); continue }
    if (startMarked(s.taskId) && Date.now() - lookOf(s).since < COMING_UP_MS) continue
    if (await journalOwedStart(s)) await endOwed(s.taskId, 'handed to the primary', s.opId)
  }
}

async function payOne(s: OwedStart, look: Look): Promise<void> {
  if (look.tries >= MAX_TRIES) { look.next = Date.now() + IDLE_LOOK_MS; return }
  const { getBackupLeader } = await import('./backup-leader.js')
  if (!(await getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS)) return
  // Asked of its process manager, which alone says whether the first try got there.
  const at = await taskStarted(s.taskId)
  if (at.state === 'session') { await endOwed(s.taskId, 'the task has its session', s.opId); return }
  if (at.state !== 'none' && at.state !== 'may_have_started') return
  look.tries++
  look.next = Date.now() + ROUND_MS * 2 ** look.tries
  const answer = await payHere(s)
  const code = (answer?.body.error as { code?: unknown } | undefined)?.code
  if (answer && (answer.status < 300 || code === 'session_exists')) await endOwed(s.taskId, answer.status < 300 ? 'started' : 'the task has its session', s.opId)
  else log.leader.info('companion: a start it owes did not run on this machine yet', { taskId: s.taskId, opId: s.opId, tries: look.tries, code: code ?? null })
}

/** One look at everything owed. */
export async function payOwedStarts(): Promise<void> {
  const all = await owedStarts()
  for (const s of all) {
    if (isServerStopping()) return
    if (isInHand(s.taskId)) continue
    const look = lookOf(s)
    if (Date.now() < look.next) continue
    try {
      const why = await settledWhy(s)
      if (why) await endOwed(s.taskId, why, s.opId)
      else if (leaderAnswers()) {
        look.next = Date.now() + IDLE_LOOK_MS
        void (await import('../companion-journal.js')).tellMacJournalDue('owed-start', true)
      } else await payOne(s, look)
    } catch (err) {
      log.leader.warn('companion: a start it owes could not be paid just now', { taskId: s.taskId, opId: s.opId, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const open = new Set(all.map((s) => s.opId))
  for (const op of looks.keys()) if (!open.has(op)) looks.delete(op)
}

/** Looks each second while anything is owed (what is owed is in memory: an idle look reads nothing). */
export function startPayingOwed(): { stop: () => void } {
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void payOwedStarts().catch((err: unknown) => log.leader.warn('companion: what it owes could not be looked at', { error: err instanceof Error ? err.message : String(err) })).finally(() => { busy = false })
  }, ROUND_MS)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

/** Tests only: as a new process. */
export function _resetOwedPayingForTesting(): void { looks.clear() }
