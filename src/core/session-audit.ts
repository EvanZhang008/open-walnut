/**
 * Session record audit trail — append-only JSONL of every destructive
 * operation on sessions.sqlite rows (delete / rename).
 *
 * WHY (inc-2026-08-10 "Untitled session"): a session record vanished sometime
 * in a 5-day window and the investigation had to be done archaeologically —
 * server logs were long rotated, so the actual deleting/renaming call could
 * never be identified with certainty. Runtime logs rotate; this file does not.
 * It is tiny (one line per destructive op, which are rare) and lives in
 * WALNUT_HOME so the data-hub git sync snapshots it every 30s.
 *
 * Best-effort by design: auditing must never break the operation it records.
 *
 * What it can miss, so a missing line never proves that nothing was deleted or renamed:
 * - A line is written after its operation committed, never in the same transaction. A process
 *   killed between the two (SIGKILL, a crash, the power) loses the line; the operation stays.
 * - A process that exits by its exit handlers (a server stop, the stop's bail, a CLI's exit) writes
 *   every line still waiting, synchronously, at 'exit' (writeUnwrittenAtExit). The line being
 *   appended then can be written twice.
 * - A server stop waits for the lines asked for before its step 'session audit lines' ends, for at
 *   most that step's budget (web/server.ts); later ones are left to the exit's write.
 * - An append that fails twice (a full disk) loses its lines; the warning names each id.
 * Lines are written in the order they were asked for, one append at a time; the tracker asks for
 * each operation's lines inside its write lock, so the file keeps the operations' commit order.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { log } from '../logging/index.js'

const AUDIT_FILE = path.join(WALNUT_HOME, 'session-audit.jsonl')

export interface SessionAuditEvent {
  /** What happened to the row. */
  op: 'delete' | 'rename'
  sessionId: string
  /** rename only: the new claude_session_id the row now lives under. */
  renamedTo?: string
  /** Why / which code path (e.g. 'reaper', 'acp-identity-migration', 'resume-id-changed'). */
  reason: string
  /** Snapshot of the row's key fields at the moment of the op. */
  record?: {
    taskId?: string
    title?: string
    host?: string
    process_status?: string
    startedAt?: string
  }
}

/** Lines asked for and not yet on disk, in order; the first is the one being appended. */
interface Batch { text: string; ops: string[]; sessionIds: string[] }
const unwritten: Batch[] = []
let draining: Promise<void> | null = null
let exitHookInstalled = false

/** Ids per warning line: a delete of hundreds of rows names every one, over several lines. */
const IDS_PER_WARNING = 100

/**
 * Append audit lines, in their order, in one append (a delete of many rows opens the file once,
 * and its lines keep the delete's order), after every line asked for before them. The append
 * starts at once when none is in flight. Its promise settles once these lines are on disk or
 * failed, and never rejects: a failure is tried once more, then logged with every id; a line that
 * cannot be serialized is logged and left out.
 */
export function auditSessionRecords(events: readonly SessionAuditEvent[]): Promise<void> {
  const at = new Date().toISOString()
  const batch: Batch = { text: '', ops: [], sessionIds: [] }
  for (const event of events) {
    try {
      batch.text += JSON.stringify({ at, ...event }) + '\n'
      if (!batch.ops.includes(event.op)) batch.ops.push(event.op)
      batch.sessionIds.push(event.sessionId)
    } catch (err) {
      log.session.warn('session audit line not written', { op: event.op, sessionId: event.sessionId, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (!batch.text) return draining ?? Promise.resolve()
  if (!exitHookInstalled) {
    exitHookInstalled = true
    process.on('exit', writeUnwrittenAtExit)
  }
  unwritten.push(batch)
  draining ??= drain()
  return draining
}

async function drain(): Promise<void> {
  try {
    while (unwritten.length > 0) {
      const batch = unwritten[0]!
      await appendTwice(batch)
      unwritten.shift()
    }
  } finally {
    draining = null
  }
}

async function appendTwice(batch: Batch): Promise<void> {
  let error: unknown
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { await fsp.appendFile(AUDIT_FILE, batch.text, 'utf-8'); return } catch (err) { error = err }
  }
  const message = error instanceof Error ? error.message : String(error)
  for (let i = 0; i < batch.sessionIds.length; i += IDS_PER_WARNING) {
    log.session.warn('session audit append failed', {
      ops: batch.ops, lines: batch.sessionIds.length, sessionIds: batch.sessionIds.slice(i, i + IDS_PER_WARNING), error: message,
    })
  }
}

/** Every audit line asked for so far, and those asked for while it waits, is on disk (or failed, said in the log). */
export function sessionAuditsSettled(): Promise<void> { return draining ?? Promise.resolve() }

/** How many audit lines are not on disk yet (a server stop logs them when its step ran out). */
export function unwrittenSessionAuditLines(): number {
  return unwritten.reduce((n, batch) => n + batch.sessionIds.length, 0)
}

/**
 * At 'exit' no promise runs again: what is still waiting is written now, synchronously (the
 * logger's own exit flush does the same). The batch whose append was in flight may land twice.
 */
function writeUnwrittenAtExit(): void {
  if (unwritten.length === 0) return
  try { fs.appendFileSync(AUDIT_FILE, unwritten.map((batch) => batch.text).join(''), 'utf-8') } catch { /* best effort, the process is ending */ }
  unwritten.length = 0
}
