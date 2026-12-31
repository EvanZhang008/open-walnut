/**
 * The cloud companion starts a task's session on its own machine while it leads (the experiment
 * `companion_starts_sessions`, on top of `companion_own_machine`).
 *
 * The rules are a host's own (replica/start-core.ts); this is what the companion answers them from: its
 * copies, its journal, and the process manager of the primary's sessions on this machine, which starts
 * and judges (`leader.start`, providers/leader-start-core.ts). Two callers: a session on this machine,
 * and the person. A session on another host asks as before, whatever it names.
 *
 * What keeps a task to one session. Its start is a `session` record in the process manager's journal or
 * a `start-asked` in this one, never both, and the first written stands:
 *   - a start kept already is said again, and starts nothing here (keptForPrimary);
 *   - one that went to the process manager is kept only when it says that nothing was started; with no
 *     answer, or one that leaves it open, the caller hears that it may have started, and nothing is
 *     written (noteStartHere: no other caller keeps one meanwhile);
 *   - the same call asked again is the same session id, and another call finds the task's session.
 */
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { LEADER_START_CAPABILITY } from '../../providers/leader-core.js'
import { fromHost } from '../hosts/session-host-origin.js'
import type { ExperimentalFeatureId } from '../experimental.js'
import type { StartCaller } from '../sessions/delegated-mode.js'
import { sessionExistsWords } from '../sessions/one-session-per-task.js'
import type { SessionMode } from '../types.js'
import type { ReplicaWriteResult } from '../../replica/dispatch.js'
import { needsLeaderAnswer, type PortAnswer, type TaskRow, type WriteActor } from '../../replica/write-port.js'
import { TASK_START_CAP, awayStartCore, type StartCoreDeps, type StartWrite } from '../../replica/start-core.js'
import { answersAsOwnServer } from './companion-own-server.js'
import { clearStartHere, journalKeptStart, keptForPrimary, madeWhileAway, noteStartHere } from './start-kept.js'
import { ownStarted } from './own-started.js'
import { log } from '../../logging/index.js'

export const STARTS_SESSIONS_EXPERIMENT = 'companion_starts_sessions' satisfies ExperimentalFeatureId

/** The link to this machine's process manager comes up seconds after the companion does: a start asked meanwhile waits for it. */
const LINK_WAIT_MS = 8_000
/** Said of a start with no clear answer: the caller neither starts it again nor makes another task. */
export function mayHaveStartedWords(taskId: string): string {
  return `Task ${taskId} did not confirm it started: this machine gave no clear answer. It may have started. Do not start it again: task_get shows it running once it is up.`
}

type StartReply = { ok: true; reply: Record<string, unknown> } | Extract<ReplicaWriteResult, { kind: 'refused' }> & { ok: false; nothingStarted: boolean }

/** `leader.start` to this machine's process manager, and what its answer means for the start. */
async function askStart(params: Record<string, unknown>, timeoutMs: number): Promise<StartReply> {
  const refused = (code: string, message: string, nothingStarted: boolean, detail?: unknown): StartReply => ({ ok: false, kind: 'refused', code, message, nothingStarted, ...(detail !== undefined ? { detail } : {}) })
  const taskId = String(params.taskId)
  const [{ getBackupLeader }, { bridgeRequest, bridgeForHost, bridgeHasCapability, BridgeOfflineError }] = await Promise.all([import('./backup-leader.js'), import('../../web/ws/bridge-registry.js')])
  const leader = await getBackupLeader()
  const lead = leader?.leadFor(CLOUD_BOX_HOST_ALIAS)
  if (!leader || !lead) return refused('needs_leader', 'the cloud companion does not lead its own machine right now', true, { why: 'not_leading' })
  if (bridgeForHost(CLOUD_BOX_HOST_ALIAS).connected && !bridgeHasCapability(CLOUD_BOX_HOST_ALIAS, LEADER_START_CAPABILITY)) {
    return refused('needs_leader', 'the part of this machine that runs your Mac\'s sessions is an older Walnut that cannot start one for the companion', true, { why: 'daemon_needs_upgrade' })
  }
  let r: Record<string, unknown>
  try {
    r = await bridgeRequest(CLOUD_BOX_HOST_ALIAS, 'leader.start', { walnutId: lead.walnutId, epoch: lead.epoch, ...params }, timeoutMs)
  } catch (err) {
    // No link: nothing was sent. Anything else went out, and its answer did not come.
    if (err instanceof BridgeOfflineError) return refused('needs_leader', 'the part of this machine that runs your Mac\'s sessions did not answer', true, { why: 'not_linked' })
    log.leader.warn('companion: a start on this machine got no answer; it may have started', { taskId, sid: params.sid, error: err instanceof Error ? err.message : String(err) })
    return refused('start_unconfirmed', mayHaveStartedWords(taskId), false)
  }
  if (r.ok === true) return { ok: true, reply: r }
  const code = typeof r.errorKind === 'string' ? r.errorKind : 'internal'
  const words = typeof r.error === 'string' ? r.error : 'the start was refused'
  if (code === 'stale_epoch' || code === 'not_leader') leader.lostHost(CLOUD_BOX_HOST_ALIAS, code)
  if (r.nothingStarted === true) return refused(code, words, true, r.detail)
  if (code === 'session_exists') return refused(code, words, false, { existing: r.existing })
  log.leader.warn('companion: a start on this machine broke off; it may have started', { taskId, sid: params.sid, code, error: words })
  return refused('start_unconfirmed', mayHaveStartedWords(taskId), false)
}

