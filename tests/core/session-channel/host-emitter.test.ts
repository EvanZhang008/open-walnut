/**
 * The host's emitter (src/core/session-channel/host-emitter.ts): bus events and row writes of the
 * sessions this host owns become channel records, in order; flow goes to the channel only; the
 * leader's and the commands' events are never kept; a session that is not this host's never
 * reaches the log; row patches carry only what changed; `live` is written at most once per window
 * and only when it changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventually } from '../../helpers/wall-clock-cures.js'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventBus } from '../../../src/core/event-bus.js'
import { FactLog, type FactRecord } from '../../../src/core/session-channel/fact-log.js'
import { createHostEmitter, rowPatch, sessionIdOf, type HostEmitter } from '../../../src/core/session-channel/host-emitter.js'
import type { LiveState } from '../../../src/core/session-channel/host-api.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { noteSessionLiveChanged } from '../../../src/core/session-channel/row-hook.js'
import { startLoopBudget } from '../../../src/core/session-channel/start-budget.js'

const HOST = 'marina-box'
const OWN = '11111111-1111-4111-8111-111111111111'
const FOREIGN = '22222222-2222-4222-8222-222222222222'
const LATE = '33333333-3333-4333-8333-333333333333'

let dir = ''
let log: FactLog
let bus: EventBus
let emitter: HostEmitter
let rowFn: ((row: SessionRecord) => void) | null = null
let liveFn: ((sid: string) => void) | null = null
let flows: Array<[string, string]> = []
let live = new Map<string, LiveState>()
let offset = 0

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function row(sid: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: sid, taskId: 'task-marina-1', project: 'Marina', process_status: 'running', mode: 'default',
    startedAt: '2026-11-22T00:00:00.000Z', lastActiveAt: '2026-11-22T00:00:00.000Z', last_status_change: '2026-11-22T00:00:00.000Z',
    messageCount: 1, host: HOST, judge: 'host', streamEpoch: 'ep1', ...over,
  } as SessionRecord
}
/** Where the log stood once the emitter started (its start writes each own row whole first). */
let startHead = 0
async function records(from = startHead): Promise<FactRecord[]> {
  await log.flush()
  return log.read(from)
}

