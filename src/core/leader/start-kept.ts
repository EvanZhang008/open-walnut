/**
 * A start of a task the cloud companion made while it leads, kept for the Mac (2026-12-03: a
 * session's task_create reached the companion while the Mac was away; the task was made, its start
 * answered "start it with task_start once your Mac answers", the caller never did, and the task sat
 * not started for 80 minutes after the Mac was back). This box runs no sessions, so the start a
 * session asked for goes into its journal (`start-asked`, companion-journal.ts) and the Mac runs it
 * once it takes the task in (offline-merge/asked-starts.ts). Two callers: this box's start route
 * (task_create's start and task_start through the op registry: web/routes/task-v1.ts) and the
 * gateway's task_start of a host's session (backup-gateway.ts startWhileAway).
 *
 * Kept only for a session's start of a task made here (its create in this box's journal or queue, or
 * still on its way there), and only when the Mac drains the kind: an older Mac never gets one, and the
 * caller hears the old words (start it once your Mac answers).
 *
 * And never beside a start this companion made on its own machine (start-here.ts): a task has its session
 * there or a kept start here, not both, so a start that went to that machine's process manager is noted
 * (noteStartHere) and none is kept until it says that nothing was started. Whoever keeps one asks first
 * whether the task runs there (startedAlready), and keeps none while that cannot be said and is waited for.
 *
 * Kept means: in this journal, and the primary has not taken it. Once it has, nothing is kept here, whatever the
 * primary makes of it (its own book: offline-merge/asked-starts.ts), and a new press is made or kept itself.
 */

import { askedStartArgs, askerHostLabel } from '../../lib/asked-start-args.js'
import type { AppendResult } from '../../providers/offline-journal-core.js'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { hostStarted } from './host-started.js'
import { markStart, ownStarted, startMarked, startsSessionsHere, taskStarted, type StartMark, type TaskStarted } from './own-started.js'
import { sessionExistsWords } from '../sessions/one-session-per-task.js'
import { START_OWED_WORD } from './primary-task.js'
import { isInHand, owedStart, type LaterWords, type OwedStart } from './starts-owed.js'

/** What the companion does start (start-here.ts), for a caller whose start is none of it. */
export const STARTS_ONLY = 'starts sessions on its own machine only, for a session there or when you press Start on a task yourself'

/** Why a start kept here did not run now (the op says what happens instead: task-execution.ts keptOutcome). */
export const START_KEPT_WHY = 'your Mac is away, and the cloud companion that leads meanwhile runs no sessions'
/** The same where the companion does start sessions (start-here.ts), which this start is none of. */
export const START_KEPT_WHY_NOT_ITS_OWN = `your Mac is away, and the cloud companion that leads meanwhile ${STARTS_ONLY}`

/** Why a start of a session on another machine, or of nobody it knows, does not run now. */
export async function startKeptWhy(): Promise<string> {
  return await startsSessionsHere() ? START_KEPT_WHY_NOT_ITS_OWN : START_KEPT_WHY
}

export const MAY_HAVE_STARTED_CODE = 'start_unconfirmed'
/** Said of a start with no clear answer: the caller neither starts it again nor makes another task. */
export function mayHaveStartedWords(taskId: string, person = false): string {
  if (person) return 'The cloud companion\'s machine gave no clear answer, so this may have started. Do not press Start again: the task shows its session once it is up.'
  return `Task ${taskId} did not confirm it started: the cloud companion's machine gave no clear answer. It may have started. Do not start it again: task_get shows it running once it is up.`
}

/** The same of a start that stays in this companion's book (starts-owed.ts). */
export const KEPT_ON = 'Your start is kept, and Walnut makes it by itself as soon as it can. There is no need to press Start again.'

/** Whether the task runs on the companion's machine cannot be said now: nothing is started and nothing kept. */
export const START_NOT_KNOWN_CODE = 'start_not_known'
export function startNotKnownWords(taskId: string, person = false): string {
  return `It cannot be said right now whether task ${taskId} runs on the cloud companion's machine already. Nothing was started or kept: ${person ? 'press Start' : 'ask'} again in a moment.`
}

/** Why no start of the task may be kept beside what may be on the companion's machine already. */
export interface StartedAlready { status: number; code: string; message: string; sessionId?: string }

