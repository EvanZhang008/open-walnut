/**
 * The cron metadata replay of an adopted session is never lost to its read budget
 * (src/providers/daemon-cron-replay.ts).
 *
 * 2026-12: on a loaded host the replay of 21 sessions (streams of 20 to 574 MB) ran out of a fixed
 * 10 s budget 133 times; each timeout cleared the session's jobs and its presence fell to
 * `unknown`, so the CRON badge and the task card's cron jobs went while the cron kept firing.
 *
 * Guards: a slow read of a stream past the old 10 s completes; the sessions take turns; a cut turn
 * keeps what it read, publishes nothing until the replay reaches the end, then publishes once; a
 * turn with no progress gets a doubled budget until it passes; only the budget's own abort is a
 * cut; and the source keeps no fixed budget on this path.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import {
  CRON_REPLAY_BY_TIME_MIN_MS, CRON_REPLAY_MIN_MS, createCronMetadataTracker, cronReplayBudgetMs, readCronMetadataStream,
} from '../../src/providers/daemon-cron-metadata.js'
import { createCronMetadataReplay, type CronReplaySession } from '../../src/providers/daemon-cron-replay.js'
import type { SessionCronMetadata } from '../../src/core/types.js'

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

type Read = typeof readCronMetadataStream
type Budget = { ms: number; cut: () => void; cleared: boolean }
type ReadCall = { sid: string; start: number; end: number; budget: Budget; signal: AbortSignal; observe: (line: string, offset: number) => void; cursor: { offset: number }; stopAfterBytes?: number }

/** Lines laid out as a stream: each with its offset, and the byte after it. */
function layout(lines: string[], from = 0) {
  let offset = from
  return lines.map((line) => { const o = offset; offset += Buffer.byteLength(line) + 1; return { line, offset: o, next: offset } })
}

/**
 * Replays of made-up sessions on a real tracker. `play` is the stream reader (it is handed the
 * turn's budget and calls its `cut` to play a budget running out); `later` runs a stalled turn's
 * wait at once unless `hold` is set.
 */
function rig(ends: Record<string, number>, play: (call: ReadCall) => Promise<void>, opts: { byTime?: boolean; turnBytes?: number; hold?: boolean; jsonlPath?: string } = {}) {
  const values: SessionCronMetadata[] = []
  const logs: Array<{ msg: string; data: Record<string, unknown> }> = []
  const tracker = createCronMetadataTracker({ epoch: 'daemon-1', clock: () => at, changed: (value) => values.push(value), promptLimit: 2000 })
  const proc = { ...baseProc, attributeByTime: !!opts.byTime }
  const sessions = new Map<string, CronReplaySession>()
  for (const [sid, end] of Object.entries(ends)) {
    sessions.set(sid, { jsonlPath: opts.jsonlPath ?? path.join(os.tmpdir(), 'cron-replay-no-such-file.jsonl'), offset: end, watcher: { offset: end }, cronMetadataLoading: true, foldState: { cronIds: { 'job-1': at + 600_000 } } })
  }
  const budgets: Budget[] = []
  const calls: ReadCall[] = []
  const read: Read = async (_file, start, end, signal, observe, options = {}) => {
    const cursor = options.cursor ?? { offset: start }
    cursor.offset = start
    const sid = [...sessions].find(([, s]) => s.offset === end || s.watcher?.offset === end)?.[0] ?? '?'
    const call = { sid, start, end, budget: budgets.at(-1)!, signal, observe, cursor, stopAfterBytes: options.stopAfterBytes }
    calls.push(call)
    await play(call)
    signal.throwIfAborted()
  }
  const replay = createCronMetadataReplay({
    sessions, cronMetadata: tracker, cronProcess: () => proc, streamEpochOf: () => null,
    logMsg: (_level, msg, data = {}) => { logs.push({ msg, data }) },
    read,
    armBudget: (ms, cut) => { const b: Budget = { ms, cut, cleared: false }; budgets.push(b); return () => { b.cleared = true } },
    stallWaitMs: () => 0,
    later: (fn) => { if (!opts.hold) setImmediate(fn) },
    ...(opts.turnBytes ? { turnBytes: opts.turnBytes } : {}),
  })
  const start = (sid: string) => {
    tracker.configure(sid, proc, config)
    tracker.replay(sid, proc, true)
    replay.start(sid, sessions.get(sid)! as never, proc)
  }
  const value = (sid: string) => tracker.list().find((v) => v.sessionId === sid)!
  const cuts = () => logs.filter((l) => l.msg.startsWith('cron metadata replay turn cut'))
  const failed = () => logs.filter((l) => l.msg === 'cron metadata replay failed')
  return { tracker, sessions, values, logs, budgets, calls, start, value, cuts, failed, proc }
}

