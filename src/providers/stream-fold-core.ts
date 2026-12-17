/**
 * Folding a session's whole stream file without holding the daemon's thread,
 * and starting a fresh file on a resume once the old one is too big.
 *
 * Why: a resume rebuilds the session's fold (the snapshot state) and its
 * background-task state from its stream file, from the newest valid fold
 * checkpoint or from byte 0. That ran synchronously, twice over the file, on
 * the daemon's one thread. On 2026-10-27 a resume of a 2.5 GB stream whose
 * checkpoint a format change had rejected held that thread for 214 s: every
 * local session, ping and snapshot waited. Now:
 *
 *   - `foldFile` reads the file once with async reads of CHUNK bytes, folds
 *     both states in the same pass (the steps of rebuildFoldStateFromJsonl and
 *     rebuildTaskStateFromJsonl), and gives the loop back after every chunk, so
 *     other commands run between chunks. It saves a checkpoint every
 *     PROGRESS_BYTES and at the end, so a fold that is cut short, and the next
 *     resume, start from there.
 *   - `rotateReason` says whether a resume should leave the old file once it
 *     is folded: at ROTATE_BYTES or more, and only when the session's Claude
 *     transcript exists (the conversation lives there; without it the stream
 *     file may be its only copy). The resume then starts a fresh file, the way
 *     a fresh spawn does: a new inode, so a new streamEpoch, which every
 *     consumer already reads as "offsets restarted" (the same path as a stream
 *     retention removed or a reboot wiped). So no stream file grows across
 *     resumes past the cap, and the next resume has a small file to read. An
 *     armed cron or a pending ScheduleWakeup is carried: the resumed CLI revives
 *     those from its transcript without a line in the new file, and the idle
 *     reapers read them from the fold, so the fresh file starts with one
 *     `walnut_fold_carry` system line naming them (daemon-fold.ts folds it).
 *     2026-10-31: the old rule kept such a file instead, and a session with two
 *     loops armed had a 2.6 GB stream file that grew from August on.
 *
 * Imported by daemon-standalone.ts (createStreamFold). The factory body references nothing at module scope but the pure stream-epoch helpers; every helper arrives through deps.
 */

import { streamEpochOf } from './stream-epoch-core.js'

export interface StreamFoldCheckpoint<F, T> {
  load(jsonlPath: string): { boundary: number; fold: F; task: T | null } | null
  write(jsonlPath: string, fold: F, task: T, expectedEpoch?: string | null): boolean
  restampTaskState(task: T, now: number): T
}

export interface StreamFoldDeps<F extends { v: number }, T> {
  fs: typeof import('node:fs')
  path: typeof import('node:path')
  foldLine: (state: F, line: string, v: number) => F
  initialFoldState: (v: number) => F
  /** daemon-fold.ts liveCronJobs: the jobs that can still fire, each with until when (`bornMs`: the stream file's birth). */
  liveCronJobs: (cronIds: Record<string, number> | undefined, nowMs: number, bornMs: number) => Record<string, number>
  emptyTaskState: () => T
  applyTaskEvent: (task: T, parsed: Record<string, unknown>, v: number, now: number) => unknown
  checkpoint: StreamFoldCheckpoint<F, T>
  /** Longest line the fold assembles (the tailer's carry cap). */
  maxLineBytes: number
  now: () => number
  log?: (level: 'info' | 'warn' | 'error', msg: string, meta: Record<string, unknown>) => void
  /** Bytes per read; each read gives the loop back (tests may shrink it). */
  chunkBytes?: number
  /** Save a checkpoint after this many folded bytes. */
  progressBytes?: number
  /** A resume starts a fresh file at this size or more (0 turns it off). */
  rotateBytes?: number
  /** The bounded in-order probe of fs-find-core.ts: a transcript looked for in every project folder. */
  firstInOrder: typeof import('./fs-find-core.js').firstInOrder
}

export interface StreamFoldResult<F, T> {
  fold: F
  task: T
  /** End of the last complete line folded: where the watcher starts. */
  boundary: number
  /** Where the fold began (a checkpoint's boundary, or 0). */
  from: number
  /** Boundary of the newest checkpoint written for this file, 0 when none. */
  checkpointV: number
  /** The caller's `aborted` said stop: the fold ends early (its progress is saved). */
  aborted: boolean
  ms: number
}

export interface StreamFoldOptions {
  /** Checked after every read; true ends the fold there. */
  aborted?: () => boolean
}

/** The fold fields that outlive a process (daemon-fold.ts FoldState). */
interface SpanningFold {
  v: number
  cronIds?: Record<string, number>
  wakeupAt?: number
}

