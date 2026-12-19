/**
 * A process manager that restarts goes on from where its cron tracker stood on each session's
 * stream, instead of reading every live process's output again.
 *
 * Until 2026-12-15 the tracker's state lived in memory only, so every start read each adopted
 * session's stream from its process's first byte to its end (daemon-cron-replay.ts, started by
 * daemon-session-tailer.ts ensureWatcher), all of them at once in the start's first seconds:
 * 858 MB over 48 sessions on a busy dev host. Six small sessions here
 * (tests/helpers/cron-replay-streams.ts writeSmallStreams; the host's own size is
 * tests/providers/cron-replay-restart-real-size.test.ts), on the real tracker, the real tailer and
 * the daemon's own registry writer:
 *   - a restart reads nothing of a stream again, and says the same of every session;
 *   - what sessions wrote since is all it reads;
 *   - a start reads 32 MB in all at once: a stream past that waits for the start hold to end;
 *   - what is read is scanned under the loop's budget: the reader hands the loop back between two
 *     lines when the turn's budget is spent;
 *   - a cursor that is not this process's, this stream's, this rule's, this config's or this
 *     format's is not used, and a replay that failed leaves none.
 * What a cursor holds of the tracker, and the ratchet on its format: tests/providers/daemon-cron-snapshot.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readCronMetadataStream } from '../../src/providers/daemon-cron-metadata.js'
import { CRON_CURSOR_KEEP_BYTES } from '../../src/providers/daemon-cron-replay.js'
import { createDaemonCore } from '../../src/providers/daemon-core.js'
import type { LoopBudget } from '../../src/providers/loop-budget.js'
import { eventually } from '../helpers/wall-clock-cures.js'
import { buildDeps } from '../helpers/daemon-core-fixtures.js'
import { appendTail, countReads, cronAnswer, cronCall, replayDaemon, writeSmallStreams, type RegistryCronEntry, type ReplayStream } from '../helpers/cron-replay-streams.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const MB = 1024 * 1024
const ROOT = path.resolve(__dirname, '../..')
const STARTED_AT = Date.now() - 3_600_000

let dir = ''
let undo: Array<() => void> = []
afterEach(() => {
  for (const fn of undo.splice(0)) fn()
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})

type Daemon = ReturnType<typeof replayDaemon>

/** A directory of this test's own, with the reads of its stream files counted. */
function counted(): ReturnType<typeof countReads> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-replay-restart-'))
  const reads = countReads(dir)
  undo.push(reads.undo)
  return reads
}

function fixture(): { streams: ReplayStream[]; own: number; registryFile: string; reads: ReturnType<typeof countReads> } {
  const reads = counted()
  const streams = writeSmallStreams(dir, STARTED_AT)
  return { streams, own: streams.reduce((sum, s) => sum + s.size - s.origin, 0), registryFile: path.join(dir, 'sessions.json'), reads }
}

/** Every replay the start let through ended (the ones the start hold keeps back still load). */
const settled = (daemon: Daemon, waiting = 0) =>
  eventually('the cron replays of the start to end', () => daemon.loading() === waiting, daemon.loading, 5)

/** A start over the streams, run until every replay it queued ended. */
async function started(opts: Parameters<typeof replayDaemon>[0]): Promise<Daemon> {
  const daemon = replayDaemon(opts)
  daemon.start()
  await settled(daemon)
  return daemon
}

const failures = (daemon: Daemon) => daemon.logs.filter((l) => l.msg === 'cron metadata replay failed').map((l) => l.data?.sid)
const notInfo = (daemon: Daemon) => daemon.logs.filter((l) => l.level !== 'info').map((l) => [l.msg, l.data?.sid])
const cursors = (registry: Record<string, RegistryCronEntry>, streams: readonly ReplayStream[]) => streams.map((s) => registry[s.sid]?.cronMetadataCursor)
const MID_LINE = 'cron metadata cursor stood inside a line, the rest of the line is read as a gap'