/** Who asks, as the request was read: the person, or a session on this machine. */
interface Asker { opId: string; person: boolean; unproven: boolean; callerHost?: string }
type CompanionWrite = StartWrite & Asker

/** The write a start makes here: `leader.start`, and a kept start in this companion's journal. */
function writeOf(asker: Asker): CompanionWrite {
  return {
    ...asker,
    async call(_cmd, params, opts) {
      const taskId = String(params.taskId)
      const { actor: by, host: _host, ...start } = params
      const actor = by as WriteActor | undefined
      if (await keptForPrimary(taskId) || !noteStartHere(taskId)) {
        return { kind: 'refused', code: 'needs_leader', message: 'its start was kept for your Mac already', detail: { nothingStarted: true } }
      }
      // The person's device is known to this companion alone: its id would name nobody on the primary.
      const who = actor?.kind === 'session' ? { actor } : { person: true }
      const r = await askStart({ ...start, ...who }, opts?.timeoutMs ?? 45_000)
      if (r.ok) return { kind: 'applied', reply: r.reply }
      if (r.nothingStarted) clearStartHere(taskId)
      return { kind: 'refused', code: r.code, message: r.message, detail: { ...(r.detail as object | undefined), nothingStarted: r.nothingStarted } }
    },
    async submit(_op, args, _base, actor) {
      const { id, ...body } = args
      const by = actor as WriteActor | undefined
      const kept = await journalKeptStart(String(id), body, {
        callerSid: by?.kind === 'session' ? by.sid : undefined, unproven: asker.unproven, callerHost: asker.callerHost, opId: asker.opId,
      })
      return kept ? { kind: 'applied', reply: {} } : { kind: 'refused', code: 'needs_leader', message: 'your Mac does not take a kept start' }
    },
  }
}

/** A session of this machine as a frame names it: its title comes from its task. */
async function callerRow(sid: string): Promise<{ taskId?: string; host?: string } | null> {
  const row = (await (await import('../session-projection.js')).readSessionProjection())?.sessions.find((s) => s.id === sid)
  return row ? { ...(row.task_id ? { taskId: row.task_id } : {}), ...(row.host ? { host: row.host } : {}) } : null
}

const findTask = async (ref: string): Promise<TaskRow | null> => {
  const { getTask } = await import('../task-manager.js')
  return await getTask(ref).catch(() => null) as unknown as TaskRow | null
}

/** The task's sessions: the primary's (its copy) and the ones started here that it has not taken yet. */
async function sessionsOfTask(taskId: string): Promise<Array<{ sid: string; host: string | null; startedAt: string }>> {
  const { readCompanionTaskSessions } = await import('../replication/kinds/sessions.js')
  const [copied, started] = await Promise.all([readCompanionTaskSessions(taskId), startedNow()])
  const here = started ? started.rows.filter((r) => r.taskId === taskId) : ownStarted().seen(taskId)
  const ids = new Set(copied.map((r) => r.claudeSessionId))
  return [...copied, ...here.filter((r) => !ids.has(r.claudeSessionId))].map((r) => ({ sid: r.claudeSessionId, host: r.host ?? null, startedAt: r.startedAt }))
}

