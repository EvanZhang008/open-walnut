/**
 * The memory census (2026-12-16): the Mac server's live heap grew 1 to 2 GB an hour while the
 * ledger's holders stayed flat, and a heap census found 12.3M plain objects: data the holders did
 * not count. Each candidate container now reports its entries and heap cells (memory-shape.ts), and
 * every `memory sample` line carries the CLI sessions and session objects alive, to read the heap
 * against. Each holder reads zero when empty and nonzero for made-up data.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  registerMemoryHolder, readMemoryHolders, sampleMemory, topEntry, _resetMemoryLedgerForTesting, OBJECT_BYTES,
} from '../../../src/core/observability/memory-ledger.js'
import { shapeOf, jsonCellCount, shapeBytes } from '../../../src/core/observability/memory-shape.js'
import { log } from '../../../src/logging/index.js'
import { keptViewsReading, type KeptViewLike } from '../../../src/core/org/node-view-memory.js'
import { opCallsMemoryReading, runOnce, _resetOpCallsForTesting } from '../../../src/ops/op-calls.js'
import { liveSessionsReading, noteLiveSession, liveSessions, _forgetLiveSessionsForTesting } from '../../../src/providers/claude-code-session-census.js'
import { daemonMemoryReading } from '../../../src/providers/daemon-memory.js'
import { registerInProcessDaemonMemory } from '../../../src/providers/in-process-daemon-memory.js'
import type { Task } from '../../../src/core/types.js'

beforeEach(() => { _resetMemoryLedgerForTesting() })

const row = (i: number) => ({ id: `task-${i}`, title: `Water the orchard row ${i}`, tags: ['garden', 'spring'], meta: { at: i } })

describe('shapeOf', () => {
  it('counts the cells and characters of made-up data, and nothing for empty values', () => {
    expect(shapeOf(undefined)).toEqual({ chars: 0, objects: 0, bytes: 0 })
    expect(shapeOf(42)).toEqual({ chars: 0, objects: 0, bytes: 0 })
    expect(shapeOf([]).objects).toBe(1)
    // One row: the object, its two strings, the tags array and its two strings, meta: 7 cells.
    const one = shapeOf(row(1))
    expect(one.objects).toBe(7)
    expect(one.chars).toBe('task-1'.length + 'Water the orchard row 1'.length + 'garden'.length + 'spring'.length)
  })

  it('samples a big container and scales back to all of it', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => row(i))
    const s = shapeOf(rows)
    expect(s.objects).toBeGreaterThan(6500)
    expect(s.objects).toBeLessThan(7500)
    const m = shapeOf(new Map(rows.map((r) => [r.id, r])))
    // Each entry: its slot, its key string, the row's 7 cells.
    expect(m.objects).toBeGreaterThan(8500)
    expect(m.objects).toBeLessThan(9500)
  })

  it('never walks into a class instance, and counts buffers in bytes', () => {
    class Process { child = { big: Array.from({ length: 100 }, (_, i) => row(i)) } }
    expect(shapeOf({ proc: new Process() }).objects).toBe(2)
    expect(shapeOf({ carry: Buffer.alloc(1000) }).bytes).toBe(1000)
  })

  it('counts a JSON text\'s cells in one pass', () => {
    expect(jsonCellCount('')).toBe(0)
    expect(jsonCellCount(JSON.stringify(row(1)))).toBe(12) // 3 containers, 9 strings (keys included)
  })
})

describe('the ledger counts cells', () => {
  it('adds OBJECT_BYTES a cell when the holder gives no bytes, and shows the cells on the sample line', () => {
    const off = registerMemoryHolder({ name: 'test.cells', budgetBytes: 1 << 30, read: () => ({ entries: 3, chars: 10, objects: 2_500_000 }) })
    try {
      const r = readMemoryHolders().find((x) => x.name === 'test.cells')!
      expect(r.bytes).toBe(20 + 2_500_000 * OBJECT_BYTES)
      expect(r.objects).toBe(2_500_000)
      expect(topEntry(r)).toBe(`test.cells=${Math.round(r.bytes / 1048576)}MB/3/2.5Mobj`)
      // A holder that counts no cells reads as before.
      expect(topEntry({ name: 'x', entries: 4, bytes: 3 * 1048576, budgetBytes: 1, overBudget: true })).toBe('x=3MB/4')
    } finally { off() }
  })
})

describe('every memory sample carries the session counts', () => {
  it('says unknown until a module counts them, then their counts', () => {
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {})
    try {
      // ccSessions is registered by the census module (imported above); cliSessions by the daemon's.
      _forgetLiveSessionsForTesting()
      sampleMemory(1_000_000_000)
      let line = info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, unknown>
      expect(line.ccSessions).toBe(0)
      expect(line.cliSessions).toBe('unknown')
      const held = [{ a: 1 }, { b: 2 }]
      for (const s of held) noteLiveSession(s)
      const off = registerInProcessDaemonMemory(() => daemonMemoryReading({
        sessions: new Map([['s1', { state: 'running' }], ['s2', { state: 'dead' }]]), clients: [], agentSubs: new Map(), pending: [],
      }))
      try {
        _resetMemoryLedgerForTesting()
        info.mockClear()
        sampleMemory(2_000_000_000)
        line = info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, unknown>
        expect(line.ccSessions).toBe(2)
        expect(line.cliSessions).toBe('1/2')
        expect(String(line.top)).toContain('daemon.sessions=')
        expect(line.holdersObjects).toBeGreaterThan(0)
      } finally { off() }
      expect(held).toHaveLength(2)
    } finally { info.mockRestore(); _forgetLiveSessionsForTesting() }
  })
})

describe('node-view.kept', () => {
  const task = (id: string) => ({ id, title: `Prune ${id}`, tags: ['garden'] }) as unknown as Task
  it('reads zero when empty', () => {
    expect(keptViewsReading(new Map())).toEqual({ entries: 0, objects: 0, bytes: 0, lists: 0, staleRows: 0 })
  })

  it('counts the views, the distinct lists they pin, and the rows only older lists hold', () => {
    const now = Array.from({ length: 300 }, (_, i) => task(`t${i}`))
    // An older list: the same rows but 100 of them since rewritten (new objects in the newest list).
    const older = now.map((t, i) => (i < 100 ? task(t.id) : t))
    const view = { threads: [{ id: 'th1', title: 'Seed trays', messages: [{ text: 'Order the seed trays' }] }], carried: [] }
    const kept = new Map<string, KeptViewLike>([
      ['a', { view, usedAt: 2, inputs: { all: now } }],
      ['b', { view, usedAt: 1, inputs: { all: older, around: now.slice(0, 3) } }],
    ])
    const r = keptViewsReading(kept)
    expect(r.entries).toBe(2)
    expect(r.lists).toBe(3)
    expect(r.staleRows).toBeGreaterThan(80)
    expect(r.staleRows).toBeLessThan(120)
    expect(r.objects).toBeGreaterThan(r.staleRows * 3)
    expect(r.bytes).toBeGreaterThan(603 * 8)
  })
})

describe('op-calls.calls', () => {
  it('reads zero when empty, and the kept answers\' characters and cells once a call is kept', async () => {
    _resetOpCallsForTesting()
    expect(opCallsMemoryReading()).toEqual({ entries: 0, chars: 0, objects: 0 })
    await runOnce('oc-census000001', 'task_list', { q: 'orchard' }, 's1', async () => ({ ok: true, data: { tasks: [row(1), row(2)] } }) as never)
    const r = opCallsMemoryReading()
    expect(r.entries).toBe(1)
    expect(r.chars).toBeGreaterThan(50)
    expect(r.objects).toBeGreaterThan(20)
    _resetOpCallsForTesting()
    expect(opCallsMemoryReading()).toEqual({ entries: 0, chars: 0, objects: 0 })
  })
})

describe('claude-code-session.instances', () => {
  it('reads zero when no session object is alive, and what their own fields hold otherwise', () => {
    expect(liveSessionsReading([])).toEqual({ entries: 0, objects: 0, bytes: 0 })
    class FakeSession {
      private _queued = new Map(Array.from({ length: 50 }, (_, i) => [`m${i}`, [{ message: `line ${i}`, messageId: `m${i}` }]]))
      private _keys = new Set(Array.from({ length: 40 }, (_, i) => `msg_${i}:text:${i}`))
      private _text = 'The orchard is watered'
      get size(): number { return this._queued.size + this._keys.size + this._text.length }
    }
    const sessions = [new FakeSession(), new FakeSession()]
    const r = liveSessionsReading(sessions)
    expect(r.entries).toBe(2)
    expect(r.objects).toBeGreaterThan(2 * (50 * 5 + 40 * 2))
    expect(r.bytes).toBeGreaterThan(r.objects * OBJECT_BYTES)
  })

  it('notes each object weakly: alive while held', () => {
    _forgetLiveSessionsForTesting()
    const a = { id: 'a' }
    noteLiveSession(a)
    expect(liveSessions()).toEqual([a])
    _forgetLiveSessionsForTesting()
  })
})

describe('the in-process daemon\'s rows', () => {
  it('read zero for an empty runtime', () => {
    const r = daemonMemoryReading({ sessions: new Map(), clients: [], agentSubs: new Map(), pending: [0, 0] })
    expect(r.cliSessions).toBe(0)
    expect(r.rows.every((x) => x.entries === 0 && x.objects === 0 && x.bytes === 0)).toBe(true)
  })

  it('count the sessions\' fold and task state, held frames, agent tails and waiting calls', () => {
    const session = (state: string) => ({
      state, proc: { pid: 1 }, subscribers: new Set([{}, {}]), args: ['--resume', 'abc'],
      foldState: { v: 10, bgTasks: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`bg${i}`, { terminal: false, isBackgrounded: true }])) },
      taskState: { tasks: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, status: 'running' })) },
    })
    const r = daemonMemoryReading({
      sessions: new Map([['s1', session('running')], ['s2', session('running')], ['s3', session('dead')]]),
      clients: [{ data: { sendQueue: ['{"ev":"x"}', '{"ev":"y"}'], sendQueueBytes: 20 } }, { data: undefined }],
      agentSubs: new Map([['sub', { files: new Map([['f', { carry: Buffer.alloc(64) }]]) }]]),
      pending: [2, 1, 0],
    })
    expect(r.cliSessions).toBe(3)
    expect(r.cliRunning).toBe(2)
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]))
    expect(by['daemon.sessions']!.entries).toBe(3)
    expect(by['daemon.sessions']!.objects).toBeGreaterThan(3 * (30 + 20 * 3))
    expect(by['daemon.sendQueues']).toMatchObject({ entries: 2, objects: 2 })
    expect(by['daemon.agentSubs']!.bytes).toBeGreaterThan(64)
    expect(by['daemon.pending']).toMatchObject({ entries: 3, objects: 12 })
    expect(by['daemon.pending']!.bytes).toBe(shapeBytes({ chars: 0, objects: 12, bytes: 0 }))
  })

  it('the holders read empty while no runtime runs here', () => {
    const off = registerInProcessDaemonMemory(() => null)
    try {
      const rows = readMemoryHolders().filter((x) => x.name.startsWith('daemon.'))
      expect(rows.map((x) => x.name).sort()).toEqual(['daemon.agentSubs', 'daemon.pending', 'daemon.sendQueues', 'daemon.sessions'])
      expect(rows.every((x) => x.entries === 0 && x.bytes === 0)).toBe(true)
    } finally { off() }
  })
})
