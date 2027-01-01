/**
 * The starts this companion owes: one small file beside its journal (starts-owed-file.ts), a start in it from before
 * it goes out until it is known where its words are.
 *
 * A companion that goes down between a press and its answer left a task with no session, its first words
 * answered by nobody (2027-01-01). So every start made here (start-here.ts startAs, whatever door it came
 * through: start-doors.ts) is written down first, before the task of a press that makes one. One that is left is
 * paid once under its own op id, so it is the same session id (starts-owed-pay.ts): by this companion when it leads,
 * or by the primary, which finds it in the journal it reads (start-kept.ts journalOwedStart).
 *
 * One way out: leaveBook, which asks where the words are (start-late.ts WordsAt): in a session, or on the task, which
 * says that the start never was. A start the primary was handed stays (`handed`): the primary may go away again having
 * made none. It leaves with the primary's word of what became of it, or with what this companion finds itself.
 *
 * A task has one start. What a person types to start it again while that one is owed goes in after its words, in the
 * same session (`then`): neither is dropped. Nobody else starts a task that is owed one.
 *
 * `sentAt` is on the disk before the start goes out. A companion that restarted holds such a start as one that may
 * have started until its machine, asked after that, says what became of it (own-started.ts): no clock says so.
 */
import { isServerStopping } from '../server-stopping.js'
import { log } from '../../logging/index.js'
import { markStart } from './own-started.js'
import { checkWordsAt, hasWords, type SaidOnTask, type WordsAt } from './start-late.js'
import { readOwed, writeOwed } from './starts-owed-file.js'

export { hasWords }

/** A person's words for a task whose start was owed already. */
export interface LaterWords { opId: string; message: string; at: number }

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
  /** What goes into its session after its own words, in this order. */
  then?: LaterWords[]
  /** Its own words are known to be where they belong; only `then` is left. */
  done?: true
  /** Written for the primary too: since when, and which op ids of it. */
  handed?: { at: number; ops: string[] }
  /** It is past its time, and its task says so (start-late.ts): made only when somebody asks again. */
  late?: true
}

let owed: Map<string, OwedStart> | null = null
/** One change of the file at a time, in the order asked. */
let tail: Promise<unknown> = Promise.resolve()
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = tail.then(change, change)
  tail = next.catch(() => {})
  return next
}

let loading: Promise<Map<string, OwedStart>> | null = null

async function read(): Promise<Map<string, OwedStart>> {
  const starts = await readOwed()
  // Sent by a process that is gone: what became of it is the machine's to say.
  for (const s of starts) if (s.sentAt !== undefined && !s.done) markStart(s.taskId).end()
  return new Map(starts.map((s) => [s.taskId, s]))
}

/** Throws while the file cannot be read: the next one who asks reads it again. */
async function load(): Promise<Map<string, OwedStart>> {
  if (owed) return owed
  loading ??= read().then((m) => (owed ??= m)).finally(() => { loading = null })
  return loading
}

async function save(next: Map<string, OwedStart>): Promise<void> {
  await writeOwed([...next.values()])
  owed = next
}

/** Its words, or ones that wait for its session, would be lost with it. */
const hasOpenWords = (s: OwedStart): boolean => !s.late && ((!s.done && hasWords(s.body)) || !!s.then?.length)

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
    if (have && hasOpenWords(have)) throw new Error('another start of the task is owed, with its words')
    await save(new Map(now).set(start.taskId, start))
  })
}

/** What a press with words became in the book: a start of its own, or words that go in after those of the one owed. */
export interface Booked { owed: OwedStart; how: 'new' | 'after' | 'same' }

/**
 * A person's press with words, in the book before anything is asked about it. One step: of two presses at once, one is
 * the start and the other goes in after it. Throws when it cannot be written down.
 */
export function bookPress(start: OwedStart): Promise<Booked> {
  return inTurn(async () => {
    const now = await load()
    const have = now.get(start.taskId)
    const message = String(start.body.message)
    if (have && (have.opId === start.opId || have.then?.some((w) => w.opId === start.opId || w.message === message) || (have.body.message === message && !have.done && !have.late))) {
      return { owed: have, how: 'same' }
    }
    if (!have || !(hasOpenWords(have) || have.sentAt !== undefined) || have.late) {
      await save(new Map(now).set(start.taskId, start))
      return { owed: start, how: 'new' }
    }
    const next = { ...have, then: [...have.then ?? [], { opId: start.opId, message, at: start.at }] }
    await save(new Map(now).set(start.taskId, next))
    return { owed: next, how: 'after' }
  })
}

/** Its task says what became of it: it is made by itself no more, and stays for the primary to hear of. */
export function noteLate(taskId: string, opId: string, _said: SaidOnTask): Promise<void> {
  return change(taskId, opId, (s) => (s.late ? null : { ...s, late: true }))
}

/** The primary's journal copy holds it. */
export function noteHanded(taskId: string, opId: string, handed: NonNullable<OwedStart['handed']>): Promise<void> {
  return change(taskId, opId, (s) => ({ ...s, handed }))
}

function change(taskId: string, opId: string, to: (s: OwedStart) => OwedStart | null): Promise<void> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    const next = start?.opId === opId ? to(start) : null
    if (next) await save(new Map(now).set(taskId, next))
  })
}

/** What is left of `s` once the words of `opId` are known to be somewhere: null, nothing. */
function without(s: OwedStart, opId: string): OwedStart | null {
  const then = s.then?.filter((w) => w.opId !== opId)
  const { then: _then, ...rest } = s
  const next: OwedStart = { ...rest, ...(then?.length ? { then } : {}), ...(opId === s.opId ? { done: true as const } : {}) }
  return next.done && !next.then ? null : next
}

/**
 * The one way out: the words of `opId` (a start, or ones that go in after it) are known to be `at`. The entry is gone
 * with its last words. True when they were in the book.
 */
export function leaveBook(taskId: string, opId: string, at: WordsAt): Promise<boolean> {
  return inTurn(async () => {
    const now = await load()
    const start = now.get(taskId)
    const own = start?.opId === opId
    if (!start || !(own ? !start.done : start.then?.some((w) => w.opId === opId))) return false
    checkWordsAt(!own || hasWords(start.body), at)
    const left = without(start, opId)
    const next = new Map(now)
    if (left) next.set(taskId, left)
    else next.delete(taskId)
    // A file that cannot be written is said: a start with a session is never made twice.
    await save(next).catch((err: unknown) => {
      owed = next
      log.leader.error('companion: a start that has its answer could not be taken off its disk', { taskId, error: err instanceof Error ? err.message : String(err) })
    })
    log.leader.info('companion: a start it owed is owed no more', { taskId, opId, words: at.in, ...(left ? { left: left.then?.length } : {}) })
    return true
  })
}

/** Throws while its file cannot be read. */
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
 * Whether an answer says for sure that nothing was started. A start that may have started has no answer yet, and a
 * server on its way down answers nobody for sure: what it refuses then says only that it stops.
 */
export function refusedForSure(answer: { status: number; mayHaveStarted: boolean }): boolean {
  return answer.status >= 300 && !answer.mayHaveStarted && !isServerStopping()
}

/** Tests only: as a new process, which reads the file again. */
export function _resetStartsOwedForTesting(): void {
  owed = null
  loading = null
  inHand.clear()
}
