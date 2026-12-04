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
 */

import { askedStartArgs } from '../../lib/asked-start-args.js'

/** Why a start kept here did not run now (the op says what happens instead: task-execution.ts keptOutcome). */
export const START_KEPT_WHY = 'your Mac is away, and the cloud companion that leads meanwhile runs no sessions'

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
 * not a task made here, or a Mac that does not drain the kind): the caller answers as before.
 */
export async function keepStartForMac(input: { ref: string; body: unknown } & KeptStartCaller): Promise<{ id: string; title: string } | null> {
  const sid = input.callerSid?.trim()
  if (!sid || sid === 'external') return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(input.ref).catch(() => null)
  if (!task || !(await madeWhileAway(task.id))) return null
  return (await journalKeptStart(task.id, input.body, input)) ? { id: task.id, title: task.title } : null
}

/**
 * The journal half of keepStartForMac, for a caller that already found the task made here
 * (backup-gateway.ts startWhileAway): true when the record was saved.
 */
export async function journalKeptStart(taskId: string, body: unknown, caller: KeptStartCaller): Promise<boolean> {
  const sid = caller.callerSid?.trim()
  if (!sid || sid === 'external') return false
  const { journalStartAsked } = await import('../companion-journal.js')
  const opId = caller.opId && /^[A-Za-z0-9_-]{1,80}$/.test(caller.opId) ? caller.opId : undefined
  const callerHost = caller.callerHost?.trim().slice(0, 200)
  const r = journalStartAsked({
    taskId, args: askedStartArgs(body), sid, ...(opId ? { opId } : {}),
    ...(caller.unproven ? { unproven: true } : {}), ...(callerHost ? { callerHost } : {}),
  })
  return r?.ok === true
}
