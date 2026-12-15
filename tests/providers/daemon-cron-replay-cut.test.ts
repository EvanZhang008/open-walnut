/**
 * The cron metadata replay of an adopted session is never lost to its read budget
 * (src/providers/daemon-cron-replay.ts).
 *
 * 2026-12: on a loaded host the replay of 21 sessions (streams of 20 to 574 MB) ran out of a fixed
 * 10 s budget 133 times; each timeout cleared the session's jobs and its presence fell to
 * `unknown`, so the CRON badge and the task card's cron jobs went while the cron kept firing.
 *
 * Guards: a slow read of a stream past the old 10 s completes; the sessions take turns; a tailer
 * that keeps advancing cannot keep the replay chasing it, and every line is read once; a cut turn
 * keeps what it read, publishes nothing until the replay ends, then publishes once; a turn with no
 * progress gets a doubled budget until it passes; a stuck file call ends with its turn's budget;
 * only the budget's own abort is a cut; a session gone or replaced is dropped; a rename during a
 * cut replay starts over; and the source keeps no fixed budget on this path.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import {
  CRON_REPLAY_BY_TIME_MIN_MS, CRON_REPLAY_MIN_MS, createCronMetadataTracker, cronReplayBudgetMs, readCronMetadataStream,
} from '../../src/providers/daemon-cron-metadata.js'
import {
  CUT_SETTLE_MS, MAX_STALL_DOUBLINGS, REPLAY_LAST_GAP_BYTES, createCronMetadataReplay, cronReplayStallWaitMs, cronReplayTurnBudgetMs, type CronReplaySession,
} from '../../src/providers/daemon-cron-replay.js'
import { createDaemonSessionTailer } from '../../src/providers/daemon-session-tailer.js'
import { createDaemonSessionState } from '../../src/providers/daemon-session-state.js'
import type { SessionCronMetadata } from '../../src/core/types.js'

// The real awake timer, made short: the default budget path runs as it does in the daemon.
const awake = vi.hoisted(() => ({ armed: [] as number[], cleared: 0 }))
vi.mock('../../src/lib/awake-deadline.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/lib/awake-deadline.js')>()
  return {
    ...mod,
    setAwakeTimeout: (fn: () => void, ms: number, timers?: Parameters<typeof mod.setAwakeTimeout>[2]) => {
      awake.armed.push(ms)
      const t = mod.setAwakeTimeout(fn, 20, timers)
      return { clear() { awake.cleared++; t.clear() }, unref() { t.unref(); return this } }
    },
  }
})

const ROOT = path.resolve(__dirname, '../..')
const MB = 1024 * 1024
const at = Date.UTC(2026, 11, 10, 12)
const config = { enabled: true, recurringMaxAgeMs: 604800000 }
const baseProc = { identity: 'process-1', alive: true, version: '2.1.258', startedAt: at - 60_000, startOffset: 0, attributeByTime: false, fresh: false }

const stamp = new Date(at).toISOString()
const create = (id: string) => JSON.stringify({ type: 'assistant', timestamp: stamp, message: { content: [{ type: 'tool_use', id: `tu-${id}`, name: 'CronCreate', input: { cron: '*/5 * * * *', prompt: 'Example check' } }] } })
const created = (id: string) => JSON.stringify({ type: 'user', timestamp: stamp, tool_use_result: { id, humanSchedule: 'Every 5 minutes', recurring: true, durable: false }, message: { content: [{ type: 'tool_result', tool_use_id: `tu-${id}` }] } })
const remove = (id: string) => JSON.stringify({ type: 'assistant', timestamp: stamp, message: { content: [{ type: 'tool_use', id: `tu-del-${id}`, name: 'CronDelete', input: { id } }] } })
const removed = (id: string) => JSON.stringify({ type: 'user', timestamp: stamp, tool_use_result: {}, message: { content: [{ type: 'tool_result', tool_use_id: `tu-del-${id}` }] } })
const fold = (cronIds: Record<string, number> = { 'job-1': at + 600_000 }) => ({ cronIds }) as CronReplaySession['foldState']

