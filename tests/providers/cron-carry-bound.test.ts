/**
 * A cron job a rotated stream file's carry line names is never held past what that line bounds:
 * the carried end it names, or, when an older daemon wrote it with no end, one recurring lifetime
 * after the file's birth (the job was created before the rotation, and the CLI revives a job on
 * `--resume` with its original createdAt, only within that lifetime). No restart, resume, rotation
 * or checkpoint dates such a job from now, and a date an earlier version gave it from now is cut
 * back at the next load.
 *
 * 2026-12-15: a stream born 10 days before held one carry line, written by an older daemon, naming a
 * job last created 3.5 months earlier with no end. That daemon's checkpoint held the job as `1`, the
 * fold logic of 2026-12-14 read that as a job of unknown age, and the daemon that took the checkpoint
 * at the session's resume dated it at first sight: 8 days from the resume, so a session with no live
 * loop was held past its 15-minute idle exit with the 7-day cron timeout. Real modules over a real
 * stream file and checkpoint; the clock is moved by hand, relative to the file's real birth.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createDaemonSessionFold } from '../../src/providers/daemon-session-fold.js'
import { createDaemonSessionSnapshot } from '../../src/providers/daemon-session-snapshot.js'
import { createFoldCheckpoint } from '../../src/providers/fold-checkpoint-core.js'
import { createStreamFold } from '../../src/providers/stream-fold-core.js'
import { createStreamCompact } from '../../src/providers/stream-compact-core.js'
import { firstInOrder } from '../../src/providers/fs-find-core.js'
import { boundCarriedCrons, datedCarryLine, foldLine, foldLines, initialFoldState, liveCronJobs, streamBirthMs, type FoldState } from '../../src/providers/daemon-fold.js'
import type { SessionData, TaskState } from '../../src/providers/daemon-session-types.js'

const DAY = 24 * 3600_000
/** A recurring job's end: 7 days and a day for its final fire (the CLI's rule, written out). */
const RECURRING_END = 8 * DAY
const JOB = 'job-carried'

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
  // The resume's fold of the whole file (stream-fold-core.ts), from the daemon's own checkpoints.
  const streamFold = createStreamFold<FoldState, TaskState>({
    fs, path, foldLine, initialFoldState, liveCronJobs, emptyTaskState: fold.emptyTaskState, applyTaskEvent: fold.applyTaskEvent,
    checkpoint: fold.foldCheckpoint, maxLineBytes: fold.TAILER_CARRY_MAX, now: Date.now, firstInOrder,
  })
  return { fold, snapshot, streamFold }
}

function sessionOn(jsonlPath: string, foldState: FoldState, taskState: unknown, foldCheckpointV?: number): SessionData {
  return {
    jsonlPath, foldState, taskState, foldCheckpointV, state: 'running', pid: 4242, exitCode: null, pendingCtrl: null,
    subscribers: new Set(),
  } as unknown as SessionData
}

const carry = (ids: string[], until?: Record<string, number>) =>
  JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ids, ...(until ? { cron_until: until } : {}) }) + '\n'

/** A stream file that starts with `head` and holds a long conversation after it (past the
 *  checkpoint's minimum size), with its real birth. */
function streamFile(head: string): { jsonl: string; content: string; born: number } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cron-carry-bound-'))
  const jsonl = path.join(dir, 's.jsonl')
  const filler = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x'.repeat(500) } } }) + '\n'
  const content = head + filler.repeat(Math.ceil(9 * 1024 * 1024 / filler.length))
  fs.writeFileSync(jsonl, content)
  const born = Math.floor(fs.statSync(jsonl).birthtimeMs)
  expect(born, 'this file system keeps no birth time').toBeGreaterThan(Date.parse('2001-01-01T00:00:00Z'))
  return { jsonl, content, born }
}

/** What an earlier daemon (one with no load hook, so no `adjusted` mark) checkpointed for this
 *  stream: its fold with `cronIds` as given. */
