/**
 * Fold checkpoints: where a session's stream fold stood, so a daemon restart
 * resumes the fold instead of replaying the whole stream file.
 *
 * Why: every daemon start adopts each live CLI by folding its stream JSONL from
 * byte 0, twice (the snapshot fold and the background-task state), before the
 * daemon listens. On 2026-09-28 a 1.76 GB stream took 99s and the whole boot
 * 2.5 minutes; every local session was unreachable for that long and the
 * server, seeing no port file after 10s, kept starting daemons that could only
 * lose the instance lock. A deploy that changes daemon code restarts it, so
 * this happened on most deploy days.
 *
 * A checkpoint is `<stream>.jsonl.fold`:
 *   { v, epoch, boundary, tail, fold, task }
 * `boundary` is the fold's own `v` (the end of the last complete line folded),
 * `epoch` is the stream file's identity (dev:ino:birthtime, the daemon's
 * streamEpoch), and `tail` hashes the bytes just before `boundary`. A load
 * accepts it only while the file is the same incarnation, still reaches the
 * boundary, and holds the same bytes there, so resuming is exactly the full
 * fold: the fold is a pure reducer over an append-only file. Anything else
 * (another file, a rewrite, a torn or foreign checkpoint) reads as "no
 * checkpoint" and the caller folds from byte 0 as before.
 *
 * Written best effort, atomically (temp file + rename), for streams of at
 * least MIN_BYTES: at graceful shutdown, when a session dies, and periodically
 * while it grows. Never throws.
 *
 * A second file, `<stream>.jsonl.fold.next`, is written only by the NEW binary
 * of a daemon upgrade (`--prewarm-folds`) while the old daemon still serves. A
 * format change rejects every old checkpoint, and on 2026-10-26 that made the
 * new daemon fold 8.8 GB of live streams (one of 3.2 GB alone took 354s) before
 * it listened: 7 minutes with no local sessions. The old daemon's own shutdown
 * write goes to `.fold`, so it can never overwrite the prepared one. A load
 * reads both and takes the valid one that reaches further.
 *
 * Imported by daemon-standalone.ts (createFoldCheckpoint). The factory body references nothing at module scope but the pure stream-epoch helpers.
 */

import { sameStreamEpoch, streamEpochOf } from './stream-epoch-core.js'

/**
 * Checkpoint format, which also names the fold LOGIC that produced it. A
 * checkpoint holds the state the old foldLine/applyTaskEvent computed for its
 * prefix, so when that logic changes, old checkpoints must stop loading: bump
 * this (and FORMAT inside the factory, which cannot read module scope). A
 * ratchet in tests/providers/fold-checkpoint-core.test.ts pins the logic's text
 * to this number and fails until you decide.
 */
export const FOLD_CHECKPOINT_FORMAT = 8

export interface FoldCheckpointTaskState {
  tasks: Record<string, { t: number }>
  updatedAt: number
  recentTransitions: Array<{ t: number }>
}

export interface FoldCheckpointDeps {
  fs: typeof import('node:fs')
  createHash: typeof import('node:crypto').createHash
  pid: number
  log?: (level: 'info' | 'warn', msg: string, meta: Record<string, unknown>) => void
  /** Streams smaller than this fold fast enough; skip the write. */
  minBytes?: number
  /**
   * What a loaded fold becomes before the caller resumes from it: the daemon bounds the cron jobs
   * its stream's carry line names by that line (daemon-fold.ts boundCarriedCrons), so a date an
   * older daemon's checkpoint gave a carried job at first sight cannot outlive the job. `head`
   * reads the stream file's first line (null when there is none to read); `epoch` is the
   * checkpoint's stream identity (dev:ino:birthtimeMs). Run once per checkpoint: a checkpoint this
   * writer wrote is marked `adjusted` (its fold came through here or from byte 0), and one it
   * adjusted is written back so, marked, with the result (the next load reads no first line).
   * Absent: the fold as it was written, and no mark.
   */
  onLoad?: (fold: unknown, head: () => string | null, epoch: string) => unknown
}

