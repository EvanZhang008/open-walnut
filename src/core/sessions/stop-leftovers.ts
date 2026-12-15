/**
 * Processes a host's stop left running: the CLI was gone, its process group lived on, and the host
 * could not prove the group the session's own (daemon-leftover-group.ts), so it signalled nothing and
 * answered the stop so a restart could go ahead; or it proved the group, signalled it, and some of it
 * outlived the signals (leftover_group_survived). The stop (remote-session-manager.ts) notes it here;
 * the restart that asked for that stop (session-lifecycle.ts restartSession) takes the note and says
 * it in its answer, so the asker reads that old processes may still run.
 *
 * In memory, a few entries per session id at most, each kept two minutes: only a restart running
 * right now reads one.
 */

/** What a host's stop says it left. */
export interface StopLeftover { reason: string; detail?: string; pids: number[]; at: number }

const KEEP_MS = 120_000
const MAX_ENTRIES = 200
const notes = new Map<string, StopLeftover>()

/** The stop answer's leftover fields, when it left processes running; else null. */
export function leftoverOfStopAnswer(result: Record<string, unknown>): Omit<StopLeftover, 'at'> | null {
  if (result.reason !== 'leftover_group_not_proven' && result.reason !== 'leftover_group_survived') return null
  const pids = Array.isArray(result.leftoverPids) ? result.leftoverPids.filter((p): p is number => Number.isSafeInteger(p)) : []
  return { reason: result.reason, ...(typeof result.detail === 'string' ? { detail: result.detail } : {}), pids }
}

export function noteStopLeftover(sessionId: string, leftover: Omit<StopLeftover, 'at'>, now = Date.now()): void {
  for (const [sid, note] of notes) if (now - note.at > KEEP_MS) notes.delete(sid)
  if (notes.size >= MAX_ENTRIES) notes.delete(notes.keys().next().value as string)
  notes.set(sessionId, { ...leftover, at: now })
}

/** The note a stop of `sessionId` left since `since`, taken (read once). */
export function takeStopLeftover(sessionId: string, since: number, now = Date.now()): StopLeftover | null {
  const note = notes.get(sessionId)
  if (!note) return null
  notes.delete(sessionId)
  return note.at >= since && now - note.at <= KEEP_MS ? note : null
}

/** One plain line for a person or an agent. */
export function stopLeftoverLine(note: Pick<StopLeftover, 'pids' | 'detail' | 'reason'>): string {
  const n = note.pids.length
  const which = n ? ` (pid ${note.pids.join(', ')})` : ''
  const it = n === 1 ? 'it' : 'them'
  const head = `The old CLI was gone, but ${n === 1 ? 'one process it started is' : `${n || 'some'} processes it started are`} still running${which}`
  if (note.reason === 'leftover_group_survived') return `${head}: the host proved ${it} this session's own and signalled ${it} to stop, but ${it} did not exit in time`
  return `${head}: the host could not prove ${it} this session's own, so it left ${it} alone`
}
