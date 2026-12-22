/**
 * One round of a batch (batch.ts): one moment, and every path of the home placed at it from the
 * copies the batch holds, or a failed round (RoundFailed) that the batch follows with a new walk
 * of the home and a new moment. Nothing a round reads is lost when it fails: the copies stay
 * with the batch, so the next round reads only what changed again.
 *
 *   1. hold   batch-hold.ts: the moment, the pins, the hot files' and changed dirs' stats, and
 *             the reads of the small files that changed since their copy
 *   2. copy   each changed database as pinned, first: each one's pin ends once it is copied
 *   3. place  batch-place.ts: walk again and give each path its content at the moment, by its
 *             kind's rule (change-rules.ts)
 *   4. check  git's pack dir: listed again until it holds still, each pack a repack made
 *             meanwhile taken (pack-settle.ts); every loose object that went before the round read
 *             it is in one of the round's packs, and every object a ref of the batch names is in
 *             the batch (git-tips.ts)
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { holdRound, recordRead, type HoldView, type RoundPlan } from './batch-hold.js'
import { momentDirs } from './batch-dirs.js'
import { placePaths } from './batch-place.js'
import { RoundFailed, VoidBatch, fileEntry, fsClock, proofEntry, type BatchRun } from './batch-run.js'
import { changeRuleOf, isContentAddressed } from './change-rules.js'
import type { FileDigest } from './chunks.js'
import { missingRefTips, unpackedObjects } from './git-tips.js'
import { placeOf, sameStat, scanHome, type ScanEntry, type ScanResult } from './scan.js'
import { PACK_DIR, settlePackDir, type PackDirIo } from './pack-settle.js'
import { openPinWorker, type PinWorker } from './sqlite-pin.js'
import { stageFile } from './stage.js'
import type { BatchFile } from './types.js'

export { recordRead }

/** New git objects read while the databases stay pinned, at most (batch-round.ts runRound). */
const FRESH_EARLY_BYTES = 16 * 1024 * 1024

export interface RoundResult {
  files: Map<string, BatchFile>
  /** The batch's dirs (batch-dirs.ts). */
  dirs: string[]
  /** When the databases were pinned (wall clock): the batch's `takenAt`. */
  pinnedAt: number
}

/** Whether the batch holds a copy of `e` as the walk saw it (the last batch's, or one it read). */
export function hasCopy(run: BatchRun, e: ScanEntry): boolean {
  const last = run.prev.get(e.p)
  const proof = run.proofs.get(e.p)
  if (isContentAddressed(e.p)) return (!!last && !last.db && last.size === e.st.s) || (!!proof && proof.size === e.st.s)
  return (!!last && !last.db && sameStat(e.st, last.src)) || (!!proof && sameStat(e.st, proof.st))
}

function planRound(run: BatchRun, s1: ScanResult, round: number): RoundPlan {
  const dbs = [...s1.files.values()].filter((e) => e.db).sort((a, b) => a.p.localeCompare(b.p))
  const plain = [...s1.files.values()].filter((e) => !e.db)
  const appendOnly = plain.filter((e) => placeOf(run.opts).appendOnly(e.p)).map((e) => e.p)
  const appendSet = new Set(appendOnly)
  // Hot: changed lately, or a read of it was not taken. Each is likely to change again, so the
  // hold reads its stat, which then proves (or not) the copy the batch holds.
  const hot = plain
    .filter((e) => changeRuleOf(e.p, { db: false, appendOnly: appendSet.has(e.p) }) === 'quiet-through-moment' && (e.st.c >= run.hotSince || run.readFailures.has(e.p)))
    .sort((a, b) => b.st.c - a.st.c)
    .slice(0, run.opts.holdStatFiles ?? 4096)
    .map((e) => e.p)
  return { s1, dbs, appendOnly, appendSet, hot, round, failed: new Map() }
}

/** Copy each changed database as pinned; each pin ends once its database is copied. */
async function copyDatabases(run: BatchRun, plan: RoundPlan, view: HoldView, pinner: PinWorker, out: Map<string, BatchFile>): Promise<void> {
  const { stats, prev, opts } = run
  for (let i = 0; i < plan.dbs.length; i++) {
    const d = plan.dbs[i]
    const src = view.dbStats.get(d.p)!
    const last = prev.get(d.p)
    // Unchanged since the last batch's stat, and no commit between this stat and the pins.
    if (last?.db && sameStat(last.src, src) && view.steady.has(d.p)) { out.set(d.p, last); continue }
    let dig: FileDigest
    try {
      dig = await pinner.copy(i)
      const missing = await opts.transport.missing(dig.chunks.filter((id) => !run.known.has(id)))
      const want = dig.chunks.map((id, at) => (missing.has(id) ? at : -1)).filter((at) => at >= 0)
      for (let k = 0; k < want.length; k += 32) {
        const part = want.slice(k, k + 32)
        const data = await pinner.chunks(part)
        for (let j = 0; j < part.length; j++) await run.send(dig.chunks[part[j]], data[j])
      }
      await pinner.drop()
    } catch (err) {
      throw new VoidBatch(`database ${d.p} cannot be copied: ${err instanceof Error ? err.message : String(err)}`)
    }
    stats.stagedFiles++
    stats.stagedBytes += dig.size
    out.set(d.p, fileEntry(d.p, dig.size, dig.h, dig.chunks, false, src, true))
  }
}

