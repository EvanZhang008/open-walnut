/**
 * A press that makes a task and starts it, or starts one it names, on the cloud companion's own machine
 * while the companion leads (the experiment `companion_starts_sessions`): what the phone's New Session
 * (POST /api/v1/sessions) and the web draft (POST /api/sessions/quick-start) share.
 *
 * It decides nothing of its own: whether a start runs here, and what is said when it does not, is
 * start-here.ts's (replica/start-core.ts). What is added is the task of a press that names none:
 *   - one press is one task and one session, however often it is sent: the task's id comes from the press
 *     (task-create-idempotency.ts), and the session's from both (startSessionId). The primary back in the
 *     middle finds the same task (`made`);
 *   - the start is checked before the task is made (`leader.start` with `check`), so a start refused for the
 *     machine, the folder, the mode or the engine leaves no task behind. One that breaks off after that
 *     leaves the task, which its answer names;
 *   - the start is owed from before the task is made (starts-owed.ts), so a companion that goes down after that
 *     leaves no task whose start nobody makes.
 * tests/core/leader/start-doors-guard.test.ts lists every door a session starts through.
 */
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { bus, EventNames } from '../event-bus.js'
import { INBOX_PROJECT } from '../inbox-project.js'
import { leaderAnswers } from '../server-role.js'
import { createdByKey, isCreatedByKey, taskIdForKey } from '../task-create-key.js'
import { isPersonSource } from '../sessions/send-sent-by.js'
import type { LaunchTaskInput, QuickStartTaskMeta } from '../sessions/quick-start.js'
import type { Task } from '../types.js'
import { needsLeaderAnswer, refusalAnswer } from '../../replica/write-port.js'
import { startSessionId } from '../../replica/start-core.js'
import { noteOwnStart } from '../offline-merge/ledger.js'
import { log } from '../../logging/index.js'
import { STARTS_SESSIONS_EXPERIMENT, ownStarted, startsSessionsHere } from './own-started.js'
import { madeWhileAway, mayHaveStartedWords, startWay, startedAlreadyOf } from './start-kept.js'
import { checkStartAs, pressIdOf, startAs, startAskerOf, type Said, type StartAsker } from './start-here.js'
import { settleOnTask } from './start-settle.js'
import { oweStart, owedStart, takeInHand } from './starts-owed.js'

/** The lead of this machine comes up seconds after the companion does: a press meanwhile waits for it. */
const LEAD_WAIT_MS = 8_000

export interface Press {
  /** The id its client gives a press and its retries; else the request's `x-walnut-op-id`. */
  id?: string
  /** The op id of its request, where a client gives a press one of its own too. */
  requestId?: string
  host?: string
  cwd: string
  message: string
  taskId?: string
  taskTitle?: string
  project?: string
  projectFromFolder?: boolean
  taskMeta?: QuickStartTaskMeta
  mode?: string
  model?: string
  effort?: string
  engine?: string
  /** What the press asks for that only the primary does, in words. */
  needsPrimary: Array<string | false | undefined>
  source: string
}

export type PressAnswer =
  | { kind: 'answer'; status: number; body: Record<string, unknown> }
  /** The primary answers, and this press made its task here before: the primary starts that one, never a second. */
  | { kind: 'made'; taskId: string }

/** The answer to a press for this companion's own machine, or null: not its own, answered as before. */
export async function launchOnOwnMachine(req: IncomingMessage, press: Press): Promise<PressAnswer | null> {
  if (press.host !== CLOUD_BOX_HOST_ALIAS || !(await startsSessionsHere())) return null
  const asker = await startAskerOf(req)
  return asker && launchAs(asker, { ...press, id: pressIdOf(req, press.id), requestId: pressIdOf(req) })
}

/** The same for a press that came by no request, its asker known (`press.id` checked by its caller). */
export async function launchAs(asker: StartAsker, press: Press): Promise<PressAnswer | null> {
  if (press.host !== CLOUD_BOX_HOST_ALIAS || !(await startsSessionsHere())) return null
  const id = press.id ?? crypto.randomUUID()
  // It is this companion's own start until it is known to be the primary's: the lead is waited for some seconds, and a
  // restart meanwhile, or any time after, is answered by what became of it (start-cut.ts).
  const taskId = press.taskId ?? taskIdForKey(keyOf(id))
  if (press.requestId) noteOwnStart(press.requestId, { taskId, sid: startSessionId(id, taskId) })
  const answer = await launchOwn(asker, press, id)
  if (press.requestId && answer?.kind !== 'answer') noteOwnStart(press.requestId, null)
  return answer
}