/** What the process manager lists now, waiting out a link that is not up yet. */
async function startedNow(): Promise<Awaited<ReturnType<ReturnType<typeof ownStarted>['now']>>> {
  const { bridgeForHost } = await import('../../web/ws/bridge-registry.js')
  const until = Date.now() + LINK_WAIT_MS
  while (!bridgeForHost(CLOUD_BOX_HOST_ALIAS).connected && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
  return ownStarted().now()
}

/** Words for a session of the task that is here already, by the delivery a message from this machine takes. */
const send: StartCoreDeps<CompanionWrite>['send'] = async (w, { sid, taskId, text, actor, handOff }) => {
  // The person writes in the session itself; the start's words are no message of his there.
  if (actor.kind !== 'session') return { answered: false, status: 409, body: await existsBody(taskId, sid) }
  if (handOff?.thread || handOff?.handsOn) return needsLeaderAnswer('start_needs_mac', 'thread and hands_on can only be used while your Mac answers; nothing was sent.')
  const from = await callerRow(actor.sid)
  const title = from?.taskId ? String((await findTask(from.taskId))?.title ?? '') : ''
  const { getBackupLeader } = await import('./backup-leader.js')
  const lead = (await getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS)
  if (!lead) return needsLeaderAnswer('not_leading', 'The cloud companion does not lead this machine right now; nothing was sent.')
  // Never behind the back of a host that judges its sessions itself (session-channel/host-judged-direct.ts).
  const { directToDaemonAllowed } = await import('../session-channel/host-judged-direct.js')
  if (!(await directToDaemonAllowed(sid, 'leader.deliver'))) return needsLeaderAnswer('target_host_judged', 'That session is run by its own host, which is not reachable through the cloud companion right now; nothing was sent. Try again in a minute.')
  const { bridgeRequest, BridgeOfflineError } = await import('../../web/ws/bridge-registry.js')
  try {
    const r = await bridgeRequest(CLOUD_BOX_HOST_ALIAS, 'leader.deliver', { walnutId: lead.walnutId, epoch: lead.epoch, delivery: {
      kind: 'peer', from: { sid: actor.sid, ...(from?.taskId ? { taskId: from.taskId } : {}), title, host: CLOUD_BOX_HOST_ALIAS },
      to: sid, text, start: true, messageId: `qm-start-${crypto.createHash('sha256').update(`${w.opId}\0${sid}`).digest('hex').slice(0, 32)}`,
    } }, 45_000)
    if (r.ok === true) return { answered: false, status: 200, body: { taskId, sessionId: sid, ...(r.result as Record<string, unknown> | undefined) } }
    return needsLeaderAnswer('not_sent', `The message did not reach the task's session: ${typeof r.error === 'string' ? r.error : 'it was refused'}`)
  } catch (err) {
    if (err instanceof BridgeOfflineError) return needsLeaderAnswer('not_linked', 'The task\'s session could not be reached just now; nothing was sent. Try again in a moment.')
    return { answered: false, status: 504, body: { error: { code: 'send_unconfirmed', message: 'No answer came back in time: the message may have been delivered. Do not send it again.' } } }
  }
}

async function existsBody(taskId: string, sid: string | undefined): Promise<Record<string, unknown>> {
  const task = await findTask(taskId)
  return { error: { code: 'session_exists', message: sessionExistsWords({ id: taskId, title: String(task?.title ?? '') }).message }, ...(sid ? { existing_session_id: sid } : {}) }
}

/** The fresh start as a host's own server builds it from the same copies: the primary's settings, not this server's own. */
export const companionFreshStart: StartCoreDeps<CompanionWrite>['freshStart'] = async ({ host, cwd, task, meta }) => {
  const [{ replicaConfig, withLeaderConfig }, { freshClaudeStart }, { readProjectLaunchDefaults }, { refreshPromptInputs }] = await Promise.all([
    import('../config-manager.js'), import('../sessions/fresh-claude-start.js'), import('../sessions/project-launch-defaults.js'), import('../sessions/prompt-inputs.js'),
  ])
  try {
    return await withLeaderConfig(async () => freshClaudeStart({
      config: await replicaConfig(), host, cwd,
      task: task as unknown as Parameters<typeof freshClaudeStart>[0]['task'],
      defaults: readProjectLaunchDefaults(meta),
    }))
  } finally {
    // The prompt's switches are this process's: its own sessions read its own settings again.
    await refreshPromptInputs()
  }
}

const core = awayStartCore<CompanionWrite>({
  send, freshStart: companionFreshStart, sessionsOfTask,
  task: findTask,
  hostKey: CLOUD_BOX_HOST_ALIAS,
  // Asked of its link at the start itself (askStart).
  capabilities: () => [TASK_START_CAP],
  // Read by the core only to count live sessions, which the process manager counts itself here.
  request: async () => ({}),
  projectMeta: async (project) => (await import('../task-manager.js')).getProjectMetadata(project),
  madeHere: madeWhileAway,
  keptAlready: keptForPrimary,
  sessionExists: (task) => sessionExistsWords(task).message,
  keeps: (refused) => (refused.detail as { nothingStarted?: unknown } | undefined)?.nothingStarted === true,
  frame: async (text, actor, job) => (await import('../../replica/away-starts.js')).frameAsCaller(text, actor, findTask, job, callerRow),
  started: () => { void ownStarted().now() },
  log: (level, msg, data) => log.leader[level](msg.replace(/^replica: /, 'companion: '), data),
})

/**
 * Whether a start of `ref` is this companion's to answer: this is its own machine, the switch is on,
 * and the task was made here while it leads, or has its session here already (then the switch may be
 * off: what runs goes on, and its start is never kept beside it).
 */
export async function startsOnOwnMachine(ref: string): Promise<TaskRow | null> {
  if (!(await answersAsOwnServer(CLOUD_BOX_HOST_ALIAS))) return null
  const task = await findTask(ref)
  if (!task || !(await madeWhileAway(task.id))) return null
  if (await (await import('../replica-takeover.js')).leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)) return task
  return (await sessionHere(task.id)) ? task : null
}

