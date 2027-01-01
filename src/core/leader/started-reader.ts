/**
 * The sessions of tasks a machine the cloud companion leads started while the primary is away, as that
 * machine's process manager lists them (`leader.sessions`, providers/leader-start-core.ts): each until the
 * primary has it and the companion's copy of the primary's sessions names it. One reader per machine:
 *
 *   own-started.ts    the companion's own machine, where it starts sessions itself (start-here.ts): with the
 *                     marks of the starts it made
 *   host-started.ts   every other host it leads, whose own server started them
 *
 * The process manager's journal is the record, so a companion that restarted lists them again; nothing is kept
 * here but the last answer, in memory, and what a reader gives back of it after a restart (`kept`). A machine that gave no answer is "not known", never "none".
 *
 * A list answers with what is known and asks in the background, so a machine that is connected and says nothing
 * costs it nothing; it waits, FIRST_WAIT_MS at most, only for a first word or one after a long rest (`look`).
 * Who must know now waits for the answer itself (`now`).
 */
import type { SessionMode, SessionRecord } from '../types.js'

export const ASK_TIMEOUT_MS = 3_000
/** A list, a page and an event read this many times a second: one ask answers them. */
const FRESH_MS = 1_500
/** After an ask that ended with no answer, a list goes on with what it knows this long before it asks again. */
const SILENT_MS = 10_000
/** A session the primary took stays listed this long at most, until the copy names it. */
const HANDED_OVER_MS = 10 * 60_000
/** The longest a list waits for an ask, from when that ask went out. */
export const FIRST_WAIT_MS = 500
/** A word older than this is no longer known to a list: it waits for the next one, as for the first. */
const RESTED_MS = 60_000
/** From when a copy named a row: past it no list still reads the copy as it was before, so a row it lacks was deleted. */
const NAMED_MS = 5_000
/** From the first ask with no answer: past it nobody waits for that machine's word any more. */
export const NOT_REACHED_MS = 60_000

/** A task that machine made itself, in no copy the companion holds: its records there, oldest first. */
export interface MadeTask { taskId: string; sid: string; records: ReadonlyArray<Record<string, unknown>>; row: SessionRecord }

/** When the process manager last named it, and since when a copy the companion holds did (`named`). */
interface Told { at: number; namedAt?: number }

export interface Started {
  rows: SessionRecord[]
  /** The mode each live session it told of runs in now, by session. */
  modes: Readonly<Record<string, string>>
}

export const NONE: Started = { rows: [], modes: {} }

/**
 * What one ask came to: its answer (`leader.sessions`), `none` when there is nothing to ask for, `hosts_none` when
 * that machine hosts none of the primary's sessions, null when it is not known (no lead, no link, no answer).
 * `settle` runs once the rows of the answer are known here, never before: a start is in its mark or in a row at
 * every moment (own-started.ts).
 */
export type Asked = { answer: Record<string, unknown>; settle?(rows: readonly SessionRecord[]): Promise<void> } | 'none' | 'hosts_none' | null

