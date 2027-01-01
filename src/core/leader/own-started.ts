/**
 * The sessions of tasks the cloud companion started on its own machine while it leads
 * (start-here.ts), as that machine's process manager lists them (started-reader.ts, the reader of
 * every machine it leads): each until the primary has it and the companion's copy of the
 * primary's sessions names it.
 *
 * One reader for all: companion-sessions.ts joins these rows to the copy's, so the phone's list, a
 * stop, a message and the events see such a session as any other; start-here.ts reads the task's
 * session and the asking session's own mode here. The process manager's journal is the record, so
 * a companion that restarted lists them again; nothing of it is kept here but the last answer.
 *
 * What it could not read is no "nothing": a companion that restarted leads its own machine again only some
 * seconds later, and a start kept in that time gave one task two sessions (2026-12-31 review). So whether a
 * task was started here is asked of taskStarted alone, which says "not known" when it is not:
 *   - "none" without asking is said only while no start of this companion can be there: none was ever made,
 *     or the process manager listed none since (starts-mark.ts, on disk), whatever the switch says now;
 *   - a start that went out with no answer stays marked until the process manager, asked after that, lists it
 *     neither as a session nor as a start under way. One under way it lists is marked by any companion that
 *     reads it, one that restarted meanwhile too;
 *   - "not known" ends: a machine that hosts none of the primary's sessions has none, and one not reached for
 *     NOT_REACHED_MS is not waited for. A start is then kept for the primary, which reads that machine's
 *     journal before it starts one (offline-merge/asked-starts.ts).
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { LEADER_START_CAPABILITY } from '../../providers/leader-core.js'
import type { ExperimentalFeatureId } from '../experimental.js'
import type { SessionRecord } from '../types.js'
import { log } from '../../logging/index.js'
import { answersAsOwnServer } from './companion-own-server.js'
import { ASK_TIMEOUT_MS, NOT_REACHED_MS, createStartedReader, isStartedAnswer, type Asked, type StartedReader } from './started-reader.js'
import { _resetStartsMarkForTesting, forgetStartsMade, keepStarts, startsKept, startsMade } from './starts-mark.js'

export { NOT_REACHED_MS }

/** How far the primary's clock and this machine's may be apart, for a copy's age by the one to be read by the other. */
const CLOCKS_APART_MS = 10 * 60_000

export interface OwnStartedDeps {
  /** Whether this companion starts sessions there now: with the switch off nobody is asked, unless one it started may be there. */
  starts(): Promise<boolean>
  /** The lead this companion holds on its own machine, or null. */
  lead(): Promise<{ walnutId: string; epoch: number } | null>
  /** Whether that machine's process manager lists them; null: no link to it now. */
  lists(): Promise<boolean | null>
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** Whether this machine hosts sessions of the primary at all. */
  hosts(): Promise<boolean>
  /** Whether a start this companion made may still be there (starts-mark.ts), and the word that none is. */
  made(): Promise<boolean>
  forget(still: () => boolean): Promise<void>
  /** The rows it listed last, as kept on disk, and the keeping of them. */
  kept?(): Promise<SessionRecord[]>
  /** The title of a task this companion holds, null for one it does not: a session of the primary's own is named only of a task that is known here. */
  titleOf?(taskId: string): Promise<string | null>
  /** When the copy of the primary's sessions was the primary's, by the primary's clock; null: none is held, or not a whole one. */
  copiedAt?(): Promise<number | null>
  /** Every session that copy names, the archived and long stopped ones no list shows too: of these the copy alone speaks. */
  copied?(): Promise<ReadonlySet<string>>
  keep?(rows: readonly SessionRecord[]): Promise<void>
  now(): number
  /** Tests only: another NOT_REACHED_MS. */
  notReachedMs?: number
}

/** One start that may have started. `ended`: when its call ended with no clear answer, or it was found under way there (`step`). */
interface Mark { ended?: number }
/** The starts that may have started, by task. In memory: after a restart the process manager's list says them. */
const sent = new Map<string, Set<Mark>>()
/** The order of calls and asks in this process: only an ask made after a call ended says what became of it. */
let step = 0
/** The `step` of the last start that went out. */
let lastSent = 0

/** The mark of one call: what its answer does to it, never to another call's. */
export interface StartMark {
  /** The call knows that it started nothing. */
  drop(): void
  /** The call is over: what became of its start is the process manager's to say. */
  end(): void
}

