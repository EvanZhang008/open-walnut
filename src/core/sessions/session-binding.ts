/**
 * What a session is bound to: its lane (a side thread's, a chat's), its task and that task's project.
 *
 * On a session its host's own service judges, all three are that host's fields
 * (session-row-owner.ts), so a leader's own write of them is left out (session-tracker.ts
 * ownedPartOf). 2026-12-25: a side question that took the prewarmed copy of such a session renamed
 * its lane on the leader's copy only; the host's row kept "standby", and the next prewarm retired
 * the thread under the question it was answering (5 of 5). Making a side thread a task wrote the
 * task and took the lane off the same way, so the session stayed a hidden side thread.
 *
 *   host     bindOwnSession: the binding on its own row and on its live session. Asked by its
 *            leader as the `bindSession` lifecycle member (host-lifecycle.ts). A binding that
 *            names no key changes nothing and answers what the row is bound to: a read.
 *   leader   bindSession: a session it judges itself is bound here, the same way. One its host
 *            judges: the leader writes its own copy first, as the host's writer, then asks the
 *            host, and takes its own write back when the host did not confirm. Its copy first,
 *            because the leader's copy of a session's task never follows its host
 *            (session-tracker.ts applyHostChannelBatch keeps the task a row was born with, and
 *            reports the host): a row record naming the new task must find it here already.
 *
 * A session whose start is still on its way to its host (startOnItsWay) is bound by nobody: that
 * host holds no session of it yet, and a binding written here is overwritten by the row the host
 * is about to send. Its caller hears `host_not_ready` and waits or goes without.
 *
 * Every write here is judged in its own section (updateSessionRecordConditionally): a row can
 * change hands between a caller's read and the write (a start handed over, a session taken back),
 * so each is made only while the row is still whose it was when it was read: the same judge, on
 * the same host. That is the whole of it, because a start on its way is a row's birth
 * (createSessionRecord's `awaiting_spawn`): a row read as not on its way does not become so later.
 *
 * A host from before the member names no SESSION_BIND_CAP (session-channel/switch.ts): its
 * sessions cannot be bound anew (hostBindsSessions), and each caller keeps to what needs no change
 * of binding (a side question forks a copy of its own; a promote is refused with nothing written).
 *
 * A whole row its host sent in the moment between the leader's write and its own (a resync) still
 * names the task it had. The leader's copy keeps the new one and the host is told again
 * (host-task-told.ts), as after a task that was deleted or merged away.
 */
import { log } from '../../logging/index.js'
import type { SessionRecord } from '../types.js'
import { forgetHostTask, tellWaiting } from './host-task-told.js'
import { judgeOfRecord, judgeOfStart } from './judge-of.js'

/** What a session is bound to. A key left out stays as it is. */
export interface SessionBinding {
  /** Its lane; null takes the lane off (an ordinary session again). */
  lane?: string | null
  /** The task it works for ('' for none). */
  taskId?: string
  /** That task's project ('' for none). */
  project?: string
}

/** What a row is bound to, every key named. */
export type WholeBinding = Required<SessionBinding>

/** The longest lane, task id or project a binding carries. */
const BINDING_VALUE_MAX = 400

/**
 * A binding as a call carried it, or null for what is none: no object, a wrong type, an empty
 * lane (no lane is null). An object that names none of the three keys is a binding that changes
 * nothing. Any other field of a row is left out: it never rides this call.
 */
export function readBinding(raw: unknown): SessionBinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const text = (v: unknown): v is string => typeof v === 'string' && v.length <= BINDING_VALUE_MAX
  const out: SessionBinding = {}
  const { lane, taskId, project } = r
  if ('lane' in r) {
    if (lane === null) out.lane = null
    else if (text(lane) && lane !== '') out.lane = lane
    else return null
  }
  if ('taskId' in r) {
    if (!text(taskId)) return null
    out.taskId = taskId
  }
  if ('project' in r) {
    if (!text(project)) return null
    out.project = project
  }
  return out
}

const names = (binding: SessionBinding): boolean => Object.keys(binding).length > 0

const boundTo = (row: SessionRecord): WholeBinding => ({ lane: row.lane ?? null, taskId: row.taskId ?? '', project: row.project ?? '' })