export function startedAlreadyOf(task: { id: string; title: string }, at: TaskStarted): StartedAlready | null {
  switch (at.state) {
    // `unreached`: nobody waits for that machine's word any more, and the Mac reads its journal before it starts a kept start.
    case 'none': case 'unreached': return null
    case 'session': return { status: 409, code: 'session_exists', message: sessionExistsWords(task).message, sessionId: at.sid }
    case 'may_have_started': return { status: 504, code: MAY_HAVE_STARTED_CODE, message: mayHaveStartedWords(task.id) }
    case 'not_known': return { status: 503, code: START_NOT_KNOWN_CODE, message: startNotKnownWords(task.id) }
  }
}

/** What is known here of a start of one task. */
export interface StartWay {
  /** Its session, or `may_have_started`: a start of it is on its way, or went out and nobody said yet what became of it. */
  at: TaskStarted
  /** The start of it this companion owes. */
  owed?: OwedStart
  /** One is kept for the primary, which makes it. */
  kept: boolean
}

/**
 * Whether a start of the task is on its way, asked of its machine now: the one reader of everybody who would make
 * one or hand one over (the press, the payment of its debt, the start kept or handed to the primary). `mine`: the
 * op id of the start that asks, which is never in its own way.
 */
export async function startWay(taskId: string, mine?: string): Promise<StartWay> {
  // Read first: a start sent before this companion restarted is held as sent by it (starts-owed.ts), and then asked about.
  const owed = await owedStart(taskId)
  const at = await taskStarted(taskId)
  const another = at.state !== 'session' && isInHand(taskId, mine)
  return { at: another ? { state: 'may_have_started' } : at, ...(owed ? { owed } : {}), kept: await keptForPrimary(taskId) }
}

/** Asked before a start of a task made here is kept: null, and only then, it may be. */
export async function startedAlready(task: { id: string; title: string }): Promise<StartedAlready | null> {
  // A host this companion leads may have started it by itself (host-started.ts): asked now, no kept start beside it.
  await hostStarted().now()
  const there = hostStarted().seen(task.id)
  if (there) return startedAlreadyOf(task, { state: 'session', sid: there.claudeSessionId })
  const { at, owed } = await startWay(task.id)
  // One this companion still owes is made, by it or by the primary: none is kept beside it.
  return startedAlreadyOf(task, at.state !== 'session' && owed && !owed.late ? { state: 'may_have_started' } : at)
}

/**
 * The start route's answer for a start kept for the Mac: 202 with `kept_for_mac` (accepted, not
 * started), so the op says the Mac starts it and the caller does not start it again.
 */
export function keptStartAnswer(taskId: string, why = START_KEPT_WHY): { taskId: string; started: false; kept_for_mac: true; kept_why: string } {
  return { taskId, started: false, kept_for_mac: true, kept_why: why }
}

/**
 * Whether this box made the task itself and the Mac has not taken that create yet: its journal's
 * `task-create`, a create still in its task queue, or one still on its way to either (a start that
 * follows its create at once). Off the companion, never: neither exists.
 */
export async function madeWhileAway(taskId: string): Promise<boolean> {
  const [{ companionJournalRecords }, { listQueuedOps, createInFlight }] = await Promise.all([import('../companion-journal.js'), import('../task-queue.js')])
  if (createInFlight(taskId)) return true
  if (companionJournalRecords().some((r) => r.kind === 'task-create' && r.taskId === taskId)) return true
  return (await listQueuedOps()).some((op) => op.type === 'create' && op.task?.id === taskId)
}

/** Who asks for a kept start: its session, whether its host proved it, which host it runs on. */
export interface KeptStartCaller {
  callerSid?: string
  /** Its host could not prove the session (lib/caller-unproven.ts): the Mac starts it as an outside caller. */
  unproven?: boolean
  callerHost?: string
  opId?: string
}

/**
 * Keep a session's start of a task made here for the Mac. Null when it is not kept (not a session's,
 * not a task made here, or a Mac that does not drain the kind): the caller answers as before. `already`:
 * not kept either, the task runs on the companion's machine, or may.
 */
export async function keepStartForMac(input: { ref: string; body: unknown } & KeptStartCaller): Promise<{ id: string; title: string } | { already: StartedAlready } | null> {
  const sid = input.callerSid?.trim()
  if (!sid || sid === 'external') return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(input.ref).catch(() => null)
  if (!task || !(await madeWhileAway(task.id))) return null
  const already = await startedAlready(task)
  if (already) return { already }
  return (await journalKeptStart(task.id, input.body, input)) ? { id: task.id, title: task.title } : null
}

/**
 * The journal half of keepStartForMac, for a caller that already found the task made here
 * (backup-gateway.ts startWhileAway): true when the record was saved.
 */