async function launchOwn(asker: StartAsker, press: Press, id: string): Promise<PressAnswer | null> {
  const earlier = press.taskId ? null : await pressTask(id)
  if (earlier) {
    const already = await sessionOf(earlier, asker, id)
    if (already) return already
  }
  const place = await whoLeads()
  if (place === 'primary') return earlier ? { kind: 'made', taskId: earlier.id } : null
  if (place === 'nobody') {
    return said(needsLeaderAnswer('machine_not_reached', 'The cloud companion does not reach the part of its machine that runs your Mac\'s sessions right now. Nothing was started. Try again in a moment.') as Said)
  }
  const asked = {
    message: press.message, host: CLOUD_BOX_HOST_ALIAS, cwd: press.cwd,
    ...(press.mode ? { mode: press.mode } : {}), ...(press.model ? { model: press.model } : {}),
    ...(press.effort ? { effort: press.effort } : {}), ...(press.engine ? { engine: press.engine } : {}),
  }
  const only = press.needsPrimary.filter((x): x is string => !!x)
  if (!press.message.trim()) only.push('a start with no first message')
  if (only.length) {
    const words = `${only.join(', ')}`
    return said(needsLeaderAnswer('start_needs_mac', `${words.charAt(0).toUpperCase()}${words.slice(1)}: only your Mac does this. Nothing was started. Start again once your Mac is back.`) as Said)
  }
  if (press.taskId) {
    const answer = await startAs(asker, { ref: press.taskId, body: asked, opId: id, requestId: press.requestId })
    return answer && said(answer)
  }
  return startNew(asker, press, id, asked, earlier)
}

async function startNew(asker: StartAsker, press: Press, id: string, asked: Record<string, unknown>, earlier: Task | null): Promise<PressAnswer> {
  const release = takeInHand(taskIdForKey(keyOf(id)), id)
  try { return await startNewInHand(asker, press, id, asked, earlier) } finally { release() }
}

async function startNewInHand(asker: StartAsker, press: Press, id: string, asked: Record<string, unknown>, earlier: Task | null): Promise<PressAnswer> {
  let task = earlier
  if (!task) {
    const pending = { id: taskIdForKey(keyOf(id)), title: press.taskTitle?.trim() || press.message.trim().slice(0, 80), project: press.project || INBOX_PROJECT }
    const no = await checkStartAs(asker, { pending, body: asked, opId: id })
    if (no) return said(no)
  }
  const isNew = !task
  if (!task || !(await onItsWay(task.id))) task = await makeOwedTask(asker, press, id, asked)
  if (!task) return said(needsLeaderAnswer('start_not_noted', 'The cloud companion could not write to its disk. Nothing was started. Try again in a moment.') as Said)
  let answer = await startAs(asker, { ref: task.id, body: asked, opId: id, isNew })
  if (!answer) {
    const owed = await owedStart(task.id)
    if (owed?.opId === id) await settleOnTask(owed, 'never started', 'the cloud companion starts no session of it now')
    answer = refusalAnswer('unavailable', 'The session did not start.') as Said
  }
  if (answer.status < 300) return said(answer)
  // The task stays: what happened to its start is said, and which task it is.
  const error = answer.body.error as { message?: unknown } | undefined
  return said({ ...answer, body: { ...answer.body, taskId: task.id, error: { ...error, message: `${String(error?.message ?? '')} The task is saved: ${task.title} (${task.id}).` } } })
}

/** The task of this press with its start owed first, or null: that could not be written down, and no task was made. */
async function makeOwedTask(asker: StartAsker, press: Press, id: string, body: Record<string, unknown>): Promise<Task | null> {
  const taskId = taskIdForKey(keyOf(id))
  try { await oweStart({ taskId, opId: id, body, by: asker, at: Date.now() }) } catch (err) {
    log.leader.error('companion: could not write down the start of a press; it makes no task', { taskId, error: err instanceof Error ? err.message : String(err) })
    return null
  }
  // One whose task could not be made stays owed: the same press again makes it, and a task that is there after all is started.
  return makeTask(asker, press, id)
}

/** The task of this press, made once: the same press makes no second one. */
async function makeTask(asker: StartAsker, press: Press, id: string): Promise<Task> {
  const { source } = press
  const { addLaunchTask } = await import('../sessions/quick-start.js')
  const { task } = await addLaunchTask(taskOfPress({ ...press, host: CLOUD_BOX_HOST_ALIAS }, id))
  await (await import('../recent-task-touch.js')).recordRecentTaskTouch(task.id, source, task.created_at)
  // Its create goes to the primary's journal by this event; sent again for a task whose create never left here.
  bus.emit(EventNames.TASK_CREATED, { task, ...(asker.person && isPersonSource(source) ? { humanTouchAt: task.created_at } : {}) }, ['web-ui'], { source })
  log.leader.info('companion: a press made its task on this machine', { taskId: task.id, project: task.project })
  return task
}

const keyOf = (id: string): string => `press:${id}`