export interface StartedReaderDeps {
  /** The machine, as the companion's copy names it on a session's row. */
  host: string
  /** One ask of its process manager. `known`: how many rows this reader holds. */
  ask(known: number): Promise<Asked>
  /** The rows known before a restart: read once, before the first ask, for the seconds that one is not answered yet. */
  kept?(): Promise<SessionRecord[]>
  /** Whether the companion still holds that machine's lead, reached or not: what it told last then stands. */
  leads?(): Promise<boolean>
  now(): number
  /** Tests only: another NOT_REACHED_MS. */
  notReachedMs?: number
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** Whether `r` is a whole answer of `leader.sessions`. */
export function isStartedAnswer(r: Record<string, unknown>): boolean {
  return r.ok === true && Array.isArray(r.sessions) && Array.isArray(r.starting)
}

function rowOf(host: string, s: Record<string, unknown>): SessionRecord | null {
  const sid = str(s.sid)
  const taskId = str(s.taskId)
  if (!sid || !taskId) return null
  const startedAt = new Date(typeof s.startedAt === 'number' ? s.startedAt : Date.now()).toISOString()
  return {
    claudeSessionId: sid, taskId, project: '', host,
    process_status: s.state === 'working' ? 'running' : s.state === 'idle' ? 'idle' : 'stopped',
    mode: (str(s.mode) ?? 'default') as SessionMode,
    startedAt, lastActiveAt: str(s.lastActiveAt) ?? startedAt, messageCount: 1,
    ...(str(s.title) ? { title: str(s.title) } : {}), ...(str(s.cwd) ? { cwd: str(s.cwd) } : {}),
    ...(str(s.model) ? { cliModel: str(s.model) } : {}), ...(str(s.effort) ? { effort: str(s.effort) as SessionRecord['effort'] } : {}),
  } as SessionRecord
}

export function createStartedReader(deps: StartedReaderDeps) {
  /** The last rows by session, and the tasks made there by id, each with when the process manager last named it. */
  const known = new Map<string, Told & { row: SessionRecord }>()
  const made = new Map<string, Told & { task: MadeTask }>()
  let last: { at: number; answer: Promise<Started | null> } | null = null
  /** The last ask that ended went out and nothing came back in the time a list waits. */
  let silent = false
  /** When the machine last gave its word, and what the last ask came to (undefined: it is still out). */
  let heardAt: number | null = null
  let ended: Started | null | undefined
  /** The first ask of a row of asks with no answer. */
  let unreachedSince: number | null = null
  /** The last ask found that this machine hosts no session of the primary. */
  let hostsNone = false
  let recalled = false

  async function recall(): Promise<void> {
    if (recalled) return
    recalled = true
    for (const row of await deps.kept?.() ?? []) if (!known.has(row.claudeSessionId)) known.set(row.claudeSessionId, { row, at: deps.now() })
  }

  /** Asked now. Null: not known (no link there, not leading there yet, no answer). */
  async function ask(): Promise<Started | null> {
    await recall()
    const from = deps.now()
    const r = await deps.ask(known.size)
    silent = r === null && deps.now() - from >= FIRST_WAIT_MS
    hostsNone = r === 'hosts_none'
    if (r === null) { unreachedSince ??= deps.now(); return null }
    unreachedSince = null
    heardAt = deps.now()
    if (r === 'none' || r === 'hosts_none') return NONE
    const rows: SessionRecord[] = []
    for (const s of r.answer.sessions as Array<Record<string, unknown>>) {
      const row = rowOf(deps.host, s)
      if (!row) continue
      rows.push(row)
      known.set(row.claudeSessionId, { row, at: deps.now() })
      if (Array.isArray(s.made)) made.set(row.taskId, { task: { taskId: row.taskId, sid: row.claudeSessionId, records: s.made as Array<Record<string, unknown>>, row }, at: deps.now() })
    }
    await r.settle?.(rows)
    return { rows, modes: (r.answer.modes ?? {}) as Record<string, string> }
  }

  function read(): Promise<Started | null> {
    // One ask at a time: while one is out, everybody hears that one.
    if (!last || (ended !== undefined && deps.now() - last.at >= (silent ? SILENT_MS : FRESH_MS))) {
      ended = undefined
      // Nobody may be waiting for it: an ask that throws is one with no answer.
      const mine = { at: deps.now(), answer: ask().catch(() => null).then((a) => { if (last === mine) ended = a; return a }) }
      last = mine
    }
    return last.answer
  }

  /**
   * Asks, and waits for the answer only when the last word is older than RESTED_MS (or there is none) and the machine
   * was not silent the last time: for FIRST_WAIT_MS from when the ask went out, however many wait for it.
   */
  async function look(): Promise<void> {
    const answer = read()
    if (silent || (heardAt !== null && deps.now() - heardAt <= RESTED_MS)) return
    const left = last!.at + FIRST_WAIT_MS - deps.now()
    if (left <= 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([answer, new Promise<void>((done) => { timer = setTimeout(done, left) })]).finally(() => clearTimeout(timer))
  }

  /** Those of `from` still to be told: not in a copy, and not handed over longer ago than HANDED_OVER_MS. */
  async function standing<T>(from: Map<string, Told & T>, inCopy: (id: string) => boolean): Promise<Array<Told & T>> {
    await look()
    // The answer is still to come, or a machine still led gave none: what it told last is what there is.
    const leads = (await deps.leads?.()) === true
    const kept = ended === undefined || (ended === null && leads)
    const now = deps.now()
    for (const [id, k] of from) {
      const letGo = !leads && k.namedAt !== undefined && now - k.namedAt > NAMED_MS
      if (inCopy(id) || letGo || (!kept && now - k.at > HANDED_OVER_MS)) from.delete(id)
    }
    return [...from.values()]
  }

  return {
    /** The rows a list adds to the copy's, `inCopy` told out: the copy's row wins once it is there. */
    rows: async (inCopy: (sid: string) => boolean): Promise<SessionRecord[]> => (await standing(known, inCopy)).map((k) => k.row),
    /** The tasks made there that no copy here holds yet. */
    tasks: async (inCopy: (taskId: string) => boolean): Promise<MadeTask[]> => (await standing(made, inCopy)).map((k) => k.task),
    /** Stopped with that machine no longer asked from here (the primary is back): what it told last is no longer so. */
    ended: (sid: string): void => {
      const k = known.get(sid)
      if (k) known.set(sid, { ...k, row: { ...k.row, process_status: 'stopped' } })
    },
    /** Past the last answer: a start or a write just changed it. */
    now: (): Promise<Started | null> => { last = null; return read() },
    /** A copy the companion holds names these now: once that machine is the primary's again they are the copy's alone, also when it lets them go. */
    named: (ids: Iterable<string>): void => {
      for (const id of ids) for (const k of [known.get(id), made.get(id)]) if (k) k.namedAt ??= deps.now()
    },
    /**
     * As the last ask found it: this machine is not waited for. It hosts none of the primary's sessions, or it
     * gave no answer since NOT_REACHED_MS. What is asked of it meanwhile is as with the switch off.
     */
    outOfReach: (): boolean => hostsNone || (unreachedSince !== null && deps.now() - unreachedSince >= (deps.notReachedMs ?? NOT_REACHED_MS)),
    /** The rows last seen, asked of nobody. */
    seen: (taskId: string): SessionRecord[] => [...known.values()].map((k) => k.row).filter((r) => r.taskId === taskId),
    /** Whether it holds anything to tell. */
    empty: (): boolean => known.size === 0 && made.size === 0,
  }
}

export type StartedReader = ReturnType<typeof createStartedReader>
