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
 *                  (its read position past that line, so opening its page does not read the end again)
 *   attached first (its page was open, or only the service restarted): the same line, read by the session object
 *                  (acp-session.ts commitTerminal), goes the same way, before the turn's end is told to anyone
 *   a reconnect    found its worker gone while its turn ran (daemon-connection.ts): the same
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

/**
 * A session object read the line, or a reconnect found the worker gone: what to write when restart recovery
 * has this death, else null (the turn ends as any other). Nothing to write when another finder gave it first:
 * that one writes the row, or the session is already on its way back. `still`: the row is the one the caller
 * judged (a new turn may have started since). Never throws.
 */
export async function takeCutTurn(
  sessionId: string, how: 'journal' | 'reconnect', source: string, still: (row: SessionRecord) => boolean = () => true,
): Promise<Partial<SessionRecord> | null> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const row = await getSessionByClaudeId(sessionId)
    if (!row || !still(row)) return null
    const { noteRestartDeath } = await import('./restart-death.js')
    if (await noteRestartDeath(row, how, source)) return cutTurnPatch()
    const { turnRunOf } = await import('./turn-run.js')
    return (await turnRunOf(row, { failed: true })).waits.some((w) => w.reason === 'restart_recovery') ? {} : null
  } catch (err) {
    log.session.warn('restart: a cut turn could not be given to recovery; it ends as any other', {
      sessionId, source, error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/** Where reading goes on after the line with which a restart closed this journal's last turn. Null: a turn is open or ended otherwise, or it cannot be read. */
export async function restartClosedLastTurn(journalPath: string, from = 0): Promise<number | null> {
  const { META_ONLY, walkJournal } = await import('../../providers/acp-worker/journal.js')
  let cut = false
  let after: number | null = null
  try {
    const read = await walkJournal(journalPath, (record, at) => {
      if (cut) after ??= at
      if (record.kind !== 'meta') return
      const { event } = record
      if (event.type === 'turn-interrupted') { cut = event.reason === 'daemon-restart'; after = null }
      else if (event.type === 'prompt-intent' || event.type === 'prompt-accepted' || event.type === 'turn-started' || event.type === 'turn-ended') { cut = false; after = null }
    }, { ...META_ONLY, from })
    return cut ? after ?? read : null
  } catch { return null }
}

/** The journal's end that tells how its last turn stands: after an ended turn come a few meta lines, never this much. */
const JOURNAL_END_BYTES = 1024 * 1024

/**
 * A reconnect found this session's worker gone: was its last turn still at work, or closed by a restart? Read from
 * the journal's end over the connection that found it (`send`), wherever the host is. A turn that ended while
 * nobody listened, whose idle worker was reaped since, was not cut: it is handed back as ended. So is one whose
 * journal cannot be read.
 */
export async function turnCutInJournal(
  row: Pick<SessionRecord, 'acpJournalPath'>, send: (command: 'fs.stat' | 'fs.readRange', payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<boolean> {
  const file = row.acpJournalPath
  if (!file) return false
  try {
    const stat = await send('fs.stat', { path: file })
    if (!stat.ok || !stat.exists || typeof stat.size !== 'number' || stat.size === 0) return false
    const start = Math.max(0, stat.size - JOURNAL_END_BYTES)
    const read = await send('fs.readRange', { path: file, start, length: JOURNAL_END_BYTES })
    if (!read.ok || !(Number(read.bytesRead) > 0)) return false
    const { rangeBytes } = await import('../range-gz.js')
    const lines = (await rangeBytes(read, Number(read.bytesRead))).toString('utf8').split('\n')
    for (const line of lines.reverse()) {
      if (!line.startsWith('{"kind":"meta"')) continue
      let event: { type?: string; reason?: string } | undefined
      try { event = (JSON.parse(line) as { event?: typeof event }).event } catch { continue }
      if (event?.type === 'turn-ended') return false
      if (event?.type === 'turn-interrupted') return event.reason === 'daemon-restart'
      if (event?.type === 'turn-started' || event?.type === 'prompt-accepted' || event?.type === 'prompt-dispatched') return true
    }
    // More of the turn than the window holds, and no end in it.
    return start > 0
  } catch { return false }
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
  /** The service is stopping: recovery is gone, so a row left running is the next start's to find. */
  stopped?(): boolean
}

async function judgedRows(): Promise<SessionRecord[]> {
  const [{ listSessionsWhere }, { judgedHereRecords }] = await Promise.all([import('../session-tracker.js'), import('./judge-of.js')])
  return judgedHereRecords(await listSessionsWhere((s) => s.process_status === 'running' && !s.archived && isAcpEngine(s.engine)))
}

/** One look at every such row. Returns the sessions whose turn a restart cut. */
export async function lookForCutAcpTurns(d: CutAcpTurnsDeps): Promise<string[]> {
  const found: string[] = []
  for (const row of await (d.rows ?? judgedRows)()) {
    if (d.stopped?.()) break
    if (row.archived || row.process_status !== 'running' || !isAcpEngine(row.engine) || !onThisMachine(row) || !row.acpJournalPath) continue
    if (Date.parse(row.last_status_change ?? '') >= d.startedAt) continue
    const end = await (d.closed ?? restartClosedLastTurn)(row.acpJournalPath, row.consumedOffset ?? 0)
    if (end === null) continue
    const { emitSessionStatusChanged, updateSessionRecordConditionally } = await import('../session-tracker.js')
    const recovered = await d.noteDeath(row).catch(() => false)
    if (!recovered && d.stopped?.()) break
    const written = await updateSessionRecordConditionally(row.claudeSessionId, (now) => ({ ...cutTurnPatch(), consumedOffset: Math.max(end, now.consumedOffset ?? 0) }),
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
      void lookForCutAcpTurns({ ...d, stopped: () => stopped })
        .catch((err) => { log.session.warn('restart: the look for cut turns failed', { error: err instanceof Error ? err.message : String(err) }) })
        .finally(() => next(at))
    }, at - last)
    timer.unref?.()
  }
  next(0)
  return () => { stopped = true; if (timer) clearTimeout(timer) }
}
