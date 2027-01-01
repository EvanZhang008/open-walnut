/**
 * A start nobody made in time (starts-owed.ts): how late one is still made by itself, and what its task says after.
 * One rule for both who may make it: the companion that owes it (starts-owed-pay.ts) and the primary it was handed
 * to (offline-merge/asked-starts.ts).
 *
 * And where the words of a start are (WordsAt): the proof both their books ask for before a start leaves them. That
 * the other one has it is none.
 */
import { createHash, randomUUID } from 'node:crypto'
import { clause } from '../../utils/format.js'
import type { Task } from '../types.js'

/**
 * Our own number, measured from when it was asked. Long enough for a restart, a machine that is full for a while or
 * a primary that slept over lunch; short enough that work never begins by itself when its asker has gone on, or has
 * had it done another way.
 */
export const LATE_START_MS = 2 * 60 * 60_000
const HOURS = LATE_START_MS / 3_600_000

export const isLate = (askedAt: number, now = Date.now()): boolean => now - askedAt > LATE_START_MS

/** Why it was not made, as its asker and its task read it. */
export const LATE_WHY = `it could not be made within ${HOURS} hours of when it was asked, so it never started, and nothing starts it by itself any more`
/** The same of one that went out to a machine nobody could ask since. */
export const UNKNOWN_WHY = 'it went out to the cloud companion\'s machine, which could not be read since. Nothing was started a second time, and its session shows here if that machine made one'

/** Its task was closed first: nothing of it had gone out, or a session may have its words. */
export const CLOSED_WHY = 'the task was closed before its start was made'
export const CLOSED_ON_ITS_WAY_WHY = 'the task was closed while its start was on its way, so a session may have these words. Nothing starts it by itself any more'

declare const said: unique symbol
/** The task says what became of a start, and keeps its words: made by sayOnTask alone. */
export interface SaidOnTask { readonly [said]: true }

/**
 * Where the words of a start are, as known, for the one way out of a book (starts-owed.ts leaveBook, asked-starts.ts
 * drop). Given to the primary, or kept by nobody knows whom, is none of them.
 */
export type WordsAt =
  /** The session its op id names, or the one they were sent to. */
  | { in: 'session'; sid: string }
  | { in: 'task'; said: SaidOnTask }
  /** The primary says so of a start it was handed (asked-starts.ts settledStarts): one of the two above. */
  | { in: 'told by the primary'; where: 'session' | 'task' }
  /** Kept for the primary in this companion's own journal (start-kept.ts): the same words, in its other book. */
  | { in: 'journal' }
  /** The task is gone, by a delete on record (starts-owed-pay.ts deleted), and its words with it. */
  | { in: 'deleted task'; record: 'deleted here' | 'not in a later list of the primary' }
  /** No task ever was: the letter to who asked says so, with the words. */
  | { in: 'letter' }
  /** It had none: the task's own text is what its session starts with. */
  | { in: 'nothing said' }

/** Whether a start says anything to its session. */
export const hasWords = (body: Record<string, unknown>): boolean => typeof body.message === 'string' && body.message.trim() !== ''

/** The message id the words of a press go to the session `sid` under, whoever sends them: a session takes them once. */
export const startWordsId = (opId: string, sid: string): string => `qm-start-${createHash('sha256').update(`${opId}\0${sid}`).digest('hex').slice(0, 32)}`

/** Every way out of a book asks this. */
export function checkWordsAt(words: boolean, at: WordsAt): void {
  if (words && at.in === 'nothing said') throw new Error('a start with words leaves its book only when it is known where they are')
}

/** What the task says of a start: it never was, or nobody can tell. */
export type StartEnd = 'never started' | 'may have started'

/**
 * The task says what became of its start, and keeps the start's words: as its description where it has none, which a
 * Start with no words then says to the session, else in its note, where no later start writes over them. A task that has
 * a session or is done shows no failed start, so there the note says it all. Null: there is no such task, and nothing
 * was said. `press`: what to do about it in other words than "Press Start", for one its machine takes none of at this moment; '' where `why` says until when.
 */
export async function sayOnTask(taskId: string, end: StartEnd, why: string, messages: readonly unknown[], o: { press?: string } = {}): Promise<SaidOnTask | null> {
  const { getTask, updateTaskRaw } = await import('../task-manager.js')
  const words = messages.map((m) => (typeof m === 'string' ? m.trim() : '')).filter(Boolean).join('\n\n')
  const lead = end === 'never started' ? 'Did not start' : 'May have started'
  const press = o.press ?? (end === 'never started' ? ' Press Start to start it now.' : ' Press Start to start it all the same.')
  let there = false
  await updateTaskRaw(taskId, (cur) => {
    there = true
    const shows = cur.phase !== 'COMPLETE' && !cur.session_id && cur.last_start?.state !== 'starting'
    const own = cur.description?.trim() ?? '', note = cur.note?.trim() ?? ''
    const describes = !!words && shows && (!own || own === words)
    const inNote = !!words && !describes
    const add = inNote && !note.includes(words) ? `A start of this task asked for earlier ${end}: ${clause(why)}. Its words:\n\n${words}` : ''
    if (!shows && !add) return null
    const where = !words ? '' : describes ? ' Its words are the description of the task.' : ' Its words are in the note of the task.'
    return {
      ...(describes && !own ? { description: words } : {}),
      ...(add ? { note: note ? `${note}\n\n${add}` : add } : {}),
      ...(shows ? { last_start: { id: randomUUID(), at: new Date().toISOString(), state: 'failed' as const, error: `${lead}: ${clause(why)}.${press}${where}` } } : {}),
    } satisfies Partial<Task>
  }, { source: 'start-late', emitEvent: true })
  // A write that failed threw; one that changed nothing found the words there.
  return there || (await getTask(taskId).catch(() => null))?.id === taskId ? {} as SaidOnTask : null
}
