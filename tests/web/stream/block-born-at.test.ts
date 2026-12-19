/**
 * A streaming text or thinking block's birth: when its first delta reached the tab, on the Walnut
 * server's clock as the tab estimates it. It is kept beside the block, through every rewrite, the
 * cache's fold of a delta run, a cache copy and a reconnect's snapshot, and is never part of the
 * block (web/src/stream/stream-reducer.ts bornAtOf, noteBornAt, carryBornAt;
 * web/src/hooks/stream-restore.ts; web/src/cache/session-cache.ts settle, initStreamState).
 * promote-blocks.ts reads it as the floor for content claims (promote-blocks-time-floor.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { HostStatus } from '@/api/hosts'

const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected', onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {},
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb) },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
      sendRpc: async () => ({}),
    },
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(data) },
  }
})
vi.mock('@/api/hosts', () => ({ fetchHostStatus: async () => [], checkHostReadiness: async () => undefined, connectHost: async () => undefined }))
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))
vi.mock('@/api/sessions', () => ({ fetchSessionHistory: async () => ({ messages: [] }), HISTORY_TAIL_LIMIT: 400 }))

const reducer = await import('@/stream/stream-reducer')
const { restoredBlocks } = await import('@/hooks/stream-restore')
const store = await import('@/hooks/useHostStatus')
const cache = await import('@/cache/session-cache')
const born = reducer.bornAtOf

const T0 = 1_900_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  store.__resetHostStatusForTests()
})
afterEach(() => { vi.useRealTimers() })

describe('a block\'s birth', () => {
  it('a new text block takes the time of its first delta and keeps it while it grows', () => {
    let r = reducer.applyMainTextDelta([], '', 'Run', 'msg_a', 0)
    expect(born(r.blocks[0])).toBe(T0)
    vi.setSystemTime(T0 + 4_000)
    r = reducer.applyMainTextDelta(r.blocks, r.textBuffer, 'ning', 'msg_a', 0)
    expect(r.blocks[0]).toEqual({ type: 'text', content: 'Running', msgId: 'msg_a' })
    expect(born(r.blocks[0])).toBe(T0)
    const flushed = reducer.flushMainTextBuffer(r.blocks, 'Running the tests', 0)
    expect(born(flushed[0])).toBe(T0)
  })

  it('thinking and the subagent lanes the same', () => {
    let b = reducer.appendMainThinking([], 'Check', 'msg_a', 0)
    vi.setSystemTime(T0 + 2_000)
    b = reducer.appendMainThinking(b, 'ing', 'msg_a', 0)
    expect(b[0]).toMatchObject({ content: 'Checking' })
    expect(born(b[0])).toBe(T0)
    vi.setSystemTime(T0 + 3_000)
    let lane = reducer.appendLaneText([], { delta: 'a', parentToolUseId: 'toolu_p' })
    vi.setSystemTime(T0 + 4_000)
    lane = reducer.appendLaneText(lane, { delta: 'b', parentToolUseId: 'toolu_p' })
    expect(lane[0]).toMatchObject({ content: 'ab' })
    expect(born(lane[0])).toBe(T0 + 3_000)
    vi.setSystemTime(T0 + 5_000)
    let laneThink = reducer.appendLaneThinking([], { delta: 'x', parentToolUseId: 'toolu_p' })
    vi.setSystemTime(T0 + 9_000)
    laneThink = reducer.appendLaneThinking(laneThink, { delta: 'y', parentToolUseId: 'toolu_p' })
    expect(laneThink[0]).toMatchObject({ content: 'xy' })
    expect(born(laneThink[0])).toBe(T0 + 5_000)
  })

  it('a new block after a tool call has its own time', () => {
    let r = reducer.applyMainTextDelta([], '', 'First', 'msg_a', 0)
    const withTool = reducer.appendToolCall(r.blocks, { toolUseId: 'toolu_1', toolName: 'Bash', input: {} })
    vi.setSystemTime(T0 + 7_000)
    r = reducer.applyMainTextDelta(withTool, '', 'Second', 'msg_a', 0)
    expect(born(r.blocks[2])).toBe(T0 + 7_000)
  })

  it('is on the server clock once a host status frame has measured it', () => {
    const frame = { host: 'devbox', label: 'Dev box', connected: true, phase: 'connected', phaseLabel: '', steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, at: T0 + 5_000, serverNow: T0 + 5_000 } as unknown as HostStatus
    store.seedHostStatus(frame)
    expect(store.serverNow()).toBe(T0 + 5_000)
    const r = reducer.applyMainTextDelta([], '', 'Hi', undefined, 0)
    expect(born(r.blocks[0])).toBe(T0 + 5_000)
  })

  it('a reconnect snapshot (no births) keeps the births the chat held', () => {
    const held = reducer.applyMainTextDelta([], '', 'Runn', 'msg_a', 0).blocks
    vi.setSystemTime(T0 + 6_000)
    // The server took one more delta while the socket was down; its copy has no birth.
    const snapshot = [{ type: 'text', content: 'Running', msgId: 'msg_a' }] as typeof held
    const taken = restoredBlocks(held, snapshot)
    expect(taken[0]).toBe(snapshot[0])
    expect(born(taken[0])).toBe(T0)
    // The same blocks again: the held array stays (nothing draws).
    expect(restoredBlocks(held, [{ type: 'text', content: 'Runn', msgId: 'msg_a' }])).toBe(held)
    // A block the chat never held gets none.
    const other = [{ type: 'text', content: 'Elsewhere', msgId: 'msg_b' }] as typeof held
    expect(born(restoredBlocks(held, other)[0])).toBeUndefined()
  })

  it('a snapshot from the server: its births are taken, in step with its blocks only', () => {
    type Blocks = ReturnType<typeof reducer.applyMainTextDelta>['blocks']
    const snap = (): Blocks => [{ type: 'text', content: 'Done.', msgId: 'msg_a' }, { type: 'tool_call', toolUseId: 'toolu_1', name: 'Bash', status: 'done' }]
    const a = snap()
    reducer.takeSnapshotBirths(a, [T0 - 60_000, null])
    expect(born(a[0])).toBe(T0 - 60_000)
    expect(born(a[1])).toBeUndefined()
    // An older server sends none; a copy that dropped blocks without them is out of step: no birth,
    // no error, the old rule.
    const b = snap()
    reducer.takeSnapshotBirths(b, undefined)
    reducer.takeSnapshotBirths(b, [T0])
    expect(born(b[0])).toBeUndefined()
    // A server birth stands over the one the chat held.
    const held = reducer.applyMainTextDelta([], '', 'Done.', 'msg_a', 0).blocks
    const c = snap().slice(0, 1)
    reducer.takeSnapshotBirths(c, [T0 - 1_000])
    expect(born(restoredBlocks(held, [...c, { type: 'text', content: 'x' }] as typeof held)[0])).toBe(T0 - 1_000)
  })

  it('the cache seeded from a snapshot keeps the births it noted', () => {
    // The cache notes a birth from its own deltas.
    cache.trackSession('sid-born')
    cache.initStreamState('sid-born', [], true, 0)
    ws.emit('session:text-delta', { sessionId: 'sid-born', delta: 'Done', msgId: 'msg_a' })
    expect(born(cache.getStreamState('sid-born')!.blocks[0])).toBe(T0)
    vi.setSystemTime(T0 + 6_000)
    cache.initStreamState('sid-born', [{ type: 'text', content: 'Done.', msgId: 'msg_a' }], true, 0)
    const b = cache.getStreamState('sid-born')!.blocks[0]
    expect(b).toEqual({ type: 'text', content: 'Done.', msgId: 'msg_a' })
    expect(born(b)).toBe(T0)
  })

  it('the cache folds a run of deltas late: the block it opens is born at the run\'s first delta', () => {
    cache.trackSession('sid-run')
    cache.initStreamState('sid-run', [], true, 0)
    ws.emit('session:text-delta', { sessionId: 'sid-run', delta: 'Look', msgId: 'msg_r' })
    vi.setSystemTime(T0 + 8_000)
    ws.emit('session:text-delta', { sessionId: 'sid-run', delta: 'ing', msgId: 'msg_r' })
    const b = cache.getStreamState('sid-run')!.blocks[0]
    expect(b).toMatchObject({ type: 'text', content: 'Looking' })
    expect(born(b)).toBe(T0)
  })
})
