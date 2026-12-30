/**
 * A session's stream file on disk: the compaction of a stopped session's stream (its finished
 * turns' token deltas dropped once nothing wrote it for a while, the fold, task state and a
 * checkpoint re-seated on the new file), and the async stream fold with its rotation on resume
 * (a big file is folded without holding the thread, a huge one whose transcript exists starts
 * fresh), with the CLI's transcript dirs a rotation checks.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts), at the place this code
 * had in its body; Main runs the compaction sweep, and attach, resume and the transcript reads use
 * the async fold and the transcript dirs through what it returns. The code is the runtime's as it
 * was; deps carry the runtime's own names.
 */
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { datedCarryLine, foldLine, initialFoldState, liveCronJobs, streamBirthMs, type FoldState } from './daemon-fold.js'
import { createStreamCompact, type StreamCompactOptions } from './stream-compact-core.js'
import { createStreamCopies } from './stream-copies-core.js'
import { DEDUPE_SCAN_BYTES, eachInBatches } from './daemon-core.js'
import { sharedLoopBudget } from './loop-budget.js'
import { createStreamFold } from './stream-fold-core.js'
import { firstInOrder } from './fs-find-core.js'
import type { CliOwner } from './cli-owner-core.js'
import type { DaemonSessionGate } from './daemon-cron-controller.js'
import type { createFoldCheckpoint } from './fold-checkpoint-core.js'
import type { SessionData, TaskState } from './daemon-session-types.js'
import type { DaemonEnv, DaemonLog } from './daemon-module-deps.js'

export interface DaemonStreamCompactionDeps<W extends object> {
  daemonEnv: DaemonEnv
  HOME_DIR: string
  STREAMS_DIR: string
  /** The longest line a fold carries (daemon-session-fold.ts). */
  TAILER_CARRY_MAX: number
  TASK_LINE_MARKER: Buffer
  sessions: Map<string, SessionData<W>>
  /** A spawn of a sid waits for the swap of its stream file. */
  sessionStartGate: DaemonSessionGate
  foldCheckpoint: ReturnType<typeof createFoldCheckpoint>
  emptyTaskState: () => TaskState
  applyTaskEvent: (ts: TaskState, parsed: Record<string, unknown>, v: number, now: number) => boolean
  isProcessGroupAlive: (pgid: number) => boolean
  /** One CLI per session id (made further down, so asked on use). */
  cliOwner: Pick<CliOwner, 'holderOf'>
  /** The session snapshot (daemon-session-snapshot.ts; made further down). */
  streamEpochOf: (session: SessionData<W>) => string | null
  pushSnapshot: (sid: string, immediate: boolean) => void
  logMsg: DaemonLog
}

