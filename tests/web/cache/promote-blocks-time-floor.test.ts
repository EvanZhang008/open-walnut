/**
 * A row older than a block cannot be its twin by content (web/src/cache/promote-blocks.ts
 * ROW_CLOCK_SLACK_MS).
 *
 * After a wake, the reread appends the turns the agent wrote while the laptop slept, hours old,
 * past the turn watermark. When that lands after the new turn began, those rows are content
 * evidence for the new turn's blocks, and a finished block whose words equal one of them ("Done.")
 * was hidden until its own row landed. A block knows when its first delta reached the tab
 * (its birth, stream-reducer.ts bornAtOf); a row more than the slack older than that is not its twin. The two times come from
 * different machines (the session's host writes the row, the tab stamps the block on its estimate
 * of the server clock), so a row within the slack still is.
 */
import { describe, it, expect } from 'vitest'
import { computeAbsorbedIndices, ROW_CLOCK_SLACK_MS } from '@/cache/promote-blocks'
import { computeRenderFilter } from '@/stream/render-filter'
import { noteBornAt, type StreamingBlock } from '@/stream/stream-reducer'
import type { SessionHistoryMessage } from '@/types/session'

const T = Date.parse('2026-12-16T09:00:00.000Z')
const HOURS_2 = 2 * 3_600_000
const iso = (t: number) => new Date(t).toISOString()
const text = (content: string, bornAt?: number, msgId?: string): StreamingBlock =>
  noteBornAt({ type: 'text', content, ...(msgId ? { msgId } : {}) }, bornAt)
const thinking = (content: string, bornAt?: number): StreamingBlock =>
  noteBornAt({ type: 'thinking', content }, bornAt)
