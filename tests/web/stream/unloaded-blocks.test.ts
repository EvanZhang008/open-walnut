/**
 * A block whose row is above (or in a hole of) the loaded history is not drawn at the end of the chat.
 *
 * 2026-12-23: a session another program wrote 200 turns on opened at its newest 400 rows. The row of
 * the last turn Walnut had streamed was above them, no loaded row stood for its blocks, and its reply
 * was drawn under the newest one (render-filter.ts unloadedBlocks). The rule is the sent bubble's
 * (utils/unloaded-rows.ts), and it holds for EVERY kind of stream block: `MAKE` below is typed by
 * StreamingBlock['type'], so a new kind does not compile until it says how it is made, and then it
 * must have a birth in the page's reducer and in the server's buffer, or the tests turn red.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  appendMainThinking, appendPermissionBlock, appendSystemBlock, appendToolCall, appendUserLineBlock, backfillToolResult,
  bornAtOf, noteBornAt, resolvePermissionBlock, takeSnapshotBirths, writeMainText, type StreamingBlock,
} from '@/stream/stream-reducer'
import { allBlocksAbsorbed, computeRenderFilter } from '@/stream/render-filter'
import { unloadedSpans } from '@/utils/unloaded-rows'
import type { SessionHistoryMessage } from '@/types/session'
import { sessionStreamBuffer } from '../../../src/web/session-stream-buffer.js'

const SID = 'unloaded-blocks-test'
const T0 = 1_900_000_000_000
const MIN = 60_000
const iso = (ms: number) => new Date(ms).toISOString()

/** Each kind of block, made and (where it can be) rewritten, by the page's reducer and by the server. */
const MAKE: Record<StreamingBlock['type'], { page: () => StreamingBlock[]; later?: (b: StreamingBlock[]) => StreamingBlock[]; server: () => void }> = {
  text: { page: () => writeMainText([], 'Old reply', 'msg_old', 0), server: () => sessionStreamBuffer.appendTextDelta(SID, 'Old reply', 'msg_old') },
  thinking: { page: () => appendMainThinking([], 'Hm', 'msg_old', 0), server: () => sessionStreamBuffer.appendThinkingDelta(SID, 'Hm', 'msg_old') },
  tool_call: {
    page: () => appendToolCall([], { toolUseId: 'tu_old', toolName: 'Bash' }),
    later: (b) => backfillToolResult(appendToolCall(b, { toolUseId: 'tu_old', toolName: 'Bash', input: { command: 'ls' } }), 'tu_old', 'ok', false),
    server: () => sessionStreamBuffer.appendToolUse(SID, 'tu_old', 'Bash', { command: 'ls' }),
  },
  system: { page: () => appendSystemBlock([], { variant: 'error', message: 'Session error' }), server: () => sessionStreamBuffer.appendSystem(SID, 'error', 'Session error') },
  permission: {
    page: () => appendPermissionBlock([], { requestId: 'req_old', toolName: 'Bash' }),
    later: (b) => resolvePermissionBlock(b, 'req_old', true),
    server: () => { sessionStreamBuffer.appendPermission(SID, 'req_old', 'Bash'); sessionStreamBuffer.resolvePermission(SID, 'req_old', 'allowed') },
  },
  user_line: { page: () => appendUserLineBlock([], 'uuid_old'), server: () => sessionStreamBuffer.appendUserLine(SID, 'uuid_old') },
}
const KINDS = Object.keys(MAKE) as StreamingBlock['type'][]

/** `turns` written outside, one a minute from `from`: the loaded window. */
const windowRows = (from: number, turns = 3): SessionHistoryMessage[] => Array.from({ length: turns }, (_, i) => [
  { role: 'user', text: `ask ${i}`, timestamp: iso(from + i * MIN), msgId: `u${i}` },
  { role: 'assistant', text: `reply ${i}`, timestamp: iso(from + i * MIN + 5_000), msgId: `a${i}` },
] as SessionHistoryMessage[]).flat()

/** The blocks placed above the loaded rows, in order. */
const placed = (r: { unloaded: Set<number> }) => [...r.unloaded].sort((a, b) => a - b)