function patchOf(binding: SessionBinding): Partial<SessionRecord> {
  const patch: Partial<SessionRecord> = {}
  // A lane written as undefined is taken off the row (session-tracker.ts): the session is ordinary again.
  if ('lane' in binding) patch.lane = binding.lane ?? undefined
  if (binding.taskId !== undefined) patch.taskId = binding.taskId
  if (binding.project !== undefined) patch.project = binding.project
  return patch
}

/** Is the hand-over of a start (or a resume) of `sid` to its host unanswered (providers/host-handover.ts handOverPending)? */
export type HandOverLookup = (sid: string) => boolean

/** The hand-over lookup, fetched once so a judgement made inside a row's write section need not await. */
export async function handOverLookup(): Promise<HandOverLookup> {
  try {
    return (await import('../../providers/host-handover.js')).handOverPending
  } catch { return () => false }
}

/** How long a start seeded here may wait for the runner to hand it to its host (it takes moments). */
const SEED_HAND_MS = 60_000

/**
 * Is a start of `row` still on its way to the host that will run it: seeded here moments ago and
 * not handed over yet, or handed over and unanswered? Until then that host holds no session of
 * it, so it answers a binding and a stop alike with "not mine".
 */
export function startOnItsWay(
  row: Pick<SessionRecord, 'claudeSessionId' | 'judge' | 'host' | 'process_status' | 'status_reason' | 'startedAt'>,
  pending: HandOverLookup,
  now = Date.now(),
): boolean {
  if (row.process_status !== 'running' && row.process_status !== 'idle') return false
  if (judgeOfRecord(row) === 'host') return pending(row.claudeSessionId)
  if (judgeOfStart(row.host) !== 'host' || row.status_reason !== 'awaiting_spawn') return false
  const seeded = Date.parse(row.startedAt)
  return Number.isFinite(seeded) && now - seeded < SEED_HAND_MS
}

/**
 * The binding on this server's own row (`row`, as its caller read and judged it) and on its live
 * session; the row after, or null when it changed hands since that read.
 */
async function bindHere(sid: string, row: SessionRecord, binding: SessionBinding): Promise<SessionRecord | null> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js')
  const patch = patchOf(binding)
  // A task alone (deleted or merged away, tellHostItsTask) is no activity in the session: it stays where it was in the recent lists.
  const taskOnly = Object.keys(binding).every((k) => k === 'taskId')
  const bound = await updateSessionRecordConditionally(sid, patch, (now) => now.judge === row.judge && now.host === row.host,
    { preserveLastActiveAt: taskOnly })
  if (!bound) return null
  // The live session too: its events carry its in-memory lane and task, and nothing reads the row
  // again while it runs (a cold resume does).
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js')
    if ('lane' in binding) sessionRunner.syncLane(sid, binding.lane ?? undefined)
    if (binding.taskId) sessionRunner.syncTask(sid, binding.taskId)
  } catch { /* no runner here (tests): the row holds */ }
  return bound
}

/**
 * The `bindSession` member, on the host that runs `sid`: the binding on its own row and live
 * session. Answers what its row is bound to after. A binding that names no key writes nothing,
 * so the same call reads what the row is bound to.
 */
export async function bindOwnSession(sid: string, raw: unknown): Promise<WholeBinding> {
  const { SessionControlError } = await import('./session-controls.js')
  const binding = readBinding(raw)
  if (!binding) throw new SessionControlError('A binding names a lane (null for none), a task or a project.', 400, { code: 'bad_binding' })
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const row = await getSessionByClaudeId(sid)
  if (!row) throw new SessionControlError('Session not found', 404)
  if (!names(binding)) return boundTo(row)
  // Not this server's row to write: another server judges it, or its own start is still on its way.
  const mine = judgeOfRecord(row) === 'here' && !startOnItsWay(row, await handOverLookup())
  const bound = mine ? await bindHere(sid, row, binding).catch(async (err: unknown) => { throw await asRefusal(err) }) : null
  if (!bound) throw await hostRefusal('host_not_ready', row.host ?? '')
  return boundTo(bound)
}

/** On the leader: each host's last report while its service runs (true: it names SESSION_BIND_CAP). */
const hostSays = new Map<string, boolean>()

/** A host's report, made while its service runs, said whether it names SESSION_BIND_CAP (session-channel/leader-boot.ts). */
export function noteHostBindsSessions(host: string, on: boolean): void {
  if (!host) return
  hostSays.set(host, on)
  // What this host was not told while it was away, or before its service could take it.
  if (on) void tellWaiting(host)
}

