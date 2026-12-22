/**
 * A health alarm's fix task: filed under the Walnut project (where the user's
 * Walnut work and its lead live), the way the notification center's "Ask AI to
 * fix" files one (src/web/routes/notifications.ts).
 *
 *  - `record`: a plain task with the brief as its description; nothing runs.
 *  - `start`: the same brief starts a session in Walnut's source checkout
 *    (self-repair/walnut-source.ts), told where it stands the same way.
 *
 * `tellTask` hands an alarm to a task that already has the problem (its owner,
 * or its open fix task ringing again): into its session as a Walnut note, or,
 * when it has none and fix tasks start, a session started with the note.
 */

import { randomUUID } from 'node:crypto'
import { LOG_DIR, WALNUT_HOME, WALNUT_PACKAGE_ROOT, WALNUT_REPO_URL } from '../../constants.js'
import type { FixTaskInput, TellTaskInput, TellTaskResult } from './engine.js'
import type { TaskState } from './types.js'
import type { FixPlace } from '../sessions/machine-stop-model.js'

export const FIX_PROJECT = 'Walnut'
export const FIX_SEND_SOURCE = 'health-alarm'

/**
 * Where a fix task's session starts: this machine on its default model, unless its sessions are stopped on
 * an error (sessions/machine-stop.ts); then a machine and model that still work, never the ones that
 * stopped. Throws when none is known, so the monitor tries again later. Every start in this file goes
 * through here (tests/core/sessions/machine-stop.test.ts).
 */
async function startPlace(given?: FixPlace): Promise<{ host?: string; model?: string }> {
  const place = given ?? await (await import('../sessions/machine-stop.js')).placeForFix()
  if (place === null) throw new Error('sessions of this machine are stopped on one error, and no other machine or model is known to work')
  return place ? { ...(place.host !== '__local__' ? { host: place.host } : {}), ...(place.model ? { model: place.model } : {}) } : {}
}

/** On another machine the source checkout, the data and the logs below are not local. */
function elsewhereNote(host: string | undefined): string[] {
  return host ? ['', `You run on ${host}, not on the machine named here: reach its files and commands with the host_exec tool (host "__local__").`] : []
}

/** A fix task whose session stopped before it could work, closed for the one that takes over elsewhere. */
export async function closeStoppedFixTask(taskId: string, why: string): Promise<void> {
  const { addNote, updateTask } = await import('../task-manager.js')
  await addNote(taskId, why)
  await updateTask(taskId, { phase: 'COMPLETE' }, { source: 'agent' })
}

export async function openFixTask(input: FixTaskInput, given?: FixPlace): Promise<{ taskId: string; started: boolean }> {
  if (input.mode === 'record') {
    const { addTask } = await import('../task-manager.js')
    const { task } = await addTask({ title: input.title, project: FIX_PROJECT, description: input.brief })
    return { taskId: task.id, started: false }
  }
  const { quickStartSession } = await import('../sessions/quick-start.js')
  const at = await startPlace(given)
  const { message, cwd } = await withWhere(input.brief)
  const task = await quickStartSession({
    message: [message, ...elsewhereNote(at.host)].join('\n'),
    cwd: at.host ? '~' : cwd,
    ...at,
    taskTitle: input.title,
    project: FIX_PROJECT,
    projectFromFolder: false,
    source: FIX_SEND_SOURCE,
    requestTs: Date.now(),
    preassignedSessionId: randomUUID(),
  })
  return { taskId: task.id, started: true }
}

/** The brief plus where Walnut's source and data are, for a session that starts on it. */
async function withWhere(brief: string): Promise<{ message: string; cwd: string }> {
  const { ensureWalnutSource } = await import('../self-repair/walnut-source.js')
  const { whereSection } = await import('../self-repair/fix-briefing.js')
  const { getVersion } = await import('../version.js')
  const { source, cloned } = await ensureWalnutSource()
  const message = [
    brief,
    '',
    ...whereSection({
      source, cloned, version: getVersion(), packageRoot: WALNUT_PACKAGE_ROOT,
      dataDir: WALNUT_HOME, logDir: LOG_DIR, repoUrl: WALNUT_REPO_URL,
    }),
  ].join('\n')
  return { message, cwd: source.dir }
}