export function createFoldCheckpoint(deps: FoldCheckpointDeps) {
  const fs = deps.fs
  const FORMAT = 8
  const TAIL_BYTES = 4096
  const MIN_BYTES = typeof deps.minBytes === 'number' ? deps.minBytes : 8 * 1024 * 1024
  const log = deps.log || function () {}

  /** At most this much of the file's start is read for its first line (a carry line is far shorter). */
  const HEAD_BYTES = 64 * 1024

  const pathFor = (jsonlPath: string): string => jsonlPath + '.fold'
  const nextPathFor = (jsonlPath: string): string => jsonlPath + '.fold.next'
  const epochOf = streamEpochOf

  function tailHash(fd: number, boundary: number): string {
    const len = Math.min(TAIL_BYTES, boundary)
    const buf = Buffer.alloc(len)
    let got = 0
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, boundary - len + got)
      if (n <= 0) break
      got += n
    }
    return deps.createHash('sha1').update(buf.subarray(0, got)).digest('hex') + ':' + got
  }

  /**
   * Persist where this fold stands. Returns true when a checkpoint was written.
   * `next` writes the upgrade's prepared checkpoint instead of the canonical one.
   */
  function write(
    jsonlPath: string, fold: { v: number }, task: unknown, expectedEpoch?: string | null, opts?: { next?: boolean },
  ): boolean {
    const boundary = fold && typeof fold.v === 'number' ? fold.v : 0
    if (!(boundary >= MIN_BYTES)) return false
    let fd: number
    // No stream file (retention removed a cold one): nothing to describe.
    try { fd = fs.openSync(jsonlPath, 'r') } catch { return false }
    const target = opts && opts.next ? nextPathFor(jsonlPath) : pathFor(jsonlPath)
    const tmp = target + '.tmp-' + deps.pid
    try {
      const st = fs.fstatSync(fd)
      const epoch = epochOf(st)
      // The fold must describe THIS file: a recreated stream restarts offsets at 0.
      if (expectedEpoch && !sameStreamEpoch(expectedEpoch, epoch)) return false
      if (st.size < boundary) return false
      const payload = JSON.stringify({ v: FORMAT, epoch, boundary, tail: tailHash(fd, boundary), fold, task, ...(deps.onLoad ? { adjusted: true } : {}) })
      fs.writeFileSync(tmp, payload, { mode: 0o600 })
      fs.renameSync(tmp, target)
      return true
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch { /* never written */ }
      log('warn', 'fold checkpoint write failed', { jsonlPath, error: (err as Error).message })
      return false
    } finally {
      try { fs.closeSync(fd) } catch { /* already closed */ }
    }
  }

  /**
   * The checkpoint for this stream file when it still describes it, else null.
   * Of the canonical and the prepared one, the valid one that reaches further.
   */
  function load<F extends { v: number }, T>(jsonlPath: string): { boundary: number; fold: F; task: T | null } | null {
    const main = loadFrom<F, T>(jsonlPath, pathFor(jsonlPath))
    const next = loadFrom<F, T>(jsonlPath, nextPathFor(jsonlPath))
    const ck = main && next ? (next.boundary > main.boundary ? next : main) : main || next
    if (!ck) return null
    let fold = ck.fold
    if (deps.onLoad && !ck.adjusted) {
      let read = false
      try {
        const out = deps.onLoad(fold, () => { read = true; return headLine(jsonlPath, ck.boundary) }, ck.epoch) as F
        // Only a fold of the same position: anything else is no fold of this checkpoint.
        if (out && typeof out === 'object' && out.v === ck.boundary) fold = out
      } catch { /* the fold as it was written */ }
      // Written back, marked, to the file it came from: the corrected dates hold at the next load
      // and no first line is read again. A failed write only means the next load does this again.
      if (fold !== ck.fold || read) write(jsonlPath, fold, ck.task, ck.epoch, { next: ck === next })
    }
    return { boundary: ck.boundary, fold, task: ck.task }
  }

  /** The stream file's first line, read within the folded bytes; null when it has none there. */
  function headLine(jsonlPath: string, boundary: number): string | null {
    let fd: number
    try { fd = fs.openSync(jsonlPath, 'r') } catch { return null }
    try {
      const buf = Buffer.alloc(Math.min(HEAD_BYTES, boundary))
      let got = 0
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, got)
        if (n <= 0) break
        got += n
      }
      const nl = buf.subarray(0, got).indexOf(10)
      return nl > 0 ? buf.subarray(0, nl).toString('utf-8') : null
    } catch {
      return null
    } finally {
      try { fs.closeSync(fd) } catch { /* already closed */ }
    }
  }

  function loadFrom<F extends { v: number }, T>(jsonlPath: string, ckPath: string): { boundary: number; fold: F; task: T | null; epoch: string; adjusted: boolean } | null {
    let raw: string
    try { raw = fs.readFileSync(ckPath, 'utf-8') } catch { return null }
    let fd: number | null = null
    try {
      const ck = JSON.parse(raw) as {
        v?: unknown; epoch?: unknown; boundary?: unknown; tail?: unknown; fold?: { v?: unknown }; task?: unknown; adjusted?: unknown
      }
      if (!ck || ck.v !== FORMAT || typeof ck.epoch !== 'string' || typeof ck.tail !== 'string') return null
      const boundary = ck.boundary
      if (typeof boundary !== 'number' || !Number.isSafeInteger(boundary) || boundary <= 0) return null
      if (!ck.fold || typeof ck.fold !== 'object' || ck.fold.v !== boundary) return null
      fd = fs.openSync(jsonlPath, 'r')
      const st = fs.fstatSync(fd)
      // The same file after a reboot (a new st.dev) keeps its checkpoint (stream-epoch-core.ts).
      if (!sameStreamEpoch(epochOf(st), ck.epoch) || st.size < boundary) return null
      if (tailHash(fd, boundary) !== ck.tail) {
        log('warn', 'fold checkpoint does not match its stream file; folding from the start', { jsonlPath, ckPath, boundary })
        return null
      }
      return { boundary, fold: ck.fold as F, task: ck.task && typeof ck.task === 'object' ? ck.task as T : null, epoch: ck.epoch, adjusted: ck.adjusted === true }
    } catch {
      return null
    } finally {
      if (fd !== null) { try { fs.closeSync(fd) } catch { /* already closed */ } }
    }
  }

  /**
   * A checkpoint's task state as a rebuild at `now` would produce it: a rebuild
   * stamps every task and transition with the rebuild time, so a resumed one
   * must too.
   */
  function restampTaskState<T extends FoldCheckpointTaskState>(task: T, now: number): T {
    for (const id of Object.keys(task.tasks || {})) task.tasks[id].t = now
    for (const tr of task.recentTransitions || []) tr.t = now
    task.updatedAt = Object.keys(task.tasks || {}).length > 0 ? now : 0
    return task
  }

  function discard(jsonlPath: string): void {
    try { fs.unlinkSync(pathFor(jsonlPath)) } catch { /* none */ }
    try { fs.unlinkSync(nextPathFor(jsonlPath)) } catch { /* none */ }
  }

  return { write, load, restampTaskState, discard, pathFor, nextPathFor, minBytes: MIN_BYTES }
}
