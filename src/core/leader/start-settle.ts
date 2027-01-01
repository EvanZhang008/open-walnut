/**
 * How a start this companion owes leaves its book (starts-owed.ts leaveBook), for everybody who learns something of
 * it: the press itself (start-here.ts), the payment (starts-owed-pay.ts), and the primary's word.
 *
 *   its session is there            its own words are in it; those that go in after them are sent to it
 *   another session of the task is  a person's words are sent to it; a session's own go on the task, which says why
 *   it never was, or nobody knows   the task says so and keeps every word of it
 *
 * Words sent to a session go the way of a person's message to it (core/send-queue.ts): on the disk until they
 * are delivered, once, by this companion or by the primary. Words the primary held a copy of may be in the session
 * already, with nobody here told: the machine the session runs on says so, by the one id they go under (wordsThere),
 * and every path that gives them goes through settleInSession, which asks.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { startSessionId } from '../../replica/start-core.js'
import { leaderAnswers } from '../server-role.js'
import { log } from '../../logging/index.js'
import { callOffHanded, startWay } from './start-kept.js'
import { hasWords, isInHand, leaveBook, noteLate, owedStart, type LaterWords, type OwedStart } from './starts-owed.js'
import { CLOSED_ON_ITS_WAY_WHY, CLOSED_WHY, sayOnTask, startWordsId, type StartEnd, type WordsAt } from './start-late.js'

/** Every op id `s` stands for, its own first. */
const opsOf = (s: OwedStart): string[] => [...(s.done ? [] : [s.opId]), ...(s.then ?? []).map((w) => w.opId)]
/** What was said under these of them, in its order. */
const wordsOf = (s: OwedStart, ops: readonly string[]): unknown[] => [{ opId: s.opId, message: s.body.message }, ...(s.then ?? [])].filter((w) => ops.includes(w.opId)).map((w) => w.message)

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
 * Whether the words of `opId` are in the session already. Only the primary can have put them there unseen, from the copy
 * it was handed: the session's machine is asked for their id. `not known`: that machine does not say, or the primary
 * answers and is about to give them; they wait for its word. So do a start's own words where the machine has no such
 * message: the primary may have begun that session with them, and a first message of an engine's session has no id.
 */
async function wordsThere(s: OwedStart, opId: string, { sid, host }: { sid: string; host: string }): Promise<'there' | 'not there' | 'not known'> {
  const id = startWordsId(opId, sid)
  if (await (await import('../send-queue.js')).sendSeen(sid, id)) return 'there'
  if (!s.handed?.ops.includes(opId)) return 'not there'
  const marks = await (await import('../send-direct-gate.js')).deliveryMarkersOnHost(host, sid, [id])
  if (marks?.found.has(id)) return 'there'
  return marks?.complete && opId !== s.opId && !leaderAnswers() ? 'not there' : 'not known'
}

/**
 * The task has the session `sid`, on `host`: every word of `s` goes into it, or is said on the task, but for the ones
 * that may be in it already (wordsThere). True when nothing of it is left.
 */
export async function settleInSession(s: OwedStart, sid: string, host: string = CLOUD_BOX_HOST_ALIAS): Promise<boolean> {
  const session = { sid, host }
  /** One person's words: false, they could not be sent; null, they wait. */
  const give = async (w: LaterWords): Promise<boolean | null> => {
    const is = await wordsThere(s, w.opId, session)
    if (is === 'not known') return null
    if (is === 'not there' && !(await sendTo(session, w))) return false
    await leave(s, [w.opId], () => ({ in: 'session', sid }))
    return true
  }
  let all = true
  if (!s.done) {
    if (sid === startSessionId(s.opId, s.taskId)) await leave(s, [s.opId], () => ({ in: 'session', sid }))
    else if (!hasWords(s.body)) await leave(s, [s.opId], () => ({ in: 'nothing said' }))
    else if (s.by.person) {
      const given = await give({ opId: s.opId, message: String(s.body.message), at: s.at })
      if (given === false) return false
      if (given === null) all = false
    } else if (await wordsThere(s, s.opId, session) === 'not known') all = false
    else {
      const said = await sayOnTask(s.taskId, 'never started', 'the task got another session meanwhile', [s.body.message])
      if (!said) return false
      await leave(s, [s.opId], () => ({ in: 'task', said }))
    }
  }
  for (const w of s.then ?? []) {
    const given = await give(w)
    // In their order: one that cannot be sent yet holds those after it.
    if (given === false) return false
    if (given === null) all = false
  }
  return all
}

/** The task says what became of it, with every word of it (`ops`: of these alone), and they leave. `stays`: it is for the primary to hear of (starts-owed.ts `late`). `notNow`: see sayOnTask. */
export async function settleOnTask(s: OwedStart, end: StartEnd, why: string, o: { stays?: true; ops?: readonly string[]; notNow?: boolean } = {}): Promise<boolean> {
  const ops = o.ops ?? opsOf(s)
  const said = await sayOnTask(s.taskId, end, why, wordsOf(s, ops), o)
  if (!said) return false
  log.leader.warn('companion: a start it owed is over, and its task says so', { taskId: s.taskId, opId: s.opId, end, why, askedAt: new Date(s.at).toISOString() })
  if (o.stays) await noteLate(s.taskId, s.opId, said)
  else await leave(s, ops, () => ({ in: 'task', said }))
  return true
}

/**
 * The task is done: nothing of it is made any more. A session may have its words all the same, where its start went out
 * or the primary had a copy of them: the task says that of these, and that the others never were.
 */
export async function settleClosed(s: OwedStart): Promise<boolean> {
  const { at } = await startWay(s.taskId, s.opId)
  if (at.state === 'session') return settleInSession(s, at.sid)
  const wentOut = isInHand(s.taskId) || (s.sentAt !== undefined && at.state !== 'none')
  const mayBe = (op: string): boolean => s.handed?.ops.includes(op) === true || (op === s.opId && wentOut)
  const may = opsOf(s).filter(mayBe), never = opsOf(s).filter((op) => !mayBe(op))
  if (may.length && !(await settleOnTask(s, 'may have started', CLOSED_ON_ITS_WAY_WHY, { ops: may }))) return false
  return !never.length || settleOnTask(s, 'never started', CLOSED_WHY, { ops: never })
}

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
