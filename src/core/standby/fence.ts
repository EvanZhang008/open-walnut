/**
 * The receiving side's fence (docs/reference/leader-switch.md, "Automatic takeover"): while an automatic takeover
 * promotes this standby's copy, no batch commits into it. The old leader is by definition not cooperative there: one
 * started again after a crash, a batch in flight from before its lease ran out, or an older build that asks nothing
 * could otherwise write part of a later batch into the copy while it becomes the new home.
 *
 * The takeover job writes `switch-fence.json` into each target of the standby dir (fencedTargets: the copy's, and the
 * carry of the sessions' records beside it, session-carry.ts) before it takes their locks for the promotion, and drops
 * it once it ended (led, or rolled back with the copy built again). StandbyTarget.commit refuses under the lock while
 * its target's file is there. A manual switch writes none: its old leader stopped first and sends its final batch itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isNestedTarget, nestedTargetDirs } from './target-files.js'

export interface StandbyFence { v: 1; id: string; from: string; at: string; why: string }

export const FENCE_NAME = 'switch-fence.json'

const fenceFile = (standbyDir: string) => path.join(standbyDir, FENCE_NAME)

/** The targets of a standby dir that a takeover fences: the copy's (the dir itself), and each other one that exists. */
export function fencedTargets(standbyDir: string): string[] {
  return [standbyDir, ...nestedTargetDirs(standbyDir).filter((d) => fs.existsSync(d))]
}

export function readFence(standbyDir: string): StandbyFence | null {
  try {
    const f = JSON.parse(fs.readFileSync(fenceFile(standbyDir), 'utf8')) as StandbyFence
    return f?.v === 1 && typeof f.id === 'string' ? f : null
  } catch {
    return null
  }
}

/** Fence every target of the standby dir (fencedTargets). */
export function writeFence(standbyDir: string, f: Omit<StandbyFence, 'v' | 'at'>): void {
  for (const dir of fencedTargets(standbyDir)) writeFenceAt(dir, f)
}

function writeFenceAt(dir: string, f: Omit<StandbyFence, 'v' | 'at'>): void {
  const file = fenceFile(dir)
  const tmp = `${file}.${process.pid}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, `${JSON.stringify({ v: 1, ...f, at: new Date().toISOString() } satisfies StandbyFence)}\n`)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

/**
 * Drop the fence of this job (another job's stays): from every target of the standby dir, or only from the copy's or
 * only from the ones inside it. A takeover that moved the data home's sessions keeps the carry's fenced past its
 * commit, until the new leader placed their records from it (takeover-settle.ts).
 */
export function dropFence(standbyDir: string, id: string, which: 'all' | 'copy' | 'nested' = 'all'): void {
  const dirs = fencedTargets(standbyDir).filter((d) => which === 'all' || (which === 'copy') === (d === standbyDir))
  for (const dir of dirs) {
    if (readFence(dir)?.id !== id) continue
    try { fs.unlinkSync(fenceFile(dir)) } catch { /* gone */ }
  }
}

/**
 * Why a batch must not commit into the target at `root` now, or null. A target inside a standby folder (the carry)
 * honours its folder's fence too: one made after the fence was written (its first batch) has none of its own.
 */
export function fenceRefusal(root: string): string | null {
  const f = readFence(root) ?? (isNestedTarget(root) ? readFence(path.dirname(path.resolve(root))) : null)
  return f ? `this standby's copy is being promoted by takeover ${f.id} from ${f.from} (since ${f.at}): no batch commits into it` : null
}
