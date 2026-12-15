/**
 * A cron job of unknown end keeps the date this daemon first gave it across a restart; one an older
 * daemon's carry line names with no end keeps the date its stream file's birth gives, checkpoint or
 * not (with a checkpoint: tests/providers/cron-carry-bound.test.ts).
 *
 * settleCronAges (daemon-fold.ts) dates such a job (an older daemon's fold holds `1` for every job)
 * where the daemon assembles a snapshot, with no new byte of stream: the checkpoint, keyed on the
 * fold's byte offset, would skip the write, and every restart would date the job again, so a job
 * that can no longer fire would be held for good once more. The daemon marks the checkpoint stale
 * when the settle changed anything (daemon-session-snapshot.ts, daemon-session-fold.ts
 * checkpointSessionFold). Real modules over a real stream file and checkpoint, clock moved by hand.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonSessionFold } from '../../src/providers/daemon-session-fold.js'
import { createDaemonSessionSnapshot } from '../../src/providers/daemon-session-snapshot.js'
import { foldLines, type FoldState } from '../../src/providers/daemon-fold.js'
import type { SessionData } from '../../src/providers/daemon-session-types.js'

const DAY = 24 * 3600_000
/** A recurring job's end: 7 days and a day for its final fire (the CLI's rule, written out). */
const RECURRING_END = 8 * DAY
const T1 = Date.parse('2026-12-14T12:00:00.000Z')

let dir = ''
afterEach(() => {
  vi.useRealTimers()
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})

function modules() {
  const epochOf = (s: { jsonlPath: string }) => { const st = fs.statSync(s.jsonlPath); return `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}` }
  const fold = createDaemonSessionFold({ daemonEnv: {} as never, readRegistry: () => ({}), streamEpochOf: (s) => epochOf(s), logMsg: () => {} })
  const snapshot = createDaemonSessionSnapshot({
    FOLD_REBUILD_CHUNK: fold.FOLD_REBUILD_CHUNK, SNAPSHOT_COALESCE_MS: 50, TAILER_CARRY_MAX: fold.TAILER_CARRY_MAX,
    sessions: new Map(), applyTaskEvent: fold.applyTaskEvent, setTimeout, clearTimeout, logMsg: () => {}, subscriberEvent: () => {},
  } as never)
  return { fold, snapshot }
}

function sessionOn(jsonlPath: string, foldState: FoldState, taskState: unknown, foldCheckpointV?: number, streamEpoch?: string): SessionData {
  return {
    jsonlPath, foldState, taskState, foldCheckpointV, state: 'running', pid: 4242, exitCode: null, pendingCtrl: null,
    subscribers: new Set(), ...(streamEpoch ? { streamEpoch } : {}),
  } as unknown as SessionData
}

describe('a dated cron job survives a restart with an unchanged stream', () => {
  it('the first sight\'s date is checkpointed, and the next daemon keeps it', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cron-settle-'))
    const jsonl = path.join(dir, 's.jsonl')
    // A stream whose job an older daemon folded from its create with no date (it stored `1` for every
    // job), and no carry line: nothing in the file bounds it, so first sight dates it. (A carried
    // job is bounded by its carry line instead: tests/providers/cron-carry-bound.test.ts.) Past the
    // checkpoint's minimum size, so it is checkpointed at all.
    const filler = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x'.repeat(500) } } }) + '\n'
    const content = filler.repeat(Math.ceil(9 * 1024 * 1024 / filler.length))
    fs.writeFileSync(jsonl, content)

    // The older daemon's checkpoint: the job as 1 (it folded every job so).
    const before = modules()
    const old = sessionOn(jsonl, { ...foldLines(content), cronIds: { 'job-old': 1 } }, before.fold.emptyTaskState())
    expect(old.foldState.cronIds).toEqual({ 'job-old': 1 })
    before.fold.checkpointSessionFold(old, true)
    expect(before.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ 'job-old': 1 })

    // This daemon starts from that checkpoint and first sees the job at T1.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T1)
    const first = modules()
    const ck1 = first.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)!
    const s1 = sessionOn(jsonl, ck1.fold, ck1.task, ck1.boundary)
    expect(first.snapshot.assembleSessionSnapshot(s1 as never).cronUntil).toBe(T1 + RECURRING_END)
    // Its periodic sweep (no growth since the checkpoint) writes the dated fold.
    first.fold.checkpointSessionFold(s1, false)
    expect(first.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ 'job-old': T1 + RECURRING_END })

    // A restart a day later, the stream unchanged: the job keeps its first date.
    vi.setSystemTime(T1 + DAY)
    const next = modules()
    const ck2 = next.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)!
    const s2 = sessionOn(jsonl, ck2.fold, ck2.task, ck2.boundary)
    expect(next.snapshot.assembleSessionSnapshot(s2 as never).cronUntil).toBe(T1 + RECURRING_END)
    // And once that end has passed, a restart finds nothing armed.
    vi.setSystemTime(T1 + RECURRING_END + 1)
    const last = modules()
    const ck3 = last.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)!
    expect(last.snapshot.assembleSessionSnapshot(sessionOn(jsonl, ck3.fold, ck3.task, ck3.boundary) as never).cronActive).toBe(false)
  })
})

describe('a small stream (no checkpoint) dates an older daemon\'s carried job from its birth', () => {
  it('a restart with the stream unchanged gives the same end', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cron-carry-'))
    const jsonl = path.join(dir, 's.jsonl')
    // Rotated by an older daemon two days before T1: its carry line names the job with no end.
    fs.writeFileSync(jsonl, JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['job-carried'] }) + '\n')
    const born = T1 - 2 * DAY
    // The stream file's identity as the daemon reads it from stat (dev:ino:birthtimeMs).
    const epoch = `16777220:4242:${born}`
    vi.useFakeTimers({ toFake: ['Date'] })
    const endAt = (now: number) => {
      vi.setSystemTime(now)
      const daemon = modules()
      // Too small for a checkpoint: every start folds the file from its first byte.
      expect(daemon.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)).toBeFalsy()
      const s = sessionOn(jsonl, foldLines(fs.readFileSync(jsonl, 'utf8')), daemon.fold.emptyTaskState(), undefined, epoch)
      const until = daemon.snapshot.assembleSessionSnapshot(s as never).cronUntil
      // Its sweep and its shutdown write no checkpoint of a stream this small.
      daemon.fold.checkpointSessionFold(s, true)
      return until
    }
    expect(endAt(T1)).toBe(born + RECURRING_END)
    expect(endAt(T1 + DAY)).toBe(born + RECURRING_END)
    expect(endAt(T1 + 5 * DAY + 3 * 3600_000)).toBe(born + RECURRING_END)
    // Past it, nothing: not a lifetime from each start.
    expect(endAt(born + RECURRING_END + 1)).toBeNull()
  })
})
