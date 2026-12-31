/**
 * The sessions of tasks the cloud companion started on its own machine while it leads
 * (start-here.ts), as that machine's process manager lists them (`leader.sessions`,
 * providers/leader-start-core.ts): each until the primary has it and the companion's copy of the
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
import type { SessionMode, SessionRecord } from '../types.js'
import { log } from '../../logging/index.js'
import { answersAsOwnServer } from './companion-own-server.js'
import { _resetStartsMarkForTesting, forgetStartsMade, startsMade } from './starts-mark.js'

const ASK_TIMEOUT_MS = 3_000
/** A list, a page and an event read this many times a second: one ask answers them. */
const FRESH_MS = 1_500
/** A session the primary took stays listed this long at most, until the copy names it. */
const HANDED_OVER_MS = 10 * 60_000
/** From the first ask with no answer: past it nobody waits for that machine's word any more. */
export const NOT_REACHED_MS = 60_000

export interface OwnStarted {
  rows: SessionRecord[]
  /** The mode each live session of this Walnut on this machine runs in now, by session. */
  modes: Readonly<Record<string, string>>
}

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
  now(): number
  /** Tests only: another NOT_REACHED_MS. */
  notReachedMs?: number
}

const NONE: OwnStarted = { rows: [], modes: {} }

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

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

function rowOf(s: Record<string, unknown>): SessionRecord | null {
  const sid = str(s.sid)
  const taskId = str(s.taskId)
  if (!sid || !taskId) return null
  const startedAt = new Date(typeof s.startedAt === 'number' ? s.startedAt : Date.now()).toISOString()
  return {
    claudeSessionId: sid, taskId, project: '', host: CLOUD_BOX_HOST_ALIAS,
    process_status: s.state === 'working' ? 'running' : s.state === 'idle' ? 'idle' : 'stopped',
    mode: (str(s.mode) ?? 'default') as SessionMode,
    startedAt, lastActiveAt: str(s.lastActiveAt) ?? startedAt, messageCount: 1,
    ...(str(s.title) ? { title: str(s.title) } : {}), ...(str(s.cwd) ? { cwd: str(s.cwd) } : {}),
    ...(str(s.model) ? { cliModel: str(s.model) } : {}), ...(str(s.effort) ? { effort: str(s.effort) as SessionRecord['effort'] } : {}),
  } as SessionRecord
}

export function createOwnStarted(deps: OwnStartedDeps) {
  /** The last rows by session, each with when the process manager last listed it. */
  const known = new Map<string, { row: SessionRecord; at: number }>()
  let last: { at: number; answer: Promise<OwnStarted | null> } | null = null

  /** The first ask of a row of asks with no answer. */
  let unreachedSince: number | null = null
  /** The last ask found that this machine hosts no session of the primary. */
  let hostsNone = false

  /** Asked now. Null: not known (no link there, not leading there yet, no answer). */
  async function ask(): Promise<OwnStarted | null> {
    const asked = ++step
    const answer = await askAt(asked)
    hostsNone = answer === 'hosts_none'
    if (answer) unreachedSince = null
    else unreachedSince ??= deps.now()
    return answer === 'hosts_none' ? NONE : answer
  }

  async function askAt(asked: number): Promise<OwnStarted | 'hosts_none' | null> {
    const made = await deps.made()
    const none = !made && known.size === 0 && sent.size === 0
    if (none && !(await deps.starts())) return NONE
    const lists = await deps.lists()
    // An older process manager started none; one that was newer when it did cannot say so.
    if (lists === false && !made) return NONE
    if (lists === null && none && !(await deps.hosts())) return 'hosts_none'
    const lead = await deps.lead()
    if (!lead || !lists) return null
    let r: Record<string, unknown>
    try { r = await deps.request('leader.sessions', { walnutId: lead.walnutId, epoch: lead.epoch }, ASK_TIMEOUT_MS) } catch { return null }
    if (r.ok !== true || !Array.isArray(r.sessions) || !Array.isArray(r.starting)) return null
    const rows = (r.sessions as Array<Record<string, unknown>>).map(rowOf).filter((x): x is SessionRecord => x !== null)
    for (const row of rows) known.set(row.claudeSessionId, { row, at: deps.now() })
    settle(asked, new Set((r.starting as Array<Record<string, unknown>>).map((s) => str(s.taskId)).filter((x): x is string => x !== undefined)))
    if (made && rows.length === 0 && sent.size === 0) {
      await deps.forget(() => sent.size === 0 && lastSent < asked).catch((err: unknown) => {
        log.leader.warn('companion: could not take back its mark of starts on this machine; it asks for them again', { error: err instanceof Error ? err.message : String(err) })
      })
    }
    return { rows, modes: (r.modes ?? {}) as Record<string, string> }
  }

  function read(): Promise<OwnStarted | null> {
    if (!last || deps.now() - last.at >= FRESH_MS) last = { at: deps.now(), answer: ask() }
    return last.answer
  }

  /** The rows a list adds to the copy's, `inCopy` told out: the copy's row wins once it is there. */
  async function rows(inCopy: (sid: string) => boolean): Promise<SessionRecord[]> {
    await read()
    for (const [sid, k] of known) if (inCopy(sid) || deps.now() - k.at > HANDED_OVER_MS) known.delete(sid)
    return [...known.values()].map((k) => k.row)
  }

  return {
    rows,
    /** Past the last answer: a start or a write just changed it. */
    now: (): Promise<OwnStarted | null> => { last = null; return read() },
    /**
     * As the last ask found it: this machine is not waited for. It hosts none of the primary's sessions, or it
     * gave no answer since NOT_REACHED_MS. What is asked of it meanwhile is as with the switch off.
     */
    outOfReach: (): boolean => hostsNone || (unreachedSince !== null && deps.now() - unreachedSince >= (deps.notReachedMs ?? NOT_REACHED_MS)),
    /** The rows last seen, asked of nobody. */
    seen: (taskId: string): SessionRecord[] => [...known.values()].map((k) => k.row).filter((r) => r.taskId === taskId),
  }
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

let instance: ReturnType<typeof createOwnStarted> | null = null
let notReachedMs: number | undefined

/** This companion's one reader. */
export function ownStarted(): ReturnType<typeof createOwnStarted> {
  return instance ??= createOwnStarted({
    starts: startsSessionsHere,
    lead: async () => (await (await import('./backup-leader.js')).getBackupLeader())?.leadFor(CLOUD_BOX_HOST_ALIAS) ?? null,
    lists: async () => {
      const { bridgeForHost, bridgeHasCapability } = await import('../../web/ws/bridge-registry.js')
      return bridgeForHost(CLOUD_BOX_HOST_ALIAS).connected ? bridgeHasCapability(CLOUD_BOX_HOST_ALIAS, LEADER_START_CAPABILITY) : null
    },
    request: async (cmd, params, timeoutMs) => (await import('../../web/ws/bridge-registry.js')).bridgeRequest(CLOUD_BOX_HOST_ALIAS, cmd, params, timeoutMs),
    hosts: hostsSessions, made: startsMade, forget: forgetStartsMade,
    now: () => Date.now(),
    ...(notReachedMs !== undefined ? { notReachedMs } : {}),
  })
}

/** Tests only: as after a restart of the companion; what it keeps on disk stays. */
export function _resetOwnStartedForTesting(o: { notReachedMs?: number } = {}): void {
  instance = null
  notReachedMs = o.notReachedMs
  sent.clear()
  _resetStartsMarkForTesting()
}