/** A start of the task goes out now. */
export function markStart(taskId: string): StartMark {
  const mark: Mark = {}
  const marks = sent.get(taskId) ?? new Set<Mark>()
  sent.set(taskId, marks.add(mark))
  lastSent = ++step
  return {
    drop: () => { if (marks.delete(mark) && marks.size === 0 && sent.get(taskId) === marks) sent.delete(taskId) },
    end: () => { mark.ended = ++step },
  }
}

/** Whether a start of the task went out from here and may have started, as far as anyone said since. */
export function startMarked(taskId: string): boolean {
  return sent.has(taskId)
}

/** The process manager's word, asked at `asked`: a start over by then is what its lists say, and one under way there is marked. */
function settle(asked: number, underWay: ReadonlySet<string>): void {
  for (const [taskId, marks] of sent) {
    if (underWay.has(taskId)) continue
    for (const m of marks) if (m.ended !== undefined && m.ended < asked) marks.delete(m)
    if (marks.size === 0) sent.delete(taskId)
  }
  for (const taskId of underWay) if (!sent.has(taskId)) sent.set(taskId, new Set([{ ended: asked }]))
}

/**
 * Whether a task was started on this machine: its session, none for sure, one that may be there, not known
 * now, or `unreached`: not known, and nobody waits for it any more (outOfReach).
 */
export type TaskStarted = { state: 'session'; sid: string } | { state: 'none' | 'may_have_started' | 'not_known' | 'unreached' }

export async function taskStarted(taskId: string): Promise<TaskStarted> {
  const reader = ownStarted()
  const list = await reader.now()
  const row = list?.rows.find((r) => r.taskId === taskId) ?? reader.seen(taskId)[0] ?? await takenOver(taskId)
  if (row) return { state: 'session', sid: row.claudeSessionId }
  if (startMarked(taskId)) return { state: 'may_have_started' }
  return { state: list ? 'none' : reader.outOfReach() ? 'unreached' : 'not_known' }
}

/** The task's session here that the primary took already: its process manager lists it no more, the copy names it. */
async function takenOver(taskId: string): Promise<SessionRecord | undefined> {
  const { readCompanionTaskSessions } = await import('../replication/kinds/sessions.js')
  return (await readCompanionTaskSessions(taskId)).find((r) => r.host === CLOUD_BOX_HOST_ALIAS)
}

/** The listed sessions the primary started itself, before its copy could name them: it knows of them, unlike of the ones started here. */
const byPrimary = new Set<string>()
export const startedByPrimary = (sid: string): boolean => byPrimary.has(sid)

export function createOwnStarted(deps: OwnStartedDeps): StartedReader {
  async function ask(known: number): Promise<Asked> {
    const asked = ++step
    const made = await deps.made()
    const none = !made && known === 0 && sent.size === 0
    if (none && !(await deps.starts())) return 'none'
    const lists = await deps.lists()
    // An older process manager started none; one that was newer when it did cannot say so.
    if (lists === false && !made) return 'none'
    if (lists === null && none && !(await deps.hosts())) return 'hosts_none'
    const lead = await deps.lead()
    if (!lead || !lists) return null
    let r: Record<string, unknown>
    const copiedAt = await deps.copiedAt?.().catch(() => null)
    const since = copiedAt ? { since: copiedAt - CLOCKS_APART_MS } : {}
    try { r = await deps.request('leader.sessions', { walnutId: lead.walnutId, epoch: lead.epoch, ...since }, ASK_TIMEOUT_MS) } catch { return null }
    if (!isStartedAnswer(r)) return null
    return { answer: { ...r, sessions: await knownHere(r.sessions as Array<Record<string, unknown>>) }, settle: (rows) => settled(asked, made, r, rows) }
  }

  /** Every run, and of the sessions the primary started itself a moment before it fell silent (`primary`) those no copy names, of a task known here. */
  async function knownHere(listed: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = []
    const copied = listed.some((s) => s.primary === true) ? await deps.copied?.() : undefined
    for (const s of listed) {
      if (s.primary !== true) { out.push(s); continue }
      if (copied?.has(String(s.sid))) continue
      const title = await deps.titleOf?.(String(s.taskId)).catch(() => null)
      if (typeof title !== 'string') continue
      byPrimary.add(String(s.sid))
      out.push({ ...s, title })
    }
    return out
  }

  /** What an answer asked at `asked` says of the starts sent from here, and of the mark on disk. */
  async function settled(asked: number, made: boolean, r: Record<string, unknown>, rows: readonly SessionRecord[]): Promise<void> {
    settle(asked, new Set((r.starting as Array<Record<string, unknown>>).map((s) => s.taskId).filter((x): x is string => typeof x === 'string' && x !== '')))
    const mine = rows.filter((r) => !byPrimary.has(r.claudeSessionId))
    if (mine.length) {
      await deps.keep?.(mine).catch((err: unknown) => {
        log.leader.warn('companion: could not keep the sessions it started on this machine; after a restart it asks for them first', { error: err instanceof Error ? err.message : String(err) })
      })
    }
    if (!made || (r.sessions as unknown[]).length > 0 || sent.size > 0) return
    await deps.forget(() => sent.size === 0 && lastSent < asked).catch((err: unknown) => {
      log.leader.warn('companion: could not take back its mark of starts on this machine; it asks for them again', { error: err instanceof Error ? err.message : String(err) })
    })
  }

  /** What it listed before a restart, while a start of its own may still be there. */
  async function kept(): Promise<SessionRecord[]> {
    try { return await deps.made() ? await deps.kept?.() ?? [] : [] } catch (err) {
      log.leader.warn('companion: the sessions it started on this machine could not be read back; it asks for them', { error: err instanceof Error ? err.message : String(err) })
      return []
    }
  }

  return createStartedReader({ host: CLOUD_BOX_HOST_ALIAS, ask, kept, now: deps.now, ...(deps.notReachedMs !== undefined ? { notReachedMs: deps.notReachedMs } : {}) })
}

