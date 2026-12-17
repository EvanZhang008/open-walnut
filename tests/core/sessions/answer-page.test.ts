/**
 * The thread answers' pages (src/core/sessions/turn-end-transcript.ts answerPage): which build serves
 * the newest page (the short tail, or the 4 MB tail as before), what an older page asks of the builder,
 * and the stop rule of the older windows (src/core/session-history-pages.ts holdsTurnStartBy).
 * The allocation they save is measured in tests/core/org/thread-answers-allocation.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Row = { role: string; text: string; timestamp: string; msgId?: string }
type Built = { truncated: boolean; messages: Row[] }
type Shape = { messages: number; tail: number; start?: number; reached?: boolean }

const fake = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  /** What each build answers: by whether it is the short read. */
  answer: (_short: boolean): { page: Built; shape?: Shape } => ({ page: { truncated: false, messages: [] } }),
}))

vi.mock('../../../src/core/session-projection.js', () => ({
  buildSessionTranscript: async (_sid: string, opts: Record<string, unknown> & { onHistory?: (s: Shape) => void }) => {
    fake.calls.push(opts)
    const { page, shape } = fake.answer(opts.tailBytes !== undefined)
    if (shape) opts.onHistory?.(shape)
    return { version: 1, sessionId: _sid, exportedAt: '', ...page }
  },
}))

const { answerPage, TURN_END_SHORT_BYTES, EDGE_ROWS } = await import('../../../src/core/sessions/turn-end-transcript.js')
const { holdsTurnStartBy } = await import('../../../src/core/session-history-pages.js')

const T0 = Date.UTC(2026, 10, 1)
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** `n` history messages of one row each, a minute apart from minute `from`. */
const rows = (n: number, from: number): Row[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `bed ${i}`, timestamp: iso(from + i), msgId: `m${from + i}` }))
const SINCE = iso(100)

beforeEach(() => { fake.calls = [] })

describe('answerPage: the newest page', () => {
  it('asks the short tail with the page shape and the reach', async () => {
    fake.answer = () => ({ page: { truncated: false, messages: rows(3, 200) }, shape: { messages: 3, tail: 100, start: 0 } })
    await answerPage('s1', { since: SINCE })
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]).toMatchObject({ live: true, rich: true, visible: 200, since: SINCE, ids: true, lean: true, reach: SINCE, tailBytes: TURN_END_SHORT_BYTES })
  })

  it('serves from the short read when it read the whole history, began past its edge, or holds the turn start', async () => {
    for (const shape of [undefined, { messages: 40, tail: 100, start: EDGE_ROWS }, { messages: 40, tail: 100, start: 0, reached: true }]) {
      fake.calls = []
      const page = { truncated: shape !== undefined, messages: rows(40, 50) }
      fake.answer = () => ({ page, shape })
      const got = await answerPage('s1', { since: SINCE })
      expect(fake.calls).toHaveLength(1)
      expect(got.messages).toEqual(page.messages)
    }
  })

  it('short of the turn start, with rows past the edge newer than `since`: those rows, to page on from', async () => {
    const all = rows(12, 200)
    fake.answer = () => ({ page: { truncated: true, messages: all }, shape: { messages: 12, tail: 100, start: 0, reached: false } })
    const got = await answerPage('s1', { since: SINCE })
    expect(fake.calls).toHaveLength(1)
    // The first EDGE_ROWS messages the read's edge may have cut are left to the older page.
    expect(got.messages).toEqual(all.slice(EDGE_ROWS))
    expect(got.truncated).toBe(true)
  })

  it('rows of one message count once at the edge', async () => {
    const all = rows(10, 200)
    all.splice(1, 0, { ...all[0]!, text: 'its tool row' })
    fake.answer = () => ({ page: { truncated: true, messages: all }, shape: { messages: 10, tail: 100, start: 0, reached: false } })
    const got = await answerPage('s1', { since: SINCE })
    expect(got.messages[0]!.msgId).toBe(`m${200 + EDGE_ROWS}`)
  })

  it('reads the 4 MB tail as before when the short read reaches `since` without the turn start, or holds no row past its edge', async () => {
    for (const short of [rows(12, 90), rows(EDGE_ROWS, 200)]) {
      fake.calls = []
      const wide = rows(300, 0)
      fake.answer = (isShort) => (isShort ? { page: { truncated: true, messages: short }, shape: { messages: short.length, tail: 100, start: 0, reached: false } } : { page: { truncated: true, messages: wide } })
      const got = await answerPage('s1', { since: SINCE })
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[1]).toEqual({ live: true, rich: true, visible: 200, since: SINCE, ids: true, lean: true })
      expect(got.messages).toEqual(wide)
    }
  })
})

describe('answerPage: an older page', () => {
  it('asks the builder for windows that stop at the reach, cut at the held row', async () => {
    fake.answer = () => ({ page: { truncated: true, messages: rows(5, 0) } })
    await answerPage('s1', { since: SINCE, before: iso(150), beforeId: 'm150' })
    expect(fake.calls).toEqual([{ live: true, rich: true, visible: 200, since: SINCE, ids: true, lean: true, reach: SINCE, before: iso(150), beforeId: 'm150' }])
  })
})

describe('holdsTurnStartBy', () => {
  type H = { role: 'user' | 'assistant' | 'system'; text: string; timestamp: string; tools?: Array<{ name: string }>; injected?: boolean }
  /** Turns of his message, a tool call, the answer: from minute `from`, three minutes each. */
  const turns = (n: number, from = 0): H[] => Array.from({ length: n }, (_, k) => [
    { role: 'user' as const, text: `water bed ${k}`, timestamp: iso(from + 3 * k) },
    { role: 'assistant' as const, text: 'checking', timestamp: iso(from + 3 * k + 1), tools: [{ name: 'Bash' }] },
    { role: 'assistant' as const, text: `bed ${k} is watered`, timestamp: iso(from + 3 * k + 2) },
  ]).flat()
  const hold = (h: H[], reach: string) => holdsTurnStartBy(h as never, reach)

  it('holds a message of his at or before the reach that opened a turn, its answer before past the edge', () => {
    const h = turns(6)
    // Turn 3 starts at minute 9, after turn 2's answer (index 8, past the edge).
    expect(hold(h, iso(9))).toBe(true)
    expect(hold(h, iso(10))).toBe(true)
  })

  it('not when the only such message is newer than the reach, or its answer lies in the edge', () => {
    const h = turns(6)
    // At minute 5 the only turn start is turn 1's (index 3), inside the edge.
    expect(hold(h, iso(5))).toBe(false)
    expect(hold(turns(1), iso(100))).toBe(false)
  })

  it('a message of his sent while a tool call ran opens no turn; an injected line is none of his', () => {
    const two = turns(2)
    const call: H = { role: 'assistant', text: 'checking more', timestamp: iso(6), tools: [{ name: 'Bash' }] }
    const his: H = { role: 'user', text: 'and the roses', timestamp: iso(7) }
    // After a tool call the turn goes on; after an answer his message opens one.
    expect(hold([...two, call, his], iso(7))).toBe(false)
    expect(hold([...two, { ...call, tools: undefined }, his], iso(7))).toBe(true)
    const line: H = { role: 'user', text: 'skill text', timestamp: iso(6) }
    expect(hold([...two, { ...line, injected: true }], iso(6))).toBe(false)
    expect(hold([...two, line], iso(6))).toBe(true)
  })
})
