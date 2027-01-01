/**
 * The cloud companion starts a task's session on its own machine while it leads (the experiment
 * `companion_starts_sessions`, on top of `companion_own_machine`).
 *
 * The rules are a host's own (replica/start-core.ts); this is what the companion answers them from: its
 * copies, its journal, and the process manager of the primary's sessions on this machine, which starts
 * and judges (`leader.start`, providers/leader-start-core.ts). Two callers: a session on this machine,
 * and the person. A session on another host asks as before, whatever it names, and so does a caller that
 * is no session (a script, a terminal): neither starts anything here.
 *
 * Which task: one made here since the primary went away, or one of the primary's own with no session, on
 * the terms of primary-task.ts. A press that makes its task too comes through start-doors.ts.
 *
 * What keeps a task to one session. Its start is a `session` record in the process manager's journal or
 * a `start-asked` in this one, never both, and the first written stands:
 *   - a start kept already is said again, and starts nothing here (keptForPrimary);
 *   - one that went to the process manager is kept only when that says that nothing was started; with no
 *     answer, or one that leaves it open, the caller hears that it may have started, and nothing is
 *     written (noteStartHere: no other caller keeps one meanwhile, and only that call, or the process
 *     manager's lists after it, take its mark back);
 *   - where it cannot be said whether the task runs here (the process manager not reached, its lead not
 *     held yet), nothing is started or kept, and the caller asks again (own-started.ts taskStarted), for as
 *     long as that machine is waited for: then the start is kept as with the switch off;
 *   - the same call asked again is the same session id, and another call finds the task's session;
 *   - whether a start of it is on its way is asked of one reader (start-kept.ts startWay) by all who would make or
 *     hand over one; one call at a time works on a task (starts-owed.ts takeInHand), and another hears so.
 *
 * Every start is on this companion's disk from before it goes out until it has its answer (starts-owed.ts), so
 * one cut off by a restart is paid once under its own op id (starts-owed-pay.ts), whatever door it came through.
 */
import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../providers/leader-core.js'
import { isExternalCallerSid } from '../../providers/gateway-core.js'
import { fromHost } from '../hosts/session-host-origin.js'
import type { StartCaller } from '../sessions/delegated-mode.js'
import { SESSION_EXISTS_PERSON, sessionExistsWords } from '../sessions/one-session-per-task.js'
import type { SessionMode } from '../types.js'
import type { ReplicaWriteResult } from '../../replica/dispatch.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer, type TaskRow, type WriteActor } from '../../replica/write-port.js'
import { TASK_START_CAP, awayStartCore, startSessionId, type StartAsk, type StartCoreDeps, type StartWrite } from '../../replica/start-core.js'
import { answersAsOwnServer } from './companion-own-server.js'
import {
  MAY_HAVE_STARTED_CODE, START_NOT_KNOWN_CODE, journalKeptStart, keptForPrimary, madeWhileAway, mayHaveStartedWords, noteStartHere, startNotKnownWords, startWay,
} from './start-kept.js'
import { ownStarted, startMarked, startsSessionsHere, taskStarted } from './own-started.js'
import { primaryTaskRefusal } from './primary-task.js'
import { noteStartsMade } from './starts-mark.js'
import { endOwed, endsDebt, giveBack, hasWords, isInHand, oweStart, owedStart, takeInHand, type OwedStart } from './starts-owed.js'
import { noteOwnStart } from '../offline-merge/ledger.js'
import { log } from '../../logging/index.js'
import { timeHex } from '../../lib/time-ordered-id.js'

/** The link to this machine's process manager, and the lead of it, come up seconds after the companion does: a start asked meanwhile waits for them, within what a call of a session there has in all (providers/unled-calls-core.ts OWN_SERVER_ANSWER_MS). */
const LINK_WAIT_MS = 5_000
/** How the person and a session elsewhere read this machine. */
const MACHINE = 'the cloud companion\'s machine'
/** A debt that ended while it was being paid: nothing starts, and nothing is kept. */
const NOT_OWED = 'not_owed'

