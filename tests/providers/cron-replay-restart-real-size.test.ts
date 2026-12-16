/**
 * A process manager's restart reads no session stream again for its cron metadata, on the streams
 * of a busy dev host (tests/helpers/cron-replay-streams.ts: 48 live sessions, 858 MB between each
 * process's first byte and its file's end).
 *
 * 2026-12-15, that host's server restarted with its process manager inside it: for 19 s from the
 * start the cron metadata replay (src/providers/daemon-cron-replay.ts, the reader of
 * daemon-cron-metadata.ts, started by daemon-session-tailer.ts) was on the loop thread 6.2 s while
 * the file pool took 814 MB from storage, the same seconds in which the start read its own
 * stores. The replay read every adopted session's stream from its process's first byte at every
 * start: the tracker's state lived in memory only, and nothing said how far it had read.
 *
 * This file on the code of that day, on the code that read in turns of 1 MB reads, and on the
 * code that keeps cursors, in turn, four times (2026-12-15, load 130 to 220 on 48 cores), a restart:
 *   that day    844.0 MB read from storage, 2.65 to 3.82 s of the loop thread, longest turn 14 to 17 ms
 *   in turns    847.4 MB read (843.9 from storage), 2.20 to 2.68 s, longest turn 21 to 34 ms
 *   cursors     nothing read, 10 to 16 ms, longest turn 4 to 6 ms
 * and the first start of the three (every stream read once): 2.94 to 3.50 s, 2.08 to 2.69 s and
 * 1.89 to 2.22 s of the loop thread; longest turn 15.5 to 16.6, 20.7 to 25.5 and 16.2 to 18.0 ms.
 *
 * Here, on the real tracker and the real tailer over made-up streams of that size:
 *   - the first start of a build that keeps cursors (the registry it finds has none) reads every
 *     stream once and holds the loop no longer than the budget in any turn;
 *   - a stop's keep of every session's cursor (each one moved, as after hours of tailing) is one
 *     turn of the loop within the budget, in memory: it opens no stream (the registry write that
 *     follows is the one a stop always made);
 *   - a restart after it reads nothing of a stream again and says the same of every session;
 *   - a restart after sessions wrote on reads what they wrote, no more;
 *   - a first start reads no more than the start's allowance before the start hold ends;
 *   - a start that found no registry reads by time the streams whose fold saw a job armed, and the
 *     restart after it reads none of them again.
 * Each start's numbers are printed (loop CPU, longest turn, bytes read, bytes fetched from storage
 * with the files out of the OS cache), so the same file run on an older build says what it did.
 *
 * Linux only, as the other real-size guards (the thread CPU clock, the OS cache).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LOOP_SQLITE_BUDGET_MS } from '../../src/core/sqlite-loop-budget.js'
import { evictFromOsCache } from '../helpers/real-size-home.js'
import { threadCpuIsPrecise, threadCpuMs } from '../helpers/thread-cpu.js'
import { appendTail, countReads, loopDuring, processReads, replayDaemon, writeReplayStreams, type ReplayStream } from '../helpers/cron-replay-streams.js'

const MB = 1024 * 1024
/** The start's allowance, as daemon-cron-replay.ts has it (REPLAY_START_BYTES): named here so the file runs on a build without it. */
const START_BYTES = 32 * MB
/**
 * What a read stream hands over past a turn's stop: the replay reads a stream in turns of 64 MB
 * (REPLAY_TURN_BYTES) of 1 MB chunks, and a turn that stops on a line inside a chunk leaves the
 * chunk's rest to be read again by the next. Four streams here are longer than a turn.
 */
const TURN_SLACK_BYTES = 8 * MB
const STARTED_AT = Date.now() - 3_600_000
let dir = ''
let streams: ReplayStream[] = []

beforeAll(() => {
  if (process.platform !== 'linux') return
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cron-replay-'))
  streams = writeReplayStreams(dir, STARTED_AT)
}, 600_000)

afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

interface Start { label: string; cpuMs: number; longestTurnMs: number; turns: number; wallMs: number; bytes: number; reads: number; storageMb: number | null; failed: number }