/**
 * Take the packs a repack made while the round read the store (pack-settle.ts). A pack's .idx is
 * taken after its .pack and only with it: a repack that removes the .pack once its .idx was taken
 * would leave the copy an index of nothing.
 */
async function settlePacks(run: BatchRun, plan: RoundPlan, view: HoldView, s2: ScanResult, s2Clock: number, out: Map<string, BatchFile>): Promise<void> {
  const seen = s2.dirs.get(PACK_DIR)
  if (!seen) return
  const home = run.opts.home
  const abs = path.join(home, PACK_DIR)
  const isBatchFile = placeOf(run.opts).fileTest()
  const io: PackDirIo = {
    clock: () => fsClock(run.stagingDir, home),
    stat: async () => {
      const st = await fs.lstat(abs).catch(() => null)
      return st ? { i: st.ino, c: st.ctimeMs } : null
    },
    list: async () => {
      const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => null)
      return entries ? entries.filter((e) => e.isFile()).map((e) => e.name) : null
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }
  const isIdx = (name: string) => (name.endsWith('.idx') ? 1 : 0)
  await settlePackDir(seen, s2Clock, io, async (names) => {
    for (const name of names.sort((a, b) => isIdx(a) - isIdx(b) || a.localeCompare(b))) {
      const rel = `${PACK_DIR}/${name}`
      if (out.has(rel) || !isContentAddressed(rel) || !isBatchFile(PACK_DIR, name)) continue
      if (isIdx(name) && !out.has(`${rel.slice(0, -'.idx'.length)}.pack`)) continue
      // Not taken (a later repack removed it again): its objects are in a pack a later listing finds.
      if (recordRead(run, await stageFile(rel, view.ctx, run.send), plan.round, plan.failed)) out.set(rel, proofEntry(rel, run.proofs.get(rel)!))
    }
  })
}

export async function runRound(run: BatchRun, s1: ScanResult, scanClock: number, round: number): Promise<RoundResult> {
  const { opts, stats } = run
  const home = opts.home
  const plan = planRound(run, s1, round)
  stats.databases = plan.dbs.length
  let worker: PinWorker | null = null
  try {
    try {
      worker = await openPinWorker(plan.dbs.map((d) => path.join(home, d.p)))
    } catch (err) {
      throw new VoidBatch(`databases cannot be opened: ${err instanceof Error ? err.message : String(err)}`)
    }
    const view = await holdRound(run, plan, worker, scanClock)
    await opts.hooks?.afterHold?.()
    // The git objects new since the walk, read before a repack can remove them (a git object's
    // copy holds at any time): the small ones first, up to 16 MiB, the rest once the databases
    // are copied, so their pins do not wait on a large one.
    const fresh = await Promise.all(view.names.listed
      .filter((rel) => isContentAddressed(rel) && !run.proofs.has(rel) && !run.prev.has(rel) && view.names.existed(rel) !== false)
      .map(async (rel) => ({ rel, size: (await fs.lstat(path.join(home, rel)).catch(() => null))?.size ?? 0 })))
    let early = FRESH_EARLY_BYTES
    const later: string[] = []
    for (const { rel, size } of fresh.sort((a, b) => a.size - b.size)) {
      if (size > early) { later.push(rel); continue }
      early -= size
      recordRead(run, await stageFile(rel, view.ctx, run.send), round, plan.failed)
    }
    const out = new Map<string, BatchFile>()
    await copyDatabases(run, plan, view, worker, out)
    await worker.close()
    stats.pinMs = performance.now() - view.pinnedFrom
    for (const rel of later) recordRead(run, await stageFile(rel, view.ctx, run.send), round, plan.failed)
    // The clock before the walk: the pack dir's stat from it proves no later name only when older (settlePacks).
    const s2Clock = await fsClock(run.stagingDir, home)
    const s2 = await scanHome(home, placeOf(run.opts))
    stats.rescanMs = s2.ms
    if (s2.unreadable.length) throw new VoidBatch(`cannot read ${s2.unreadable.slice(0, 5).join(', ')}`)
    const gone = await placePaths(run, plan, view, s2, out)
    await settlePacks(run, plan, view, s2, s2Clock, out)
    const unpacked = await unpackedObjects(home, out, [...gone.keys()])
    if (unpacked.length) throw new RoundFailed(`${unpacked[0]}: ${gone.get(unpacked[0])}`)
    const missing = await missingRefTips(home, out)
    if (missing.length) throw new RoundFailed(`git's ${missing.slice(0, 3).join(', ')}, which the batch does not hold`)
    return { files: out, dirs: momentDirs(view.names, s1, s2, out.keys(), placeOf(run.opts)), pinnedAt: view.pin.pinnedAt }
  } finally {
    await (worker as PinWorker | null)?.close().catch(() => {})
  }
}
