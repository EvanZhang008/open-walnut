/**
 * A production dir taken by a process that has no right to it goes back to its owner without anyone's help.
 *
 * 2026-12-28: a test script held the dir for 10 minutes; every start of the user's own Walnut was refused, the
 * one put back included, and the user had to open another tool to learn why. daemon-dir-owner.ts keeps today's
 * code out of the dir, but a program built from older code (a clone, an old release) still can take it.
 *
 * Only on a record, never on a guess: the dir's own record names THIS server's data dir, and the live holder says
 * (its lock banner, from the process itself) that it runs another one, which the owner check itself would refuse
 * (a Walnut the user opened with the default data dir is allowed there, so it is never ended). The holder is then
 * ended by its pid: SIGTERM, and SIGKILL if it still holds the dir after TERM_WAIT_MS, hung ones included. The sessions it had taken over are processes of their
 * own and go on; the start that follows adopts them. In every other case nothing is signalled and the start is
 * refused as before: no record (an install not started on this version yet), a holder that names no data dir or
 * the same one (a server on its way out), or a service the launcher runs.
 */
import os from 'node:os'
import path from 'node:path'
import { dirStartRefusal, readOwnerHome, samePlace, type DirStart, type OwnerHomeRecord } from './daemon-dir-owner.js'
import { daemonLockTaken } from './daemon-instance-lock.js'
import type { OtherService } from './in-process-daemon.js'

export const TERM_WAIT_MS = 10_000
export const KILL_WAIT_MS = 5_000
const POLL_MS = 200

/** Whether `holder` may be ended for the server that wants to start (`start`). */
export function mayReclaim(start: DirStart, holder: OtherService, record: OwnerHomeRecord | null, own: { pid: number; ppid: number } = process): boolean {
  if (!record || !start.home || !samePlace(record.home, start.home)) return false
  if (holder.service || !holder.home || !path.isAbsolute(holder.home) || samePlace(holder.home, start.home)) return false
  // Judged as a start from outside a session, the kindest reading. The record's data dir is this server's own: it exists.
  if (!dirStartRefusal({ ...start, home: holder.home, service: false, fromSession: false }, record, () => true)) return false
  return Number.isInteger(holder.pid) && holder.pid > 1 && holder.pid !== own.pid && holder.pid !== own.ppid
}

/**
 * Whether `pid` still holds the dir's lock without answering: a process that hangs keeps the port open but names
 * nobody, which a look at the lock alone reads as a free dir.
 */
export async function holdsSilently(dir: string, pid: number): Promise<boolean> {
  try { process.kill(pid, 0) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EPERM') return false }
  return daemonLockTaken(dir, os.userInfo().uid)
}

export interface ReclaimDeps {
  start: DirStart
  /** Who holds the dir's lock now (in-process-daemon.ts anotherServiceHolds). */
  holder: () => Promise<OtherService | null>
  signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL') => void
  log: (level: 'warn' | 'error', message: string, data: Record<string, unknown>) => void
  waits?: { term: number; kill: number }
}

/** Ends the holder when it may be, and says who holds the dir afterwards (null: it is free). */
export async function reclaimDir(d: ReclaimDeps): Promise<OtherService | null> {
  const signal = d.signal ?? ((pid, sig) => { process.kill(pid, sig) })
  const { dir } = d.start
  const waits = d.waits ?? { term: TERM_WAIT_MS, kill: KILL_WAIT_MS }
  let now = await d.holder()
  if (!now || !mayReclaim(d.start, now, readOwnerHome(dir))) return now
  const taken = now
  for (const [sig, ms] of [['SIGTERM', waits.term], ['SIGKILL', waits.kill]] as const) {
    d.log('warn', 'this server\'s dir is held by a process with another data dir: ending it', { dir, pid: taken.pid, holderHome: taken.home, signal: sig })
    try { signal(taken.pid, sig) } catch (err) {
      // Gone since it answered: the look below says so. Not ours to signal: it stays, and the start is refused.
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
        d.log('error', 'the process that holds this server\'s dir could not be ended', { pid: taken.pid, error: (err as Error).message })
        return d.holder()
      }
    }
    const end = Date.now() + ms
    do {
      now = await d.holder() ?? (await holdsSilently(dir, taken.pid) ? taken : null)
      // Free, or another process by now: that one is judged by the next start, never by this look.
      if (!now || now.pid !== taken.pid || now.home !== taken.home) return now
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    } while (Date.now() < end)
  }
  d.log('error', 'the process that holds this server\'s dir did not end', { pid: taken.pid })
  return now
}
