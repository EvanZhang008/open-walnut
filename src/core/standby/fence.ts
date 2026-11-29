/**
 * The receiving side's fence (docs/reference/leader-switch.md, "Automatic takeover"): while an automatic takeover
 * promotes this standby's copy, no batch commits into it. The old leader is by definition not cooperative there: one
 * started again after a crash, a batch in flight from before its lease ran out, or an older build that asks nothing
 * could otherwise write part of a later batch into the copy while it becomes the new home.
 *
 * The takeover job writes `<standby dir>/switch-fence.json` before it takes the target's lock for the promotion, and
 * drops it once it ended (led, or rolled back with the copy built again). StandbyTarget.commit refuses under the lock
 * while the file is there. A manual switch writes none: its old leader stopped first and sends its final batch itself.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface StandbyFence { v: 1; id: string; from: string; at: string; why: string }

export const FENCE_NAME = 'switch-fence.json'

const fenceFile = (standbyDir: string) => path.join(standbyDir, FENCE_NAME)

export function readFence(standbyDir: string): StandbyFence | null {
  try {
    const f = JSON.parse(fs.readFileSync(fenceFile(standbyDir), 'utf8')) as StandbyFence
    return f?.v === 1 && typeof f.id === 'string' ? f : null
  } catch {
    return null
  }
}

export function writeFence(standbyDir: string, f: Omit<StandbyFence, 'v' | 'at'>): void {
  const file = fenceFile(standbyDir)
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

/** Drop the fence of this job (another job's stays). */
export function dropFence(standbyDir: string, id: string): void {
  if (readFence(standbyDir)?.id !== id) return
  try { fs.unlinkSync(fenceFile(standbyDir)) } catch { /* gone */ }
}

/** Why a batch must not commit here now, or null. */
export function fenceRefusal(standbyDir: string): string | null {
  const f = readFence(standbyDir)
  return f ? `this standby's copy is being promoted by takeover ${f.id} from ${f.from} (since ${f.at}): no batch commits into it` : null
}
