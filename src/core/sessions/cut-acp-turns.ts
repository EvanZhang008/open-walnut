/**
 * A turn of a session with no process id on its row (Codex and every other ACP engine) that a restart cut:
 * found at the start, and given to restart recovery as a Claude Code session's death is.
 *
 * 2026-12-27, a trial of both engines: a machine restarted under four working sessions. The Claude Code one went
 * on by itself 36 seconds later; the Codex one read "running" for good and never moved. The startup reconciler
 * asks for a process id, an ACP row has none, so it counts every such row as alive (utils/session-liveness.ts),
 * and nothing looked again until somebody opened or wrote to the session.
 *
 * What says so is the journal, Walnut's own file: a service that starts closes the turn a gone worker left open
 * with `turn-interrupted`, reason `daemon-restart` (acp-daemon.ts startup repair, and a worker made to outlive the
 * service that is gone all the same, as after a reboot). A worker that outlived the
 * restart is never closed so, and its turn goes on. That repair runs beside the start, so a row whose journal says
 * nothing yet is looked at again a few times.
 *
 *   at the start   each row judged here, "running", last seen before this service started, whose journal's
 *                  last turn a restart closed ──► noteDeath (restart-death.ts, found by 'journal'), then the row
 *                  is written stopped and its task handed back unless recovery holds it
 *   attached first (its page was open): the same line, read by the session object (acp-session.ts commitTerminal),
 *                  goes the same way
 */
import type { SessionRecord } from '../types.js'
import { isAcpEngine } from '../agents/engine-registry.js'
import { onThisMachine } from './auto-recover-env.js'
import { log } from '../../logging/index.js'

/** When the rows are looked at, after the start: the journals' repair may still run (many, or a busy machine). */
const LOOKS_MS = [0, 5_000, 20_000, 60_000, 180_000]

/** What a row a restart cut reads, whoever found it. */
function cutTurnPatch(): Partial<SessionRecord> {
  return {
    process_status: 'stopped', activity: undefined, last_status_change: new Date().toISOString(),
    status_reason: 'server_restart', status_changed_by: 'reconciler',
  }
}

/** The session object read the line first: what to write when restart recovery takes it on, else null. */
export async function takeCutTurn(sessionId: string): Promise<Partial<SessionRecord> | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const row = await getSessionByClaudeId(sessionId).catch(() => null)
  if (!row) return null
  const { noteRestartDeath } = await import('./restart-death.js')
  return await noteRestartDeath(row, 'journal', 'acp-attach') ? cutTurnPatch() : null
}

/** Did a restart close the last turn of this journal? False while a turn is open, or when it cannot be read. */
export async function restartClosedLastTurn(journalPath: string, from = 0): Promise<boolean> {
  const { META_ONLY, walkJournal } = await import('../../providers/acp-worker/journal.js')
  let cut = false
  try {
    await walkJournal(journalPath, (record) => {
      if (record.kind !== 'meta') return
      const { event } = record
      if (event.type === 'turn-interrupted') cut = event.reason === 'daemon-restart'
      else if (event.type === 'prompt-intent' || event.type === 'prompt-accepted' || event.type === 'turn-started' || event.type === 'turn-ended') cut = false
    }, { ...META_ONLY, from })
  } catch { return false }
  return cut
}

export interface CutAcpTurnsDeps {
  /** The rows to look at; default: every one this server judges. */
  rows?(): Promise<SessionRecord[]>
  /** Offer the death to restart recovery, before the row is written. */
  noteDeath(row: SessionRecord): Promise<boolean>
  /** This service's start, ms: a row that moved since is a turn of this life. */
  startedAt: number
  closed?: typeof restartClosedLastTurn
  looksMs?: readonly number[]
}

async function judgedRows(): Promise<SessionRecord[]> {
  const [{ listSessions }, { judgedHereRecords }] = await Promise.all([import('../session-tracker.js'), import('./judge-of.js')])
  return judgedHereRecords(await listSessions())
}

/** One look at every such row. Returns the sessions whose turn a restart cut. */
export async function lookForCutAcpTurns(d: CutAcpTurnsDeps): Promise<string[]> {
  const found: string[] = []
  for (const row of await (d.rows ?? judgedRows)()) {
    if (row.archived || row.process_status !== 'running' || !isAcpEngine(row.engine) || !onThisMachine(row) || !row.acpJournalPath) continue
    if (Date.parse(row.last_status_change ?? '') >= d.startedAt) continue
    if (!await (d.closed ?? restartClosedLastTurn)(row.acpJournalPath, row.consumedOffset ?? 0)) continue
    const { emitSessionStatusChanged, updateSessionRecordConditionally } = await import('../session-tracker.js')
    const recovered = await d.noteDeath(row).catch(() => false)
    const written = await updateSessionRecordConditionally(row.claudeSessionId, cutTurnPatch(),
      (now) => now.process_status === 'running' && now.last_status_change === row.last_status_change)
    log.session.info('restart: a turn it cut was found in the session\'s journal', {
      sessionId: row.claudeSessionId, taskId: row.taskId ?? null, engine: row.engine, recovered, written: !!written,
    })
    if (!written) continue
    found.push(row.claudeSessionId)
    emitSessionStatusChanged(written, {}, ['*'], { source: 'reconciler', urgency: 'urgent' })
    if (row.taskId) {
      const { handBackTaskOnSessionEnd } = await import('../phase.js')
      await handBackTaskOnSessionEnd(row.taskId, row.claudeSessionId, 'cut-acp-turns').catch(() => undefined)
    }
  }
  return found
}

/** Look now and a few times more, while the start's repair of the journals may still run. Returns its stop. */
export function startCutAcpTurns(d: CutAcpTurnsDeps): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const looks = [...(d.looksMs ?? LOOKS_MS)]
  const next = (last: number): void => {
    const at = looks.shift()
    if (at === undefined || stopped) return
    timer = setTimeout(() => {
      void lookForCutAcpTurns(d)
        .catch((err) => { log.session.warn('restart: the look for cut turns failed', { error: err instanceof Error ? err.message : String(err) }) })
        .finally(() => next(at))
    }, at - last)
    timer.unref?.()
  }
  next(0)
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