type StartReply = { ok: true; reply: Record<string, unknown> } | Extract<ReplicaWriteResult, { kind: 'refused' }> & { ok: false; nothingStarted: boolean }

/** `leader.start` to this machine's process manager, and what its answer means for the start. */
async function askStart(params: Record<string, unknown>, timeoutMs: number): Promise<StartReply> {
  const refused = (code: string, message: string, nothingStarted: boolean, detail?: unknown): StartReply => ({ ok: false, kind: 'refused', code, message, nothingStarted, ...(detail !== undefined ? { detail } : {}) })
  const taskId = String(params.taskId)
  // It never reached the process manager, so nothing says whether the task runs already: not started, and not kept
  // either, while that machine is waited for (own-started.ts outOfReach). After that the start is the primary's.
  const notAsked = (why: string): StartReply => (ownStarted().outOfReach() || params.check === true
    ? refused('needs_leader', `the part of ${MACHINE} that runs your Mac's sessions does not answer`, true, { why: 'machine_not_reached' })
    : refused(START_NOT_KNOWN_CODE, startNotKnownWords(taskId), true, { why }))
  const [{ getBackupLeader }, { bridgeRequest, bridgeForHost, bridgeHasCapability, BridgeOfflineError }] = await Promise.all([import('./backup-leader.js'), import('../../web/ws/bridge-registry.js')])
  const leader = await getBackupLeader()
  const lead = leader?.leadFor(CLOUD_BOX_HOST_ALIAS)
  if (!leader || !lead) return notAsked('not_leading')
  // An older one would start what it is only to check, and not know a task of the primary's own from one made here.
  const needed = params.check === true || params.primaryTask === true ? LEADER_START_PRIMARY_CAPABILITY : LEADER_START_CAPABILITY
  if (bridgeForHost(CLOUD_BOX_HOST_ALIAS).connected && !bridgeHasCapability(CLOUD_BOX_HOST_ALIAS, needed)) {
    return refused('needs_leader', `the part of ${MACHINE} that runs your Mac's sessions is an older Walnut that cannot start one for the companion`, true, { why: 'daemon_needs_upgrade' })
  }
  let r: Record<string, unknown>
  try {
    r = await bridgeRequest(CLOUD_BOX_HOST_ALIAS, 'leader.start', { walnutId: lead.walnutId, epoch: lead.epoch, ...params }, timeoutMs)
  } catch (err) {
    // No link: nothing was sent. Anything else went out, and its answer did not come.
    if (err instanceof BridgeOfflineError || params.check === true) return notAsked('not_linked')
    log.leader.warn('companion: a start on this machine got no answer; it may have started', { taskId, sid: params.sid, error: err instanceof Error ? err.message : String(err) })
    return refused(MAY_HAVE_STARTED_CODE, mayHaveStartedWords(taskId), false)
  }
  if (r.ok === true) return { ok: true, reply: r }
  const code = typeof r.errorKind === 'string' ? r.errorKind : 'internal'
  const words = typeof r.error === 'string' ? r.error : 'the start was refused'
  if (code === 'stale_epoch' || code === 'not_leader') {
    leader.lostHost(CLOUD_BOX_HOST_ALIAS, code)
    return notAsked('not_leading')
  }
  if (r.nothingStarted === true) return refused(code, words, true, r.detail)
  if (code === 'session_exists') return refused(code, words, false, { existing: r.existing })
  log.leader.warn('companion: a start on this machine broke off; it may have started', { taskId, sid: params.sid, code, error: words })
  return refused(MAY_HAVE_STARTED_CODE, mayHaveStartedWords(taskId), false)
}