type Read = typeof readCronMetadataStream
type Budget = { ms: number; cut: () => void; cleared: boolean }
type ReadCall = { sid: string; session: CronReplaySession; start: number; end: number; budget: Budget; signal: AbortSignal; observe: (line: string, offset: number) => void; cursor: { offset: number }; stopAfterBytes?: number }

/** Lines laid out as a stream: each with its offset, and the byte after it. */
function layout(lines: string[], from = 0) {
  let offset = from
  return lines.map((line) => { const o = offset; offset += Buffer.byteLength(line) + 1; return { line, offset: o, next: offset } })
}

/**
 * Replays of made-up sessions on a real tracker. `play` is the stream reader of a session (found
 * by its path; it is handed the turn's budget and calls `cut` to play the budget running out);
 * a stalled turn's wait runs at once unless `hold` is set.
 */
function rig(ends: Record<string, number>, play: (call: ReadCall) => Promise<void>, opts: { byTime?: boolean; turnBytes?: number; hold?: boolean; jsonlPath?: string; armBudget?: false } = {}) {
  const values: SessionCronMetadata[] = []
  const logs: Array<{ msg: string; data: Record<string, unknown> }> = []
  const tracker = createCronMetadataTracker({ epoch: 'daemon-1', clock: () => at, changed: (value) => values.push(value), promptLimit: 2000 })
  const proc = { ...baseProc, attributeByTime: !!opts.byTime }
  const sessions = new Map<string, CronReplaySession>()
  const bySid = new Map<string, string>()
  for (const [sid, end] of Object.entries(ends)) {
    const jsonlPath = opts.jsonlPath ?? path.join(os.tmpdir(), `cron-replay-made-up-${sid}.jsonl`)
    bySid.set(jsonlPath, sid)
    sessions.set(sid, { jsonlPath, offset: end, watcher: { offset: end }, cronMetadataLoading: true, foldState: fold() })
  }
  const budgets: Budget[] = []
  const calls: ReadCall[] = []
  const read: Read = async (file, start, end, signal, observe, options = {}) => {
    const cursor = options.cursor ?? { offset: start }
    cursor.offset = start
    const sid = bySid.get(file) ?? '?'
    const call = { sid, session: sessions.get(sid)!, start, end, budget: budgets.at(-1)!, signal, observe, cursor, stopAfterBytes: options.stopAfterBytes }
    calls.push(call)
    await play(call)
    signal.throwIfAborted()
  }
  const replay = createCronMetadataReplay({
    sessions, cronMetadata: tracker, cronProcess: () => proc, streamEpochOf: () => null,
    logMsg: (_level, msg, data = {}) => { logs.push({ msg, data }) },
    read,
    ...(opts.armBudget === false ? {} : {
      armBudget: (ms: number, cut: () => void) => { const b: Budget = { ms, cut, cleared: false }; budgets.push(b); return () => { b.cleared = true } },
    }),
    stallWaitMs: () => 0,
    later: (fn) => { if (!opts.hold) setImmediate(fn) },
    ...(opts.turnBytes ? { turnBytes: opts.turnBytes } : {}),
  })
  const start = (sid: string) => {
    tracker.configure(sid, proc, config)
    tracker.replay(sid, proc, true)
    replay.start(sid, sessions.get(sid)!, proc)
  }
  const value = (sid: string) => tracker.list().find((v) => v.sessionId === sid)!
  const cuts = () => logs.filter((l) => l.msg.startsWith('cron metadata replay turn cut'))
  const failed = () => logs.filter((l) => l.msg === 'cron metadata replay failed')
  const done = (sid: string) => vi.waitFor(() => expect(sessions.get(sid)!.cronMetadataLoading).toBe(false), { timeout: 10_000 })
  return { tracker, sessions, values, logs, budgets, calls, start, value, cuts, failed, proc, done }
}