export async function journalKeptStart(taskId: string, body: unknown, caller: KeptStartCaller): Promise<boolean> {
  const sid = caller.callerSid?.trim()
  if (!sid || sid === 'external') return false
  const opId = caller.opId && /^[A-Za-z0-9_-]{1,80}$/.test(caller.opId) ? caller.opId : undefined
  // A label of where the session runs, never the Mac's own name: a record's caller is never this Mac itself.
  const callerHost = askerHostLabel(caller.callerHost)
  const r = await journalStartAsked({
    taskId, args: askedStartArgs(body), sid, ...(opId ? { opId } : {}),
    ...(caller.unproven ? { unproven: true } : {}), ...(callerHost ? { callerHost } : {}),
  })
  return r?.ok === true
}

/**
 * Save one start for the Mac to run when it is back: `start-asked`, of a task born here while it
 * leads, with the task_start arguments its asking session gave (lib/asked-start-args.ts), whether its
 * host proved the session (`unproven`) and which host it runs on (`callerHost`). `opId`: the asking
 * call's, so its retry is the same record. Null when the Mac does not drain the kind: the caller says
 * to start it once the Mac answers, as before.
 */
export async function journalStartAsked(input: { opId?: string; taskId: string; args: Record<string, unknown>; sid: string; unproven?: boolean; callerHost?: string }): Promise<AppendResult | null> {
  const [{ appendForMac }, { log }] = await Promise.all([import('../companion-journal.js'), import('../../logging/index.js')])
  if (startMarked(input.taskId) || ownStarted().seen(input.taskId).length > 0 || hostStarted().seen(input.taskId)) return null
  if (input.taskId) { keptHere.add(input.taskId); callOffs.add(input.taskId) }
  const r = appendForMac({
    kind: 'start-asked', taskId: input.taskId, args: input.args,
    // What the asking caller was, for the Mac's start (asked-starts.ts): the same ceiling as online, its host.
    ...(input.unproven ? { unproven: true as const } : {}), ...(input.callerHost ? { callerHost: input.callerHost } : {}),
  }, { ...(input.opId ? { opId: input.opId } : {}), limit: true, actor: { kind: 'session', sid: input.sid } })
  if (!r?.ok) { keptHere.delete(input.taskId); callOffs.delete(input.taskId) }
  if (r?.ok) log.task.info('companion journal: saved a start for the Mac to run when it is back', { taskId: input.taskId, opId: r.opId, seq: r.seq, ...(r.duplicate ? { duplicate: true } : {}) })
  else if (r) log.task.error('companion journal: a start for the Mac was refused', { taskId: input.taskId, code: r.code, why: r.why, error: r.message })
  return r
}

/**
 * A start this companion owes, written for the primary too (starts-owed-pay.ts): a `start-asked` whoever asked for it,
 * with the time it was asked, and one more for each of the words that go in after it. `owed`: it may be of a task of
 * the primary's own, whose start went out here. `sent`: it did, and nobody said what became of it, so the primary makes
 * it only once the machine did. Each is written once (`handed`), and stays owed here all the same. The op ids written
 * so far; null when nothing could be.
 */
export async function journalOwedStart({ taskId, opId, body, by, at, then, done, handed }: OwedStart, sent: boolean): Promise<string[] | null> {
  const [{ appendForMac, macDrains }, { log }] = await Promise.all([import('../companion-journal.js'), import('../../logging/index.js')])
  if (!macDrains(START_OWED_WORD)) return null
  callOffs.add(taskId)
  const has = new Set(handed?.ops), person = { person: true }
  const write = (w: Pick<LaterWords, 'opId' | 'at'>, args: Record<string, unknown>, who: Record<string, unknown>, sid?: string) => appendForMac({
    kind: 'start-asked', taskId, args: askedStartArgs(args), owed: true, ...(sent ? { sent } : {}), ...who,
  }, { opId: w.opId, at: w.at, ...(sid ? { actor: { kind: 'session', sid } } : {}) })
  const wrote = [
    ...(done || has.has(opId) ? [] : [write({ opId, at }, body, { ...(by.person ? person : { callerHost: CLOUD_BOX_HOST_ALIAS }), ...(by.unproven ? { unproven: true } : {}) }, by.sid)]),
    ...(then ?? []).filter((w) => !has.has(w.opId)).map((w) => write(w, { message: w.message }, person)),
  ]
  const no = wrote.find((r) => !r?.ok)
  if (no !== undefined) {
    log.leader.error('companion journal: a start it owes could not be handed to the Mac; it is asked again', { taskId, opId, ...(no && !no.ok ? { code: no.code, error: no.message } : {}) })
    return null
  }
  if (wrote.length) log.leader.info('companion journal: a start it owes goes to the Mac too, which is back', { taskId, opId, sent, words: wrote.length })
  return [...(done ? [] : [opId]), ...(then ?? []).map((w) => w.opId)]
}