/** One start of a process manager over the streams, measured: `hold` as the tailer has it unless given. */
async function start(label: string, registry: Parameters<typeof replayDaemon>[0]['registry'], holdMs?: number) {
  const cold = await evictFromOsCache(streams.map((s) => s.file))
  const daemon = replayDaemon({ streams, startedAt: STARTED_AT, registry, ...(holdMs === undefined ? {} : { holdMs }) })
  const counter = countReads(dir)
  const io = processReads()
  try {
    const loop = await loopDuring(daemon.start, daemon.loaded)
    const measured: Start = {
      label, ...loop, bytes: counter.bytes, reads: counter.reads,
      storageMb: cold ? (processReads().storage - io.storage) / MB : null,
      failed: daemon.logs.filter((l) => l.msg === 'cron metadata replay failed').length,
    }
    return { daemon, measured }
  } finally { counter.undo() }
}

const line = (s: Start): string => `[cron replay] ${s.label}: loop CPU ${s.cpuMs.toFixed(0)} ms, longest turn ${s.longestTurnMs.toFixed(1)} ms of ${s.turns}, `
  + `read ${(s.bytes / MB).toFixed(1)} MB in ${s.reads} reads, from storage ${s.storageMb === null ? 'not known (the files stay cached here)' : s.storageMb.toFixed(1) + ' MB'}, `
  + `wall ${s.wallMs.toFixed(0)} ms, replays failed ${s.failed}`

