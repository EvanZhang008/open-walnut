/**
 * The job ids this server sent to a host (exec.run), kept on disk across this server's own restarts.
 *
 * A call resent after a lost answer (the daemon relay's next server run, a client's own resend) reaches a
 * server run that remembers nothing of the first one. Every client picks a job_id for every call, so
 * this record is what tells a resend from a first call: an id on record was sent to a host, so the host
 * may hold its run (a refusal before the send asks the host first, host-exec-resend.ts); an id not on
 * record never left, and "nothing ran" is the truth. It also covers a daemon older than 2026-11-16
 * (before host-exec-recall.ts), which takes a repeated id for a new run after its own
 * restart: the resend finds "Walnut already ran this id", reads the host and is told the run is gone
 * (job_gone), never a second run.
 *
 * Written before exec.run goes (a crash right after it still leaves the id on record) and taken back
 * when the host refused the run, or says later that the run never started (host-exec-jobs.ts
 * forgetNeverStarted): nothing ran. Rows older than a day are passed over when the file is read and
 * on every write, and the file is rewritten compactly when it holds far more lines than rows.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { heldAppender } from '../../utils/held-append.js'
import { noteDiskWrite } from '../observability/disk-writes.js'

/** What the record keeps of a send: enough for the same-job read (host-exec.ts sameJob). */
export interface SentId { jobId: string; taskId: string; host: string; command: string; startedAt: number }

const MAX_AGE_MS = 24 * 60 * 60_000
const file = (): string => path.join(WALNUT_HOME, 'cache', 'host-exec-sent-ids.jsonl')

let loaded: Promise<Map<string, SentId>> | null = null
/** Lines in the file now (a row, or a taken-back mark): the file is rewritten once it holds this much more than the rows left. */
let fileLines = 0
const SLACK_LINES = 50
/**
 * Half the file or more is rows no longer kept. One rule for a read and a write: a read that rewrote the file for
 * any row aged out since wrote all of it, 20 MB, at every start of the server (2026-12-31: 46 starts in a day).
 */
const tooLong = (rows: Map<string, SentId>): boolean => fileLines > rows.size * 2 + SLACK_LINES

async function load(): Promise<Map<string, SentId>> {
  loaded ??= (async () => {
    const rows = new Map<string, SentId>()
    const cutoff = Date.now() - MAX_AGE_MS
    let lines = 0
    try {
      for (const line of (await fs.promises.readFile(file(), 'utf8')).split('\n')) {
        if (!line) continue
        lines += 1
        try {
          const r = JSON.parse(line) as SentId & { removed?: boolean }
          if (typeof r.jobId !== 'string') continue
          if (r.removed === true) { rows.delete(r.jobId); continue }
          if (typeof r.taskId === 'string' && typeof r.host === 'string' && typeof r.startedAt === 'number' && r.startedAt >= cutoff) rows.set(r.jobId, r)
        } catch { /* a cut line */ }
      }
    } catch { /* none yet */ }
    fileLines = lines
    if (tooLong(rows)) await rewrite(rows)
    return rows
  })()
  return loaded
}

/** One line per call to a host, tens of thousands a day: the file stays open, and a rewrite and the lines never cross. */
const held = heldAppender({ mode: 0o600, noteWrite: noteDiskWrite })

/** The file as `rows` alone; true once it stands. False: another call's rewrite made it short meanwhile, or it could not be written. */
async function rewrite(rows: Map<string, SentId>): Promise<boolean> {
  return held.between(async () => {
    if (!tooLong(rows)) return false
    try {
      const tmp = `${file()}.${process.pid}.tmp`
      await fs.promises.mkdir(path.dirname(file()), { recursive: true, mode: 0o700 })
      const kept = [...rows.values()]
      const text = kept.map((r) => JSON.stringify(r) + '\n').join('')
      await fs.promises.writeFile(tmp, text, { mode: 0o600 })
      noteDiskWrite(file(), Buffer.byteLength(text))
      await fs.promises.rename(tmp, file())
      fileLines = kept.length
      return true
    } catch {
      return false // the old file stands
    }
  })
}

async function append(line: Record<string, unknown>): Promise<void> {
  try {
    await fs.promises.mkdir(path.dirname(file()), { recursive: true, mode: 0o700 })
    await held.append(file(), JSON.stringify(line) + '\n')
    fileLines += 1
  } catch { /* a record that cannot be written leaves the run as it was */ }
}

/** The send of `jobId` this server (or an earlier run of it) made in the last day, or undefined. */
export async function sentIdOf(jobId: string): Promise<SentId | undefined> {
  const r = (await load()).get(jobId)
  return r && r.startedAt >= Date.now() - MAX_AGE_MS ? r : undefined
}

/** Written before exec.run goes. Rows that aged out go too, and the file is rewritten once it holds far more than it needs. */
export async function noteSentId(run: SentId): Promise<void> {
  const rows = await load()
  const cutoff = Date.now() - MAX_AGE_MS
  for (const [id, r] of rows) if (r.startedAt < cutoff) rows.delete(id)
  const row = { ...run, command: run.command.slice(0, 200) }
  rows.set(run.jobId, row)
  if (!tooLong(rows) || !await rewrite(rows)) await append(row)
}

/**
 * The host refused the run (busy, could not start it, nothing reached it), or says it never started: nothing ran, so the id was never sent.
 * With `only` (a row sentIdOf gave): that row alone, never one a later send of the id wrote since.
 */
export async function forgetSentId(jobId: string, only?: SentId): Promise<void> {
  const rows = await load()
  if (only && rows.get(jobId) !== only) return
  if (rows.delete(jobId)) await append({ jobId, removed: true })
}

/** Tests: forget what was read, so the next look reads the file again. */
export function resetSentIdsForTest(): void {
  loaded = null
}