export async function tellTask(input: TellTaskInput): Promise<TellTaskResult> {
  const { listTasksByIds } = await import('../task-manager.js')
  const [task] = await listTasksByIds([input.taskId])
  if (!task || task.phase === 'COMPLETE') return { delivered: false, started: false, detail: 'the task is closed' }
  const { getSessionsForTask } = await import('../session-tracker.js')
  const { pickDeliverySession, isLiveSessionStatus } = await import('../routines/session-target.js')
  const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []))
  const name = `"${task.title}"`
  // A live session takes it now; a stopped one is resumed only when fix tasks start sessions.
  if (target && (isLiveSessionStatus(target.process_status) || input.start)) {
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
    const { sendMessageToSession } = await import('../session-message-queue.js')
    const { liveDelivery, liveSendGuard, notDeliveredLive } = await import('../sessions/ask-answer.js')
    // Without start, only into the session still live when the row is stored: a Stop or a death
    // since the check never turns this note into a cold resume (the answers_ask guard).
    const guard = input.start ? {} : await liveSendGuard(await liveDelivery(target.claudeSessionId))
    try {
      await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
        kind: 'notification',
        attrs: { from: 'Walnut: health monitor', note: 'a health alarm about the problem this task works on' },
        body: input.text,
      }), { source: FIX_SEND_SOURCE, taskId: task.id, ...guard })
    } catch (err) {
      if (!input.start && await notDeliveredLive(err)) return { delivered: false, started: false, detail: `its task ${name} stopped before it could be told` }
      throw err
    }
    return { delivered: true, started: false, detail: `told its task ${name}` }
  }
  if (!target && input.start) {
    const { startSessionForTask } = await import('../sessions/task-start.js')
    const { message, cwd } = await withWhere(input.text)
    // A task filed with no place runs where Walnut's source checkout is: this machine.
    const at = await startPlace()
    await startSessionForTask({
      taskIdPrefix: task.id, message: [message, ...elsewhereNote(at.host)].join('\n'),
      ...(at.host ? { cwd: '~' } : task.cwd ? {} : { cwd, host: '__local__' }), ...at, source: FIX_SEND_SOURCE,
    })
    return { delivered: false, started: true, detail: `started a session on its task ${name}` }
  }
  return { delivered: false, started: false, detail: `its task ${name} has no running session to tell` }
}

/**
 * The finished fix task of an alarm that came back takes it up again (fix-tasks.ts), reopened the
 * way a message with more work reopens a task. With `start` it runs again (its session resumed with
 * the session slot put back, or one started); else it goes back to the board as To do. The recurred
 * note goes on the task once it took it up. A start that fails puts the task back as it was and
 * throws, so the next try reopens it again (never a task left In progress with nothing running).
 */
export async function reopenFixTask(input: TellTaskInput): Promise<TellTaskResult & { gone?: boolean }> {
  const { listTasksByIds, updateTask, addNote } = await import('../task-manager.js')
  const [task] = await listTasksByIds([input.taskId])
  if (!task) return { delivered: false, started: false, gone: true, detail: 'its earlier fix task is gone' }
  const name = `"${task.title}"`
  const wasComplete = task.phase === 'COMPLETE'
  if (wasComplete) {
    if (input.start) {
      const [{ applySessionPhase }, { getSessionsForTask }, { pickDeliverySession }] = await Promise.all([
        import('../phase.js'), import('../session-tracker.js'), import('../routines/session-target.js'),
      ])
      // The session it had goes back in its slot (completing cleared it), so a later start reuses it.
      const session = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []))
      await applySessionPhase(task.id, 'session:input', FIX_SEND_SOURCE, {
        reopenTerminal: true, ...(session ? { sessionId: session.claudeSessionId } : {}),
      })
    } else {
      // A deliberate reopen (the terminal guard lets only a deliberate source move a task out of
      // COMPLETE): the monitor decided it, the way an agent's own task_update would.
      await updateTask(task.id, { phase: 'TODO' }, { source: 'agent' })
    }
    const [now] = await listTasksByIds([task.id])
    if (!now || now.phase === 'COMPLETE') throw new Error(`its earlier fix task ${name} stayed closed`)
  }
  if (!input.start) {
    await addNote(task.id, input.text)
    return { delivered: false, started: false, detail: `reopened its task ${name}: the alarm is in ALARM again` }
  }
  let r: TellTaskResult
  try {
    r = await tellTask(input)
    if (!r.delivered && !r.started) throw new Error(r.detail)
  } catch (err) {
    if (wasComplete) await updateTask(task.id, { phase: 'COMPLETE' }, { source: 'agent' }).catch(() => undefined)
    throw new Error(`reopening its earlier fix task ${name} failed: ${err instanceof Error ? err.message : String(err)}`)
  }
  await addNote(task.id, input.text).catch(() => undefined)
  return { ...r, detail: `reopened its task ${name} and ${r.started ? 'started it' : 'told it'}: the alarm is in ALARM again` }
}

/** An owner task as the monitor reads it (types.ts TaskState); a failed read throws. */
export async function taskState(taskId: string): Promise<TaskState> {
  const { listTasksByIds } = await import('../task-manager.js')
  const [t] = await listTasksByIds([taskId])
  if (!t) return { state: 'gone' }
  if (t.phase !== 'COMPLETE') return { state: 'open' }
  const at = t.completed_at ? Date.parse(t.completed_at) : NaN
  const byPerson = t.completed_by_person === true ? { byPerson: true } : {}
  return Number.isFinite(at) ? { state: 'closed', closedAt: at, ...byPerson } : { state: 'closed', ...byPerson }
}

/** An owner task's lead hears what only it decides (types.ts EngineDeps.tellLead), started or resumed like a task_send. */
export async function tellLead(input: { taskId: string; text: string; start: boolean }): Promise<TellTaskResult & { leadId?: string }> {
  const { listTasksByIds } = await import('../task-manager.js')
  const [t] = await listTasksByIds([input.taskId])
  const lead = t?.parent_task_id
  if (!lead) return { delivered: false, started: false, detail: 'its owner task has no lead' }
  return { ...(await tellTask({ taskId: lead, text: input.text, start: input.start })), leadId: lead }
}

export async function isTaskOpen(taskId: string): Promise<boolean> {
  const { listTasksByIds } = await import('../task-manager.js')
  const [t] = await listTasksByIds([taskId])
  return !!t && t.phase !== 'COMPLETE'
}