export function createDaemonStreamCompaction<W extends object>(deps: DaemonStreamCompactionDeps<W>) {
  const { daemonEnv, HOME_DIR, STREAMS_DIR, TAILER_CARRY_MAX, TASK_LINE_MARKER, sessions, sessionStartGate, foldCheckpoint, emptyTaskState, applyTaskEvent, isProcessGroupAlive, cliOwner, streamEpochOf, pushSnapshot, logMsg } = deps

  // ── Stream compaction (stream-compact-core.ts) ──
  // A stopped session's stream file loses the token deltas of its finished turns
  // (about 60% of its bytes), once nothing has written it for IDLE_MS. The copy is
  // folded as it is written, so the swap re-seats the fold, the task state and a
  // fresh checkpoint for the new file at once, and a later resume reads from the
  // checkpoint instead of folding the file again. One file at a time, smallest
  // first. Env overrides are TEST-ONLY.
  const STREAM_COMPACT_IDLE_MS = parseInt(daemonEnv.WALNUT_STREAM_COMPACT_IDLE_MS || '', 10) || 30 * 60_000
  const STREAM_COMPACT_SWEEP_MS = parseInt(daemonEnv.WALNUT_STREAM_COMPACT_SWEEP_MS || '', 10) || 10 * 60_000
  const streamCompact = createStreamCompact({
    fs, now: Date.now, pid: process.pid, maxLineBytes: TAILER_CARRY_MAX,
    minBytes: parseInt(daemonEnv.WALNUT_STREAM_COMPACT_MIN_BYTES || '', 10) || undefined,
    chunkBytes: parseInt(daemonEnv.WALNUT_STREAM_COMPACT_CHUNK || '', 10) || undefined,
    budget: sharedLoopBudget,
    log: (level, msg, meta) => logMsg(level, msg, meta),
  })
  let streamCompactRunning = false

  // ── The messages of a rested stream that its transcript holds (stream-copies-core.ts) ──
  // The stream files of the Mac grew by about 150 MB a day (2026-12-20 to 12-30, 4.8 GB), nearly all
  // of it in files written within two days, so the 90-day retention never met them. Once a stopped
  // session's file has rested for COPIES_IDLE_MS, its messages that the transcript holds word for
  // word go; the last COPIES_KEEP_TAIL bytes stay whole, twice what the delivery checks read of a
  // stream's end (daemon-core.ts DEDUPE_SCAN_BYTES). `count` only logs what would go. A look costs
  // about 20 ms of this loop a MB, so it takes turns (loop-budget.ts) and COPIES_LOOK_BYTES a
  // sweep, over the last file at most. Env: TEST-ONLY.
  const COPIES_MODE: 'count' | 'drop' = daemonEnv.WALNUT_STREAM_COPIES === 'drop' ? 'drop' : 'count'
  const COPIES_IDLE_MS = parseInt(daemonEnv.WALNUT_STREAM_COPIES_IDLE_MS || '', 10) || 2 * 60 * 60_000
  const copiesTailEnv = parseInt(daemonEnv.WALNUT_STREAM_COPIES_TAIL || '', 10)
  const COPIES_KEEP_TAIL = Number.isFinite(copiesTailEnv) ? copiesTailEnv : 2 * DEDUPE_SCAN_BYTES
  const streamCopies = createStreamCopies({ fs, createHash, maxLineBytes: TAILER_CARRY_MAX, foldLine, initialFoldState: () => initialFoldState(0), budget: sharedLoopBudget })
  const COPIES_LOOK_BYTES = 256 * 1024 * 1024
  const COPIES_RETRY_MS = 6 * 60 * 60_000
  /** How long daemon-standalone.ts keeps a stream file nobody writes (STREAM_RETENTION_MS). */
  const STREAM_KEPT_DAYS = 90
  let copiesLogged = ''
  /** Rested files that could not be looked at, by when to try again. */
  const notNow = new Map<string, number>()

  // ── Async stream fold + rotation on resume (stream-fold-core.ts) ──
  // A resume or a discovering attach folds the stream file without holding the
  // thread (2026-10-27: a 2.5 GB fold froze this daemon for 214 s), and a resume
  // of a file of STREAM_ROTATE_BYTES or more whose Claude transcript exists starts
  // a fresh file instead of reading it. The env override is TEST-ONLY.
  const streamRotateEnv = parseInt(daemonEnv.WALNUT_STREAM_ROTATE_BYTES || '', 10)
  const streamFold = createStreamFold<FoldState, TaskState>({
    fs, path, foldLine, initialFoldState, liveCronJobs, emptyTaskState, applyTaskEvent,
    checkpoint: foldCheckpoint, maxLineBytes: TAILER_CARRY_MAX, now: Date.now,
    log: (level, msg, meta) => logMsg(level, msg, meta),
    rotateBytes: Number.isFinite(streamRotateEnv) ? streamRotateEnv : undefined,
    firstInOrder,
  })
  /** The CLI's config dir, as every CLI this daemon spawns inherits it (host-local transcript readers). */
  const CLAUDE_CONFIG_HOME = daemonEnv.CLAUDE_CONFIG_DIR || path.join(HOME_DIR, '.claude')
  /** Where the CLI keeps transcripts; a rotation needs the session's to exist. */
  const CLAUDE_PROJECTS_DIRS = Array.from(new Set([
    path.join(CLAUDE_CONFIG_HOME, 'projects'),
    path.join(HOME_DIR, '.claude', 'projects'),
  ]))
  const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

  /** No process can write this stream file: the session is dead here and its group is gone. */
  function streamWriterGone(sid: string): boolean {
    const s = sessions.get(sid)
    if (s && (s.state !== 'dead' || (s.pid && isProcessGroupAlive(s.pid)))) return false
    try {
      const pid = parseInt(fs.readFileSync(path.join(STREAMS_DIR, sid + '.pgid'), 'utf-8').trim(), 10)
      if (Number.isInteger(pid) && pid > 1 && isProcessGroupAlive(pid)) return false
    } catch {}
    return true
  }

  async function compactIdleStreams(): Promise<void> {
    if (streamCompactRunning) return
    streamCompactRunning = true
    try {
      // The streams dir holds every session of the last 90 days: listed and stat'ed async, in
      // bounded batches that give the loop turns (daemon-core.ts eachInBatches), since this runtime
      // can share the web server's loop.
      let names: string[] = []
      try { names = await fs.promises.readdir(STREAMS_DIR) } catch { return }
      const now = Date.now()
      // Temp files a dead daemon left, and marks whose stream file is gone.
      streamCompact.sweepStale(STREAMS_DIR, pidAlive, names)
      const due: Array<{ sid: string; jsonlPath: string; size: number }> = []
      await eachInBatches(names.filter((f) => streamCompact.isStreamFile(f)), async (f) => {
        const sid = f.slice(0, -'.jsonl'.length)
        const jsonlPath = path.join(STREAMS_DIR, f)
        const st = await fs.promises.stat(jsonlPath)
        if (now - st.mtimeMs < STREAM_COMPACT_IDLE_MS) return
        if (!streamCompact.due(jsonlPath, st) || !streamWriterGone(sid)) return
        due.push({ sid, jsonlPath, size: st.size })
      })
      due.sort((a, b) => a.size - b.size)
      for (const c of due) await compactOneStream(c.sid, c.jsonlPath)
      await dropRestedCopies(names)
    } catch (err) {
      logMsg('warn', 'stream compaction sweep failed', { error: (err as Error).message })
    } finally {
      streamCompactRunning = false
    }
  }

  /** The days the CLI keeps a transcript it no longer writes (its own setting; 30 when it is not set), null when the setting cannot be read. */
  async function transcriptDays(): Promise<number | null> {
    try {
      const days = (JSON.parse(await fs.promises.readFile(path.join(CLAUDE_CONFIG_HOME, 'settings.json'), 'utf-8')) as { cleanupPeriodDays?: unknown }).cleanupPeriodDays
      return typeof days === 'number' && days >= 0 ? days : 30
    } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 30 : null }
  }

  /**
   * The rested streams' looks at their copies, the largest file first and COPIES_LOOK_BYTES a sweep,
   * then one line with what the dir holds, whenever that changed.
   */
  async function dropRestedCopies(names: readonly string[]): Promise<void> {
    const now = Date.now()
    const keptDays = await transcriptDays()
    // A transcript the CLI removes before the stream's own retention ends is no record to leave the
    // stream's words to: those hosts only count.
    const countOnly = COPIES_MODE === 'count' || keptDays === null || keptDays < STREAM_KEPT_DAYS
    const total = {
      files: 0, bytes: 0, smallFiles: 0, smallBytes: 0, busyFiles: 0, busyBytes: 0, restedFiles: 0, restedBytes: 0, restedDayBytes: 0,
      copyBytes: 0, copyDayBytes: 0, waitingFiles: 0, waitingBytes: 0, uncomparedFiles: 0, uncomparedBytes: 0,
    }
    const rested: Array<{ sid: string; jsonlPath: string; size: number }> = []
    await eachInBatches(names.filter((f) => streamCompact.isStreamFile(f)), async (f) => {
      const jsonlPath = path.join(STREAMS_DIR, f)
      const { size, mtimeMs } = await fs.promises.stat(jsonlPath)
      total.files++
      total.bytes += size
      const sid = f.slice(0, -'.jsonl'.length)
      if (size < streamCompact.minBytes) { total.smallFiles++; total.smallBytes += size; return }
      if (now - mtimeMs < COPIES_IDLE_MS || !streamWriterGone(sid)) { total.busyFiles++; total.busyBytes += size; return }
      rested.push({ sid, jsonlPath, size })
    })
    rested.sort((a, b) => b.size - a.size)
    let looked = 0
    for (const c of rested) {
      let st = await fs.promises.stat(c.jsonlPath).catch(() => null)
      if (!st) continue
      let waits = streamCompact.copiesDue(c.jsonlPath, st, countOnly)
      if (waits && looked < COPIES_LOOK_BYTES && now >= (notNow.get(c.sid) ?? 0)) {
        const took = await lookAtCopies(c.sid, c.jsonlPath, st.size, countOnly)
        looked += took.bytes
        // Not looked at (a CLI elsewhere holds it, no room, nothing to compare): not asked again at every sweep.
        if (took.refused) notNow.set(c.sid, Date.now() + COPIES_RETRY_MS)
        st = await fs.promises.stat(c.jsonlPath).catch(() => null)
        if (!st) continue
        waits = streamCompact.copiesDue(c.jsonlPath, st, countOnly)
      }
      const copyBytes = streamCompact.copyBytesCounted(c.jsonlPath, st) ?? 0
      const day = now - st.mtimeMs >= 24 * 60 * 60_000
      total.restedFiles++
      total.restedBytes += st.size
      total.copyBytes += copyBytes
      if (day) { total.restedDayBytes += st.size; total.copyDayBytes += copyBytes }
      if (waits && notNow.has(c.sid)) { total.uncomparedFiles++; total.uncomparedBytes += st.size } else if (waits) { total.waitingFiles++; total.waitingBytes += st.size }
    }
    const said = `${total.restedFiles}:${total.copyBytes}:${total.waitingFiles}:${Math.round(total.bytes / (256 * 1024 * 1024))}`
    if (total.files > 0 && said !== copiesLogged) {
      copiesLogged = said
      logMsg('info', 'stream files on disk', { mode: countOnly ? 'count' : 'drop', transcriptDays: keptDays, ...total })
    }
  }

  /** One file's look: `refused` when there was nothing to compare or no way to, `bytes` what was read for it. */
  async function lookAtCopies(sid: string, jsonlPath: string, size: number, countOnly: boolean): Promise<{ refused: boolean; bytes: number }> {
    // Asked before a transcript is read: neither changes with what it says.
    if (await cliOwner.holderOf(sid) || (!countOnly && !streamCompact.roomFor(jsonlPath, size))) return { refused: true, bytes: 0 }
    const transcript = await streamFold.transcriptPathOf(CLAUDE_PROJECTS_DIRS, sid)
    if (!transcript) return { refused: true, bytes: 0 }
    const files = await streamCopies.filesOf(transcript)
    const was = await Promise.all(files.map((f) => fs.promises.stat(f).catch(() => null)))
    let aborted = false
    const held = await streamCopies.readTranscripts(files, () => (aborted = !streamWriterGone(sid)))
    const bytes = was.reduce((n, st) => n + (st?.size ?? 0), 0)
    if (aborted) return { refused: false, bytes }
    if (!held || held.size === 0) return { refused: true, bytes }
    const judge = streamCopies.judgeOf(held)
    await compactOneStream(sid, jsonlPath, {
      judge: judge.judge, keepTailBytes: COPIES_KEEP_TAIL, countOnly,
      // The record the lines are left to: each file still there, the same one, and no shorter.
      stillHeld: () => files.every((f, i) => { try { const st = fs.statSync(f); return !!was[i] && st.ino === was[i]!.ino && st.size >= was[i]!.size } catch { return false } }),
    })
    if (judge.longBytes() > 0) logMsg('info', 'stream copies: lines too long to compare stay', { sid, bytes: judge.longBytes() })
    return { refused: false, bytes: bytes + size }
  }

  async function compactOneStream(sid: string, jsonlPath: string, copies?: NonNullable<StreamCompactOptions['copies']> & { stillHeld: () => boolean }): Promise<void> {
    // A CLI this daemon does not know (no registry entry, no .pgid) may still
    // hold the file: the owner record and the process table say so.
    if (await cliOwner.holderOf(sid)) {
      logMsg('info', 'stream compaction skipped', { sid, reason: 'live-elsewhere' })
      return
    }
    const t0 = Date.now()
    let fold = initialFoldState(0)
    const task = emptyTaskState()
    const prepared = await streamCompact.compact(jsonlPath, {
      aborted: () => !streamWriterGone(sid),
      minDropBytes: streamCompact.minBytes / 4,
      ...(copies ? { copies } : {}),
      // An older daemon's carry line names its jobs with no end, dated from the birth of the file it
      // opened: the copy, born now, carries them dated from that birth instead.
      rewriteFirstLine: (line, epoch) => datedCarryLine(line, streamBirthMs(epoch)),
      // The same steps as rebuildFoldStateFromJsonl and rebuildTaskStateFromJsonl.
      onKeptLine: (buf, v) => {
        const line = buf.toString('utf-8')
        if (line.trim()) fold = foldLine(fold, line, v)
        if (buf.includes(TASK_LINE_MARKER) && line.includes('"task_')) {
          try { applyTaskEvent(task, JSON.parse(line), v, t0) } catch {}
        }
      },
    })
    if ('skipped' in prepared) {
      if (prepared.skipped === 'aborted' || prepared.skipped === 'line-too-long') logMsg('info', 'stream compaction skipped', { sid, reason: prepared.skipped })
      return
    }
    // The swap runs in the start gate: a spawn of this sid waits for it, and a
    // spawn that won the race leaves a changed file or a live session behind.
    await sessionStartGate.run(sid, async () => {
      if (!streamWriterGone(sid) || (copies && !copies.stillHeld()) || !streamCompact.commit(jsonlPath, prepared)) {
        streamCompact.discard(jsonlPath)
        logMsg('info', 'stream compaction skipped', { sid, reason: 'changed' })
        return
      }
      // A new inode: every offset restarted, so re-seat what the daemon holds.
      foldCheckpoint.discard(jsonlPath)
      const s = sessions.get(sid)
      if (s && s.jsonlPath === jsonlPath) {
        s.foldState = fold
        s.taskState = task
        const now = fs.statSync(jsonlPath)
        s.rewrittenFrom = streamCompact.rewrittenFrom(jsonlPath, now)
        s.rewrittenEarlier = streamCompact.rewrittenEarlier(jsonlPath, now)
        s.streamEpoch = null
        s.offset = fold.v
        if (s.watcher) s.watcher.offset = fold.v
        s.lastPushedSnapshot = null
        s.foldCheckpointV = foldCheckpoint.write(jsonlPath, fold, task, streamEpochOf(s)) ? fold.v : 0
        pushSnapshot(sid, true)
      } else {
        foldCheckpoint.write(jsonlPath, fold, task, null)
      }
      logMsg('info', 'stream compacted', {
        sid, before: prepared.size, after: prepared.after, droppedBytes: prepared.droppedBytes,
        droppedLines: prepared.droppedLines, ...(copies ? { copyBytes: prepared.copyBytes } : {}), ms: Date.now() - t0,
      })
    })
  }

  return { STREAM_COMPACT_IDLE_MS, STREAM_COMPACT_SWEEP_MS, streamCompact, streamFold, CLAUDE_CONFIG_HOME, CLAUDE_PROJECTS_DIRS, pidAlive, streamWriterGone, compactIdleStreams }
}