/** Who asks, as the request was read: the person, or a session on this machine. */
interface Asker {
  opId: string; person: boolean; unproven: boolean; callerHost?: string
  /** The start as it is owed from now on; `paying`: it is owed already, and this call pays it. */
  owes: OwedStart; paying?: boolean
  /** The op ids its caller may ask again under, where they are this request's (ledger.ts noteOwnStart). */
  askedAs: string[]
}
type CompanionWrite = StartWrite & Asker

/** The write a start makes here: `leader.start`, and a kept start in this companion's journal. */
function writeOf(asker: Asker): CompanionWrite {
  return {
    ...asker,
    async call(_cmd, params, opts) {
      const taskId = String(params.taskId)
      const { actor: by, host: _host, ...start } = params
      const actor = by as WriteActor | undefined
      // The person's device is known to this companion alone: its id would name nobody on the primary.
      const who = actor?.kind === 'session' ? { actor } : { person: true }
      if (start.check === true) {
        const r = await askStart({ ...start, ...who }, opts?.timeoutMs ?? 45_000)
        return r.ok ? { kind: 'applied', reply: r.reply } : { kind: 'refused', code: r.code, message: r.message, detail: r.detail }
      }
      const unsure = { kind: 'refused' as const, code: MAY_HAVE_STARTED_CODE, message: mayHaveStartedWords(taskId), detail: { nothingStarted: false } }
      const { at, owed, kept } = await startWay(taskId, asker.opId)
      if (asker.paying && owed?.opId !== asker.opId) return { kind: 'refused', code: NOT_OWED, message: 'its start is owed no more', detail: { nothingStarted: true } }
      // Another start of it is on its way: nobody's goes beside it. One that is owed and known not to be there gives its place to the person's own alone.
      if (owed?.opId !== asker.opId && (at.state === 'may_have_started' || (owed && !owed.late && !asker.person))) return unsure
      const mark = kept ? null : noteStartHere(taskId)
      if (!mark) return { kind: 'refused', code: 'needs_leader', message: 'its start was kept for your Mac already', detail: { why: 'kept_for_mac', nothingStarted: true } }
      try {
        await noteStartsMade()
        await oweStart({ ...asker.owes, sentAt: Date.now() })
      } catch (err) {
        mark.drop()
        log.leader.error('companion: could not write down that it starts a session on this machine; it starts none', { taskId, error: err instanceof Error ? err.message : String(err) })
        return { kind: 'refused', code: 'needs_leader', message: 'the cloud companion could not write to its disk', detail: { why: 'start_not_noted', nothingStarted: true } }
      }
      for (const id of asker.askedAs) noteOwnStart(id, { taskId, sid: String(params.sid) })
      // Whatever broke before an answer, the call is over: what became of its start is the process manager's to say.
      const r = await askStart({ ...start, ...who }, opts?.timeoutMs ?? 45_000).catch((err: unknown) => { mark.end(); throw err })
      if (!r.ok && r.nothingStarted) mark.drop()
      else mark.end()
      if (r.ok) return { kind: 'applied', reply: r.reply }
      // This call started nothing, and an earlier one may have: that is what is so of the task.
      if (r.nothingStarted && startMarked(taskId)) return unsure
      // It names a start that is only on its way there as well: a session is said only of one that is there.
      if (r.code === 'session_exists' && (await startWay(taskId, asker.opId)).at.state !== 'session') return unsure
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

/** The task's sessions: the primary's (its copy) and the ones started here that it has not taken yet. Null: whether one was started here is not known now. */
async function sessionsOfTask(taskId: string): Promise<Array<{ sid: string; host: string | null; startedAt: string }> | null> {
  const { readCompanionTaskSessions } = await import('../replication/kinds/sessions.js')
  const [copied, started] = await Promise.all([readCompanionTaskSessions(taskId), startedNow()])
  const here = started ? started.rows.filter((r) => r.taskId === taskId) : ownStarted().seen(taskId)
  if (!started && !here.length && !copied.length && !ownStarted().outOfReach()) return null
  const ids = new Set(copied.map((r) => r.claudeSessionId))
  return [...copied, ...here.filter((r) => !ids.has(r.claudeSessionId))].map((r) => ({ sid: r.claudeSessionId, host: r.host ?? null, startedAt: r.startedAt }))
}

/** What the process manager lists now, waiting out a link or a lead that is not up yet; not one that is out of reach. */
async function startedNow(): Promise<Awaited<ReturnType<ReturnType<typeof ownStarted>['now']>>> {
  const until = Date.now() + LINK_WAIT_MS
  for (;;) {
    const list = await ownStarted().now()
    if (list || ownStarted().outOfReach() || Date.now() >= until) return list
    await new Promise((r) => setTimeout(r, 200))
  }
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
  machine: MACHINE,
  notKnown: (taskId) => refusalAnswer(START_NOT_KNOWN_CODE, startNotKnownWords(taskId)),
  // A start with no words of a task that has its session: that it has one and how to write to it, as online. A message starts one that stopped.
  startedAgain: async ({ sid, taskId }) => ({ answered: false, status: 409, body: await existsBody(taskId, sid) }),
  // Asked of its link at the start itself (askStart).
  capabilities: () => [TASK_START_CAP],
  // Read by the core only to count live sessions, which the process manager counts itself here.
  request: async () => ({}),
  projectMeta: async (project) => (await import('../task-manager.js')).getProjectMetadata(project),
  madeHere: madeWhileAway,
  primaryTask: primaryTaskRefusal,
  keptAlready: keptForPrimary,
  sessionExists: (task) => sessionExistsWords(task).message,
  keeps: (refused) => refused.code !== START_NOT_KNOWN_CODE && refused.code !== NOT_OWED && (refused.detail as { nothingStarted?: unknown } | undefined)?.nothingStarted === true,
  frame: async (text, actor, job) => (await import('../../replica/away-starts.js')).frameAsCaller(text, actor, findTask, job, callerRow),
  started: () => { void ownStarted().now() },
  log: (level, msg, data) => log.leader[level](msg.replace(/^replica: /, 'companion: '), data),
})

/**
 * Whether a start of `ref` is this companion's to answer: this is its own machine and the switch is on
 * (what it may not start, the core says with why), or the task was made here and has its session here
 * already (then the switch may be off: what runs goes on, and its start is never kept beside it).
 */
export async function startsOnOwnMachine(ref: string): Promise<TaskRow | null> {
  if (!(await answersAsOwnServer(CLOUD_BOX_HOST_ALIAS))) return null
  const task = await findTask(ref)
  if (!task) return null
  if (await startsSessionsHere()) return task
  if (!(await madeWhileAway(task.id))) return null
  return (await taskStarted(task.id)).state === 'session' ? task : null
}

/** Who asks for a start here: the person, or a session of this machine by the link its call came through. */
export interface StartAsker { person: boolean; sid?: string; unproven: boolean }

/** The asker of a request, or null: one that starts nothing here (a script, a terminal, a session of another machine). */
export async function startAskerOf(req: IncomingMessage): Promise<StartAsker | null> {
  const [{ requestCaller }, { requestOrigin }] = await Promise.all([import('../sessions/request-caller.js'), import('../../web/middleware/request-origin.js')])
  const trust = requestCaller(req)
  const unproven = trust.callerUnproven === true
  if (!trust.callerSid && !unproven && !trust.callerJob) return { person: true, unproven }
  // A session counts by the link its call came through, never by a name it gives; a script or a terminal is none.
  const own = !!trust.callerSid && !trust.outside && !isExternalCallerSid(trust.callerSid) && await fromHost(CLOUD_BOX_HOST_ALIAS, requestOrigin(req))
  return own ? { person: false, sid: trust.callerSid!, unproven } : null
}

const OP_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
/** The id one press goes by: the one its client gives it (`own`), else its request's. */
export function pressIdOf(req: IncomingMessage, own?: unknown): string | undefined {
  const given = own ?? req.headers['x-walnut-op-id']
  return typeof given === 'string' && OP_ID_RE.test(given) ? given : undefined
}

/** A start asked of this companion's API, as its request reads. */
export interface OwnStartRequest { ref: string; body: Record<string, unknown>; req: IncomingMessage }

/** The start route's answer on the companion, or null: not its own to start, answered as before. */
export async function startOnOwnMachine({ ref, body, req }: OwnStartRequest): Promise<Said | null> {
  const asker = await startAskerOf(req)
  return asker && startAs(asker, { ref, body, opId: pressIdOf(req) })
}

/** One start as `asker`'s, whatever door it came through (start-doors.ts), or null: not this companion's to answer. `requestId`: the op id of its request, where the press has one of its own. */
export async function startAs(asker: StartAsker, { ref, body, opId: given, requestId }: { ref: string; body: Record<string, unknown>; opId?: string; requestId?: string }): Promise<Said | null> {
  const task = await startsOnOwnMachine(ref)
  if (!task) return null
  // The person's Start with no words of a task that is owed one is that very start, made now: refused, it stays owed as it was.
  const debt = asker.person && !hasWords(body) ? await owedStart(task.id) : undefined
  const own = debt?.by.person ? { ...debt.body, ...body, message: debt.body.message } : debt?.body
  const [w, ask] = await coreAsk(debt?.by ?? asker, task.id, own ?? body, debt?.opId ?? given, { askedAs: [given, requestId] })
  if (isInHand(task.id, w.opId)) return toCaller(await inHandAnswer(task.id, w.opId), task, asker.person)
  const release = takeInHand(task.id, w.opId)
  try {
    const answer = await core.start(w, ask)
    if (answer.answered) { await endOwed(task.id, 'answered', w.opId); return null }
    if (endsDebt({ status: answer.status, mayHaveStarted: codeOf(answer) === MAY_HAVE_STARTED_CODE })) {
      if (answer.status < 300 || codeOf(answer) === 'session_exists') await endOwed(task.id, 'answered', w.opId)
      else if (!debt) await giveBack(task.id, w.opId)
    }
    return await toCaller(answer, task, asker.person, given || debt ? startSessionId(w.opId, task.id) : undefined)
  } finally { release() }
}

const codeOf = (answer: Said): unknown => (answer.body.error as { code?: unknown } | undefined)?.code

/** Another call works on a start of the task now: its session when that is there, else only that it may have started. */
async function inHandAnswer(taskId: string, opId: string): Promise<Said> {
  const { at } = await startWay(taskId, opId)
  return at.state === 'session' ? { answered: false, status: 409, body: await existsBody(taskId, at.sid) } : refusalAnswer(MAY_HAVE_STARTED_CODE, mayHaveStartedWords(taskId)) as Said
}

/** Pays a start this companion owes, as its asker's own call: what came of it, or null: not this companion's to start now. */
export async function payHere({ taskId, opId, body, by, at }: OwedStart): Promise<Said | null> {
  if (!(await startsOnOwnMachine(taskId))) return null
  const answer = await core.start(...await coreAsk(by, taskId, body, opId, { paying: true, at }))
  return answer.answered ? null : answer
}

/** The start of a task that is not made yet, `asker`'s: null when it would run here, else why not. Nothing is written. */
export async function checkStartAs(asker: StartAsker, { pending, body, opId }: { pending: TaskRow; body: Record<string, unknown>; opId: string }): Promise<Said | null> {
  const [w, ask] = await coreAsk(asker, pending.id, body, opId)
  const answer = await core.check(w, { ...ask, pending })
  return answer.answered || answer.status < 300 ? null : toCaller(answer, pending, asker.person)
}

async function coreAsk(by: StartAsker, taskId: string, body: Record<string, unknown>, given: string | undefined, o: { paying?: true; at?: number; askedAs?: Array<string | undefined> } = {}): Promise<[CompanionWrite, StartAsk]> {
  const { person, sid, unproven } = by
  const actor: WriteActor = sid ? { kind: 'session', sid } : { kind: 'device', deviceId: 'person' }
  const caller: StartCaller = person ? { kind: 'person' } : unproven ? { kind: 'external' }
    : { kind: 'session', mode: (await ownStarted().now())?.modes[sid!] as SessionMode | undefined }
  const opId = given ?? `op-${timeHex()}${crypto.randomBytes(8).toString('hex')}`
  const owes: OwedStart = { taskId, opId, body, by, at: o.at ?? Date.now() }
  return [writeOf({ opId, person, unproven, owes, askedAs: (o.askedAs ?? []).filter((id) => id !== undefined), ...(o.paying ? { paying: true } : {}), ...(sid ? { callerHost: CLOUD_BOX_HOST_ALIAS } : {}) }), { taskId, body, actor, caller, unproven }]
}

export type Said = Extract<PortAnswer, { answered: false }>

/** The core's answer as its caller reads it: the session a task has already, a start as the app reads one, and what the person does next. */
async function toCaller(answer: Said, task: TaskRow, person: boolean, mine?: string): Promise<Said> {
  const { status } = answer
  let { body } = answer
  // The app decodes a start's answer with the task's title (the primary's start route gives it).
  if (body.started === true) return { answered: false, status, body: { title: String(task.title ?? ''), ...body } }
  const error = body.error as { code?: unknown; why?: unknown; message?: unknown } | undefined
  if (error?.code === 'session_exists') {
    if (!body.existing_session_id) {
      const at = await taskStarted(task.id)
      body = await existsBody(task.id, at.state === 'session' ? at.sid : undefined)
    }
    // The start that made it, asked again (`mine`: the session its op id names): that it started, not that it may not.
    if (mine && body.existing_session_id === mine) return { answered: false, status: 200, body: { title: String(task.title ?? ''), taskId: task.id, sessionId: mine, started: true, duplicate: true } }
    const message = `${sessionExistsWords({ id: task.id, title: String(task.title ?? '') }).head} ${SESSION_EXISTS_PERSON}`
    return { answered: false, status, body: person ? { ...body, error: { code: 'session_exists', message } } : body }
  }
  if (!person) return answer
  const say = (message: string): Said => ({ answered: false, status, body: { ...body, error: { ...error, message } } })
  if (error?.code === MAY_HAVE_STARTED_CODE) return say(mayHaveStartedWords(task.id, true))
  if (error?.code === START_NOT_KNOWN_CODE) return say(startNotKnownWords(task.id, true))
  if (error?.code !== 'needs_leader') return answer
  // One asked for before still stands (starts-owed.ts): that is what comes of it, and no press is needed.
  const owed = await owedStart(task.id)
  if (owed && !owed.late) return say(`${sentence(String(error.message ?? ''))} Nothing was started yet. ${hasWords(owed.body) ? 'The start you asked for before still waits, with its words' : 'The start you asked for before still waits'}: Walnut makes it by itself as soon as it can.`)
  // Kept is said so; any other start of the person's that needs the primary is kept by nobody.
  return say(`${sentence(String(error.message ?? ''))} ${error.why === 'kept_for_mac' ? 'Your Mac starts it when it is back.' : 'Nothing was started. Press Start again once your Mac is back.'}`)
}

/** A start that only the primary makes, asked here while it is away: nothing was started, and nothing is kept. */
export function startNeedsPrimary(person: boolean): Said {
  const told = person ? 'Press Start again once your Mac is back.' : 'Start it again once your Mac is back.'
  return needsLeaderAnswer('start_needs_mac', `This task waits for your Mac, which starts it. Nothing was started. ${told}`) as Said
}

/** Words that may be a refusal's inner clause, as a sentence of their own. */
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1).replace(/[.\s]+$/, '')}.`
