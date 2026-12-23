/**
 * The server's stream buffer notes when each block's first event arrived, and
 * sends it with a snapshot as `births`, by index, beside the blocks (src/web/session-stream-buffer.ts
 * StreamSnapshot.births). The browser takes it as the block's birth (web/src/stream/stream-reducer.ts
 * takeSnapshotBirths), so a page reloaded mid-turn still knows which history rows are too old to be
 * a block's twin. The blocks themselves are unchanged (a client that does not know the field sees
 * what it always saw), and every copy of a snapshot keeps the births in step with its blocks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { sessionStreamBuffer, budgetSnapshotBlocks } from '../../src/web/session-stream-buffer.js'

const SID = 'births-test-session'
const T0 = 1_900_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  sessionStreamBuffer.clear(SID)
})
afterEach(() => { vi.useRealTimers() })

describe('stream buffer births', () => {
  it('a text or thinking block is born at its first delta and keeps it as it grows; a call is born when it came', () => {
    sessionStreamBuffer.appendThinkingDelta(SID, 'Check', 'msg_A')
    vi.setSystemTime(T0 + 1_000)
    sessionStreamBuffer.appendThinkingDelta(SID, 'ing', 'msg_A')
    vi.setSystemTime(T0 + 2_000)
    sessionStreamBuffer.appendTextDelta(SID, 'Run', 'msg_A')
    vi.setSystemTime(T0 + 3_000)
    sessionStreamBuffer.appendTextDelta(SID, 'ning', 'msg_A')
    sessionStreamBuffer.appendToolUse(SID, 'tu_1', 'Bash', { command: 'ls' })
    vi.setSystemTime(T0 + 9_000)
    sessionStreamBuffer.appendTextDelta(SID, 'Done.', 'msg_B')
    const snap = sessionStreamBuffer.getSnapshot(SID)
    expect(snap.blocks.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_call', 'text'])
    expect(snap.births).toEqual([T0, T0 + 2_000, T0 + 3_000, T0 + 9_000])
  })

  it('the blocks carry no birth of their own (an older client sees the blocks it always saw)', () => {
    sessionStreamBuffer.appendTextDelta(SID, 'Hello', 'msg_A')
    const snap = sessionStreamBuffer.getSnapshot(SID)
    expect(snap.blocks[0]).toEqual({ type: 'text', content: 'Hello', msgId: 'msg_A' })
  })

  it('a subagent lane block has its own birth', () => {
    sessionStreamBuffer.appendTextDelta(SID, 'main', 'msg_A')
    vi.setSystemTime(T0 + 4_000)
    sessionStreamBuffer.appendTextDelta(SID, 'lane', 'msg_L', 'toolu_parent')
    expect(sessionStreamBuffer.getSnapshot(SID).births).toEqual([T0, T0 + 4_000])
  })

  it('the phone route trim keeps the births in step with the blocks it keeps', () => {
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(T0 + i * 1_000)
      sessionStreamBuffer.appendTextDelta(SID, 'x'.repeat(100), `msg_${i}`)
    }
    const snap = sessionStreamBuffer.getSnapshot(SID)
    const trimmed = budgetSnapshotBlocks(snap, 250)
    expect(trimmed.blocks.length).toBeLessThan(snap.blocks.length)
    expect(trimmed.births).toEqual(snap.births!.slice(snap.blocks.length - trimmed.blocks.length))
    // Nothing trimmed: the same births.
    expect(budgetSnapshotBlocks(snap).births).toEqual(snap.births)
  })
})
