/**
 * What the leader already has of each own row, kept next to the host's fact log
 * (`session-channel/said-<walnutId>.json`), so a host's start sends only the rows that changed.
 *
 * The emitter's start said every own row whole again (host-emitter.ts start). On 2026-12-22
 * clouddev's 1,270 own rows were 51 MB (their prompts are most of it), at each of its 15 or so
 * restarts a day, and the leader took 20 to 58 s to catch up: a session started meanwhile showed up
 * 52 s late, and every other change there waited behind the same rows.
 *
 * Per session: `h`, a digest of the row as its last kept record left it at the leader (the leader's
 * own fields are not in it: it takes none of them from here); `q`, the session's record count
 * (fact-log.ts sseq) at that moment; `at`, when it last went whole. At the start a row is left out
 * only when
 *   - the digest is the row's own now (a write made before the start, or lost with a killed process,
 *     differs), and
 *   - `q` is the session's count now: nothing of it was kept after the digest was taken, so a row
 *     that changed and changed back (its later record said the other state) never matches.
 * Whatever is in doubt goes whole as before: no file, a file of another log or of a log that lost
 * its end (`head`), a killed process's sessions that moved since the last save. A save waits for the
 * log's flush, so the file never claims a record a crash could lose.
 *
 * A leader that lost a row asks for it (`resync`), and one with no position gets a rows frame; what
 * neither covers was healed by the full send, so each start still sends the HEAL_ROWS rows that went
 * whole longest ago.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { writeJsonText } from '../../utils/fs.js'
import { sessionFieldOwner } from '../sessions/session-row-owner.js'
import type { SessionRecord } from '../types.js'
import { startLoopBudget } from './start-budget.js'

/** Unchanged rows a start sends whole all the same, the ones that went longest ago first. */
export const HEAL_ROWS = 50

interface Said { h: string; q: number; at: number }

/** What a save reads: the emitter's last kept rows and the log's counts. */
export interface SaidSource {
  rowOf(sid: string): SessionRecord | undefined
  /** The session's records so far, durable or still buffered. */
  countOf(sid: string): number
  /** The log's last record, durable or still buffered. */
  head(): number
  /** Makes every record counted so far durable. */
  flush(): Promise<void>
}

/**
 * The row's digest: its fields in name order (a prompt read back from its own table comes last), the
 * leader's own left out (a turn's end writes some there, and the copy brings them back here).
 */
export function rowDigest(row: SessionRecord): string {
  const o = row as unknown as Record<string, unknown>
  const h = crypto.createHash('sha1')
  for (const k of Object.keys(o).sort()) if (o[k] !== undefined && sessionFieldOwner(k) !== 'leader') h.update(`${k}\n${JSON.stringify(o[k])}\n`)
  return h.digest('base64url')
}

export class SaidRows {
  private rows = new Map<string, Said>()
  /** Sessions whose kept row moved since their digest was taken, and whether it went whole. */
  private moved = new Map<string, boolean>()
  /** Sessions whose digest was taken or found right since this start: only their counts are carried on. */
  private sure = new Set<string>()
  private heal = new Set<string>()
  private saving: Promise<void> = Promise.resolve()

  private constructor(private readonly file: string, private readonly logId: string, private readonly now: () => number, private readonly healRows: number) {}

  static fileOf(dir: string, walnutId: string): string {
    return path.join(dir, `said-${walnutId}.json`)
  }

  static async open(o: { dir: string; walnutId: string; logId: string; head: number; now?: () => number; healRows?: number }): Promise<SaidRows> {
    const s = new SaidRows(SaidRows.fileOf(o.dir, o.walnutId), o.logId, o.now ?? Date.now, o.healRows ?? HEAL_ROWS)
    try {
      const raw = JSON.parse(await fsp.readFile(s.file, 'utf8')) as { v?: unknown; logId?: unknown; head?: unknown; rows?: Record<string, Partial<Said> | null> }
      if (raw?.v === 1 && raw.logId === o.logId && typeof raw.head === 'number' && raw.head <= o.head) {
        for (const [sid, r] of Object.entries(raw.rows ?? {})) {
          if (r && typeof r.h === 'string' && Number.isSafeInteger(r.q) && typeof r.at === 'number') s.rows.set(sid, { h: r.h, q: r.q as number, at: r.at })
        }
      }
    } catch { /* none yet, or unreadable: every row goes whole */ }
    return s
  }

  /** The start's own rows: a session gone since the last save is forgotten, and the rows to heal are picked. */
  begin(own: ReadonlySet<string>): void {
    for (const sid of this.rows.keys()) if (!own.has(sid)) this.rows.delete(sid)
    this.heal = new Set([...this.rows].sort((a, b) => a[1].at - b[1].at).slice(0, this.healRows).map(([sid]) => sid))
  }

  /** Does the leader have this row as it is, `count` being the session's records so far? */
  has(row: SessionRecord, count: number): boolean {
    const sid = row.claudeSessionId
    const said = this.rows.get(sid)
    if (!said || this.heal.has(sid) || this.moved.has(sid) || said.q !== count || said.h !== rowDigest(row)) return false
    this.sure.add(sid)
    return true
  }

  /** The session's last kept row is another one now (`whole`: the record carried all of it). */
  note(sid: string, whole = false): void {
    this.moved.set(sid, whole || this.moved.get(sid) === true)
  }

  /** The session is no longer this host's. */
  forget(sid: string): void {
    this.moved.delete(sid)
    this.sure.delete(sid)
    this.rows.delete(sid)
  }

  /** The session goes on under another id; when it last went whole goes with it. */
  rename(from: string, to: string): void {
    const said = this.rows.get(from)
    const whole = this.moved.get(from)
    this.forget(from)
    if (said) this.rows.set(to, said)
    this.note(to, whole)
  }

  /** Take the digests that moved and write the file; one save at a time. Rejects when it was not written. */
  save(from: SaidSource): Promise<void> {
    const run = this.saving.then(() => this.write(from))
    this.saving = run.catch(() => {})
    return run
  }

  private async write(from: SaidSource): Promise<void> {
    // A session with no row write since: its digest stands, whatever else was kept of it.
    for (const [sid, said] of this.rows) if (this.sure.has(sid) && !this.moved.has(sid)) said.q = from.countOf(sid)
    const moved = this.moved
    this.moved = new Map()
    for (const [sid, whole] of moved) {
      if (startLoopBudget.over()) await startLoopBudget.yieldTurn()
      const row = from.rowOf(sid)
      if (!row) { this.rows.delete(sid); this.sure.delete(sid); continue }
      this.sure.add(sid)
      // The digest and the count of one moment: a write after it marks the session moved again.
      this.rows.set(sid, { h: rowDigest(row), q: from.countOf(sid), at: whole ? this.now() : this.rows.get(sid)?.at ?? this.now() })
    }
    const text = JSON.stringify({ v: 1, logId: this.logId, head: from.head(), rows: Object.fromEntries(this.rows) })
    await from.flush()
    await writeJsonText(this.file, text, { mode: 0o600 })
  }
}