/** One line of 64 KB the reader skips, and a stream of `bytes` of them: a session with nothing but tool output. */
const FILLER = Buffer.from(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_noise', content: 'q'.repeat(64_000) }] } }) + '\n')
function fillerStream(name: string, bytes: number): ReplayStream {
  const sid = `20000000-0000-4000-8000-00000000${name}`
  const stream: ReplayStream = { sid, file: path.join(dir, `${sid}.jsonl`), origin: 0, size: 0, armed: [] }
  const fd = fs.openSync(stream.file, 'w')
  while (stream.size < bytes) stream.size += fs.writeSync(fd, FILLER)
  fs.closeSync(fd)
  return stream
}

describe('a restart of the process manager and the cron metadata of its sessions', () => {
  it('reads nothing of a stream again and says the same of every session', async () => {
    const f = fixture()
    // The first start that keeps cursors: the registry it finds names each process's first byte only.
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(f.reads.bytes).toBe(f.own)
    expect(failures(first)).toEqual([])
    const said = first.said()
    // A resumed process that listed nothing is not known; one that started its file is, until a gap.
    expect(f.streams.map((s) => [said[s.sid]?.presence, said[s.sid]?.jobs.map((j) => j.id)])).toEqual([
      ['unknown', []], ['active', ['job1']], ['active', ['job2']], ['unknown', []], ['inactive', []], ['unknown', []],
    ])
    const registry = first.stop(f.registryFile)

    // The restart, under the start hold as the tailer has it: nothing is read, so nothing waits for it.
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    expect(f.reads.bytes).toBe(0)
    expect(again.said()).toEqual(said)
    // Every session's entry held where its tracker stood: the stream's end.
    for (const s of f.streams) expect(registry[s.sid]?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, offset: s.size })
    expect(notInfo(again)).toEqual([])
    const ended = again.logs.filter((l) => l.msg === 'cron metadata replay ended').map((l) => l.data).sort((a, b) => String(a?.sid).localeCompare(String(b?.sid)))
    expect(ended).toEqual(f.streams.map((s) => ({ sid: s.sid, from: s.size, to: s.size, kept: true })))
    // And nothing new to write: the registry is asked for no write, when the hold ends or after.
    again.releaseHold()
    expect(again.persists).toBe(0)
    expect(again.stop(f.registryFile)).toEqual(registry)
  })

  it('reads what sessions wrote since, and no more', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    // Four sessions write on while no process manager runs; two of them delete the job they held.
    const wrote = [0, 1, 2, 4].map((i) => appendTail(f.streams[i]!, STARTED_AT)).reduce((a, b) => a + b, 0)
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    // What they wrote, and the one byte before each cursor (read to see the cursor ends a line).
    expect(f.reads.bytes).toBe(wrote + 4)
    const said = again.said()
    for (const i of [1, 2]) expect(said[f.streams[i]!.sid], `session ${i}`).toMatchObject({ presence: 'inactive', known: true, jobs: [] })
    // The same as a process manager that reads every stream whole says.
    f.reads.bytes = 0
    const whole = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(f.reads.bytes).toBe(f.own + wrote)
    expect(said).toEqual(whole.said())
  })

  it('a start reads 32 MB in all at once: a stream past that waits for the start hold to end, a small one never waits', async () => {
    const f = fixture()
    // Two more sessions of 17 MB each, the first and the last the start comes to: either alone fits a start.
    const a = fillerStream('b16a', 17 * MB)
    const b = fillerStream('b16b', 17 * MB)
    const daemon = replayDaemon({ streams: [a, ...f.streams, b], startedAt: STARTED_AT, registry: 'spawn' })
    daemon.start()
    expect(daemon.logs.filter((l) => l.msg === 'cron metadata replay waits for the start to pass').map((l) => l.data)).toEqual([{ sid: b.sid, bytes: b.size }])
    await settled(daemon, 1)
    // The first and every small stream are read, and not a byte of the second; its session says unknown meanwhile.
    expect(f.reads.bytes).toBe(a.size + f.own)
    expect(daemon.sessions.get(b.sid)?.cronMetadataLoading).toBe(true)
    expect(daemon.said()[b.sid]?.presence).toBe('unknown')
    // Nor is a cursor kept or the registry asked for a write while the start hold lasts.
    expect(daemon.persists).toBe(0)
    expect([...daemon.sessions.values()].filter((s) => s.cronMetadataCursor !== undefined)).toEqual([])

    daemon.releaseHold()
    await settled(daemon)
    expect(f.reads.bytes).toBe(a.size + f.own + b.size)
    expect(failures(daemon)).toEqual([])
    expect(daemon.logs.filter((l) => l.msg === 'cron metadata replays that waited for the start begin').map((l) => l.data)).toEqual([{ sessions: 1 }])
    // What the replays read is kept once nothing is left to read, in one registry write: the
    // streams read 8 MB or more. A small one's cursor waits for the sweep or the stop.
    expect(daemon.persists).toBe(1)
    for (const s of [a, b]) expect(daemon.sessions.get(s.sid)?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, offset: s.size })
    for (const s of f.streams) expect(daemon.sessions.get(s.sid)?.cronMetadataCursor, s.sid).toBeUndefined()
    const registry = daemon.stop(f.registryFile)
    for (const s of f.streams) expect(registry[s.sid]?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, offset: s.size })
  })

  it('a restart that read little asks for no registry write: its cursors move at the stop', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    const stream = f.streams[1]!
    const before = stream.size
    appendTail(stream, STARTED_AT)
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    // The tail is read at once (a start has room for it): the job it deleted is gone.
    expect(again.said()[stream.sid]?.jobs).toEqual([])
    again.releaseHold()
    expect(again.persists).toBe(0)
    expect(again.sessions.get(stream.sid)?.cronMetadataCursor).toMatchObject({ offset: before })
    expect(again.stop(f.registryFile)[stream.sid]?.cronMetadataCursor).toMatchObject({ offset: stream.size, state: { jobs: [] } })
  })

  it('a stop while a replay still reads keeps where it stands, and the next start reads only the rest', async () => {
    const f = fixture()
    // Session 1 alone: it armed a job in its first lines and listed it in its last.
    const stream = f.streams[1]!
    // The loop does not come back to the reader after its eighth ask (some 110 KB in) until the test lets it.
    let asked = 0
    let free = false
    let letGo = () => {}
    const budget: LoopBudget = { over: () => !free && ++asked >= 8, yieldTurn: () => new Promise<void>((resolve) => { letGo = resolve }) }
    // However this test ends, the reader is let go and closes its file.
    undo.push(() => { free = true; letGo() })
    const cut = replayDaemon({ streams: [stream], startedAt: STARTED_AT, registry: 'spawn', holdMs: 0, budget })
    cut.start()
    await eventually('the reader to wait for the loop, or to end without asking it', () => asked >= 8 || cut.loaded(), () => asked, 5)
    expect(asked).toBeGreaterThanOrEqual(8)
    expect(cut.loading()).toBe(1)
    const registry = cut.stop(f.registryFile)
    const kept = registry[stream.sid]?.cronMetadataCursor as { offset: number; state: { jobs: Array<[string, unknown]> } }
    expect(kept.offset).toBeGreaterThan(stream.origin + 100 * 1024)
    expect(kept.offset).toBeLessThan(stream.size)
    expect(kept.state.jobs.map(([id]) => id)).toEqual(stream.armed)
    // That process manager is gone: its reader is let go with no session left to read for.
    cut.sessions.clear()
    free = true
    letGo()
    await eventually('the stopped process manager\'s reader to close the stream', () => f.reads.open === 0, () => f.reads.open, 5)
    // The next start reads from there to the end (and the byte before, to see a line ends there).
    f.reads.bytes = 0
    const next = await started({ streams: [stream], startedAt: STARTED_AT, registry })
    expect(f.reads.bytes).toBe(1 + stream.size - kept.offset)
    expect(notInfo(next)).toEqual([])
    const whole = await started({ streams: [stream], startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(next.said()).toEqual(whole.said())
    expect(next.said()[stream.sid]).toMatchObject({ presence: 'active', jobs: [{ id: stream.armed[0] }] })
  })

  // A runtime inside a server's process outlives its stop (2026-12-16, review). Its replays read
  // on beside the next runtime's start and, when they ended, asked the registry for a write: the
  // stopped runtime's inventory over the file its successor had taken.
  describe('a runtime that began its exit cleanup while a replay still reads', () => {
    /** A start over `streams` whose reader waits at its eighth ask of the loop, then the exit cleanup: the stop flag, the cursors kept, the registry written. */
    async function stoppedMidRead(streams: ReplayStream[]) {
      let asked = 0
      let free = false
      let letGo = () => {}
      const budget: LoopBudget = { over: () => !free && ++asked >= 8, yieldTurn: () => new Promise<void>((resolve) => { letGo = resolve }) }
      // However the test ends, the reader is let go and closes its file.
      undo.push(() => { free = true; letGo() })
      let stopping = false
      const daemon = replayDaemon({ streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0, budget, stopping: () => stopping })
      daemon.start()
      await eventually('the reader to wait for the loop, or to end without asking it', () => asked >= 8 || daemon.loaded(), () => asked, 5)
      expect(asked).toBeGreaterThanOrEqual(8)
      stopping = true
      const registry = daemon.stop(path.join(dir, 'sessions.json'))
      const first = streams[0]!
      // The replay in flight is kept where it stands; one not begun has no cursor.
      const kept = registry[first.sid]?.cronMetadataCursor as { offset: number }
      expect(kept.offset).toBeGreaterThan(first.origin)
      expect(kept.offset).toBeLessThan(first.size)
      for (const s of streams.slice(1)) expect(registry[s.sid]?.cronMetadataCursor, s.sid).toBeUndefined()
      // The runtime lives on: its reader goes on when the loop comes back to it.
      return { daemon, first, kept, readOn: () => { free = true; letGo() } }
    }
    const ended = (daemon: Daemon, stream: ReplayStream) => daemon.sessions.get(stream.sid)?.cronMetadataLoading !== true

    it('reads no further turn: the turn in flight ends, and the next session\'s stream is not opened', async () => {
      const reads = counted()
      // Two sessions of 17 MB: each is one turn of the queue.
      const run = await stoppedMidRead([fillerStream('c17a', 17 * MB), fillerStream('c17b', 17 * MB)])
      expect(reads.asked).toBe(1)
      run.readOn()
      // The pump goes on to its next turn in the same turn of the loop in which this one ends.
      await eventually('the turn in flight to end', () => ended(run.daemon, run.first), run.daemon.loading, 5)
      expect(reads.asked).toBe(1)
      expect(run.daemon.loading()).toBe(1)
      expect(run.daemon.persists).toBe(0)
      expect(failures(run.daemon)).toEqual([])
    })

    it('asks the registry for nothing when its replay ends, though it read 8 MB and more past the kept cursor', async () => {
      counted()
      const run = await stoppedMidRead([fillerStream('c17c', 17 * MB)])
      // A live runtime keeps what a replay read once that is this far past the cursor: this one has that far to go.
      expect(run.first.size - run.kept.offset).toBeGreaterThanOrEqual(CRON_CURSOR_KEEP_BYTES)
      run.readOn()
      await eventually('the replay to end', () => ended(run.daemon, run.first), run.daemon.loading, 5)
      expect(failures(run.daemon)).toEqual([])
      // What it read is not kept either: the registry holds the cursor the cleanup kept.
      expect(run.daemon.persists).toBe(0)
    })

    it('asks the registry for nothing when its replay fails, the cursor it drops being the cleanup\'s own', async () => {
      counted()
      const run = await stoppedMidRead([fillerStream('c17d', 17 * MB)])
      // The stream loses its last bytes while the reader waits: the turn in flight fails.
      fs.truncateSync(run.first.file, run.first.size - 40)
      run.readOn()
      await eventually('the replay to fail', () => ended(run.daemon, run.first), run.daemon.loading, 5)
      expect(failures(run.daemon)).toEqual([run.first.sid])
      expect(run.daemon.sessions.get(run.first.sid)?.cronMetadataCursor).toBeUndefined()
      expect(run.daemon.persists).toBe(0)
    })
  })

  it('scans what it reads under the loop\'s budget, and says the same as a read that never waits', async () => {
    const f = fixture()
    const unbudgeted = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0, budget: { over: () => false, yieldTurn: async () => {} } })
    const readOnce = f.reads.bytes
    // A budget that is spent at every third ask.
    let asked = 0
    let yields = 0
    const budget: LoopBudget = {
      over: () => ++asked % 3 === 0,
      yieldTurn: () => { yields++; return new Promise<void>((resolve) => setImmediate(resolve)) },
    }
    f.reads.bytes = 0
    const daemon = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0, budget })
    // The replays' reader asked it as it went through the lines (16 KB or more between two asks),
    // and handed the loop back each time it was spent.
    expect(asked).toBeGreaterThan(f.own / (64 * 1024))
    expect(yields).toBe(Math.floor(asked / 3))
    expect(f.reads.bytes).toBe(readOnce)
    expect(daemon.said()).toEqual(unbudgeted.said())
    expect(notInfo(daemon)).toEqual([])
  })

  it('the reader asks its budget at each read and every 16 KB of lines, waits with every line before its cursor handed over, and a cut while it waits loses and repeats nothing', async () => {
    const reads = counted()
    const file = path.join(dir, 'stream.jsonl')
    // 3,000 lines of 1,000 bytes with their newline, each one the reader decodes (it names a cron
    // tool): a read of 1 MB ends inside a line.
    const lines = Array.from({ length: 3000 }, (_, n) => {
      const head = JSON.stringify({ type: 'user', n, note: 'CronList', pad: '' })
      return head.slice(0, -2) + 'x'.repeat(999 - head.length) + '"}'
    })
    for (const l of lines) expect(Buffer.byteLength(l)).toBe(999)
    fs.writeFileSync(file, lines.join('\n') + '\n')
    const size = fs.statSync(file).size
    const seen: number[] = []
    const cursor = { offset: -1 }
    const yieldedAt: number[] = []
    let asked = 0
    await readCronMetadataStream(file, 0, size, new AbortController().signal, (_line, offset) => { seen.push(offset) }, {
      pendingIds: () => [], cursor,
      // Each wait checks what the reader promises: every line before the cursor was handed over, none after.
      budget: { over: () => { asked++; return true }, yieldTurn: () => { yieldedAt.push(cursor.offset); expect(seen.length).toBe(cursor.offset / 1000); return new Promise<void>((resolve) => setImmediate(resolve)) } },
    })
    // An ask before each read's lines, and one after each seventeenth line (the first line end at
    // or past 16 KB): every one answered by a wait.
    expect(reads.reads).toBeGreaterThanOrEqual(3)
    expect(asked).toBe(reads.reads + Math.floor(3000 / 17))
    expect(yieldedAt).toHaveLength(asked)
    expect(yieldedAt.filter((at) => at % 1000 !== 0)).toEqual([])
    expect([...new Set(yieldedAt.filter((at) => at > 0 && at % 17_000 === 0))]).toEqual(Array.from({ length: Math.floor(3000 / 17) }, (_, i) => (i + 1) * 17_000))
    // A read that began inside a line waited with that line's beginning in hand.
    const inside = yieldedAt.filter((at) => at > 0 && at % 17_000 !== 0)
    expect(inside.length).toBeGreaterThanOrEqual(2)
    expect(seen).toEqual(lines.map((_, n) => n * 1000))
    expect(cursor.offset).toBe(size)

    // The turn's budget runs out while the reader waits with half a line in hand: it stops on the
    // line boundary before it, and a read from there takes every other line once.
    const ctl = new AbortController()
    const first: number[] = []
    const stop = { offset: -1 }
    await expect(readCronMetadataStream(file, 0, size, ctl.signal, (_line, offset) => { first.push(offset) }, {
      pendingIds: () => [], cursor: stop,
      budget: { over: () => true, yieldTurn: async () => { if (stop.offset === inside[0]) ctl.abort() } },
    })).rejects.toThrow()
    expect(stop.offset).toBe(inside[0])
    expect(first).toEqual(lines.slice(0, stop.offset / 1000).map((_, n) => n * 1000))
    const rest: number[] = []
    await readCronMetadataStream(file, stop.offset, size, new AbortController().signal, (_line, offset) => { rest.push(offset) }, { pendingIds: () => [], cursor: stop })
    expect([...first, ...rest]).toEqual(seen)
  })
})

