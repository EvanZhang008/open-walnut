/**
 * The leader's write progress, for the automatic takeover (docs/reference/leader-switch.md, "Automatic takeover";
 * the rule is permit/takeover-rule.ts mayAskForTakeover). Written only while `leader_switch.takeover` is on.
 *
 * Every renew (and grant) of the leading server carries a stamp `{ seq, writtenAt }` (the client adds `by`, its
 * machine), and the same stamp then goes into the home as `cache/leader-progress.json`, leader data: it rides every
 * standby batch, so a standby copy holds the stamp of the last renew before its moment. A candidate compares the
 * copy's stamp with the highest stamp the witnesses took:
 *   - the copy's seq at or above it: the copy's moment came after that renew was sent, and the old holder acted at
 *     most one lease after it, so the copy misses at most a lease of writes;
 *   - below it: that lease plus the time between the two stamps, both written by the same machine's wall clock (two
 *     machines' clocks are never subtracted; a copy stamped by another machine is refused).
 * Why the file is written after the renew is sent, never before: the copy's stamp then proves its moment came after
 * that send (a file written first would prove only "after the stamp was made").
 *
 * `seq` is one sequence for the Walnut, not a machine's own counter: each stamp is above the home's last stamp and above
 * every stamp the witnesses answered with, so a new holder continues above its predecessor (each witness keeps the
 * highest stamp it ever took, and a lower one would hide how far the last holder wrote).
 */
import fs from 'node:fs'
import path from 'node:path'
import { gated } from '../../../utils/write-gate.js'
import { writeDurableJson } from './records.js'
import type { PermitProgress, PermitReply } from '../permit/types.js'

export const PROGRESS_REL = 'cache/leader-progress.json'

export interface ProgressStamp { seq: number; writtenAt: number; by: string }

export function progressFile(home: string): string {
  return path.join(home, ...PROGRESS_REL.split('/'))
}

function parse(text: string): ProgressStamp | null {
  try {
    const x = JSON.parse(text) as Partial<ProgressStamp>
    if (Number.isSafeInteger(x.seq) && (x.seq as number) > 0 && Number.isFinite(x.writtenAt) && typeof x.by === 'string' && x.by) {
      return { seq: x.seq as number, writtenAt: x.writtenAt as number, by: x.by }
    }
  } catch { /* torn or not ours */ }
  return null
}

/** The stamp a home (or a standby copy of one) holds, or null. */
export function readProgress(home: string): ProgressStamp | null {
  try { return parse(fs.readFileSync(progressFile(home), 'utf8')) } catch { return null }
}

/** The stamp a standby copy holds: its newest write as the takeover rule takes it. */
export function copyProgress(standbyDir: string): ProgressStamp | null {
  return readProgress(path.join(standbyDir, 'copy'))
}

/** The highest seq any answer carried (a witness's highest stamp, or the record it holds). */
export function highestSeq(replies: readonly PermitReply[]): number {
  let n = 0
  for (const r of replies) for (const s of [r.progress, r.held?.progress]) if (s && s.seq > n) n = s.seq
  return n
}

/**
 * The stamps of one leading process: `next(replies)` before each proposal (above the last one, the home's and every
 * answer's), `sent(stamp)` once the proposal carrying it went out (it goes into the home through the write gate, so
 * a standby batch's hold never sees it half written). A failed write is said and changes nothing: the copy keeps an
 * older stamp, which only makes the copy look further behind.
 */
export function progressKeeper(home: string, me: string, log: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void) {
  let last = readProgress(home)?.seq ?? 0
  let written = 0
  return {
    next(replies: readonly PermitReply[]): PermitProgress {
      last = Math.max(last, highestSeq(replies)) + 1
      return { seq: last, writtenAt: Date.now() }
    },
    sent(stamp: PermitProgress): void {
      if (stamp.seq <= written) return
      written = stamp.seq
      void gated(async () => writeDurableJson(progressFile(home), { seq: stamp.seq, writtenAt: stamp.writtenAt, by: me }))
        .catch((err: unknown) => log('warn', 'leader permit: the progress stamp could not be written into the home', { seq: stamp.seq, error: err instanceof Error ? err.message : String(err) }))
    },
  }
}
export type ProgressKeeper = ReturnType<typeof progressKeeper>