export function createStreamFold<F extends SpanningFold, T>(deps: StreamFoldDeps<F, T>) {
  const fs = deps.fs
  const fsp = deps.fs.promises
  const CHUNK = deps.chunkBytes && deps.chunkBytes > 0 ? deps.chunkBytes : 256 * 1024
  const PROGRESS_BYTES = deps.progressBytes && deps.progressBytes > 0 ? deps.progressBytes : 256 * 1024 * 1024
  const ROTATE_BYTES = typeof deps.rotateBytes === 'number' && deps.rotateBytes >= 0 ? deps.rotateBytes : 256 * 1024 * 1024
  const TASK_MARKER = Buffer.from('"task_')
  const log = deps.log || function () {}

  /** Fold every complete line of the file into both states, from the best checkpoint. */
  async function foldFile(jsonlPath: string, now: number, opts?: StreamFoldOptions): Promise<StreamFoldResult<F, T>> {
    const t0 = deps.now()
    const aborted = (opts && opts.aborted) || function () { return false }
    const ck = deps.checkpoint.load(jsonlPath)
    // Both states resume from the checkpoint only together, so one pass serves both.
    const resume = ck && ck.task ? ck : null
    let fold = resume ? resume.fold : deps.initialFoldState(0)
    const task = resume && resume.task ? deps.checkpoint.restampTaskState(resume.task, now) : deps.emptyTaskState()
    const from = resume ? resume.boundary : 0
    let v = from
    let checkpointV = resume ? resume.boundary : 0
    let stopped = false
    let fh: import('node:fs/promises').FileHandle | null = null
    try {
      fh = await fsp.open(jsonlPath, 'r')
    } catch {
      return { fold: deps.initialFoldState(0), task: deps.emptyTaskState(), boundary: 0, from: 0, checkpointV: 0, aborted: false, ms: deps.now() - t0 }
    }
    const foldOne = (bytes: Buffer, lineEnd: number) => {
      const line = bytes.toString('utf-8')
      if (!line.trim()) return
      fold = deps.foldLine(fold, line, lineEnd)
      // Byte pre-filter first: almost no line is a task line.
      if (bytes.includes(TASK_MARKER) && line.includes('"task_')) {
        try { deps.applyTaskEvent(task, JSON.parse(line), lineEnd, now) } catch { /* not a task event */ }
      }
    }
    let epoch: string | null = null
    try {
      const st = await fh.stat()
      epoch = streamEpochOf(st)
      const buf = Buffer.alloc(CHUNK)
      let filePos = from
      // The line still being assembled, as copied pieces: a newline is looked
      // for only in new bytes, so a long line costs its length, not its square.
      let parts: Buffer[] = []
      let partsLen = 0
      let discardThroughNextNewline = false
      for (;;) {
        const { bytesRead: n } = await fh.read(buf, 0, CHUNK, filePos)
        if (n <= 0) break
        filePos += n
        const bytes = buf.subarray(0, n)
        let start = 0
        for (;;) {
          const nl = bytes.indexOf(10, start)
          if (nl === -1) break
          v += partsLen + (nl - start) + 1
          if (discardThroughNextNewline) discardThroughNextNewline = false
          else if (partsLen) foldOne(Buffer.concat([...parts, bytes.subarray(start, nl)]), v)
          else foldOne(bytes.subarray(start, nl), v)
          parts = []
          partsLen = 0
          start = nl + 1
        }
        if (start < n) {
          // Copy the torn tail: `buf` is reused by the next read.
          parts.push(Buffer.from(bytes.subarray(start)))
          partsLen += n - start
          if (partsLen > deps.maxLineBytes) {
            log('error', 'fold carry overflow, dropping oversized partial line', {
              jsonlPath, carryBytes: partsLen, cap: deps.maxLineBytes, filePos,
            })
            v = filePos
            parts = []
            partsLen = 0
            discardThroughNextNewline = true
          }
        }
        if (fold.v - checkpointV >= PROGRESS_BYTES && deps.checkpoint.write(jsonlPath, fold, task, epoch)) checkpointV = fold.v
        if (aborted()) { stopped = true; break }
      }
      // A trailing unterminated fragment stays unfolded: the watcher re-reads it.
    } catch (err) {
      // A partial fold is still monotone-safe: serve what we have.
      log('warn', 'stream fold read failed', { jsonlPath, error: (err as Error).message, boundary: v })
    } finally {
      try { await fh.close() } catch { /* already closed */ }
    }
    // Every fold ends on a complete line, so even a cut one is a valid checkpoint.
    if (fold.v > checkpointV && deps.checkpoint.write(jsonlPath, fold, task, epoch)) checkpointV = fold.v
    const ms = deps.now() - t0
    if (v - from >= PROGRESS_BYTES / 4 || stopped) log('info', 'stream folded', { jsonlPath, from, boundary: v, bytes: v - from, ms, aborted: stopped })
    return { fold, task, boundary: v, from, checkpointV, aborted: stopped, ms }
  }

  /** `<projects>/<any project>/<transcriptId>.jsonl` when it exists and holds anything, else null. */
  async function transcriptPathOf(projectsDirs: readonly string[], transcriptId: string): Promise<string | null> {
    if (!transcriptId) return null
    const name = transcriptId + '.jsonl'
    for (const dir of projectsDirs) {
      let slugs: string[]
      try { slugs = await fsp.readdir(dir) } catch { continue }
      // The first project in listing order holding it, up to the probe's window at once (in
      // series, 1,910 projects were 1,910 loop turns while a resume waited).
      const hit = await deps.firstInOrder(slugs, async (slug) => {
        const file = deps.path.join(dir, slug, name)
        const st = await fsp.stat(file).catch(() => null)
        return st && st.isFile() && st.size > 0 ? file : null
      })
      if (hit && 'value' in hit) return hit.value
    }
    return null
  }

  /** True when `<projects>/<any project>/<transcriptId>.jsonl` exists. */
  async function transcriptExists(projectsDirs: readonly string[], transcriptId: string): Promise<boolean> {
    return (await transcriptPathOf(projectsDirs, transcriptId)) !== null
  }

  /**
   * Why a resume should start a fresh stream file after folding this one,
   * or null to keep it. Call only once no process can write the file.
   */
  async function rotateReason(
    jsonlPath: string, transcriptId: string | null, projectsDirs: readonly string[], _fold: F,
  ): Promise<{ size: number } | null> {
    if (!ROTATE_BYTES || !transcriptId) return null
    let size: number
    try { size = (await fsp.stat(jsonlPath)).size } catch { return null }
    if (size < ROTATE_BYTES) return null
    // An armed cron or wakeup is not a reason to keep the file: rotate() carries it.
    if (!await transcriptExists(projectsDirs, transcriptId)) {
      log('info', 'stream rotation skipped', { jsonlPath, size, reason: 'no-transcript' })
      return null
    }
    return { size }
  }

  /**
   * The line a fresh file starts with, so its fold knows what the old one had
   * armed: the cron jobs that can still fire, with until when each can
   * (`cron_until`), and a wakeup still to fire. Null when nothing is armed. A
   * job of unknown end is dated as the old file's snapshot dates it: one its own
   * carry line named with no end from `bornMs`, the old file's birth (it was
   * created before that), never from now, so a rotation never restarts a job's
   * lifetime; any other from now (first sight).
   * No uuid and no session_id: history readers and the session's init handling
   * pass it by.
   */
  function carryLine(fold: F | null | undefined, bornMs = 0): string | null {
    if (!fold) return null
    const now = deps.now()
    const cronUntil = deps.liveCronJobs(fold.cronIds, now, bornMs)
    const cronIds = Object.keys(cronUntil)
    const wakeupAt = typeof fold.wakeupAt === 'number' && fold.wakeupAt > now ? fold.wakeupAt : 0
    if (cronIds.length === 0 && wakeupAt === 0) return null
    return JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: cronIds, ...(cronIds.length ? { cron_until: cronUntil } : {}), ...(wakeupAt ? { wakeup_at: wakeupAt } : {}) })
  }

  /**
   * Leave the old file and start a new one under the same name (a new inode),
   * holding only the carry line of `fold` when it armed anything. `sidecars`
   * are removed with it (checkpoints, compaction mark).
   */
  function rotate(jsonlPath: string, sidecars: readonly string[], fold?: F | null): boolean {
    // The old file's birth, which dates the jobs its own carry line named with no end.
    let bornMs = 0
    try { bornMs = Math.floor(fs.statSync(jsonlPath).birthtimeMs) } catch { /* unknown: dated from now */ }
    try { fs.unlinkSync(jsonlPath) } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log('warn', 'stream rotation failed', { jsonlPath, error: (err as Error).message })
        return false
      }
    }
    for (const f of sidecars) { try { fs.unlinkSync(f) } catch { /* none */ } }
    const carry = carryLine(fold, bornMs)
    try { fs.writeFileSync(jsonlPath, carry ? carry + '\n' : '', { mode: 0o600 }) } catch { /* the spawn's open creates it */ }
    if (carry) log('info', 'stream rotation carried armed work', { jsonlPath, carry })
    return true
  }

  return { foldFile, transcriptExists, transcriptPathOf, rotateReason, rotate, carryLine, rotateBytes: ROTATE_BYTES }
}
