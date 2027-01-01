/**
 * The starts this companion owes: one small file beside its journal (`cache/journal/starts-owed.json`), a start
 * in it from before it goes out until it has an answer.
 *
 * A companion that goes down between a press and its answer left a task with no session, its first words
 * answered by nobody (2027-01-01). So every start made here (start-here.ts startAs, whatever door it came
 * through: start-doors.ts) is written down first, before the task of a press that makes one, and taken back with
 * the answer its asker hears. One that is left is paid once under its own op id, so it is the same session id
 * (starts-owed-pay.ts): by this companion when it leads again, or by the primary, which finds it in the journal
 * it reads (start-kept.ts journalOwedStart).
 *
 * What ends a debt: an answer, a session of the task, the task closed or deleted, and another start of it by the
 * person once that one is made: refused, it gives the place back (`instead`), so no words are lost to a press that
 * started nothing. Nobody else starts a task that is owed one.
 *
 * `sentAt` is on the disk before the start goes out. A companion that restarted holds such a start as one that may
 * have started until its machine, asked after that, says what became of it (own-started.ts): no clock says so.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { companionJournalDir } from '../companion-journal.js'
import { isServerStopping } from '../server-stopping.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { log } from '../../logging/index.js'
import { markStart } from './own-started.js'

export interface OwedStart {
  taskId: string
  opId: string
  /** The start as its route takes it. */
  body: Record<string, unknown>
  /** Who asked (start-here.ts StartAsker). */
  by: { person: boolean; sid?: string; unproven: boolean }
  /** When it was asked. */
  at: number
  /** When it last went out to the machine; none: it never did. */
  sentAt?: number
  /** The start it took the place of, whole: owed again when this one is refused. */
  instead?: OwedStart
  /** It is past its time, and its task says that it never started (start-late.ts): made only when somebody asks again. */
  late?: true
}

/** Whether a start says anything to its session. */
export const hasWords = (body: Record<string, unknown>): boolean => typeof body.message === 'string' && body.message.trim() !== ''

const owedFile = (): string => path.join(companionJournalDir(), 'starts-owed.json')

let owed: Map<string, OwedStart> | null = null
/** One change of the file at a time, in the order asked. */
let tail: Promise<unknown> = Promise.resolve()
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = tail.then(change, change)
  tail = next.catch(() => {})
  return next
}

const isOwed = (s: Partial<OwedStart> | null): s is OwedStart =>
  !!s && typeof s.taskId === 'string' && typeof s.opId === 'string' && typeof s.at === 'number' && !!s.body && typeof s.body === 'object' && !!s.by && typeof s.by === 'object'

let loading: Promise<Map<string, OwedStart>> | null = null
/** The file is there, could not be read, and could not be moved away either: nothing is written over it. */
let inTheWay = false

/** What cannot be read is somebody's words: moved beside the file, never written over. */
async function keepAside(why: string): Promise<void> {
  const aside = `${owedFile()}.unread-${Date.now()}`
  inTheWay = !(await fs.rename(owedFile(), aside).then(() => true, (err: NodeJS.ErrnoException) => err.code === 'ENOENT'))
  log.leader.error(inTheWay ? 'companion: the starts it owes could not be read or moved aside; it starts none until they are' : 'companion: starts it owes could not be read; the file is kept aside', { file: owedFile(), ...(inTheWay ? {} : { aside }), error: why })
}

async function read(): Promise<Map<string, OwedStart>> {
  let rows: Array<Partial<OwedStart> | null> = []
  try {
    const file = await readJsonFile<{ v?: unknown; starts?: Array<Partial<OwedStart> | null> } | null>(owedFile(), null, { readErrors: 'throw' })
    if (file !== null) {
      const known = file?.v === 1 && Array.isArray(file.starts)
      if (known) rows = file.starts!
      if (!known || !rows.every(isOwed)) await keepAside(known ? 'a start in it is not one this version knows' : `its version is ${String(file?.v)}`)
    }
  } catch (err) { await keepAside(err instanceof Error ? err.message : String(err)) }
  const starts = rows.filter(isOwed)
  // Sent by a process that is gone: what became of it is the machine's to say.
  for (const s of starts) if (s.sentAt !== undefined) markStart(s.taskId).end()
  return new Map(starts.map((s) => [s.taskId, s]))
}

