/**
 * How a start this companion owes leaves its book (starts-owed.ts leaveBook), for everybody who learns something of
 * it: the press itself (start-here.ts), the payment (starts-owed-pay.ts), and the primary's word.
 *
 *   its session is there            its own words are in it; those that go in after them are sent to it
 *   another session of the task is  a person's words are sent to it; a session's own go on the task, which says why
 *   it never was, or nobody knows   the task says so and keeps every word of it
 *
 * Words sent to a session go the way of a person's message to it (core/send-queue.ts): on the disk until they
 * are delivered, once, by this companion or by the primary.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { startSessionId } from '../../replica/start-core.js'
import { log } from '../../logging/index.js'
import { callOffHanded } from './start-kept.js'
import { hasWords, leaveBook, noteLate, owedStart, type LaterWords, type OwedStart } from './starts-owed.js'
import { sayOnTask, startWordsId, type StartEnd, type WordsAt } from './start-late.js'

/** Every op id `s` stands for, its own first. */
const opsOf = (s: OwedStart): string[] => [...(s.done ? [] : [s.opId]), ...(s.then ?? []).map((w) => w.opId)]
/** Every word of it that is not known to be anywhere yet. */
const wordsOf = (s: OwedStart): unknown[] => [...(s.done ? [] : [s.body.message]), ...(s.then ?? []).map((w) => w.message)]

/** Each of them leaves; the primary, which may hold a copy, makes nothing of it then. */
async function leave(s: OwedStart, ops: readonly string[], at: (op: string) => WordsAt): Promise<void> {
  // Told first: a companion that goes down between the two says it once more, and nothing is lost.
  const copies = ops.filter((op) => s.handed?.ops.includes(op))
  if (copies.length) await callOffHanded(s.taskId, copies)
  for (const op of ops) await leaveBook(s.taskId, op, at(op))
}

/** A person's words, on their way to the session: on the disk until it has them. False: they could not be put there. */
async function sendTo(session: { sid: string; host: string }, w: LaterWords): Promise<boolean> {
  const { enqueueSessionSend, flushSendQueue } = await import('../send-queue.js')
  const on = await enqueueSessionSend(session.sid, session.host, w.message, startWordsId(w.opId, session.sid), null, { provablyUnsent: true, person: true, acceptedAt: w.at, heldBy: null })
  if (on) void flushSendQueue()
  return on !== null
}

/**
 * The task has the session `sid`, on `host`: every word of `s` goes into it, or is said on the task. `notYet`: those
 * the primary may have put there from its own copy; they wait for its word. True when nothing of it is left.
 */
export async function settleInSession(s: OwedStart, sid: string, host: string = CLOUD_BOX_HOST_ALIAS, notYet: (op: string) => boolean = () => false): Promise<boolean> {
  let all = true
  const own = sid === startSessionId(s.opId, s.taskId)
  if (!s.done && notYet(s.opId)) all = false
  else if (!s.done) {
    if (own) await leave(s, [s.opId], () => ({ in: 'session', sid }))
    else if (!hasWords(s.body)) await leave(s, [s.opId], () => ({ in: 'nothing said' }))
    else if (s.by.person) {
      if (!(await sendTo({ sid, host }, { opId: s.opId, message: String(s.body.message), at: s.at }))) return false
      await leave(s, [s.opId], () => ({ in: 'session', sid }))
    } else {
      const said = await sayOnTask(s.taskId, 'never started', 'the task got another session meanwhile', [s.body.message])
      if (!said) return false
      await leave(s, [s.opId], () => ({ in: 'task', said }))
    }
  }
  for (const w of s.then ?? []) {
    if (notYet(w.opId)) { all = false; continue }
    // In their order: one that cannot be sent yet holds those after it.
    if (!(await sendTo({ sid, host }, w))) return false
    await leave(s, [w.opId], () => ({ in: 'session', sid }))
  }
  return all
}

/** The task says what became of it, with every word of it, and it leaves. `stays`: it is for the primary to hear of (starts-owed.ts `late`). */
export async function settleOnTask(s: OwedStart, end: StartEnd, why: string, o: { stays?: true } = {}): Promise<boolean> {
  const words = wordsOf(s)
  const said = await sayOnTask(s.taskId, end, why, words)
  if (!said) return false
  log.leader.warn('companion: a start it owed is over, and its task says so', { taskId: s.taskId, opId: s.opId, end, why, askedAt: new Date(s.at).toISOString() })
  if (o.stays) await noteLate(s.taskId, s.opId, said)
  else await leave(s, opsOf(s), () => ({ in: 'task', said }))
  return true
}

const CLOSED_WHY = 'the task was closed before its start was made'
/** The task is done: nothing of it is made any more. */
export const settleClosed = (s: OwedStart): Promise<boolean> => settleOnTask(s, 'never started', CLOSED_WHY)

/** The person closed or deleted the task here a moment ago: at once, so opening it again starts nothing of what was asked before. */
export async function owedTaskOver(taskId: string, how: 'closed' | 'deleted'): Promise<void> {
  try {
    const s = await owedStart(taskId)
    if (s) await (how === 'closed' ? settleClosed(s) : settleDeleted(s, 'deleted here'))
  } catch (err) {
    log.leader.warn('companion: a start it owes of a task that is over could not be ended just now; it is looked at again', { taskId, how, error: err instanceof Error ? err.message : String(err) })
  }
}

/** The task was deleted, by a record of it. */
export const settleDeleted = (s: OwedStart, record: Extract<WordsAt, { in: 'deleted task' }>['record']): Promise<void> => leave(s, opsOf(s), () => ({ in: 'deleted task', record }))

/** It said nothing and was refused, or its words are in this companion's journal as a start kept for the primary. */
export const settleRefused = (s: OwedStart, at: Extract<WordsAt, { in: 'nothing said' | 'journal' }>): Promise<boolean> => leaveBook(s.taskId, s.opId, at)

/** What the primary says became of starts it was handed (offline-merge/asked-starts.ts settledStarts). */
export async function startsSettledByPrimary(told: unknown): Promise<void> {
  if (!Array.isArray(told)) return
  for (const t of told as Array<{ taskId?: unknown; opId?: unknown; in?: unknown } | null>) {
    if (typeof t?.taskId !== 'string' || typeof t.opId !== 'string' || (t.in !== 'session' && t.in !== 'task')) continue
    await leaveBook(t.taskId, t.opId, { in: 'told by the primary', where: t.in })
  }
}