/** The session of a task made here that was started here, whoever asks and whatever the switch says now. */
export async function sessionHere(taskId: string): Promise<string | null> {
  const list = await ownStarted().now()
  return (list ? list.rows.find((r) => r.taskId === taskId) : ownStarted().seen(taskId)[0])?.claudeSessionId ?? null
}

/** A start asked of this companion's API, as its request reads. */
export interface OwnStartRequest { ref: string; body: Record<string, unknown>; req: IncomingMessage }

/** The start route's answer on the companion, or null: not its own to start, answered as before. */
export async function startOnOwnMachine({ ref, body, req }: OwnStartRequest): Promise<Extract<PortAnswer, { answered: false }> | null> {
  const [{ requestCaller }, { requestOrigin }] = await Promise.all([import('../sessions/request-caller.js'), import('../../web/middleware/request-origin.js')])
  const trust = requestCaller(req)
  const person = !trust.callerSid && !trust.callerUnproven && !trust.callerJob
  // A session counts by the link its call came through, never by a name it gives.
  const own = !!trust.callerSid && !trust.outside && await fromHost(CLOUD_BOX_HOST_ALIAS, requestOrigin(req))
  if (!person && !own) return null
  const task = await startsOnOwnMachine(ref)
  if (!task) return null
  const taskId = task.id
  if (await keptOffThisMachine(taskId)) return needsLeaderAnswer('task_kept_local', 'This task is kept only on your Mac; starting it needs your Mac.') as Extract<PortAnswer, { answered: false }>
  const actor: WriteActor = own ? { kind: 'session', sid: trust.callerSid! } : { kind: 'device', deviceId: 'person' }
  const unproven = trust.callerUnproven === true
  const caller: StartCaller = person ? { kind: 'person' } : unproven ? { kind: 'external' }
    : { kind: 'session', mode: (await ownStarted().now())?.modes[trust.callerSid!] as SessionMode | undefined }
  const given = req.headers['x-walnut-op-id']
  const opId = typeof given === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(given) ? given : `start-${crypto.randomUUID()}`
  const answer = await core.start(writeOf({ opId, person, unproven, ...(own ? { callerHost: CLOUD_BOX_HOST_ALIAS } : {}) }), { taskId, body, actor, caller, unproven })
  if (answer.answered) return null
  const error = answer.body.error as { code?: unknown } | undefined
  if (error?.code === 'session_exists' && !answer.body.existing_session_id) return { ...answer, body: await existsBody(taskId, (await sessionHere(taskId)) ?? undefined) }
  return answer
}

async function keptOffThisMachine(taskId: string): Promise<boolean> {
  const { keptOffOwnMachine } = await import('./companion-own-server.js')
  const kept = await keptOffOwnMachine(async () => (await (await import('../session-projection.js')).readSessionProjection())?.sessions ?? [])
  return kept.tasks.has(taskId)
}