describe.skipIf(process.platform !== 'linux')('the cron metadata reader when a process manager restarts, on a busy dev host\'s streams', () => {
  // Run once, whatever --retry the run was given.
  it.runIf(threadCpuIsPrecise)('reads each stream once, a turn\'s worth at a time, and after that only what sessions wrote since', { timeout: 1_200_000, retry: 0 }, async () => {
    const own = streams.reduce((sum, s) => sum + s.size - s.origin, 0)
    const registryFile = path.join(dir, 'sessions.json')
    const report: string[] = [`[cron replay] ${streams.length} sessions, ${(own / MB).toFixed(1)} MB of their processes' own output`]

    // The first start of this build: the registry the build before left names each process's first byte and no cursor.
    const first = await start('first start (no cursor kept yet)', 'spawn', 0)
    report.push(line(first.measured))
    const said = first.daemon.said()
    // Its stop's keep, measured where every session's cursor has to move (the start kept some when
    // its replays ended: those are let go first, and the keep puts each back where it was): one go
    // on the loop thread. A build without cursors keeps none.
    const alreadyKept = [...first.daemon.sessions.values()].filter((s) => s.cronMetadataCursor !== undefined).length
    for (const s of first.daemon.sessions.values()) s.cronMetadataCursor = undefined
    const keepReads = countReads(dir)
    const keepFrom = threadCpuMs()!
    try { first.daemon.tailer.saveCronCursors?.() } finally { keepReads.undo() }
    const keepMs = threadCpuMs()! - keepFrom
    const keepOpens = keepReads.asked
    const kept = [...first.daemon.sessions.values()].filter((s) => s.cronMetadataCursor !== undefined).length
    report.push(`[cron replay] a stop's keep of ${kept} cursors (${alreadyKept} of them the start had kept at its replays' end): ${keepMs.toFixed(1)} ms of the loop thread, ${keepOpens} streams opened`)
    const registry = first.daemon.stop(registryFile)

    // A restart: the sessions adopted from that registry, the start hold as the tailer has it.
    const again = await start('restart', registry)
    report.push(line(again.measured))
    const saidAgain = again.daemon.said()
    const registryAgain = again.daemon.stop(registryFile)

    // A restart after six sessions wrote on (one of them deleted its job).
    const wrote = [0, 1, 6, 20, 27, 40].map((i) => appendTail(streams[i]!, STARTED_AT)).reduce((a, b) => a + b, 0)
    const later = await start('restart after sessions wrote on', registryAgain)
    report.push(line(later.measured))
    const saidLater = later.daemon.said()

    // A first start again, under the start hold: what is read before the hold's timer fires.
    const held = replayDaemon({ streams, startedAt: STARTED_AT, registry: 'spawn' })
    const counter = countReads(dir)
    let beforeRelease = 0
    let waiting = 0
    try {
      held.start()
      // The replays the start holds back say so as they are queued; the others end by themselves.
      waiting = held.logs.filter((l) => l.msg === 'cron metadata replay waits for the start to pass').length
      await loopDuring(() => {}, () => held.loading() === waiting)
      beforeRelease = counter.bytes
      held.releaseHold()
      await loopDuring(() => {}, held.loaded)
    } finally { counter.undo() }
    const underOneMb = streams.filter((s) => s.size - s.origin < MB).reduce((sum, s) => sum + s.size - s.origin, 0)
    report.push(`[cron replay] first start under the start hold: read ${(beforeRelease / MB).toFixed(1)} MB before the hold ended (${waiting} sessions waiting; the streams of under 1 MB hold ${(underOneMb / MB).toFixed(1)} MB), ${(counter.bytes / MB).toFixed(1)} MB in all`)

    // No registry could be read: every session is adopted with an origin derived there and then, by
    // time (from byte 0) where the fold saw a job armed. Then a restart from the registry that start wrote.
    const armedBytes = streams.filter((s) => s.armed.length).reduce((sum, s) => sum + s.size, 0)
    const lost = await start('start with no registry', 'lost', 0)
    report.push(line(lost.measured))
    const saidLost = lost.daemon.said()
    const afterLost = await start('restart after the start with no registry', lost.daemon.stop(registryFile))
    report.push(line(afterLost.measured))
    const saidAfterLost = afterLost.daemon.said()

    console.info(report.join('\n'))

    // The first start: every stream once, whole, and no turn of the loop over the budget.
    expect(first.measured.failed, report.join('\n')).toBe(0)
    expect(first.measured.bytes).toBeGreaterThanOrEqual(own)
    expect(first.measured.bytes).toBeLessThanOrEqual(own + TURN_SLACK_BYTES)
    expect(first.measured.longestTurnMs, `${report.join('\n')}: the first start's longest turn`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
    // It found the jobs the streams armed.
    for (const s of streams) expect(said[s.sid]?.jobs.map((j) => j.id), s.sid).toEqual(s.armed)
    // A stop's keep moved every session's cursor without opening a stream, in a turn within the budget.
    expect(kept, report.join('\n')).toBe(streams.length)
    expect(keepOpens).toBe(0)
    expect(keepMs, `${report.join('\n')}: the stop's keep of the cursors`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)

    // A restart: nothing of a stream read again, and the same said of every session.
    expect(again.measured.bytes, report.join('\n')).toBe(0)
    expect(again.measured.failed).toBe(0)
    expect(saidAgain).toEqual(said)
    expect(again.measured.longestTurnMs, `${report.join('\n')}: the restart's longest turn`).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)

    // After sessions wrote on: what they wrote (and the byte before each cursor, read to see it ends a line).
    expect(later.measured.bytes, report.join('\n')).toBe(wrote + 6)
    expect(later.measured.failed).toBe(0)
    // Sessions 1, 6 and 27 held a job and deleted it in what they wrote.
    for (const i of [1, 6, 27]) expect(saidLater[streams[i]!.sid]?.jobs, `session ${i}`).toEqual([])
    expect(saidLater[streams[13]!.sid]?.jobs.map((j) => j.id)).toEqual(streams[13]!.armed)

    // Under the start hold: no more than the allowance before it ends (and the streams of under
    // 1 MB, which never wait), then the rest.
    expect(beforeRelease, report.join('\n')).toBeLessThanOrEqual(START_BYTES + underOneMb)
    expect(waiting).toBeGreaterThan(0)
    expect(counter.bytes).toBeGreaterThanOrEqual(own + wrote)
    expect(counter.bytes).toBeLessThanOrEqual(own + wrote + TURN_SLACK_BYTES)
    expect(held.said()).toEqual(saidLater)

    // No registry: the armed sessions' streams once, by time; the restart after it reads none again
    // and says the same.
    expect(lost.measured.failed, report.join('\n')).toBe(0)
    expect(lost.measured.bytes).toBeGreaterThanOrEqual(armedBytes)
    expect(lost.measured.bytes).toBeLessThanOrEqual(armedBytes + TURN_SLACK_BYTES)
    expect(afterLost.measured.bytes, report.join('\n')).toBe(0)
    expect(afterLost.measured.failed).toBe(0)
    expect(saidAfterLost).toEqual(saidLost)
  })
})
