/**
 * The job ids this server sent to a host whose daemon forgets a finished job when it restarts, kept
 * on disk across this server's own restarts.
 *
 * A daemon older than 2026-11-16 (before host-exec-recall-v1, host-exec-recall.ts) keeps its jobs in
 * memory only: after a daemon restart it takes a repeated job_id for a new run. A call resent after a
 * lost answer (the daemon relay's next server run, a client's own resend) reaches a server run that
 * remembers nothing, so it would run the command a second time there. This record, written before
 * exec.run goes, makes that resend find "Walnut already ran this id": the host is asked, and answers
 * the run or `unknown_job`, which says so (job_gone) and runs nothing again. A host whose daemon recalls
 * its jobs on its own never needs it, and gets no row.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'

/** What the record keeps of a send: enough for the same-job read (host-exec.ts sameJob). */
export interface SentId { jobId: string; taskId: string; host: string; command: string; startedAt: number }

const MAX_AGE_MS = 24 * 60 * 60_000
const FILE = 'host-exec-sent-ids.jsonl'
const file = (): string => path.join(WALNUT_HOME, 'cache', FILE)

let loaded: Promise<Map<string, SentId>> | null = null

async function load(): Promise<Map<string, SentId>> {
  loaded ??= (async () => {
    const rows = new Map<string, SentId>()
    const cutoff = Date.now() - MAX_AGE_MS
    try {
      for (const line of (await fs.promises.readFile(file(), 'utf8')).split('\n')) {
        if (!line) continue
        try {
          const r = JSON.parse(line) as SentId
          if (typeof r.jobId === 'string' && typeof r.taskId === 'string' && typeof r.host === 'string' && typeof r.startedAt === 'number' && r.startedAt >= cutoff) rows.set(r.jobId, r)
        } catch { /* a cut line */ }
      }
    } catch { /* none yet */ }
    return rows
  })()
  return loaded
}

/** The send of `jobId` this server (or an earlier run of it) made in the last day, or undefined. */
export async function sentIdOf(jobId: string): Promise<SentId | undefined> {
  const r = (await load()).get(jobId)
  return r && r.startedAt >= Date.now() - MAX_AGE_MS ? r : undefined
}

/** Written before exec.run goes: a crash right after it still leaves the id on record. */
export async function noteSentId(run: SentId): Promise<void> {
  const rows = await load()
  const row = { ...run, command: run.command.slice(0, 200) }
  rows.set(run.jobId, row)
  try {
    await fs.promises.mkdir(path.dirname(file()), { recursive: true, mode: 0o700 })
    await fs.promises.appendFile(file(), JSON.stringify(row) + '\n', { mode: 0o600 })
  } catch { /* a record that cannot be written leaves the run as it was */ }
}

/** Tests: forget what was read, so the next look reads the file again. */
export function resetSentIdsForTest(): void {
  loaded = null
}
