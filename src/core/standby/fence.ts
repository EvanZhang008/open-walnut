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
import { nestedTargetDirs } from './target-files.js'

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

/** Drop the fence of this job from every target of the standby dir (another job's stays). */
export function dropFence(standbyDir: string, id: string): void {
  for (const dir of fencedTargets(standbyDir)) {
    if (readFence(dir)?.id !== id) continue
    try { fs.unlinkSync(fenceFile(dir)) } catch { /* gone */ }
  }
}

/** Why a batch must not commit here now, or null. */
export function fenceRefusal(standbyDir: string): string | null {
  const f = readFence(standbyDir)
  return f ? `this standby's copy is being promoted by takeover ${f.id} from ${f.from} (since ${f.at}): no batch commits into it` : null
}