describe('a kept cron cursor is used only for the process, stream, rule and config it was kept for', () => {
  const cases: Array<[string, (cursor: Record<string, unknown>, entry: RegistryCronEntry, stream: ReplayStream) => void]> = [
    ['another process', (c) => { c.identity = String(c.identity).replace(':40001:', ':49999:') }],
    ['another stream file under the same name', (c) => { c.identity = String(c.identity) + '0' }],
    ['lines told by another rule', (c) => { c.basis = 'time:1' }],
    ['another cron config', (c) => { c.config = JSON.stringify({ enabled: true, recurringMaxAgeMs: 86_400_000 }) }],
    ['another format', (c) => { c.v = 2 }],
    ['an offset past the stream', (c, _e, s) => { c.offset = s.size + 1 }],
    ['an offset before the process\'s first byte', (c) => { c.offset = 0 }],
    ['a state that is not one', (c) => { (c.state as Record<string, unknown>).jobs = { job1: {} } }],
    ['a job that is not one', (c) => { (c.state as { jobs: unknown[] }).jobs = [['job1', { until: 'never' }]] }],
    ['no state', (c) => { delete c.state }],
    ['not an object', (_c, e) => { e.cronMetadataCursor = 'cursor' }],
    ['nothing', (_c, e) => { e.cronMetadataCursor = null }],
  ]
  it.each(cases)('%s: the stream is read from the process\'s first byte, as before cursors', async (_name, spoil) => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    // Session 1: resumed (its process's first byte is past a cut line), with a job armed.
    const stream = f.streams[1]!
    const entry = registry[stream.sid]!
    expect(stream.origin).toBeGreaterThan(0)
    expect(entry.cronMetadataCursor).toMatchObject({ v: 1, identity: expect.stringContaining(':40001:'), basis: `offset:${stream.origin}`, offset: stream.size })
    spoil(entry.cronMetadataCursor as Record<string, unknown>, entry, stream)
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    expect(f.reads.bytes).toBe(stream.size - stream.origin)
    expect(failures(again)).toEqual([])
    expect(again.logs.filter((l) => l.msg === 'cron metadata replay ended' && l.data?.sid === stream.sid).map((l) => l.data)).toEqual([{ sid: stream.sid, from: stream.origin, to: stream.size, kept: false }])
    expect(again.said()).toEqual(first.said())
    // Its cursor is this start's own again.
    expect(again.stop(f.registryFile)[stream.sid]?.cronMetadataCursor).toEqual(first.sessions.get(stream.sid)?.cronMetadataCursor)
  })

  it('with a cron config that could not be read no cursor is kept or taken, and the ones found stay for a start that reads it', async () => {
    const f = fixture()
    const blind = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0, cronConfig: () => null })
    expect(cursors(blind.stop(f.registryFile), f.streams)).toEqual(f.streams.map(() => undefined))
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry, cronConfig: () => null })
    expect(f.reads.bytes).toBe(f.own)
    // It cannot tell whether the cursors it found hold, so it writes them back as they were:
    // one unreadable config does not cost the start after it every stream again.
    const after = again.stop(f.registryFile)
    expect(after).toEqual(registry)
    f.reads.bytes = 0
    const next = await started({ streams: f.streams, startedAt: STARTED_AT, registry: after })
    expect(f.reads.bytes).toBe(0)
    expect(next.said()).toEqual(first.said())
  })

  // The cap is in bytes as written: 20 prompts of two-byte letters are as long in characters as
  // 20 of one-byte letters and twice the size in the registry.
  it.each([[20, 'one-byte', true], [40, 'one-byte', false], [20, 'two-byte', false]] as const)('a tracker that holds %i jobs with prompts of the longest kind in %s letters: a cursor is kept while its state is under 64 KB of JSON (%s)', async (count, letters, keeps) => {
    const reads = counted()
    const sid = '20000000-0000-4000-8000-0000000000aa'
    const ids = Array.from({ length: count }, (_, n) => `job-${n}`)
    const letter = (n: number) => letters === 'two-byte' ? '\u00e9' : String(n % 10)
    const text = ids.map((id, n) => cronCall('CronCreate', `toolu_c_${n}`, { cron: '*/5 * * * *', prompt: letter(n).repeat(2000) }, STARTED_AT + 1000 + n)
      + cronAnswer(`toolu_c_${n}`, { id, humanSchedule: 'Every 5 minutes', recurring: true, durable: false }, STARTED_AT + 1000 + n)).join('')
    const stream: ReplayStream = { sid, file: path.join(dir, `${sid}.jsonl`), origin: 0, size: Buffer.byteLength(text), armed: ids }
    fs.writeFileSync(stream.file, text)
    const registryFile = path.join(dir, 'sessions.json')
    const first = await started({ streams: [stream], startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(first.said()[sid]).toMatchObject({ presence: 'active' })
    const registry = first.stop(registryFile)
    const kept = registry[sid]?.cronMetadataCursor as { offset: number; state: { jobs: unknown[] } } | undefined
    if (keeps) {
      expect(kept).toMatchObject({ v: 1, offset: stream.size })
      expect(kept!.state.jobs).toHaveLength(count)
      expect(JSON.stringify(kept!.state).length).toBeGreaterThan(40 * 1024)
    } else {
      expect(kept).toBeUndefined()
      // Counted in characters, the two-byte state is as long as the one that is kept.
      const state = first.tracker.snapshot(sid)
      if (letters === 'two-byte') expect(JSON.stringify(state).length).toBeLessThan(64 * 1024)
      expect(Buffer.byteLength(JSON.stringify(state))).toBeGreaterThan(64 * 1024)
    }
    reads.bytes = 0
    const again = await started({ streams: [stream], startedAt: STARTED_AT, registry })
    expect(reads.bytes).toBe(keeps ? 0 : stream.size)
    expect(again.said()).toEqual(first.said())
  })

  it('a cursor kept inside an oversized line the tailer was dropping reads the rest of it as a gap, as a read of the whole does', async () => {
    const f = fixture()
    const stream = f.streams[1]!
    const first = await started({ streams: [stream], startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    // The process then wrote one line of 33 MB (the tailer carries 32 MB of a line at most) and, after it, armed another job.
    const lineStart = stream.size
    const fd = fs.openSync(stream.file, 'a')
    const piece = Buffer.alloc(MB, 'q')
    fs.writeSync(fd, '{"type":"user","pad":"')
    for (let i = 0; i < 33; i++) fs.writeSync(fd, piece)
    fs.writeSync(fd, '"}\n')
    fs.writeSync(fd, cronCall('CronCreate', 'toolu_late', { cron: '*/9 * * * *', prompt: 'After the big line' }, STARTED_AT + 20_000))
    fs.writeSync(fd, cronAnswer('toolu_late', { id: 'late', humanSchedule: 'Every 9 minutes', recurring: true, durable: false }, STARTED_AT + 20_001))
    fs.closeSync(fd)
    stream.size = fs.statSync(stream.file).size
    // What that time's tailer did once its carry passed 32 MB (daemon-session-tailer.ts, session-tailer.ts):
    // the line dropped, the tracker told of the gap (its jobs cleared), its boundary inside the
    // line. A stop then kept that place and that state.
    const cursor = registry[stream.sid]!.cronMetadataCursor as { offset: number; state: Record<string, unknown> }
    cursor.offset = lineStart + 32 * MB + 4096
    cursor.state = { ...cursor.state, jobs: [], pending: [], complete: false }
    f.reads.bytes = 0
    const again = await started({ streams: [stream], startedAt: STARTED_AT, registry })
    // The rest of the line and what follows it (and the byte before the cursor): no failure, no whole read.
    expect(f.reads.bytes).toBe(1 + stream.size - cursor.offset)
    expect(failures(again)).toEqual([])
    expect(notInfo(again)).toEqual([[MID_LINE, stream.sid]])
    const whole = await started({ streams: [stream], startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(again.said()).toEqual(whole.said())
    expect(again.said()[stream.sid]).toMatchObject({ presence: 'active', jobs: [{ id: 'late' }] })
  })

  it('a cursor found inside a line is trusted no further: the rest of the line is a gap, and the next start reads the whole of the process\'s output', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    // Session 2 says its job from its cursor's state; the cursor is moved three bytes back, into its last line.
    const stream = f.streams[2]!
    expect(first.said()[stream.sid]).toMatchObject({ presence: 'active', jobs: [{ id: 'job2' }] })
    ;(registry[stream.sid]!.cronMetadataCursor as { offset: number }).offset -= 3
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    // The byte before the cursor and the line's last three: what the state held is not said any more.
    expect(f.reads.bytes).toBe(1 + 3)
    expect(notInfo(again)).toEqual([[MID_LINE, stream.sid]])
    expect(again.said()[stream.sid]).toMatchObject({ presence: 'unknown', jobs: [] })
    // The cursor is dropped at once and the registry asked to write that: a process manager that
    // dies here does not leave the next one the same cursor to find.
    expect(again.sessions.get(stream.sid)!.cronMetadataCursor).toBeUndefined()
    expect(again.persists).toBe(1)
    // No cursor is kept from there, so the next start reads the stream from the process's first byte.
    const kept = again.stop(f.registryFile)
    expect(kept[stream.sid]?.cronMetadataCursor).toBeUndefined()
    f.reads.bytes = 0
    const next = await started({ streams: f.streams, startedAt: STARTED_AT, registry: kept })
    expect(f.reads.bytes).toBe(stream.size - stream.origin)
    expect(next.said()).toEqual(first.said())
  })

  it('a slice the tailer did not hand over to its end keeps the cursor where it was', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    const [inHand, other] = [f.streams[2]!, f.streams[1]!]
    for (const stream of [inHand, other]) appendTail(stream, STARTED_AT)
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    // As the tailer leaves a session when its hand-over of a slice throws part way
    // (daemon-session-tailer.ts onLines): lines behind the boundary the tracker never saw.
    again.sessions.get(inHand.sid)!.cronLinesInHand = true
    const kept = again.stop(f.registryFile)
    expect(kept[inHand.sid]?.cronMetadataCursor).toEqual(registry[inHand.sid]?.cronMetadataCursor)
    expect(kept[other.sid]?.cronMetadataCursor).toMatchObject({ offset: other.size })
  })

  it('a replay that failed leaves no cursor, and the next start reads the whole of the process\'s output', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    const stream = f.streams[1]!
    appendTail(stream, STARTED_AT)
    // The tail is cut inside a line while the next start reads it: its replay fails.
    const uncut = fs.readFileSync(stream.file)
    const again = replayDaemon({ streams: f.streams, startedAt: STARTED_AT, registry })
    fs.truncateSync(stream.file, stream.size - 40)
    again.start()
    await settled(again)
    expect(failures(again)).toEqual([stream.sid])
    expect(notInfo(again)).toEqual([['cron metadata replay failed', stream.sid]])
    expect(again.said()[stream.sid]).toMatchObject({ presence: 'unknown', jobs: [] })
    // Its cursor is dropped at once, and the registry asked to write that.
    expect(again.sessions.get(stream.sid)!.cronMetadataCursor).toBeUndefined()
    expect(again.persists).toBe(1)
    const kept = again.stop(f.registryFile)
    expect(kept[stream.sid]?.cronMetadataCursor).toBeUndefined()
    expect(kept[f.streams[2]!.sid]?.cronMetadataCursor).toMatchObject({ offset: f.streams[2]!.size })
    // The stream whole again: the next start reads it from the process's first byte and finds the delete.
    fs.writeFileSync(stream.file, uncut)
    f.reads.bytes = 0
    const next = await started({ streams: f.streams, startedAt: STARTED_AT, registry: kept })
    expect(f.reads.bytes).toBe(stream.size - stream.origin)
    expect(next.said()[stream.sid]).toMatchObject({ presence: 'inactive', known: true, jobs: [] })
    expect(failures(next)).toEqual([])
    // As a process manager that never kept a cursor says it.
    const whole = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    expect(next.said()).toEqual(whole.said())
  })

  it('with no registry, a session read by time keeps a cursor, and one whose first byte was guessed at the adopt keeps none', async () => {
    const f = fixture()
    // No entry of its own for any session: each origin is derived at the adopt, by time (from byte 0)
    // where the fold saw a job armed, else at the stream's end.
    const lost = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'lost', holdMs: 0 })
    const byTime = f.streams.filter((s) => s.armed.length)
    expect(byTime).toHaveLength(2)
    expect(f.reads.bytes).toBe(byTime.reduce((sum, s) => sum + s.size, 0))
    expect(failures(lost)).toEqual([])
    const registry = lost.stop(f.registryFile)
    for (const s of f.streams) {
      if (s.armed.length) expect(registry[s.sid]?.cronMetadataCursor, s.sid).toMatchObject({ v: 1, basis: `time:${STARTED_AT}`, offset: s.size })
      else expect(registry[s.sid]?.cronMetadataCursor, s.sid).toBeUndefined()
    }
    // The next start derives each origin anew (the OS names the same process start): nothing is read again.
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry })
    expect(f.reads.bytes).toBe(0)
    expect(again.said()).toEqual(lost.said())
    expect(notInfo(again)).toEqual([])
  })

  it('a registry with cursors reads as before for a build that knows none, and one without reads whole', async () => {
    const f = fixture()
    const first = await started({ streams: f.streams, startedAt: STARTED_AT, registry: 'spawn', holdMs: 0 })
    const registry = first.stop(f.registryFile)
    // The daemon's own reader (what every build adopts from): each entry's origin is as it was written.
    const ctx = await buildDeps()
    try {
      fs.copyFileSync(f.registryFile, ctx.deps.registryFile)
      const read = createDaemonCore(ctx.deps).readRegistry()
      for (const s of f.streams) {
        expect(read[s.sid]?.cronMetadataOrigin).toEqual(first.sessions.get(s.sid)?.cronMetadataOrigin)
        // And the cursor is there for an adopt to take (createAdoptedSession hands it to the session).
        expect(read[s.sid]?.cronMetadataCursor).toEqual(JSON.parse(JSON.stringify(first.sessions.get(s.sid)?.cronMetadataCursor)))
      }
    } finally { await ctx.cleanup() }
    // An older build's registry: the same entries without the cursor.
    const older = Object.fromEntries(Object.entries(registry).map(([sid, entry]) => [sid, { cronMetadataOrigin: entry.cronMetadataOrigin }]))
    f.reads.bytes = 0
    const again = await started({ streams: f.streams, startedAt: STARTED_AT, registry: older })
    expect(f.reads.bytes).toBe(f.own)
    expect(again.said()).toEqual(first.said())
  })

  it('is wired into the runtime: adopted with the entry, written with the registry, kept before a stop\'s write and by the sweep', () => {
    const runtime = daemonRuntimeText()
    expect(runtime).toContain('cronMetadataCursor: entry.cronMetadataCursor,')
    expect(fs.readFileSync(path.join(ROOT, 'src/providers/registry-writer-core.ts'), 'utf8')).toContain('cronMetadataCursor: s.cronMetadataCursor,')
    // A stop keeps the cursors once its drain is over, before its registry write; a server's
    // shutdown bail keeps them first too; the exit cleanup does when no stop saved the registry
    // (after one, it writes nothing a second time for them).
    const kept = /clearTimeout\(drainTimer\)\n(\s+\/\/[^\n]*\n)+\s+try \{ saveCronCursors\(\) \} catch \{\}\n/.exec(runtime)
    expect(kept).toBeTruthy()
    expect(kept!.index).toBeLessThan(runtime.indexOf("if (settled === 'cap') persistRegistryNow()"))
    expect(runtime.indexOf("if (settled === 'cap') persistRegistryNow()")).toBeGreaterThan(0)
    expect(runtime).toMatch(/saveNow: \(\) => \{\s*try \{ saveCronCursors\(\) \}[^\n]*\n\s*try \{ persistRegistryNow\(\) \}/)
    expect(runtime).toMatch(/if \(opts\.registrySaved !== true\) \{ try \{ saveCronCursors\(\) \} catch \{\} \}\s*try \{ persistRegistryNow\(\{ unlessClean: opts\.registrySaved === true \}\) \}/)
    expect(runtime).toMatch(/if \(saveCronCursors\(CRON_CURSOR_KEEP_BYTES\)\) persistRegistryLater\(\)[\s\S]{0,40}FOLD_CHECKPOINT_SWEEP_MS/)
    // The tailer gives the replays the runtime's start hold and timer, the cron config a cursor is
    // kept under, and the registry's write for what they read.
    expect(runtime).toContain('startHoldMs: REPLAY_START_HOLD_MS,')
    expect(runtime).toContain('...(onRuntimeTimer ? { startTimer: onRuntimeTimer, later: onRuntimeTimer } : {}),')
    expect(runtime).toContain('cronConfig: cronMetadataConfig, cursorsKept: persistRegistryLater,')
    // And the runtime's stop flag, set where its exit cleanup begins: past it a replay reads no further turn and asks the registry for nothing.
    expect(runtime).toMatch(/cursorsKept: persistRegistryLater,\n(?:\s*\/\/[^\n]*\n)?\s+cursorDropped: persistRegistry,\n\s+stopped: deps\.stopping,\n/)
    expect(runtime).toContain('stopping: () => daemonStopping,')
    expect(runtime).toMatch(/function cleanup\(opts: \{ registrySaved\?: boolean \} = \{\}\) \{\n(\s+[^\n]*\n){0,4}\s+daemonStopping = true\n/)
    expect(runtime).toContain('parsedFor, wsId, setInterval, clearInterval, setTimeout, logMsg, sendEvent,')
    // A kept state already holds what a fresh process's first read said: it is not said again over it.
    expect(runtime).toContain('kept === undefined && process.fresh)')
    expect(runtime).toMatch(/export const REPLAY_START_HOLD_MS = 60_000\n/)
    expect(runtime).toMatch(/export const REPLAY_START_BYTES = 32 \* 1024 \* 1024\n/)
    expect(runtime).toMatch(/export const CRON_CURSOR_KEEP_BYTES = 8 \* 1024 \* 1024\n/)
    expect(runtime).toMatch(/export const CRON_CURSOR_MAX_BYTES = 64 \* 1024\n/)
    // The tailer marks a slice in hand around the whole hand-over, from before the tracker is
    // configured for it to after it is told of a dropped line: a slice that did not reach its end
    // stops the cursor (keepCursor reads both marks).
    const handOver = /onLines: \(batch, \{ overflowed: cronMetadataGap, carryBytes, cursor \}\) => \{\n\s+const s = sessions\.get\(sid\)\n\s+if \(!s\) return\n\s+if \(s\.cronLinesInHand\) s\.cronMetadataFailed = true\n\s+s\.cronLinesInHand = true\n/.exec(runtime)
    expect(handOver).toBeTruthy()
    expect(runtime.indexOf('cronMetadata.configure(sid, cronProc, cronMetadataConfig())')).toBeGreaterThan(handOver!.index)
    expect(runtime).toMatch(/\n\s+if \(cronMetadataGap\) cronMetadata\.replay\(sid, cronProcess\(s\), !!s\.cronMetadataLoading, true\)\n\s+s\.cronLinesInHand = false\n/)
    expect(runtime.match(/s\.cronLinesInHand = /g)).toHaveLength(2)
    expect(runtime).toContain('session.cronMetadataFailed || session.cronLinesInHand) return false')
  })
})