function filter(blocks: StreamingBlock[], messages: SessionHistoryMessage[], o: { fromStart?: boolean; streaming?: boolean; completedLen?: number; gaps?: Array<{ beforeTs?: string; afterTs?: string }> } = {}) {
  return computeRenderFilter({
    blocks, messages, watermark: messages.length, isStreaming: o.streaming ?? false,
    completedLen: o.completedLen ?? blocks.length, unloaded: unloadedSpans(messages, o.fromStart ?? false, o.gaps),
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  sessionStreamBuffer.clear(SID)
})
afterEach(() => { vi.useRealTimers() })

describe('every kind of block has a birth, so every kind has a place', () => {
  it.each(KINDS)('%s: from a live event, and kept when the block is rewritten', (kind) => {
    const made = MAKE[kind].page()
    expect(made.map((b) => b.type)).toEqual([kind])
    expect(bornAtOf(made[0]!)).toBe(T0)
    vi.setSystemTime(T0 + 5_000)
    const later = MAKE[kind].later?.(made) ?? made
    expect(bornAtOf(later[0]!)).toBe(T0)
  })

  it.each(KINDS)('%s: in the server\'s snapshot, taken by the page', (kind) => {
    MAKE[kind].server()
    vi.setSystemTime(T0 + 5_000)
    const snap = sessionStreamBuffer.getSnapshot(SID)
    expect(snap.births).toEqual([T0])
    const blocks = snap.blocks as StreamingBlock[]
    takeSnapshotBirths(blocks, snap.births)
    expect(bornAtOf(blocks[0]!)).toBe(T0)
  })

  it.each(KINDS)('%s: born before the first loaded row, it is not drawn at the end', (kind) => {
    const blocks = MAKE[kind].later?.(MAKE[kind].page()) ?? MAKE[kind].page()
    const r = filter(blocks, windowRows(T0 + MIN))
    expect([...r.unloaded]).toEqual([0])
    expect(r.unmatched).toEqual([])
    // Placed, not absorbed: nothing drops the block, so it can still show in its place.
    expect(allBlocksAbsorbed(blocks, r.hidden, false)).toBe(false)
  })
})

describe('only what is really above the loaded rows', () => {
  const reply = () => MAKE.text.page()

  it('the whole history is loaded: a block with no row stays drawn', () => {
    expect(placed(filter(reply(), windowRows(T0 + MIN), { fromStart: true }))).toEqual([])
  })

  it('older rows are loaded and its own is not among them: it shows again', () => {
    const r = filter(reply(), [...windowRows(T0 - 10 * MIN), ...windowRows(T0 + MIN)])
    expect([...r.hidden, ...r.unloaded]).toEqual([])
    expect(r.unmatched).toHaveLength(1)
  })

  it('newer than the first loaded row: a reply not saved yet stays drawn', () => {
    expect(placed(filter(reply(), windowRows(T0 - 5 * MIN)))).toEqual([])
  })

  it('its row is loaded: absorbed, as before', () => {
    const r = filter(reply(), [{ role: 'assistant', text: 'Old reply', msgId: 'msg_old', timestamp: iso(T0 + 1_000) } as SessionHistoryMessage, ...windowRows(T0 + MIN)])
    expect([[...r.hidden], [...r.unloaded]]).toEqual([[0], []])
  })

  it('inside a gap of the loaded rows: not drawn; outside it: drawn', () => {
    const rows = [...windowRows(T0 - 10 * MIN), ...windowRows(T0 + 10 * MIN)]
    const gap = { beforeTs: rows[5]!.timestamp, afterTs: rows[6]!.timestamp }
    expect(placed(filter(reply(), rows, { fromStart: true, gaps: [gap] }))).toEqual([0])
    expect(placed(filter(reply(), rows, { fromStart: true }))).toEqual([])
  })

  it('the first block of a gap may be born just before the row above it: still the gap\'s', () => {
    const rows = [...windowRows(T0 - 2 * MIN - 1_000), ...windowRows(T0 + 10 * MIN)]
    const gap = { beforeTs: rows[5]!.timestamp, afterTs: rows[6]!.timestamp }
    expect(Date.parse(gap.beforeTs!)).toBeGreaterThan(T0)
    expect(placed(filter(reply(), rows, { fromStart: true, gaps: [gap] }))).toEqual([0])
  })

  it('a reply the turn went on past keeps its birth in the server\'s buffer', () => {
    MAKE.text.server()
    vi.setSystemTime(T0 + 5_000)
    sessionStreamBuffer.keepReply(SID, 'msg_old')
    expect(sessionStreamBuffer.getSnapshot(SID).births).toEqual([T0])
  })

  it('a card that waits on the person is drawn, however old', () => {
    const waiting = appendPermissionBlock([], { requestId: 'req', toolName: 'AskUserQuestion' })
    expect(placed(filter(waiting, windowRows(T0 + MIN)))).toEqual([])
  })

  it('a long turn still running: its first blocks are above the window, the words being written are not', () => {
    let blocks = appendToolCall(writeMainText([], 'First step', 'm1', 0), { toolUseId: 'tu_1', toolName: 'Bash' })
    vi.setSystemTime(T0 + 5 * MIN)
    blocks = writeMainText(blocks, 'Newest words', 'm9', 0)
    expect(placed(filter(blocks, windowRows(T0 + MIN), { streaming: true, completedLen: 0 }))).toEqual([0, 1])
    // The tail stays even when a host's fast clock dates the rows after it.
    expect(placed(filter(blocks, windowRows(T0 + 9 * MIN), { streaming: true, completedLen: 0 }))).toEqual([0, 1])
  })

  it('a block with no birth (an older server) is no newer than the next one with one; alone it stays drawn', () => {
    const call: StreamingBlock = { type: 'tool_call', toolUseId: 'tu', name: 'Bash', status: 'done', result: '' }
    const text = noteBornAt<StreamingBlock>({ type: 'text', content: 'After it' }, T0)
    expect(placed(filter([call, text], windowRows(T0 + MIN)))).toEqual([0, 1])
    expect(placed(filter([call], windowRows(T0 + MIN)))).toEqual([])
  })
})