export const STARTS_SESSIONS_EXPERIMENT = 'companion_starts_sessions' satisfies ExperimentalFeatureId

/** This companion starts the sessions of tasks on its own machine while it leads: that machine is its own, and both switches are on. */
export async function startsSessionsHere(): Promise<boolean> {
  return await answersAsOwnServer(CLOUD_BOX_HOST_ALIAS) && (await import('../replica-takeover.js')).leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)
}

/** Whether the companion takes sessions of the primary on its machine: the setting its tunnel asks too (web/ws/daemon-tunnel.ts). */
async function hostsSessions(): Promise<boolean> {
  const [{ getConfig }, { cloudExecStatus }, { hasCapability }] = await Promise.all([import('../config-manager.js'), import('../cloud-exec.js'), import('../capabilities.js')])
  // A setting that cannot be read says nothing: not known, never "none".
  return getConfig().then((config) => cloudExecStatus(config, hasCapability('cloud-exec')).enabled, () => true)
}

let instance: StartedReader | null = null
let notReachedMs: number | undefined

/** This companion's one reader. */
export function ownStarted(): StartedReader {
  return instance ??= createOwnStarted({
    starts: startsSessionsHere,
    lead: async () => (await (await import('./backup-leader.js')).getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS) ?? null,
    lists: async () => {
      const { bridgeForHost, bridgeHasCapability } = await import('../../web/ws/bridge-registry.js')
      return bridgeForHost(CLOUD_BOX_HOST_ALIAS).connected ? bridgeHasCapability(CLOUD_BOX_HOST_ALIAS, LEADER_START_CAPABILITY) : null
    },
    request: async (cmd, params, timeoutMs) => (await import('../../web/ws/bridge-registry.js')).bridgeRequest(CLOUD_BOX_HOST_ALIAS, cmd, params, timeoutMs),
    titleOf: async (taskId) => (await import('../task-manager.js')).getTask(taskId).then((t) => t.title, () => null),
    copiedAt: async () => (await import('../replication/kinds/gate.js')).copyKindAsOf('sessions'),
    copied: async () => new Set((await (await import('../replication/kinds/sessions.js')).readCompanionSessionPlaces()).map((s) => s.claudeSessionId)),
    hosts: hostsSessions, made: startsMade, forget: forgetStartsMade, kept: startsKept, keep: keepStarts,
    now: () => Date.now(),
    ...(notReachedMs !== undefined ? { notReachedMs } : {}),
  })
}

/** Whether this companion started the session on its own machine, as far as it knows now. */
export async function startedOnOwnMachine(sessionId: string): Promise<boolean> {
  if (!(await import('../server-role.js')).isFollower()) return false
  return (await ownStarted().rows(() => false)).some((r) => r.claudeSessionId === sessionId)
}

/** Tests only: as after a restart of the companion; what it keeps on disk stays. */
export function _resetOwnStartedForTesting(o: { notReachedMs?: number } = {}): void {
  instance = null
  notReachedMs = o.notReachedMs
  sent.clear()
  byPrimary.clear()
  _resetStartsMarkForTesting()
}