/** These of a start the primary was handed are where they belong: it makes nothing of its own copy of them. */
export async function callOffHanded(taskId: string, ops: readonly string[]): Promise<void> {
  const [{ appendForMac }, { log }] = await Promise.all([import('../companion-journal.js'), import('../../logging/index.js')])
  const r = appendForMac({ kind: 'start-dropped', taskId, ops: [...ops] }, { limit: false })
  // Its copy then finds the task's session, or the words on the task.
  if (!r?.ok) log.leader.warn('companion journal: the Mac could not be told of a start that is made', { taskId, ops, ...(r && !r.ok ? { code: r.code, error: r.message } : {}) })
}

/** Tasks a start of which this process kept, and the primary has not taken it, as far as this process looked (keptForPrimary). */
const keptHere = new Set<string>()
/**
 * Tasks this process wrote a start of for the primary, taken or not (the primary may hold it until
 * the task's create reaches it): a call-off of one of them passes the journal's cap. Lost on a restart:
 * then the call-off of a task whose start-asked is acked takes the cap like any write.
 */
const callOffs = new Set<string>()

/** A start of the task goes to this machine's process manager now (own-started.ts markStart): null when one is kept already, and then it must not. */
export function noteStartHere(taskId: string): StartMark | null {
  return keptHere.has(taskId) ? null : markStart(taskId)
}

/**
 * Whether a start of the task is kept here for the Mac now: in the journal, not called off since, and not taken by the
 * Mac yet. One this companion owes (`owed`) is none: that is in its own book (starts-owed.ts).
 */
export async function keptForPrimary(taskId: string): Promise<boolean> {
  const { companionJournalRecords } = await import('../companion-journal.js')
  const kept = companionJournalRecords().filter((r) => r.taskId === taskId && ((r.kind === 'start-asked' && r.owed !== true) || (r.kind === 'start-dropped' && r.ops === undefined))).at(-1)?.kind === 'start-asked'
  if (!kept) keptHere.delete(taskId)
  return kept
}

/**
 * A task this box kept a start for was closed here before the Mac took it: the start is called off
 * (`start-dropped`), so the Mac never starts a task its asker already closed, whichever way the close
 * itself reaches it (2026-12-16: four review tasks made and closed through the companion were started
 * when the Mac came back, because their closes reached it after the kept starts ran). Written only
 * while a `start-asked` of the task waits in this box's journal or its create has not reached the Mac
 * (the Mac may hold the start, waiting for the task), and only for a Mac that drains the kind. The
 * Mac drops its kept start of the task, if any, when it takes the record (asked-starts.ts).
 */
export async function dropKeptStartForMac(taskId: string, closedAt = Date.now()): Promise<boolean> {
  try {
    const [{ appendForMac, companionJournalRecords, macDrains }, { log }] = await Promise.all([import('../companion-journal.js'), import('../../logging/index.js')])
    if (!macDrains('start-dropped')) return false
    // The task's starts and call-offs still waiting, in journal order: a waiting call-off covers every start
    // before it, never one kept after it (a close, a reopen, a new start, a second close: a call-off again).
    const mine = companionJournalRecords().filter((r) => ((r.kind === 'start-dropped' && r.ops === undefined) || r.kind === 'start-asked') && r.taskId === taskId)
    if (mine.at(-1)?.kind === 'start-dropped') return false
    const asked = mine.length > 0
    if (!asked && !callOffs.has(taskId) && !(await madeWhileAway(taskId))) return false
    // Past the journal's cap for a start known kept (one call-off per start, which took the cap itself): a
    // refused call-off would leave that start to run. A task only made here takes the cap like any write.
    // `closedAt`: the close's time, so the Mac calls off only starts asked before it (a reopen and a new ask
    // while this waited above stay).
    const r = appendForMac({ kind: 'start-dropped', taskId, closedAt }, { limit: !(asked || callOffs.has(taskId)) })
    if (r?.ok) { keptHere.delete(taskId); callOffs.delete(taskId) }
    if (r?.ok) log.task.info('companion journal: a start kept for the Mac is called off, its task was closed', { taskId, opId: r.opId, seq: r.seq })
    else if (r) log.task.error('companion journal: calling off a kept start was refused', { taskId, code: r.code, why: r.why, error: r.message })
    return r?.ok === true
  } catch {
    return false
  }
}
