/**
 * The turns a person stopped on a host this companion leads, while the primary is away
 * (host-session-control.ts interrupt).
 *
 * The companion's copy of a session and of its task's status is as of the primary's last push, and the
 * primary writes neither while it is away: a turn stopped from the phone went on reading "Its turn is
 * running" for as long as it was gone. The host's answer to that stop is the newer fact, so it is kept
 * here and laid over both copies where they are read (replication/kinds/sessions.ts for the sessions,
 * task-projection.ts and web/routes/tasks.ts for the task's status): one record, every reader.
 *
 * It goes as soon as something newer may be true: words handed to that session, a turn that starts in
 * it, a call it makes, or this companion no longer leading its host under the same claim (the primary
 * is back, and its own rows say what is). Memory only: after a restart the copies read as they did.
 */
import type { SessionRecord } from '../types.js'
import type { UserStatus } from '../user-status.js'

const stopped = new Map<string, { host: string; epoch: number }>()
/** Older ones go first: a stop is news for minutes, not for the thousandth session after it. */
const MAX_KEPT = 500

/** What a task whose turn was stopped waits on, in the words its card shows. */
export const STOPPED_TURN_WAITS = 'Your next message: its turn was stopped'

/** A person stopped `sessionId`'s turn on `host`, led under `epoch`. */
export function noteTurnStopped(sessionId: string, host: string, epoch: number): void {
  stopped.delete(sessionId)
  stopped.set(sessionId, { host, epoch })
  while (stopped.size > MAX_KEPT) stopped.delete(stopped.keys().next().value as string)
}

/** `sessionId` may run again: what was kept of its stop says nothing any more. */
export function noteTurnGoesOn(sessionId: unknown): void {
  if (typeof sessionId === 'string') stopped.delete(sessionId)
}

/** The commands that hand a session words on its host, and the session each names. */
export function noteWordsSent(cmd: string, params: Record<string, unknown>): void {
  if (!stopped.size) return
  if (cmd === 'send' || cmd === 'bridgeResume') noteTurnGoesOn(params.sid)
  else if (cmd === 'leader.deliver') {
    const d = params.delivery as { toSid?: unknown; to?: unknown } | undefined
    noteTurnGoesOn(d?.toSid)
    noteTurnGoesOn(d?.to)
  }
}

const NONE: ReadonlySet<string> = new Set()

/** The sessions whose turn a person stopped and nothing newer is known of; the empty set nearly always. */
export async function stoppedTurns(): Promise<ReadonlySet<string>> {
  if (!stopped.size) return NONE
  const { getBackupLeader } = await import('./backup-leader.js')
  const leader = await getBackupLeader()
  // raw-epoch-ok: the leader's epoch of its host, no stream's.
  for (const [sid, at] of [...stopped]) if (leader?.leadFor(at.host)?.epoch !== at.epoch) stopped.delete(sid)
  return stopped.size ? new Set(stopped.keys()) : NONE
}

/** A copy's session rows with a stopped turn as idle: the process waits for the next word. */
export function sessionsWithStoppedTurns(rows: SessionRecord[], ids: ReadonlySet<string>): SessionRecord[] {
  if (!ids.size) return rows
  return rows.map((r) => (ids.has(r.claudeSessionId) && r.process_status === 'running' ? { ...r, process_status: 'idle', activity: undefined } : r))
}

/**
 * A task's stored status with the turn of its session `sessionId` stopped: its line of the running turn
 * is gone, and a task that worked by that turn alone waits on the person's next message. Whatever else
 * it says stands: what it asks, its own work that goes on without a turn.
 */
export function statusWithStoppedTurn(status: UserStatus, sessionId: string | undefined, ids: ReadonlySet<string>): UserStatus {
  if (!sessionId || !ids.has(sessionId) || status.state === 'done') return status
  const lines = status.lines?.filter((l) => l.kind !== 'turn')
  const { working: _runs, ...rest } = status
  if (status.state !== 'working') return { ...rest, ...(lines ? { lines } : {}) }
  if (status.carriesOn || lines?.some((l) => l.state === 'working')) return { ...status, ...(lines ? { lines } : {}) }
  const { now: _now, line: _line, ...left } = rest
  return {
    ...left, state: 'waiting', kind: 'you', waitingOn: STOPPED_TURN_WAITS,
    ...(lines ? { lines: [...lines, { id: 'wait:stopped', kind: 'wait' as const, state: 'waiting' as const, what: STOPPED_TURN_WAITS }] } : {}),
  }
}

/** Tests only. */
export function _resetStoppedTurnsForTesting(): void {
  stopped.clear()
}