/** Does the service on `host` change what a session of its own is bound to when asked? */
export function hostBindsSessions(host: string | null | undefined): boolean {
  return !!host && hostSays.get(host) === true
}

export function _resetHostBindsForTesting(): void {
  hostSays.clear()
}

/** How long the link waits for a host's change of binding, one row write there: a side question waits on it. */
export const BIND_ON_HOST_TIMEOUT_MS = 8_000

/**
 * Why a host could not be asked, or did not confirm, as a refusal whoever asked can read
 * (session-controls.ts SessionControlError), by `code`:
 *   host_needs_update   its service is from before the member (it reported, and names no SESSION_BIND_CAP)
 *   host_unreachable    it made no report since this server started: not connected now
 *   host_not_ready      it answered that it does not hold the session (a start still on its way, its session side coming up)
 *   host_unconfirmed    anything else: a lost answer or a failure there, so the change may have been made
 */
async function hostRefusal(code: 'host_needs_update' | 'host_unreachable' | 'host_not_ready' | 'host_unconfirmed', host: string): Promise<Error> {
  const { SessionControlError } = await import('./session-controls.js')
  const say = {
    host_needs_update: [409, `The Walnut service on ${host}, which runs this session, needs an update before this can be done there; it updates itself with its next deploy.`],
    host_unreachable: [503, `The host ${host}, which runs this session, is not connected to this Walnut now.`],
    host_not_ready: [409, `The host ${host} does not hold this session now (it may still be starting there).`],
    host_unconfirmed: [503, `The host ${host}, which runs this session, did not confirm the change.`],
  } as const
  return new SessionControlError(say[code][1], say[code][0], { code })
}

/**
 * Did the host itself refuse the binding, in words of its own? Not one of hostRefusal's codes: those
 * say it could not be asked, does not hold the session now, or that its answer was lost.
 */
export function hostRefusedBinding(err: unknown): boolean {
  const e = err as { statusCode?: unknown; extra?: { code?: unknown } } | null
  return typeof e?.statusCode === 'number' && !String(e.extra?.code ?? '').startsWith('host_')
}

/** A task that already has its active session (one-session-per-task.ts), as a refusal whoever asked can read; anything else as it came. */
async function asRefusal(err: unknown): Promise<unknown> {
  const { TaskSessionTakenError } = await import('./one-session-per-task.js')
  if (!(err instanceof TaskSessionTakenError)) return err
  const { SessionControlError } = await import('./session-controls.js')
  return new SessionControlError(err.message, err.status, { code: err.code })
}

/** The refusal for a session its host cannot be asked about now, or null when it can (hostRefusal). */
async function cannotAsk(row: Pick<SessionRecord, 'host'>): Promise<Error | null> {
  const host = row.host ?? ''
  if (hostSays.get(host) === true) return null
  return hostRefusal(hostSays.has(host) ? 'host_needs_update' : 'host_unreachable', host)
}

/** One `bindSession` call to the host that runs `sid`; a failure comes back as a refusal (hostRefusal). */
async function askHost(sid: string, host: string, binding: SessionBinding): Promise<unknown> {
  const { SessionControlError } = await import('./session-controls.js')
  const { onJudgingHost } = await import('./host-judged-controls.js')
  try {
    return await onJudgingHost(sid, 'bindSession', [binding], { timeoutMs: BIND_ON_HOST_TIMEOUT_MS })
  } catch (err) {
    // A refusal the host worded itself (a binding it reads as none, a session it does not know).
    if (err instanceof SessionControlError) throw err
    const { hostHoldsNoneErr } = await import('../session-channel/host-api.js')
    const code = hostHoldsNoneErr(err) ? 'host_not_ready' : 'host_unconfirmed'
    log.session.warn('binding: the host that runs the session did not take it', { sessionId: sid, host, code, error: err instanceof Error ? err.message : String(err) })
    throw await hostRefusal(code, host)
  }
}

/**
 * What the host that runs `sid` says its row is bound to: a read there, which changes nothing.
 * Null for a session this server judges itself. Throws the refusal when the host cannot be
 * asked or does not answer (hostRefusal), so a caller can stop before it writes anything.
 */