function checkpointWith(jsonl: string, content: string, cronIds: Record<string, number>): void {
  const older = createFoldCheckpoint({ fs, createHash: crypto.createHash, pid: 1 })
  expect(older.write(jsonl, { ...foldLines(content), cronIds }, modules().fold.emptyTaskState(), null)).toBe(true)
  // As it lies on disk.
  const raw = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8')) as { fold: FoldState; adjusted?: boolean }
  expect(raw.fold.cronIds).toEqual(cronIds)
  expect(raw.adjusted).toBeUndefined()
}

describe('the carried job of a stream an older daemon rotated (the 2026-12-15 sequence)', () => {
  it('an older daemon\'s checkpoint, a restart and a resume 9.5 days after the stream\'s birth: nothing is armed', async () => {
    const { jsonl, content, born } = streamFile(carry([JOB]))
    // The older daemon folded the carry line as `1`, as it folded every job.
    checkpointWith(jsonl, content, { [JOB]: 1 })

    // A new daemon resumes the session 9.5 days after the stream's birth.
    vi.useFakeTimers({ toFake: ['Date'] })
    const resumeAt = born + 9.5 * DAY
    vi.setSystemTime(resumeAt)
    const daemon = modules()
    const resumed = await daemon.streamFold.foldFile(jsonl, resumeAt)
    expect(resumed.from, 'the resume starts from the checkpoint').toBeGreaterThan(0)
    // Bounded by the carry line at the load: the job ended 8 days after the stream's birth.
    expect(resumed.fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    const s = sessionOn(jsonl, resumed.fold, resumed.task, resumed.checkpointV)
    const snap = daemon.snapshot.assembleSessionSnapshot(s as never)
    expect(snap.cronActive).toBe(false)
    expect(snap.cronJobs).toBeNull()
    // The settle dropped it, and the periodic sweep writes that down.
    expect(s.foldState.cronIds).toEqual({})
    daemon.fold.checkpointSessionFold(s, false)

    // Every later restart and cold read finds nothing armed either.
    vi.setSystemTime(resumeAt + DAY)
    const next = modules()
    expect(next.fold.foldCheckpoint.load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({})
    expect(next.fold.rebuildFoldStateFromJsonl(jsonl).state.cronIds).toEqual({})
  })

  it('a date an earlier version gave the job at first sight is cut back to the stream\'s birth and a lifetime', () => {
    const { jsonl, content, born } = streamFile(carry([JOB]))
    // The version of 2026-12-14 dated it at the resume, 9.5 days after the birth, for 8 days more.
    const firstSight = born + 9.5 * DAY
    checkpointWith(jsonl, content, { [JOB]: firstSight + RECURRING_END })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(firstSight + 2 * 3600_000)
    const daemon = modules()
    const ck = daemon.fold.foldCheckpoint.load<FoldState, TaskState>(jsonl)!
    expect(ck.fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    const snap = daemon.snapshot.assembleSessionSnapshot(sessionOn(jsonl, ck.fold, ck.task, ck.boundary) as never)
    expect(snap.cronActive).toBe(false)
    // The getState cold read and the prewarm read the same checkpoint the same way.
    expect(daemon.fold.rebuildFoldStateFromJsonl(jsonl).state.cronIds).toEqual({ [JOB]: born + RECURRING_END })
  })

  it('a carried job still inside its lifetime keeps it: a live loop is not cut short', () => {
    const { jsonl, content, born } = streamFile(carry([JOB]))
    checkpointWith(jsonl, content, { [JOB]: 1 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(born + 2 * DAY)
    const daemon = modules()
    const ck = daemon.fold.foldCheckpoint.load<FoldState, TaskState>(jsonl)!
    const snap = daemon.snapshot.assembleSessionSnapshot(sessionOn(jsonl, ck.fold, ck.task, ck.boundary) as never)
    expect(snap.cronUntil).toBe(born + RECURRING_END)
  })
})

describe('the bound is the carry line\'s, and only downward', () => {
  it('a dated carry bounds its job; a job the line does not name keeps its own date', () => {
    const now = Date.now()
    const carriedEnd = now + 2 * DAY
    const { jsonl, content } = streamFile(carry(['a'], { a: carriedEnd }))
    // `a` dated too late (first sight), `b` created in this file after the rotation.
    checkpointWith(jsonl, content, { a: now + RECURRING_END, b: now + 5 * DAY })
    expect(modules().fold.foldCheckpoint.load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ a: carriedEnd, b: now + 5 * DAY })
  })

  it('never lengthens a job, and leaves a stream with no carry line as it is', () => {
    const born = Date.parse('2026-12-05T18:44:02.000Z')
    const early = born + DAY
    const state = { ...initialFoldState(10), cronIds: { a: early, b: 1 } }
    const head = carry(['a', 'b']).trim()
    expect(boundCarriedCrons(state, () => head, born).cronIds).toEqual({ a: early, b: born + RECURRING_END })
    // No birth known: an undated job keeps the carry's own mark, which the settle dates.
    expect(boundCarriedCrons(state, () => head, 0).cronIds).toEqual({ a: early, b: 3 })
    const plain = { ...initialFoldState(10), cronIds: { a: Date.now() + 5 * DAY } }
    expect(boundCarriedCrons(plain, () => JSON.stringify({ type: 'system', subtype: 'init' }), born)).toBe(plain)
    expect(boundCarriedCrons(plain, () => null, born)).toBe(plain)
    expect(boundCarriedCrons(plain, () => '{torn', born)).toBe(plain)
    // No job: the file's head is not read at all.
    expect(boundCarriedCrons(initialFoldState(10), () => { throw new Error('read') }, born).cronIds).toEqual({})
  })

  it('a checkpoint it corrected is written back, marked, and its next load reads no first line', () => {
    const { jsonl, content, born } = streamFile(carry([JOB]))
    checkpointWith(jsonl, content, { [JOB]: born + 20 * DAY })
    let heads = 0
    const make = () => createFoldCheckpoint({
      fs, createHash: crypto.createHash, pid: 1,
      onLoad: (fold, head, epoch) => boundCarriedCrons(fold as FoldState, () => { heads++; return head() }, streamBirthMs(epoch)),
    })
    expect(make().load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    expect(heads).toBe(1)
    const raw = JSON.parse(fs.readFileSync(jsonl + '.fold', 'utf8')) as { adjusted?: boolean; fold: FoldState }
    expect(raw.adjusted).toBe(true)
    expect(raw.fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    expect(make().load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    expect(heads).toBe(1)
  })

  it('a checkpoint without the hook loads as written (the hook is the daemon\'s, fold-checkpoint-core is generic)', () => {
    const { jsonl, content } = streamFile(carry([JOB]))
    checkpointWith(jsonl, content, { [JOB]: 1 })
    const bare = createFoldCheckpoint({ fs, createHash: crypto.createHash, pid: 1 })
    expect(bare.load<FoldState, unknown>(jsonl)?.fold.cronIds).toEqual({ [JOB]: 1 })
  })
})

describe('a rotation never restarts a carried job\'s lifetime', () => {
  it('a job the old file\'s own carry named with no end is carried until the old file\'s birth and a lifetime', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cron-carry-rotate-'))
    const file = path.join(dir, 's.jsonl')
    fs.writeFileSync(file, carry([JOB]) + 'y'.repeat(2000) + '\n')
    const born = Math.floor(fs.statSync(file).birthtimeMs)
    expect(born, 'this file system keeps no birth time').toBeGreaterThan(Date.parse('2001-01-01T00:00:00Z'))
    let clock = born + 2 * DAY
    const checkpoint = createFoldCheckpoint({ fs, createHash: crypto.createHash, pid: 1, minBytes: 1 })
    const sf = createStreamFold<FoldState, TaskState>({
      fs, path, foldLine, initialFoldState, liveCronJobs, emptyTaskState: () => ({}) as TaskState, applyTaskEvent: () => false,
      checkpoint, maxLineBytes: 1024 * 1024, now: () => clock, firstInOrder,
    })
    // The old file's fold from its first byte: the carried job as the carry's mark, and one of unknown end.
    const fold = { ...foldLines(fs.readFileSync(file, 'utf8')), cronIds: { [JOB]: 3, other: 1 } }
    expect(sf.rotate(file, [], fold)).toBe(true)
    const carried = JSON.parse(fs.readFileSync(file, 'utf8').trim()) as { cron_until: Record<string, number> }
    expect(carried.cron_until).toEqual({ [JOB]: born + RECURRING_END, other: clock + RECURRING_END })

    // Past the old file's birth and a lifetime, the carried job is not carried at all.
    fs.writeFileSync(file, carry([JOB]) + 'y'.repeat(2000) + '\n')
    const born2 = Math.floor(fs.statSync(file).birthtimeMs)
    clock = born2 + 9 * DAY
    expect(sf.rotate(file, [], { ...fold, cronIds: { [JOB]: 3 } })).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('')
  })
})

describe('a compaction never restarts a carried job\'s lifetime', () => {
  const L = (o: unknown) => JSON.stringify(o) + '\n'
  const turn = L({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'x'.repeat(200) } } }).repeat(50)
    + L({ duration_api_ms: 10, stop_reason: 'end_turn', session_id: 's', type: 'result', subtype: 'success', is_error: false, num_turns: 1 })
  const compactor = () => createStreamCompact({ fs, now: Date.now, pid: process.pid, minBytes: 0, reserveBytes: 0, maxLineBytes: 1024 * 1024 })
  /** Compacts `file` with the daemon's rewrite (daemon-stream-compaction.ts) and folds the copy as it goes. */
  async function compactWithFold(file: string): Promise<{ first: string; fold: FoldState }> {
    const sc = compactor()
    let fold = initialFoldState(0)
    const prepared = await sc.compact(file, {
      rewriteFirstLine: (line, epoch) => datedCarryLine(line, streamBirthMs(epoch)),
      onKeptLine: (buf, v) => { fold = foldLine(fold, buf.toString('utf-8'), v) },
    })
    expect('skipped' in prepared, JSON.stringify(prepared)).toBe(false)
    expect(sc.commit(file, prepared as never)).toBe(true)
    return { first: fs.readFileSync(file, 'utf8').split('\n')[0], fold }
  }

  it('an older daemon\'s undated carry is dated from the original file\'s birth, in the copy and its fold', async () => {
    const { jsonl, born } = streamFile(carry([JOB]) + turn)
    const { first, fold } = await compactWithFold(jsonl)
    expect(JSON.parse(first).cron_until).toEqual({ [JOB]: born + RECURRING_END })
    // The copy is born later; its fold still ends the job at the original's birth and a lifetime.
    expect(fold.cronIds).toEqual({ [JOB]: born + RECURRING_END })
    // Even judged against a much later birth (the copy's), nothing is live past that end.
    expect(liveCronJobs(fold.cronIds, born + 9 * DAY, born + 5 * DAY)).toEqual({})
  })

  it('a file an earlier compaction wrote dates from the file that one replaced (its mark)', async () => {
    const { jsonl } = streamFile(carry([JOB]) + turn)
    const st = fs.statSync(jsonl)
    const original = Math.floor(st.birthtimeMs) - 5 * DAY
    // An older daemon's compaction output, which kept the undated line: its mark names what it replaced.
    fs.writeFileSync(jsonl + '.compact', JSON.stringify({ dev: st.dev, ino: st.ino, birthtimeMs: st.birthtimeMs, size: st.size, from: `${st.dev}:9:${original}` }))
    const { first } = await compactWithFold(jsonl)
    expect(JSON.parse(first).cron_until).toEqual({ [JOB]: original + RECURRING_END })
  })

  it('a dated carry keeps its bytes, and so never lengthens', async () => {
    const end = Date.now() + 2 * DAY
    const line = carry([JOB], { [JOB]: end })
    const { jsonl } = streamFile(line + turn)
    const { first } = await compactWithFold(jsonl)
    expect(first + '\n').toBe(line)
    expect(datedCarryLine(line.trim(), Date.now() - 30 * DAY)).toBeNull()
    expect(datedCarryLine(JSON.stringify({ type: 'system', subtype: 'init' }), Date.now())).toBeNull()
  })
})