describe('the cron metadata replay of an adopted session', () => {
  it('a read gets a budget that fits its bytes, and a by-time adopt keeps its 120 s floor', () => {
    expect(cronReplayBudgetMs(MB)).toBe(CRON_REPLAY_MIN_MS)
    expect(cronReplayBudgetMs(MB, true)).toBe(CRON_REPLAY_BY_TIME_MIN_MS)
    expect(CRON_REPLAY_BY_TIME_MIN_MS).toBe(120_000)
    expect(cronReplayBudgetMs(2048 * MB)).toBeGreaterThan(cronReplayBudgetMs(1024 * MB))
    const r = rig({ s1: 10 * MB }, async (c) => { c.cursor.offset = c.end }, { byTime: true })
    r.start('s1')
    return vi.waitFor(() => {
      expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(false)
      expect(r.budgets[0].ms).toBe(120_000)
    })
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
      await vi.waitFor(() => expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(false), { timeout: 10_000 })
      expect(r.value('s1')).toMatchObject({ presence: 'active', jobs: [{ id: 'job-1', schedule: 'Every 5 minutes' }] })
      expect(r.calls.length).toBeGreaterThanOrEqual(6)
      expect(r.calls.at(-1)!.cursor.offset).toBe(size)
      expect(r.cuts()).toEqual([])
      expect(r.failed()).toEqual([])
      // Every turn's budget timer was cleared when its turn ended.
      expect(r.budgets.every((b) => b.cleared)).toBe(true)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('sessions take turns: a huge stream does not hold a small one behind it', async () => {
    const r = rig({ big: 200 * MB, small: 10 * MB }, async (c) => {
      c.cursor.offset = Math.min(c.end, c.start + (c.stopAfterBytes ?? Infinity))
    })
    r.start('big')
    r.start('small')
    await vi.waitFor(() => expect([...r.sessions.values()].every((s) => !s.cronMetadataLoading)).toBe(true))
    expect(r.calls.map((c) => `${c.sid}:${c.start / MB}`)).toEqual(['big:0', 'small:0', 'big:64', 'big:128', 'big:192'])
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
    await vi.waitFor(() => expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(false))
    expect(r.value('s1').presence).toBe('active')
    expect(r.value('s1').jobs.map((j) => j.id).sort()).toEqual(['job-1', 'job-2'])
    const published = r.values.filter((v) => v.sessionId === 's1').slice(atStart)
    expect(published).toHaveLength(1)
    expect(r.values.some((v) => v.jobs.some((j) => j.id === 'job-old'))).toBe(false)
    expect(r.failed()).toEqual([])
  })

  it('a turn that makes no progress gets twice the budget each time until it passes its first line', async () => {
    const lines = layout([create('job-1'), created('job-1')])
    // The first line takes 40 s on this host; the turn's base budget is 12.5 s (50 MB at 4 MB/s).
    const r = rig({ s1: 50 * MB }, async (c) => {
      if (c.budget.ms < 40_000) { c.budget.cut(); return }
      for (const l of lines) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
      c.cursor.offset = c.end
    })
    r.start('s1')
    await vi.waitFor(() => expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(false))
    expect(cronReplayBudgetMs(50 * MB)).toBe(12_500)
    expect(r.budgets.map((b) => b.ms)).toEqual([12_500, 25_000, 50_000])
    expect(r.cuts().map((c) => c.data.stalls)).toEqual([1, 2])
    expect(r.value('s1')).toMatchObject({ presence: 'active' })
  })

  it('a stream that changed after the budget ran out is a failure, not a cut, and clears what it read', async () => {
    const lines = layout([create('job-1'), created('job-1')])
    const r = rig({ s1: 10 * MB }, async (c) => {
      for (const l of lines) { c.observe(l.line, l.offset); c.cursor.offset = l.next }
      c.budget.cut()
      throw new Error('Cron metadata stream changed')
    })
    r.start('s1')
    await vi.waitFor(() => expect(r.sessions.get('s1')!.cronMetadataLoading).toBe(false))
    expect(r.calls).toHaveLength(1)
    expect(r.value('s1')).toMatchObject({ presence: 'unknown', jobs: [] })
    expect(r.failed()).toHaveLength(1)
    expect(r.cuts()).toEqual([])
  })

  it('a rename while a replay waits after a cut starts over rather than keep a part', async () => {
    const lines = layout([create('job-1'), created('job-1')])
    const r = rig({ s1: 10 * MB }, async (c) => {
      for (const l of lines) { c.observe(l.line, l.offset) }
      c.budget.cut() // no progress: the cursor stays, the next turn waits (held here)
    }, { hold: true })
    r.start('s1')
    await vi.waitFor(() => expect(r.cuts()).toHaveLength(1))
    expect(r.tracker.rename('s1', 's2', r.proc)).toBe(false)
    expect(r.value('s2')).toMatchObject({ jobs: [] })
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
    expect(turnText).toMatch(/const budgetMs = cronReplayBudgetMs\(/)
    expect(turnText).toMatch(/armBudget\(budgetMs, /)
    expect(turnText).not.toMatch(/armBudget\(\s*\d/)
    // The turn's catch treats only the budget's own abort as a cut, and hands it to cutTurn.
    let catchText = ''
    const findCatch = (node: ts.Node) => { if (ts.isCatchClause(node)) catchText = node.getText(file); ts.forEachChild(node, findCatch) }
    findCatch(turn!)
    expect(catchText).toMatch(/isBudgetCut\(error, ctl\.signal\)/)
    expect(catchText).toMatch(/cutTurn\(/)
    expect(catchText).not.toMatch(/cronMetadata\.replay\(/)
    // A cut neither clears (`failed`) nor publishes (replay(..., false)): the entry stays replaying.
    expect(cut!.getText(file)).not.toMatch(/cronMetadata\.(replay|state|observe)\(/)
  })
})