type PressTask = Pick<Press, 'message' | 'cwd' | 'host' | 'project' | 'projectFromFolder' | 'taskTitle' | 'taskMeta' | 'source'>
const taskOfPress = (press: PressTask, id: string): LaunchTaskInput => ({
  message: press.message, cwd: press.cwd, host: press.host, project: press.project ?? '', projectFromFolder: press.projectFromFolder,
  taskTitle: press.taskTitle, taskMeta: press.taskMeta, source: press.source, key: keyOf(id),
})

/** The task an earlier send of this press made here, or that the primary took from here since. */
export async function pressTask(id: string): Promise<Task | null> {
  const taskId = taskIdForKey(keyOf(id))
  const task = await (await import('../task-manager.js')).getTask(taskId).catch(() => null)
  return task?.id === taskId ? task : null
}

/**
 * On the primary, a press the companion may have taken while the primary was away, sent again: the task it made
 * there and its session, if that is here already. Null: none, or the switch is off. `press`: what it asks
 * for now; `other` then says that the task was made of another ask under the same id.
 */
export async function pressTakenAway(id: unknown, press?: PressTask): Promise<{ taskId: string; sessionId?: string; other?: true } | null> {
  if (typeof id !== 'string' || !(await (await import('../replica-takeover.js')).leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT))) return null
  const task = await pressTask(id)
  if (!task) return null
  if (press && isCreatedByKey(task.created_by_op)) {
    const { launchPayloadOf } = await import('../sessions/quick-start.js')
    const made = taskOfPress(press, id)
    if (createdByKey(keyOf(id), launchPayloadOf(made), { title: '' }) !== task.created_by_op) return { taskId: task.id, other: true }
  }
  const { getSessionsForTask } = await import('../session-tracker.js')
  const sessionId = task.session_id ?? (await getSessionsForTask(task.id))[0]?.claudeSessionId
  return { taskId: task.id, ...(sessionId ? { sessionId } : {}) }
}

/** What this press started already, or null: nothing of it runs, as far as that is known. */
async function sessionOf(task: Task, asker: StartAsker, id: string): Promise<PressAnswer | null> {
  const [{ readCompanionTaskSessions }, { at }] = await Promise.all([import('../replication/kinds/sessions.js'), startWay(task.id, id)])
  const sid = at.state === 'session' ? at.sid : (await readCompanionTaskSessions(task.id))[0]?.claudeSessionId
  if (sid) return { kind: 'answer', status: 200, body: { taskId: task.id, sessionId: sid, title: task.title, started: true, duplicate: true } }
  // `not_known` is asked again by the start itself, which waits for the link.
  const no = at.state === 'may_have_started' ? startedAlreadyOf(task, at) : null
  return no && said(refusalAnswer(no.code, asker.person ? mayHaveStartedWords(task.id, true) : no.message) as Said)
}

/** Its create is with the primary, or on its way there. */
async function onItsWay(taskId: string): Promise<boolean> {
  return await madeWhileAway(taskId) || (await import('../replication/task-replica-store.js')).taskReplicaHoldsRow(taskId)
}

async function whoLeads(): Promise<'companion' | 'primary' | 'nobody'> {
  const [{ getBackupLeader }, { bridgeForHost }] = await Promise.all([import('./backup-leader.js'), import('../../web/ws/bridge-registry.js')])
  const until = Date.now() + LEAD_WAIT_MS
  for (;;) {
    if (leaderAnswers()) return 'primary'
    if ((await getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS)) return 'companion'
    if (bridgeForHost('__local__').connected) return 'primary'
    if (ownStarted().outOfReach() || Date.now() >= until) return 'nobody'
    await new Promise((r) => setTimeout(r, 200))
  }
}

const said = ({ status, body }: Said): PressAnswer => ({ kind: 'answer', status, body })

/** What the launcher offers while the primary is away: this machine and the folders of the projects that run on it. Null: nothing of the primary's starts here. */
export async function ownMachineLaunchOptions(): Promise<{ hosts: Array<{ alias: string; label: string }>; dirs: Array<Record<string, unknown>>; primaryOffline: true; degraded: true } | null> {
  if (!(await startsSessionsHere()) || await whoLeads() !== 'companion') return null
  const [{ getStoreProjects }, { CLOUD_BOX_HOST_LABEL }] = await Promise.all([import('../task-manager.js'), import('../hosts/cloud-box-host.js')])
  const cwds = new Set(Object.values(await getStoreProjects()).map((p) => p.metadata)
    .filter((m) => m?.default_host === CLOUD_BOX_HOST_ALIAS && typeof m.default_cwd === 'string' && m.default_cwd.startsWith('/')).map((m) => String(m!.default_cwd)))
  return {
    hosts: [{ alias: CLOUD_BOX_HOST_ALIAS, label: CLOUD_BOX_HOST_LABEL }],
    dirs: [...cwds].sort().map((cwd) => ({ cwd, host: CLOUD_BOX_HOST_ALIAS, hostLabel: CLOUD_BOX_HOST_LABEL, lastUsed: '', count: 0 })),
    primaryOffline: true, degraded: true,
  }
}