export async function hostBindingOf(sid: string): Promise<WholeBinding | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const row = await getSessionByClaudeId(sid)
  if (!row) throw new (await import('./session-controls.js')).SessionControlError('Session not found', 404)
  if (startOnItsWay(row, await handOverLookup())) throw await hostRefusal('host_not_ready', row.host ?? '')
  if (judgeOfRecord(row) === 'here') return null
  const refused = await cannotAsk(row)
  if (refused) throw refused
  const answer = readBinding(await askHost(sid, row.host ?? '', {}))
  return { lane: answer?.lane ?? null, taskId: answer?.taskId ?? '', project: answer?.project ?? '' }
}

/**
 * Tell the host that runs `sid` the task this server's row names ('' for none): the leader's row
 * already holds it (a task deleted or merged away), so nothing is written here. Answers the task
 * the host took, or null for a row no host judges. Throws the refusal (hostRefusal).
 */
export async function tellHostItsTask(sid: string): Promise<string | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const pending = await handOverLookup()
  const read = async (): Promise<SessionRecord | null> => {
    const row = await getSessionByClaudeId(sid)
    return row && judgeOfRecord(row) === 'host' ? row : null
  }
  let row = await read()
  for (let pass = 0; row; pass++) {
    if (startOnItsWay(row, pending)) throw await hostRefusal('host_not_ready', row.host ?? '')
    const refused = await cannotAsk(row)
    if (refused) throw refused
    const taskId = row.taskId ?? ''
    await askHost(sid, row.host ?? '', { taskId })
    // Given another task while the host was asked (a promote): the host ends on that one.
    row = await read()
    if (row && (row.taskId ?? '') === taskId) return taskId
    if (pass >= 2) throw await hostRefusal('host_unconfirmed', row?.host ?? '')
  }
  return null
}

/**
 * The binding by the host that runs `sid`; this server's row after, or null when the row is no
 * longer its host's. This server's copy takes the binding first, as the host's writer
 * (session-row-owner.ts writingAsHost), then the host is asked. A host that cannot be asked leaves
 * nothing written; one that did not confirm has this copy say again what it said before.
 */
async function bindOnHost(sid: string, row: SessionRecord, binding: SessionBinding): Promise<SessionRecord | null> {
  const refused = await cannotAsk(row)
  if (refused) throw refused
  const { updateSessionRecordConditionally } = await import('../session-tracker.js')
  const { writingAsHost } = await import('./session-row-owner.js')
  const same = (now: SessionRecord): boolean => now.judge === row.judge && now.host === row.host
  const onCopy = (patch: Partial<SessionRecord>) => writingAsHost(() => updateSessionRecordConditionally(sid, patch, same))
  const before = boundTo(row)
  const was: SessionBinding = {}
  if ('lane' in binding) was.lane = before.lane
  if (binding.taskId !== undefined) was.taskId = before.taskId
  if (binding.project !== undefined) was.project = before.project
  const next = patchOf(binding)
  const back = patchOf(was)
  const mine = await onCopy(next)
  if (!mine) return null
  if (binding.taskId !== undefined) forgetHostTask(sid)
  try {
    await askHost(sid, row.host ?? '', binding)
  } catch (err) {
    await onCopy(back).catch((undo: unknown) => {
      log.session.warn('binding: this server\'s copy still names a binding its host did not confirm', { sessionId: sid, error: undo instanceof Error ? undo.message : String(undo) })
    })
    throw err
  }
  return mine
}

/**
 * Change what `sid` is bound to, on the server that judges it; this server's row after. A
 * binding that names no key changes nothing.
 *
 * A refusal says why by its code (hostRefusal). After `host_unconfirmed` the host may hold the
 * new binding all the same: the same call again is safe, since a binding already held changes
 * nothing.
 */
export async function bindSession(sid: string, binding: SessionBinding): Promise<SessionRecord> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const pending = await handOverLookup()
  for (let pass = 0; ; pass++) {
    const row = await getSessionByClaudeId(sid)
    if (!row) throw new (await import('./session-controls.js')).SessionControlError('Session not found', 404)
    if (!names(binding)) return row
    if (startOnItsWay(row, pending)) throw await hostRefusal('host_not_ready', row.host ?? '')
    const bound = await (judgeOfRecord(row) === 'here' ? bindHere(sid, row, binding) : bindOnHost(sid, row, binding))
      .catch(async (err: unknown) => { throw await asRefusal(err) })
    if (bound) return bound
    // The row changed hands between the read and the write: once more, on the row as it is now.
    if (pass > 0) throw await hostRefusal('host_not_ready', row.host ?? '')
  }
}
