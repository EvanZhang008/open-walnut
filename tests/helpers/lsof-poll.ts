/**
 * One poll of `lsof` over a process and its direct children, as the replica-boot e2e watches a
 * replica (tests/e2e/replica-boot-e2e.test.ts watchLsof).
 *
 * A child can end between the listing (pgrep) and its lsof: lsof then exits 1 for a pid that is
 * gone, and the poll read that as "lsof did not answer" (2026-12-13, a Linux dev host: 20 of 59
 * runs failed so, each on one short-lived child, never a timeout). A process that has exited holds
 * no files, so such a pid counts as answered with nothing held. A pid that is still alive and whose
 * lsof fails is still an error: no answer is no evidence.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

export interface LsofPollDeps {
  /** The pids to read: the root and its direct children. */
  list: (rootPid: number) => number[]
  /** The paths a pid holds open; throws when lsof fails. */
  openPaths: (pid: number) => string[]
  /** Whether a pid has exited (gone, or a zombie: no open files either way). */
  exited: (pid: number) => boolean
}

export interface LsofTally { runs: number; gone: number; errors: string[]; held: string[] }

/** Reads every listed pid once into `t`; `keep` picks the held paths that matter. */
export function pollLsofOnce(rootPid: number, deps: LsofPollDeps, keep: (path: string) => boolean, t: LsofTally): void {
  for (const pid of deps.list(rootPid)) {
    try {
      t.held.push(...deps.openPaths(pid).filter(keep))
      t.runs++
    } catch (err) {
      if (deps.exited(pid)) { t.runs++; t.gone++; continue }
      t.errors.push(`${pid}: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`)
    }
  }
}

/** Whether `pid` has exited: no such process, or one that ended and waits to be reaped (a zombie). */
export function pidExited(pid: number): boolean {
  if (process.platform === 'linux') {
    let stat: string
    try { stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8') } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' }
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3)
    return state === 'Z' || state === 'X'
  }
  try { process.kill(pid, 0) } catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH' }
  try { return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z') } catch { return false }
}
