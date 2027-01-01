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
 * person. Nobody else starts a task that is owed one.
 */
import path from 'node:path'
import { companionJournalDir } from '../companion-journal.js'
import { isServerStopping } from '../server-stopping.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { log } from '../../logging/index.js'

export interface OwedStart {
  taskId: string
  opId: string
  /** The start as its route takes it. */
  body: Record<string, unknown>
  /** Who asked (start-here.ts StartAsker). */
  by: { person: boolean; sid?: string; unproven: boolean }
  at: number
}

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

async function load(): Promise<Map<string, OwedStart>> {
  if (owed) return owed
  const file = await readJsonFile<{ starts?: Array<Partial<OwedStart> | null> } | null>(owedFile(), null, { readErrors: 'throw' }).catch((err: unknown) => {
    // No start waits for a file that no read mends: what it held is lost, and that is said.
    log.leader.error('companion: the starts it owes could not be read; it owes none it knows of', { file: owedFile(), error: err instanceof Error ? err.message : String(err) })
    return null
  })
  return owed ??= new Map((Array.isArray(file?.starts) ? file.starts : []).filter(isOwed).map((s) => [s.taskId, s]))
}

async function save(next: Map<string, OwedStart>): Promise<void> {
  await writeJsonFile(owedFile(), { v: 1, starts: [...next.values()] }, { mode: 0o600, durable: true })
  owed = next
}

/** Before a start goes out. Throws when it cannot be written: the start then does not go out. */
export function oweStart(start: OwedStart): Promise<void> {
  return inTurn(async () => {
    const now = await load()
    if (now.get(start.taskId)?.opId === start.opId) return
    await save(new Map(now).set(start.taskId, start))
  })
}

/** The debt of a task ends; with `opId`, that start's alone. A file that cannot be written is said: a start with a session is never made twice. */
export function endOwed(taskId: string, why: string, opId?: string): Promise<boolean> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    if (!start || (opId !== undefined && start.opId !== opId)) return false
    const next = new Map(now)
    next.delete(taskId)
    await save(next).catch((err: unknown) => {
      owed = next
      log.leader.error('companion: a start that has its answer could not be taken off its disk', { taskId, error: err instanceof Error ? err.message : String(err) })
    })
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

/** Starts a call of this process works on now, by task: nobody pays or hands over one of these. */
const inHand = new Map<string, number>()
export function takeInHand(taskId: string): () => void {
  inHand.set(taskId, (inHand.get(taskId) ?? 0) + 1)
  let over = false
  return () => {
    if (over) return
    over = true
    const left = (inHand.get(taskId) ?? 1) - 1
    if (left > 0) inHand.set(taskId, left)
    else inHand.delete(taskId)
  }
}
export const isInHand = (taskId: string): boolean => inHand.has(taskId)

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
  inHand.clear()
}
