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
 * task was started here is asked of taskStarted alone, which says "not known" when it is not, and a start
 * that went out with no answer stays marked until the very call that sent it knows that it started nothing.
 */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { LEADER_START_CAPABILITY } from '../../providers/leader-core.js'
import type { ExperimentalFeatureId } from '../experimental.js'
import type { SessionMode, SessionRecord } from '../types.js'
import { answersAsOwnServer } from './companion-own-server.js'

const ASK_TIMEOUT_MS = 3_000
/** A list, a page and an event read this many times a second: one ask answers them. */
const FRESH_MS = 1_500
/** A session the primary took stays listed this long at most, until the copy names it. */
const HANDED_OVER_MS = 10 * 60_000

export interface OwnStarted {
  rows: SessionRecord[]
  /** The mode each live session of this Walnut on this machine runs in now, by session. */
  modes: Readonly<Record<string, string>>
}

export interface OwnStartedDeps {
  /** Whether this companion starts sessions there now: with the switch off nobody is asked, unless this process knows of one it started. */
  starts(): Promise<boolean>
  /** The lead this companion holds on its own machine, or null. */
  lead(): Promise<{ walnutId: string; epoch: number } | null>
  /** Whether that machine's process manager lists them; null: no link to it now. */
  lists(): Promise<boolean | null>
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  now(): number
}

const NONE: OwnStarted = { rows: [], modes: {} }

/** The starts this companion sent there that may have started, by task: a mark of each call. In memory: after a restart the list says it. */
const sent = new Map<string, Set<symbol>>()

/** A start of the task goes out now. The answer takes this call's own mark back, never another call's. */
export function markStart(taskId: string): () => void {
  const mark = Symbol(taskId)
  const marks = sent.get(taskId) ?? new Set<symbol>()
  sent.set(taskId, marks.add(mark))
  return () => { if (marks.delete(mark) && marks.size === 0) sent.delete(taskId) }
}

/** Whether a start of the task went out from here and none of its calls knows that it started nothing. */
export function startMarked(taskId: string): boolean {
  return sent.has(taskId)
}

/** Whether a task was started on this machine: its session, none for sure, one that may be there, or not known now. */
export type TaskStarted = { state: 'session'; sid: string } | { state: 'none' | 'may_have_started' | 'not_known' }

export async function taskStarted(taskId: string): Promise<TaskStarted> {
  const list = await ownStarted().now()
  const row = list?.rows.find((r) => r.taskId === taskId) ?? ownStarted().seen(taskId)[0]
  if (row) return { state: 'session', sid: row.claudeSessionId }
  return { state: startMarked(taskId) ? 'may_have_started' : list ? 'none' : 'not_known' }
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

  /** Asked now. Null: not known (no link there, not leading there yet, no answer). An older process manager started none. */
  async function ask(): Promise<OwnStarted | null> {
    if (known.size === 0 && sent.size === 0 && !(await deps.starts())) return NONE
    const lists = await deps.lists()
    if (lists === false) return NONE
    const lead = await deps.lead()
    if (!lead || lists === null) return null
    let r: Record<string, unknown>
    try { r = await deps.request('leader.sessions', { walnutId: lead.walnutId, epoch: lead.epoch }, ASK_TIMEOUT_MS) } catch { return null }
    if (r.ok !== true || !Array.isArray(r.sessions)) return null
    const rows = (r.sessions as Array<Record<string, unknown>>).map(rowOf).filter((x): x is SessionRecord => x !== null)
    for (const row of rows) known.set(row.claudeSessionId, { row, at: deps.now() })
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
    /** The rows last seen, asked of nobody. */
    seen: (taskId: string): SessionRecord[] => [...known.values()].map((k) => k.row).filter((r) => r.taskId === taskId),
  }
}

export const STARTS_SESSIONS_EXPERIMENT = 'companion_starts_sessions' satisfies ExperimentalFeatureId

/** This companion starts the sessions of tasks on its own machine while it leads: that machine is its own, and both switches are on. */
export async function startsSessionsHere(): Promise<boolean> {
  return await answersAsOwnServer(CLOUD_BOX_HOST_ALIAS) && (await import('../replica-takeover.js')).leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)
}

let instance: ReturnType<typeof createOwnStarted> | null = null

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
    now: () => Date.now(),
  })
}

/** Tests only. */
export function _resetOwnStartedForTesting(): void {
  instance = null
  sent.clear()
}