const tool = (toolUseId: string): StreamingBlock => ({ type: 'tool_call', toolUseId, name: 'Bash', status: 'done' })
const row = (t: string, at: number | undefined, extra: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage =>
  ({ role: 'assistant', text: t, timestamp: at === undefined ? '' : iso(at), msgId: `msg_row_${t.length}_${at ?? 0}`, ...extra })
const absorbed = (blocks: StreamingBlock[], delta: SessionHistoryMessage[]) =>
  [...computeAbsorbedIndices(blocks, delta, blocks.length).absorbed].sort()

describe('the time floor on content claims', () => {
  it('the slack is 10 s', () => {
    expect(ROW_CLOCK_SLACK_MS).toBe(10_000)
  })

  it('a row written two hours before the block does not hide it', () => {
    expect(absorbed([text('Done.', T)], [row('Done.', T - HOURS_2)])).toEqual([])
  })

  it('a row older than the block by just over the slack does not; one within it does', () => {
    expect(absorbed([text('Done.', T)], [row('Done.', T - ROW_CLOCK_SLACK_MS - 1)])).toEqual([])
    expect(absorbed([text('Done.', T)], [row('Done.', T - ROW_CLOCK_SLACK_MS)])).toEqual([0])
    expect(absorbed([text('Done.', T)], [row('Done.', T - 4_000)])).toEqual([0])
    expect(absorbed([text('Done.', T)], [row('Done.', T + 30_000)])).toEqual([0])
  })

  it('with an old and a new row of the same words, the block takes the new one and leaves the old for an older block', () => {
    const blocks = [text('ok', T - HOURS_2 - 1_000), tool('toolu_1'), text('ok', T)]
    expect(absorbed(blocks, [row('ok', T - HOURS_2), row('ok', T + 2_000)])).toEqual([0, 2])
    // Only the old row: the new block stays.
    expect(absorbed([text('ok', T)], [row('ok', T - HOURS_2), row('ok', T - HOURS_2 + 5)])).toEqual([])
  })

  it('an undated row, and a block with no birth (a server snapshot), match as before', () => {
    expect(absorbed([text('Done.', T)], [row('Done.', undefined)])).toEqual([0])
    expect(absorbed([text('Done.')], [row('Done.', T - HOURS_2)])).toEqual([0])
  })

  it('an id match is not touched by the floor', () => {
    expect(absorbed([text('Done.', T, 'msg_a')], [{ role: 'assistant', text: 'Done.', timestamp: iso(T - HOURS_2), msgId: 'msg_a' }])).toEqual([0])
  })

  it('a reply of several blocks joined into one row: an old joined row does not take them, a new one does', () => {
    const blocks = [text('Running the tests.', T), tool('toolu_1'), text('All green.', T + 3_000)]
    const joined = 'Running the tests.\nAll green.'
    expect(absorbed(blocks, [row(joined, T - HOURS_2)])).toEqual([])
    expect(absorbed(blocks, [row(joined, T + 4_000)])).toEqual([0, 2])
  })

  it('thinking: an old row with the same thought does not hide it, its own row does', () => {
    const thought = 'Checking the logs.'
    expect(absorbed([thinking(thought, T)], [row('', T - HOURS_2, { thinking: thought })])).toEqual([])
    expect(absorbed([thinking(thought, T)], [row('', T + 1_000, { thinking: thought })])).toEqual([0])
  })

  it('a page reloaded mid-turn: the turn\'s rows below its watermark absorb the blocks born in the turn, older rows do not', () => {
    // The page read the history once it loaded: the turn's first reply had landed already, so the
    // watermark sits after it. The blocks came in the server's snapshot, with the server's births.
    const history = [row('ok', T - HOURS_2), row('Done.', T + 3_000)]
    const blocks = [text('Done.', T), tool('toolu_1'), text('ok', T + 20_000), tool('toolu_2')]
    const { hidden } = computeRenderFilter({ blocks, messages: history, watermark: history.length, isStreaming: true, completedLen: 0 })
    expect(hidden.has(0)).toBe(true)
    expect(hidden.has(2)).toBe(false)
    // A block with no birth (an older server's snapshot) keeps the old rule: rows below the
    // watermark are not its evidence.
    const old = [text('Done.'), tool('toolu_1'), text('ok'), tool('toolu_2')]
    expect(computeRenderFilter({ blocks: old, messages: history, watermark: history.length, isStreaming: true, completedLen: 0 }).hidden.size).toBe(0)
  })

  it('the turn\'s rows below the watermark stop at the ask, an undated row and an older row', () => {
    const ask = (t: string, at: number): SessionHistoryMessage => ({ role: 'user', text: t, timestamp: iso(at), msgId: `u_${at}` })
    const blocks = [text('ok', T), tool('toolu_1')]
    const hiddenWith = (history: SessionHistoryMessage[]) =>
      computeRenderFilter({ blocks, messages: history, watermark: history.length, isStreaming: true, completedLen: 0 }).hidden.has(0)
    // The person's own "ok", just before the reply: the turn begins at it, and it is no reply's twin.
    expect(hiddenWith([ask('ok', T - 3_000)])).toBe(false)
    // The previous turn's last "ok", within the slack but before the ask: not the turn's.
    expect(hiddenWith([row('ok', T - 5_000), ask('go on', T - 2_000)])).toBe(false)
    // An undated row, or an older one, ends the walk: the turn's row behind it is not read.
    expect(hiddenWith([row('ok', T + 1_000), row('Elsewhere.', undefined)])).toBe(false)
    expect(hiddenWith([row('ok', T + 1_000), row('Earlier.', T - HOURS_2)])).toBe(false)
    // With none of those in the way, the turn's own row is read.
    expect(hiddenWith([ask('go on', T - 2_000), row('ok', T + 1_000)])).toBe(true)
  })

  it('through the render filter: the wake rows past the watermark leave the finished block on screen', () => {
    const history = [row('Earlier.', T - 3 * 3_600_000)]
    const watermark = history.length
    const blocks = [text('Done.', T), tool('toolu_1'), text('Looking at the next file', T + 2_000)]
    // The reread after the wake appends what the agent wrote while the laptop slept.
    const messages = [...history, row('Done.', T - HOURS_2), row('Looks good.', T - HOURS_2 + 60_000)]
    const { hidden } = computeRenderFilter({ blocks, messages, watermark, isStreaming: true, completedLen: 0 })
    expect(hidden.has(0)).toBe(false)
  })
})
