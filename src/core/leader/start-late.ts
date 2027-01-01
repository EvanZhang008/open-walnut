/**
 * A start nobody made in time (starts-owed.ts): how late one is still made by itself, and what its task says after.
 * One rule for both who may make it: the companion that owes it (starts-owed-pay.ts) and the primary it was handed
 * to (offline-merge/asked-starts.ts).
 */
import { randomUUID } from 'node:crypto'
import type { Task } from '../types.js'

/**
 * Our own number, measured from when it was asked. Long enough for a restart, a machine that is full for a while or
 * a primary that slept over lunch; short enough that work never begins by itself when its asker has gone on, or has
 * had it done another way.
 */
export const LATE_START_MS = 2 * 60 * 60_000
const HOURS = LATE_START_MS / 3_600_000
/** The words are quoted on a task that has a description of its own: at most this much of them. */
const MAX_QUOTED = 4_000

export const isLate = (askedAt: number, now = Date.now()): boolean => now - askedAt > LATE_START_MS

/** Why it was not made, as its asker and its task read it. */
export const LATE_WHY = `it could not be made within ${HOURS} hours of when it was asked, so it never started, and nothing starts it by itself any more`

/**
 * The task says that its start never happened, and keeps the start's words: as its description where it has none,
 * which a Start with no words then says to the session, else beside the reason. Only for a start that is known to
 * have made no session.
 */
export async function sayNeverStarted(taskId: string, message: unknown): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js')
  const words = typeof message === 'string' ? message.trim() : ''
  await updateTaskRaw(taskId, (cur) => {
    if (cur.phase === 'COMPLETE' || cur.session_id || cur.last_start?.state === 'starting') return null
    const own = cur.description?.trim() ?? ''
    const keep = !!words && !own
    const said = !words ? '' : keep || own === words ? ' Its words are the description of the task.' : ` Its words: "${words.slice(0, MAX_QUOTED)}"`
    return {
      ...(keep ? { description: words } : {}),
      last_start: { id: randomUUID(), at: new Date().toISOString(), state: 'failed' as const, error: `Did not start: ${LATE_WHY}. Press Start to start it now.${said}` },
    } satisfies Partial<Task>
  }, { source: 'start-late', emitEvent: true })
}