describe('the cron metadata replay of an adopted session', () => {
  it('budgets fit the bytes; the by-time floor holds on the first turn only; waits and doublings are capped', async () => {
    expect(cronReplayBudgetMs(MB)).toBe(CRON_REPLAY_MIN_MS)
    expect(cronReplayBudgetMs(MB, true)).toBe(CRON_REPLAY_BY_TIME_MIN_MS)
    expect(cronReplayBudgetMs(2048 * MB)).toBeGreaterThan(cronReplayBudgetMs(1024 * MB))
    expect([1, 2, 3, 4, 5, 6, 7, 8, 50].map(cronReplayStallWaitMs)).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000])
    expect(MAX_STALL_DOUBLINGS).toBe(16)
    expect(cronReplayTurnBudgetMs(MB, 16, false)).toBe(10_000 * 2 ** 16)
    expect(cronReplayTurnBudgetMs(MB, 40, false)).toBe(10_000 * 2 ** 16)
    // Within a timer's range: a longer wait would fire at once.
    expect(cronReplayTurnBudgetMs(MB, 40, true)).toBe(2_147_483_647)

    const r = rig({ s1: 130 * MB }, async (c) => { c.cursor.offset = Math.min(c.end, c.start + c.stopAfterBytes!) }, { byTime: true })
    r.start('s1')
    await r.done('s1')
    // 64 MB with the by-time floor, 64 MB at 4 MB/s, then the last 2 MB at the 10 s floor.
    expect(r.budgets.map((b) => b.ms)).toEqual([120_000, 16_000, CRON_REPLAY_MIN_MS])
  })

  it('a real stream read slower than the old 10 s budget allowed completes, in turns, each with its own budget', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-replay-slow-'))
    const file = path.join(dir, 'stream.jsonl')
    try {
      // About 6 MB of lines the reader decodes (they carry the cron marker), then a job.
      const pad = 'x'.repeat(400)
      const lines: string[] = []
      while (lines.length * 450 < 6 * MB) lines.push(JSON.stringify({ type: 'user', note: 'CronList filler', n: lines.length, pad }))
      lines.push(create('job-1'), created('job-1'))
      fs.writeFileSync(file, lines.join('\n') + '\n')
      const size = fs.statSync(file).size
      // The host scans 0.4 MB/s: the whole stream takes about 15 s, past the old budget for the
      // whole replay. The real reader runs; each turn's time is counted from its own bytes.
      const rate = 0.4 * MB
      const r = rig({ s1: size }, async (c) => {
        let late = false
        await readCronMetadataStream(file, c.start, c.end, c.signal, (line, offset) => {
          const ms = ((offset + Buffer.byteLength(line) + 1 - c.start) / rate) * 1000
          if (!late && ms > c.budget.ms) { late = true; c.budget.cut() }
          c.observe(line, offset)
        }, { cursor: c.cursor, stopAfterBytes: c.stopAfterBytes })
      }, { turnBytes: MB, jsonlPath: file })
      expect((size / rate) * 1000).toBeGreaterThan(10_000)
      r.start('s1')
      await r.done('s1')
      expect(r.value('s1')).toMatchObject({ presence: 'active', jobs: [{ id: 'job-1', schedule: 'Every 5 minutes' }] })
      expect(r.calls.length).toBeGreaterThanOrEqual(5)
      expect(r.calls.at(-1)!.cursor.offset).toBe(size)
      expect(r.cuts()).toEqual([])
      expect(r.failed()).toEqual([])
      expect(r.budgets.every((b) => b.cleared)).toBe(true)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a tailer that keeps advancing cannot keep the replay chasing it: the last turn holds it, and every line is read once', async () => {
    // A made-up stream the "CLI" appends to after every turn, as the tailer would see it.
    const filler = (n: number) => JSON.stringify({ type: 'user', n, pad: 'f'.repeat(300 * 1024) })
    const stream = layout([filler(0), create('job-0'), created('job-0'), ...Array.from({ length: 9 }, (_, i) => filler(i + 1))])
    const append = (lines: string[]) => { stream.push(...layout(lines, stream.at(-1)!.next)) }
    const seen: number[] = []
    let held = 0
    let k = 1
    const r = rig({ s1: stream.at(-1)!.next }, async (c) => {
      for (const l of stream) {
        if (l.offset < c.start || l.offset >= c.end) continue
        seen.push(l.offset)
        c.observe(l.line, l.offset)
        c.cursor.offset = l.next
        if (c.stopAfterBytes !== undefined && l.next - c.start >= c.stopAfterBytes) break
      }
      // The tailer reads what the CLI wrote meanwhile, unless the replay holds it.
      if (c.session.cronReplayHold) { held++; return }
      append([create(`job-${k}`), created(`job-${k}`), filler(100 + k)])
      k++
      c.session.watcher!.offset = c.session.offset = stream.at(-1)!.next
    }, { turnBytes: MB })
    const session = r.sessions.get('s1')!
    const ticks: Array<boolean | undefined> = []
    session.watcher = { offset: session.offset, tailer: { tick: async () => { ticks.push(session.cronReplayHold) } } }
    r.start('s1')
    await r.done('s1')
    expect(held).toBe(1)
    // The last turn let the tailer's read in flight finish with the hold already set.
    expect(ticks).toEqual([true])
    expect(session.cronReplayHold).toBe(false)
    // Each line once, in order, up to the very end.
    expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b))
    expect(seen).toEqual(stream.map((l) => l.offset))
    const ids = Array.from({ length: k }, (_, i) => `job-${i}`).sort()
    expect(r.value('s1').jobs.map((j) => j.id).sort()).toEqual(ids)
    expect(REPLAY_LAST_GAP_BYTES).toBe(MB)
  })

  it('sessions take turns: a huge stream does not hold a small one behind it', async () => {
    const r = rig({ big: 200 * MB, small: 10 * MB }, async (c) => {
      c.cursor.offset = Math.min(c.end, c.start + (c.stopAfterBytes ?? Infinity))
    })
    r.start('big')
    r.start('small')
    await r.done('big')
    await r.done('small')
    expect(r.calls.map((c) => `${c.sid}:${c.start / MB}`)).toEqual(['big:0', 'small:0', 'big:64', 'big:128', 'big:192'])
  })

  it('a session gone while queued, or replaced mid-turn, is dropped: nothing published, nothing failed', async () => {
    let replaced: CronReplaySession | null = null
    const r = rig({ a: 10 * MB, b: 10 * MB, c: 10 * MB }, async (call) => {
      if (call.sid === 'a') r.sessions.delete('b')
      if (call.sid === 'c') {
        replaced = { ...call.session, cronMetadataLoading: true }
        r.sessions.set('c', replaced)
      }
      for (const l of layout([create('job-1'), created('job-1')])) call.observe(l.line, l.offset)
      call.cursor.offset = call.end
    })
    for (const sid of ['a', 'b', 'c']) r.start(sid)
    const old = r.sessions.get('c')!
    const bAt = r.values.filter((v) => v.sessionId === 'b').length
    await r.done('a')
    await vi.waitFor(() => expect(r.calls.map((c) => c.sid)).toEqual(['a', 'c']))
    await new Promise((resolve) => setImmediate(resolve))
    expect(r.values.filter((v) => v.sessionId === 'b').length).toBe(bAt)
    expect(old.cronMetadataLoading).toBe(true)
    expect(replaced!.cronMetadataLoading).toBe(true)
    expect(r.value('c').presence).toBe('unknown')
    expect(r.failed()).toEqual([])
  })

  it('a cut turn keeps what it read, publishes nothing until the end, then publishes once', async () => {
    const end = 300 * MB
    const first = layout([create('job-1'), created('job-1'), create('job-old'), created('job-old')])
    const cutAt = first.at(-1)!.next
    const second = layout([remove('job-old'), removed('job-old'), create('job-2'), created('job-2')], cutAt)
    let release: () => void = () => {}
    const resumed = new Promise<void>((resolve) => { release = resolve })
    const r = rig({ s1: end }, async (c) => {
      if (c.start === 0) {
        for (const l of first) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
        c.budget.cut() // the budget ran out here
        return
      }
      await resumed
      for (const l of second) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
      c.cursor.offset = c.end
    })
    r.start('s1')
    const atStart = r.values.filter((v) => v.sessionId === 's1').length
    await vi.waitFor(() => expect(r.calls).toHaveLength(2))
    // Between the turns: nothing published, the deleted job is never shown alive.
    expect(r.value('s1')).toMatchObject({ presence: 'unknown', jobs: [] })
    expect(r.values.filter((v) => v.sessionId === 's1').length).toBe(atStart)
    expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(true)
    expect(r.calls[1]).toMatchObject({ start: cutAt, end })
    // A turn that made progress keeps the same budget.
    expect(r.budgets[1].ms).toBe(r.budgets[0].ms)
    expect(r.cuts()[0]?.data).toMatchObject({ sid: 's1', from: 0, reached: cutAt, end, stalls: 0 })
    release()
    await r.done('s1')
    expect(r.value('s1').presence).toBe('active')
    expect(r.value('s1').jobs.map((j) => j.id).sort()).toEqual(['job-1', 'job-2'])
    expect(r.values.filter((v) => v.sessionId === 's1').slice(atStart)).toHaveLength(1)
    expect(r.values.some((v) => v.jobs.some((j) => j.id === 'job-old'))).toBe(false)
    expect(r.failed()).toEqual([])
  })

  it('the fold\'s jobs are published at once with the replaying state, as before', () => {
    const r = rig({ s1: 10 * MB }, async (c) => { c.cursor.offset = c.end })
    r.start('s1')
    expect(r.values.at(-1)).toMatchObject({ sessionId: 's1', presence: 'unknown', known: true })
  })

  it('a turn that makes no progress gets twice the budget each time until it passes its first line, at most 2^16 times', async () => {
    const lines = layout([create('job-1'), created('job-1')])
    // The first line takes 40 s on this host; the turn's base budget is 12.5 s (50 MB at 4 MB/s).
    const r = rig({ s1: 50 * MB }, async (c) => {
      if (c.budget.ms < 40_000) { c.budget.cut(); return }
      for (const l of lines) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
      c.cursor.offset = c.end
    })
    r.start('s1')
    await r.done('s1')
    expect(cronReplayBudgetMs(50 * MB)).toBe(12_500)
    expect(r.budgets.map((b) => b.ms)).toEqual([12_500, 25_000, 50_000])
    expect(r.cuts().map((c) => c.data.stalls)).toEqual([1, 2])
    expect(r.value('s1')).toMatchObject({ presence: 'active' })

    // Twenty turns without progress: the doubling stops at 2^16.
    const s = rig({ s1: 50 * MB }, async (c) => {
      if (s.budgets.length <= 20) { c.budget.cut(); return }
      c.cursor.offset = c.end
    })
    s.start('s1')
    await s.done('s1')
    expect(s.budgets.slice(16).map((b) => b.ms)).toEqual(Array(5).fill(12_500 * 2 ** 16))
  })

  it('on the real awake timer, a turn stuck in a file call ends with its budget; the others go on, its late lines are ignored', async () => {
    awake.armed.length = 0
    awake.cleared = 0
    let lateObserve: ((line: string, offset: number) => void) | null = null
    const r = rig({ stuck: 10 * MB, next: 10 * MB }, async (c) => {
      if (c.sid === 'stuck' && !lateObserve) {
        lateObserve = c.observe
        await new Promise(() => {}) // an open() or stat() that never returns, deaf to the signal
      }
      for (const l of layout([create(`job-${c.sid}`), created(`job-${c.sid}`)])) c.observe(l.line, l.offset)
      c.cursor.offset = c.end
    }, { armBudget: false })
    r.start('stuck')
    r.start('next')
    await r.done('next')
    await r.done('stuck')
    expect(r.cuts()).toHaveLength(1)
    expect(r.cuts()[0].data).toMatchObject({ sid: 'stuck', stalls: 1 })
    // The stuck read wakes late: its lines no longer reach the tracker.
    lateObserve!(create('job-late'), 0)
    lateObserve!(created('job-late'), 1)
    expect(r.value('stuck').jobs.map((j) => j.id)).toEqual(['job-stuck'])
    expect(r.value('next').jobs.map((j) => j.id)).toEqual(['job-next'])
    // The real timer was armed with each turn's budget (and, once the stuck turn's ran out, the
    // wait for its read to settle), and every one was cleared when its turn ended.
    expect(awake.armed).toEqual([CRON_REPLAY_MIN_MS, CUT_SETTLE_MS, CRON_REPLAY_MIN_MS, CRON_REPLAY_MIN_MS * 2])
    expect(awake.cleared).toBe(4)
  })

  it('a stream that changed after the budget ran out is a failure, not a cut, and clears what it read', async () => {
    const lines = layout([create('job-1'), created('job-1')])
    const r = rig({ s1: 10 * MB }, async (c) => {
      for (const l of lines) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
      c.budget.cut()
      throw new Error('Cron metadata stream changed')
    })
    r.start('s1')
    await r.done('s1')
    expect(r.calls).toHaveLength(1)
    expect(r.value('s1')).toMatchObject({ presence: 'unknown', jobs: [] })
    expect(r.failed()).toHaveLength(1)
    expect(r.cuts()).toEqual([])
  })

  it('a rename (cmdRename) while a replay waits after a cut starts the new sid over and drops the old one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-replay-rename-'))
    try {
      const text = [create('job-1'), created('job-1')].join('\n') + '\n'
      fs.writeFileSync(path.join(dir, 'old-sid.jsonl'), text)
      const end = Buffer.byteLength(text)
      const values: SessionCronMetadata[] = []
      const logs: string[] = []
      const tracker = createCronMetadataTracker({ epoch: 'daemon-1', clock: () => at, changed: (v) => values.push(v), promptLimit: 2000 })
      const proc = { ...baseProc, fresh: false }
      const session = {
        jsonlPath: path.join(dir, 'old-sid.jsonl'), pipePath: path.join(dir, 'old-sid.pipe'), pgidPath: path.join(dir, 'old-sid.pgid'),
        offset: end, watcher: null, state: 'running', subscribers: new Set(), snapshotTimer: null,
        cronMetadataOrigin: { identity: proc.identity, offset: 0, startedAt: proc.startedAt },
        cronMetadataLoaded: false, cronMetadataLoading: false, foldState: { ...fold(), v: 0 },
      }
      const sessions = new Map<string, typeof session>([['old-sid', session]])
      let armed = 0
      const pending: Array<() => void> = []
      const tailer = createDaemonSessionTailer({
        SERVICE_MODE: false, TAILER_CARRY_MAX: MB, TAILER_TICK_READ_MAX: MB,
        sessions, cronMetadata: tracker, cronMetadataConfig: () => config, cronProcess: () => proc,
        streamEpochOf: () => null,
        setInterval: () => ({}) as never, clearInterval: () => {},
        logMsg: (_l: string, msg: string) => { logs.push(msg) },
        // The first turn's budget runs out before it reads; its wait is held (pending) past the rename.
        cronReplay: {
          armBudget: (_ms: number, cut: () => void) => { if (armed++ === 0) cut(); return () => {} },
          stallWaitMs: () => 0,
          later: (fn: () => void) => { pending.push(fn) },
        },
      } as never)
      const state = createDaemonSessionState({
        sessions, cronMetadata: tracker, cronProcess: () => proc, gatewaySidAliases: new Map(),
        pushSnapshot: () => {}, persistRegistry: () => {}, logMsg: () => {},
        stopSessionWatcher: tailer.stopSessionWatcher, ensureWatcher: tailer.ensureWatcher,
        sendOk: () => {}, sendError: (_ws: unknown, _id: unknown, error: string) => { throw new Error(error) },
      } as never)
      tailer.ensureWatcher('old-sid')
      await vi.waitFor(() => expect(logs.filter((m) => m.startsWith('cron metadata replay turn cut'))).toHaveLength(1))
      state.cmdRename({ data: {} } as never, 1, { oldSid: 'old-sid', newSid: 'new-sid' })
      await vi.waitFor(() => expect(session.cronMetadataLoading).toBe(false))
      expect(tracker.list().find((v) => v.sessionId === 'new-sid')).toMatchObject({ presence: 'active', jobs: [{ id: 'job-1' }] })
      // The old sid's wait runs late: it is dropped, and changes nothing.
      const before = values.length
      for (const fn of pending) fn()
      await new Promise((resolve) => setImmediate(resolve))
      expect(values.length).toBe(before)
      expect(logs).not.toContain('cron metadata replay failed')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('the real reader cut mid-stream reports the line boundary it reached: reading on from it repeats and loses nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-replay-cursor-'))
    const file = path.join(dir, 'stream.jsonl')
    try {
      const all: string[] = []
      const pad = 'x'.repeat(200)
      while (all.length * 240 < 3.5 * MB) all.push(JSON.stringify({ type: 'user', n: all.length, pad }))
      fs.writeFileSync(file, all.join('\n') + '\n')
      const size = fs.statSync(file).size
      const seen: string[] = []
      const cursor = { offset: -1 }
      const ctl = new AbortController()
      await expect(readCronMetadataStream(file, 0, size, ctl.signal, (line) => {
        seen.push(line)
        if (seen.length === 10) ctl.abort()
      }, { cursor })).rejects.toThrow()
      expect(cursor.offset).toBeGreaterThan(0)
      expect(cursor.offset).toBeLessThan(size)
      const head = fs.readFileSync(file).subarray(0, cursor.offset)
      expect(head.at(-1)).toBe(10)
      expect(seen.length).toBe(head.toString('utf8').split('\n').length - 1)
      // A turn's stop: at the first line boundary past its bytes, the rest left for the next.
      const turn = { offset: -1 }
      await readCronMetadataStream(file, cursor.offset, size, new AbortController().signal, (line) => seen.push(line), { cursor: turn, stopAfterBytes: MB })
      expect(turn.offset - cursor.offset).toBeGreaterThanOrEqual(MB)
      expect(turn.offset - cursor.offset).toBeLessThan(MB + 300)
      await readCronMetadataStream(file, turn.offset, size, new AbortController().signal, (line) => seen.push(line), { cursor: turn })
      expect(turn.offset).toBe(size)
      expect(seen).toEqual(all)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('ratchet: the replay has no fixed budget, and a cut neither clears nor publishes', () => {
    const rel = 'src/providers/daemon-cron-replay.ts'
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
    const fns = new Map<string, ts.Node>()
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name) fns.set(node.name.text, node)
      ts.forEachChild(node, visit)
    }
    visit(file)
    const turn = fns.get('replayTurn')
    const cut = fns.get('cutTurn')
    expect(turn && cut).toBeTruthy()
    for (const rel2 of [rel, 'src/providers/daemon-session-tailer.ts']) {
      expect(fs.readFileSync(path.join(ROOT, rel2), 'utf8'), rel2).not.toMatch(/AbortSignal\.timeout\(/)
    }
    // The budget comes from the turn's bytes: no number literal is armed directly.
    const turnText = turn!.getText(file)
    expect(turnText).toMatch(/const budgetMs = cronReplayTurnBudgetMs\(/)
    expect(turnText).toMatch(/armBudget\(budgetMs, /)
    expect(turnText).not.toMatch(/armBudget\(\s*\d/)
    // Only the budget's own abort is a cut, handed to cutTurn; no catch of the turn clears or publishes.
    const catches: string[] = []
    const findCatch = (node: ts.Node) => { if (ts.isCatchClause(node)) catches.push(node.getText(file)); ts.forEachChild(node, findCatch) }
    findCatch(turn!)
    const cutCatch = catches.filter((c) => c.includes('isBudgetCut('))
    expect(cutCatch).toHaveLength(1)
    expect(cutCatch[0]).toMatch(/isBudgetCut\(error, ctl\.signal\)/)
    expect(cutCatch[0]).toMatch(/cutTurn\(/)
    for (const c of catches) expect(c).not.toMatch(/cronMetadata\.replay\(/)
    expect(cut!.getText(file)).not.toMatch(/cronMetadata\.(replay|state|observe)\(/)
  })
})