async function make(opts: { own?: SessionRecord[]; pendingMs?: number; liveMs?: number; handOf?: (row: SessionRecord) => string | undefined; realLiveHook?: boolean; judgedByLeaderNow?: () => boolean } = {}): Promise<void> {
  emitter = createHostEmitter({
    log, channel: { flow: (sid: string, name: string) => { flows.push([sid, name]) } } as never, hostKey: HOST,
    ownRows: async () => opts.own ?? [],
    liveOf: (sid) => live.get(sid) ?? null,
    offsetOf: () => offset,
    bus, rowListener: (fn) => { rowFn = fn },
    ...(opts.realLiveHook ? {} : { liveListener: (fn: ((sid: string) => void) | null) => { liveFn = fn } }),
    liveMs: opts.liveMs ?? 30, pendingMs: opts.pendingMs ?? 200,
    ...(opts.handOf ? { handOf: opts.handOf } : {}),
    ...(opts.judgedByLeaderNow ? { judgedByLeaderNow: opts.judgedByLeaderNow } : {}),
  })
  await emitter.start()
  await log.flush()
  startHead = log.head
}

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'host-emitter-'))
  log = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  bus = new EventBus()
  flows = []
  live = new Map()
  offset = 0
  rowFn = null
  liveFn = null
  startHead = 0
})
afterEach(async () => {
  emitter?.stop()
  vi.restoreAllMocks()
  await log.close()
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('sessionIdOf and rowPatch', () => {
  it('reads the id an event names, a transfer by its actual id', () => {
    expect(sessionIdOf('session:result', { sessionId: 'a' })).toBe('a')
    expect(sessionIdOf('session:started', { claudeSessionId: 'b' })).toBe('b')
    expect(sessionIdOf('transfer:fork-init', { actualId: 'c', preassignedId: 'x' })).toBe('c')
    expect(sessionIdOf('session:result', null)).toBeNull()
  })

  it('names what changed, null for what was cleared, and never a leader field', () => {
    const p = rowPatch(row(OWN, { messageCount: 1, errorMessage: 'x', title: 'a' }), row(OWN, { messageCount: 2, title: 'b' }))
    expect(p).toEqual({ messageCount: 2, errorMessage: null })
  })
})

describe('the emitter', () => {
  it('keeps the facts of its own session in order with their line, sends flow, and keeps nothing of the rest', async () => {
    await make({ own: [row(OWN)] })
    offset = 42
    bus.emit('session:tool-use', { sessionId: OWN, name: 'Bash' }, ['x'])
    bus.emit('session:text-delta', { sessionId: OWN, delta: 'hi' }, ['x'])
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    bus.emit('session:send', { sessionId: OWN, message: 'm' }, ['x'])
    bus.emit('session:result', { sessionId: OWN, result: 'done' }, ['x'])
    bus.emit('session:result', { sessionId: OWN, result: 'echo' }, ['x'], { source: 'host-channel' })
    const recs = await records()
    expect(recs.map((r) => r.name)).toEqual(['session:tool-use', 'session:result'])
    expect(recs[0]!.line).toEqual({ epoch: 'ep1', v: 42 })
    // The start's whole row of the session took its first place in the sequence.
    expect(recs.map((r) => r.sseq)).toEqual([2, 3])
    // Each keeps the destinations its emit named, for the leader to say it to the same subscribers.
    expect(recs.map((r) => r.to)).toEqual([['x'], ['x']])
    expect(flows).toEqual([[OWN, 'session:text-delta']])
  })

  it('ignores a session that is not this host\'s: its events, its flow and its row writes', async () => {
    await make({ own: [row(OWN)], pendingMs: 50 })
    rowFn!(row(FOREIGN, { judge: undefined }))
    rowFn!(row(FOREIGN, { host: 'another-box' }))
    bus.emit('session:result', { sessionId: FOREIGN, result: 'x' }, ['x'])
    bus.emit('session:text-delta', { sessionId: FOREIGN, delta: 'x' }, ['x'])
    await sleep(120)
    expect(await records()).toEqual([])
    expect(flows).toEqual([])
  })

  it('writes the first row it sees as born, then only patches, and nothing for a write that changed no host field', async () => {
    await make()
    rowFn!(row(OWN))
    rowFn!(row(OWN, { messageCount: 2, process_status: 'idle' }))
    rowFn!(row(OWN, { messageCount: 2, process_status: 'idle', title: 'Renamed by the leader' }))
    rowFn!(row(OWN, { messageCount: 2, process_status: 'idle', title: 'Renamed by the leader', errorMessage: undefined }))
    const recs = await records()
    expect(recs.map((r) => r.name)).toEqual(['row', 'row'])
    expect(recs[0]!.data).toMatchObject({ born: true, patch: { claudeSessionId: OWN, judge: 'host', host: HOST } })
    expect(recs[1]!.data).toEqual({ patch: { messageCount: 2, process_status: 'idle' } })
  })

  it('a born row echoes the hand of the start in flight for its task; a later patch carries none (S2)', async () => {
    await make({ handOf: (r) => (r.taskId === 'task-marina-1' ? 'cd'.repeat(9) : undefined) })
    rowFn!(row(OWN))
    rowFn!(row(OWN, { messageCount: 2 }))
    rowFn!(row('own-2', { taskId: 'task-other' }))
    const recs = await records()
    expect(recs[0]!.data).toMatchObject({ born: true, hand: 'cd'.repeat(9) })
    expect(recs[1]!.data).toEqual({ patch: { messageCount: 2 } })
    expect((recs[2]!.data as { hand?: string }).hand).toBeUndefined()
  })

  it('a row this host already had at start is patched, never born again', async () => {
    await make({ own: [row(OWN)] })
    rowFn!(row(OWN, { messageCount: 5 }))
    const recs = await records()
    expect(recs.map((r) => r.data)).toEqual([{ patch: { messageCount: 5 } }])
  })

  it('its start writes each own row whole once (a resync, never a start), so a write before it reaches the leader', async () => {
    await make({ own: [row(OWN, { messageCount: 9 }), row(FOREIGN, { host: 'another-box' })] })
    const recs = await records(0)
    expect(recs.map((r) => [r.sid, r.name])).toEqual([[OWN, 'row']])
    expect(recs[0]!.data).toMatchObject({ resync: true, patch: { claudeSessionId: OWN, messageCount: 9 } })
    expect((recs[0]!.data as { born?: unknown }).born).toBeUndefined()
    // The leader asks again for a row it could not apply: the same whole row, own rows only.
    await emitter.resync([OWN, FOREIGN])
    expect((await records()).map((r) => [r.sid, r.name, (r.data as { resync?: unknown }).resync])).toEqual([[OWN, 'row', true]])
  })

  it('a resync reads only the rows it names (host-boot.ts ownSessionRows reads just those whole)', async () => {
    const asked: Array<ReadonlySet<string> | undefined> = []
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async (only) => { asked.push(only); return [row(OWN), row(LATE)].filter((r) => !only || only.has(r.claudeSessionId)) },
    })
    await emitter.start()
    await log.flush()
    startHead = log.head
    await emitter.resync([OWN])
    expect(asked[0], 'the start reads every own row').toBeUndefined()
    expect([...(asked[1] ?? [])]).toEqual([OWN])
    expect((await records()).map((r) => [r.sid, r.name])).toEqual([[OWN, 'row']])
  })

  // The start's rows go a slice a turn (host-emitter.ts wholeRows): what comes while they are read
  // or go is neither lost nor sent older than it is.
  it('an event of a session that comes while the start reads its rows goes right after that row\'s record', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { await gate; return [row(OWN)] }, pendingMs: 50,
    })
    const started = emitter.start()
    await sleep(0)
    // The hold's own time passes (a fake clock for its timer only) while the start's rows are still read.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      bus.emit('session:result', { sessionId: OWN, result: 'done' }, ['x'])
      vi.advanceTimersByTime(120)
    } finally { vi.useRealTimers() }
    release()
    await started
    expect((await records(0)).map((r) => [r.sid, r.name])).toEqual([[OWN, 'row'], [OWN, 'session:result']])
  })

  it('a row written while the leader\'s resync reads the rows goes whole as written, never as the older copy read', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let reads = 0
    // The start reads the row as it is; the resync's read is the same row, read before the write below.
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { if (reads++ > 0) await gate; return [row(OWN, { messageCount: 1 })] },
    })
    await emitter.start()
    await log.flush()
    startHead = log.head
    const asked = emitter.resync([OWN])
    await sleep(0)
    rowFn!(row(OWN, { messageCount: 7 }))
    release()
    await asked
    const recs = (await records()).map((r) => r.data as { resync?: boolean; patch: { messageCount?: number } })
    expect(recs).toHaveLength(2)
    expect(recs[0]).toEqual({ patch: { messageCount: 7 } })
    expect(recs[1]).toMatchObject({ resync: true, patch: { claudeSessionId: OWN, messageCount: 7 } })
  })

  // A session that changes hands while the rows go never goes as the copy read: a hand-back, a drop
  // or a rename between the read and its record (each a turn of its own now).
  it('a row handed back while the start reads the rows is not sent, nor owned again', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { await gate; return [row(OWN), row(LATE)] },
    })
    const started = emitter.start()
    await sleep(0)
    // The stranded sweep hands OWN back: the store row is the leader's now, and the emitter forgets it.
    rowFn!(row(OWN, { host: 'another-box' }))
    emitter.disown([OWN])
    release()
    await started
    expect((await records(0)).map((r) => [r.sid, r.name])).toEqual([[LATE, 'row']])
    expect(emitter.owns(OWN)).toBe(false)
    expect(emitter.owns(LATE)).toBe(true)
  })

  it('a row dropped while the leader\'s resync reads the rows goes as its drop only, never whole again', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let reads = 0
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { if (reads++ > 0) await gate; return [row(OWN)] },
    })
    await emitter.start()
    await log.flush()
    startHead = log.head
    const asked = emitter.resync([OWN])
    await sleep(0)
    emitter.noteDrop([OWN])
    release()
    await asked
    expect((await records()).map((r) => [r.sid, r.name])).toEqual([[OWN, 'drop']])
    expect(emitter.owns(OWN)).toBe(false)
  })

  it('a rename of a row the start has not sent yet goes after that row, and the new id is no new start', async () => {
    // A turn a row: the rename comes after the first row went and before OWN's turn.
    vi.spyOn(startLoopBudget, 'over').mockReturnValue(true)
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => [row(LATE), row(OWN)],
    })
    const started = emitter.start()
    while (!emitter.owns(LATE)) await new Promise<void>((resolve) => setImmediate(resolve))
    expect(emitter.owns(OWN)).toBe(false)
    emitter.expectRename(OWN, FOREIGN)
    rowFn!(row(FOREIGN, { messageCount: 2 }))
    await started
    const recs = (await records(0)).map((r) => [r.sid, r.name, Object.keys(r.data as object).sort().join(',')])
    expect(recs.filter((r) => r[0] !== LATE)).toEqual([[OWN, 'row', 'patch,resync'], [FOREIGN, 'rename', 'from,to'], [FOREIGN, 'row', 'patch']])
    expect(emitter.owns(FOREIGN)).toBe(true)
    expect(emitter.owns(OWN)).toBe(false)
  })

  it('a held event of a session that is not this host\'s, due while the start\'s rows went, is dropped when they went', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const logs: string[] = []
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { await gate; return [row(OWN)] }, pendingMs: 50, onLog: (_level, msg) => { logs.push(msg) },
    })
    const started = emitter.start()
    await sleep(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      bus.emit('session:result', { sessionId: LATE, result: 'old' }, ['x'])
      vi.advanceTimersByTime(120)
    } finally { vi.useRealTimers() }
    release()
    await started
    expect(logs).toContain('session channel: events of a session that is not this host\'s were not kept')
    // A later start of that id here is a new session: its events from before are gone.
    rowFn!(row(LATE))
    expect((await records(0)).map((r) => [r.sid, r.name])).toEqual([[OWN, 'row'], [LATE, 'row']])
  })

  it('a held event of a line an earlier read already said is not kept again, and one kept carries its line', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let line = { v: 7, said: true }
    emitter = createHostEmitter({
      log, channel: null, hostKey: HOST, bus, rowListener: (fn) => { rowFn = fn }, liveListener: () => {},
      ownRows: async () => { await gate; return [row(OWN)] }, lineOf: () => line, offsetOf: () => 5,
    })
    const started = emitter.start()
    await sleep(0)
    bus.emit('session:tool-use', { sessionId: OWN, name: 'Bash' }, ['x'])
    line = { v: 9, said: false }
    bus.emit('session:tool-use', { sessionId: OWN, name: 'Read' }, ['x'])
    release()
    await started
    const recs = await records(0)
    expect(recs.map((r) => [r.name, (r.data as { name?: string }).name ?? null])).toEqual([['row', null], ['session:tool-use', 'Read']])
    expect(recs[1]!.src).toBe(9)
  })

  it('a patch the log did not take rides the next one', async () => {
    await make({ own: [row(OWN)] })
    const append = log.append.bind(log)
    let fail = true
    log.append = ((...a: Parameters<typeof log.append>) => { if (fail) { fail = false; throw new Error('disk full') } return append(...a) }) as typeof log.append
    rowFn!(row(OWN, { process_status: 'stopped' }))
    rowFn!(row(OWN, { process_status: 'stopped', messageCount: 3 }))
    expect((await records()).map((r) => r.data)).toEqual([{ patch: { process_status: 'stopped', messageCount: 3 } }])
  })

  it('holds the events that beat their row, and keeps them after the born row in order', async () => {
    await make()
    bus.emit('session:started', { sessionId: LATE }, ['x'])
    bus.emit('session:tool-use', { sessionId: LATE, name: 'Read' }, ['x'])
    rowFn!(row(LATE))
    bus.emit('session:result', { sessionId: LATE, result: 'r' }, ['x'])
    const recs = await records()
    expect(recs.map((r) => r.name)).toEqual(['row', 'session:started', 'session:tool-use', 'session:result'])
    expect(recs.map((r) => r.sseq)).toEqual([1, 2, 3, 4])
  })

  it('drops held events whose row never becomes this host\'s', async () => {
    await make({ pendingMs: 40 })
    bus.emit('session:started', { sessionId: LATE }, ['x'])
    await sleep(90)
    rowFn!(row(LATE))
    const recs = await records()
    expect(recs.map((r) => r.name)).toEqual(['row'])
  })

  it('writes live at most once per window, only when it changed, and not for the restless fields alone', async () => {
    await make({ own: [row(OWN)], liveMs: 30 })
    live.set(OWN, { turnGen: 1, processStatus: 'running', consumedOffset: 10 })
    for (let i = 0; i < 20; i++) bus.emit('session:tool-use', { sessionId: OWN, name: 'Bash' }, ['x'])
    await sleep(80)
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    await sleep(80)
    live.set(OWN, { turnGen: 1, processStatus: 'running', consumedOffset: 99 })
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    await sleep(80)
    live.set(OWN, { turnGen: 2, processStatus: 'idle', consumedOffset: 120 })
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    // The last change is written within its window; an extra write before it never matches.
    await vi.waitFor(async () => {
      const lives = (await records()).filter((r) => r.name === 'live').map((r) => (r.data as { state: LiveState }).state)
      expect(lives).toEqual([
        { turnGen: 1, processStatus: 'running', consumedOffset: 10 },
        { turnGen: 2, processStatus: 'idle', consumedOffset: 120 },
      ])
    })
  })

  it('a rename continues the session\'s sequence under the new id; a drop forgets it', async () => {
    await make({ own: [row(OWN)] })
    bus.emit('session:result', { sessionId: OWN, result: 'a' }, ['x'])
    emitter.noteRename(OWN, LATE)
    bus.emit('session:result', { sessionId: LATE, result: 'b' }, ['x'])
    bus.emit('session:result', { sessionId: OWN, result: 'gone' }, ['x'])
    emitter.noteDrop([LATE])
    bus.emit('session:result', { sessionId: LATE, result: 'after drop' }, ['x'])
    await sleep(250)
    const recs = await records()
    expect(recs.map((r) => [r.sid, r.name, r.sseq])).toEqual([
      [OWN, 'session:result', 2], [LATE, 'rename', 3], [LATE, 'session:result', 4], [LATE, 'drop', 5],
    ])
    expect(emitter.ownSessionOfTask('task-marina-1')).toBeNull()
  })

  it('R2-M1: a session that leaves the runner says so once ({gone}); each leader link gets every own session\'s live state again', async () => {
    const IDLE_ROW = '44444444-4444-4444-8444-444444444444'
    await make({ own: [row(OWN), row(LATE, { process_status: 'running' }), row(IDLE_ROW, { process_status: 'stopped' })], liveMs: 10 })
    live.set(OWN, { turnGen: 1, processStatus: 'running', pendingPermission: true })
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    const lives = async () => (await records()).filter((r) => r.name === 'live').map((r) => [r.sid, (r.data as { state: LiveState }).state])
    // Records only add up: the first one is the one the state change sent.
    await eventually('the live state sent', async () => (await lives()).length > 0)
    expect(await lives()).toEqual([[OWN, { turnGen: 1, processStatus: 'running', pendingPermission: true }]])
    // A leader restarted and linked again: nothing changed here, and it gets the state anew;
    // a row that reads live with nothing live here is said gone (a leader may hold it from before).
    emitter.relive()
    expect(await lives()).toEqual([
      [OWN, { turnGen: 1, processStatus: 'running', pendingPermission: true }],
      [OWN, { turnGen: 1, processStatus: 'running', pendingPermission: true }],
      [LATE, { gone: true }],
    ])
    // The session ends here: once, then nothing more.
    live.delete(OWN)
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    await sleep(40)
    bus.emit('session:status-changed', { sessionId: OWN }, ['x'])
    await sleep(40)
    expect((await lives()).slice(3)).toEqual([[OWN, { gone: true }]])
    // Linked again: already said gone, and a stopped row with no live object says nothing.
    emitter.relive()
    expect((await lives()).length).toBe(4)
  })

  it('a live change no row write or event shows (an ACP attach) writes the own session\'s live record; a session not its own, or after stop, none', async () => {
    await make({ own: [row(OWN)], liveMs: 10 })
    const lives = async () => (await records()).filter((r) => r.name === 'live').map((r) => [r.sid, (r.data as { state: LiveState }).state])
    expect(liveFn).not.toBeNull()
    live.set(OWN, { processStatus: 'idle', acp: { workerLive: true, sessionControls: [{ id: 'mode' }] } })
    live.set(FOREIGN, { processStatus: 'idle' })
    liveFn!(OWN)
    liveFn!(FOREIGN)
    await vi.waitFor(async () => expect(await lives()).toEqual([[OWN, { processStatus: 'idle', acp: { workerLive: true, sessionControls: [{ id: 'mode' }] } }]]))
    emitter.stop()
    expect(liveFn).toBeNull()
  })

  it('the store\'s live hook (row-hook.ts noteSessionLiveChanged) reaches the emitter it installed, and nothing once stopped', async () => {
    await make({ own: [row(OWN)], liveMs: 10, realLiveHook: true })
    live.set(OWN, { processStatus: 'idle', acp: { workerLive: true } })
    noteSessionLiveChanged(OWN)
    const lives = async () => (await records()).filter((r) => r.name === 'live').length
    await vi.waitFor(async () => expect(await lives()).toBe(1))
    emitter.stop()
    live.set(OWN, { processStatus: 'idle', acp: { workerLive: false } })
    noteSessionLiveChanged(OWN)
    await sleep(40)
    expect(await lives()).toBe(1)
  })

  it('a drop the leader asked for is answered with a drop record, also for a session this host no longer has', async () => {
    await make({ own: [row(OWN)] })
    emitter.noteDrop(['sid-never-here'])
    emitter.noteDrop([OWN, 'sid-never-here'], { answer: true })
    // A drop is appended at once: records() flushes it.
    expect((await records()).map((r) => [r.sid, r.name])).toEqual([[OWN, 'drop'], ['sid-never-here', 'drop']])
    expect(emitter.owns(OWN)).toBe(false)
  })
})

describe('the facts of a stand-down', () => {
  it('a fact kept while this host stands down for an older leader says that leader judged it; the rest say nothing', async () => {
    let down = false
    await make({ own: [row(OWN)], judgedByLeaderNow: () => down })
    bus.emit('session:result', { sessionId: OWN, result: 'judged here' }, ['x'])
    down = true
    bus.emit('session:result', { sessionId: OWN, result: 'judged by the older leader' }, ['x'])
    bus.emit('session:batch-completed', { sessionId: OWN }, ['x'])
    // A fact held for a row that is not here yet keeps the answer of its own time.
    bus.emit('session:result', { sessionId: LATE, result: 'held' }, ['x'])
    down = false
    rowFn!(row(LATE))
    bus.emit('session:result', { sessionId: OWN, result: 'after the stand-up' }, ['x'])
    const facts = (await records()).filter((r) => r.name.startsWith('session:'))
    expect(facts.map((r) => [r.sid === OWN ? 'own' : 'late', r.name, r.judgedBy ?? null])).toEqual([
      ['own', 'session:result', null],
      ['own', 'session:result', 'leader'],
      ['own', 'session:batch-completed', 'leader'],
      ['late', 'session:result', 'leader'],
      ['own', 'session:result', null],
    ])
  })
})