async function load(): Promise<Map<string, OwedStart>> {
  if (owed) return owed
  loading ??= read().then((m) => (owed ??= m)).finally(() => { loading = null })
  return loading
}

async function save(next: Map<string, OwedStart>): Promise<void> {
  if (inTheWay) await keepAside('it is still there')
  if (inTheWay) throw new Error('the starts owed before could not be read or moved aside')
  await writeJsonFile(owedFile(), { v: 1, starts: [...next.values()] }, { mode: 0o600, durable: true })
  owed = next
}

/** Before a start goes out. Throws when it cannot be written: the start then does not go out. */
export function oweStart(start: OwedStart): Promise<void> {
  return inTurn(async () => {
    const now = await load()
    const have = now.get(start.taskId)
    if (have?.opId === start.opId) {
      const { late, ...rest } = have
      // Asked for again, it has its time from now, and is made by itself once more.
      const again = start.at > have.at
      if (again || start.sentAt !== undefined) await save(new Map(now).set(start.taskId, { ...rest, ...(late && !again ? { late } : {}), at: Math.max(have.at, start.at), ...(start.sentAt !== undefined ? { sentAt: start.sentAt } : {}) }))
      return
    }
    await save(new Map(now).set(start.taskId, have ? { ...start, instead: have } : start))
  })
}

/** This start was refused and nothing of it is there: the one it took the place of is owed again, else none. */
export function giveBack(taskId: string, opId: string): Promise<void> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    if (start?.opId !== opId) return
    const next = new Map(now)
    if (start.instead) next.set(taskId, start.instead)
    else next.delete(taskId)
    await keepOrSay(next, taskId)
  })
}

/** Its task says now that it never started. */
export function noteLate(taskId: string, opId: string): Promise<void> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    if (start?.opId === opId && !start.late) await save(new Map(now).set(taskId, { ...start, late: true }))
  })
}

/** A file that cannot be written is said: a start with a session is never made twice. */
async function keepOrSay(next: Map<string, OwedStart>, taskId: string): Promise<void> {
  await save(next).catch((err: unknown) => {
    owed = next
    log.leader.error('companion: a start that has its answer could not be taken off its disk', { taskId, error: err instanceof Error ? err.message : String(err) })
  })
}

/** The debt of a task ends, whatever it took the place of with it; with `opId`, only while that start is the one owed. */
export function endOwed(taskId: string, why: string, opId?: string): Promise<boolean> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    if (!start || (opId !== undefined && start.opId !== opId)) return false
    const next = new Map(now)
    next.delete(taskId)
    await keepOrSay(next, taskId)
    if (why !== 'answered') log.leader.info('companion: a start it owed is owed no more', { taskId, opId: start.opId, why })
    return true
  })
}

export async function owedStarts(): Promise<OwedStart[]> {
  return [...(await load()).values()]
}

export async function owedStart(taskId: string): Promise<OwedStart | undefined> {
  return (await load()).get(taskId)
}

/** The starts calls of this process work on now, by task and op id: nobody else makes or hands over one of that task. */
const inHand = new Map<string, Map<string, number>>()
export function takeInHand(taskId: string, opId: string): () => void {
  const ops = inHand.get(taskId) ?? new Map<string, number>()
  inHand.set(taskId, ops.set(opId, (ops.get(opId) ?? 0) + 1))
  let over = false
  return () => {
    if (over) return
    over = true
    const left = (ops.get(opId) ?? 1) - 1
    if (left > 0) ops.set(opId, left)
    else ops.delete(opId)
    if (ops.size === 0 && inHand.get(taskId) === ops) inHand.delete(taskId)
  }
}
/** `but`: the asker's own start is none of them. */
export const isInHand = (taskId: string, but?: string): boolean => [...inHand.get(taskId)?.keys() ?? []].some((op) => op !== but)

/**
 * Whether what its asker was told ends a debt. A start that may have started has no answer yet, and a server
 * on its way down answers nobody for sure: what it refuses then says only that it stops.
 */
export function endsDebt(answer: { status: number; mayHaveStarted: boolean }): boolean {
  if (answer.status < 300) return true
  return !answer.mayHaveStarted && !isServerStopping()
}

/** Tests only: as a new process, which reads the file again. */
export function _resetStartsOwedForTesting(): void {
  owed = null
  loading = null
  inTheWay = false
  inHand.clear()
}
