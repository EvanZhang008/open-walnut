/**
 * Which history reads ask for the replies as written (web/src/api/sessions.ts, `raw=1&written=1`):
 * a chat's open (its first screen, its whole read), and not when that chat is known to read none: with
 * only thread cards on, one drawn plain. Then, and with both experiments off, every read is sent
 * exactly as before, and a read that is no open is the same either way. The rows handed on carry no raw field, whatever the answer was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), on: new Set<string>() }))
vi.mock('@/api/client', async (orig) => ({ ...(await orig<object>()), apiGet: mocks.apiGet }))
vi.mock('@/stream/flight-recorder', () => ({ recordFlight: vi.fn() }))
vi.mock('@/hooks/useExperimental', async (orig) => ({ ...(await orig<object>()), experimentalOn: (id: string) => mocks.on.has(id) }))

import { fetchSessionHistory, fetchSessionHistoryBefore } from '@/api/sessions'
import { HELD_SESSIONS, HOLD_MS, forgetWrittenAnswers, noteChatReadsWritten, writtenAnswersOf } from '@/cache/written-answers'

const SID = 'sess-garden'
const NOTE = { who: 'walnut', kind: 'note', text: 'a note for the model' }
const ROWS = [
  { role: 'user', msgId: 'ask', timestamp: '2026-04-01T08:00:00.000Z', text: 'What does bed 1 need?', rawText: 'What does bed 1 need?' },
  { role: 'assistant', msgId: 'reply', timestamp: '2026-04-01T08:00:01.000Z', text: 'Water.', rawText: 'Water.\n<!-- a line the chat hides -->', asides: [NOTE] },
]
/** The same rows as any read that is not raw brings them (a person's own `rawText` was always served). */
const PLAIN = [ROWS[0], { role: 'assistant', msgId: 'reply', timestamp: '2026-04-01T08:00:01.000Z', text: 'Water.' }]

/** Every history read the page makes, by the query it sends. */
const READS: Array<{ what: string; open?: true; ask: () => Promise<unknown>; query: string }> = [
  { what: "an open's first screen", open: true, ask: () => fetchSessionHistory(SID, { source: 'streams', tail: 400 }), query: 'source=streams&screen=1&tail=400&turns=10' },
  { what: "an open's whole read", open: true, ask: () => fetchSessionHistory(SID, { tail: 400, copyOk: true }), query: 'tail=400&turns=10&loadingOk=1&olderFromOk=1&copyOk=1' },
  { what: 'the whole read of a chat that holds more rows', open: true, ask: () => fetchSessionHistory(SID, { tail: 900 }), query: 'tail=900&turns=10&loadingOk=1&olderFromOk=1' },
  { what: 'a delta', ask: () => fetchSessionHistory(SID, { since: 5, tail: 400 }), query: 'tail=400&since=5&staleOk=1&loadingDeltaOk=1&loadingOk=1&olderFromOk=1' },
  { what: 'the question after a held page, with the mark that came with it', ask: () => fetchSessionHistory(SID, { since: 5, tail: 400, fromHost: true, ahead: 'mark-1' }), query: 'tail=400&since=5&staleOk=1&loadingDeltaOk=1&loadingOk=1&olderFromOk=1&fromHost=1&ahead=mark-1' },
  { what: 'a few rows for a card', ask: () => fetchSessionHistory(SID, { tail: 12 }), query: 'tail=12&turns=10&loadingOk=1&olderFromOk=1' },
  { what: 'every row', ask: () => fetchSessionHistory(SID), query: 'loadingOk=1&olderFromOk=1' },
  { what: "the reader's own read", ask: () => fetchSessionHistory(SID, { tail: 600, turns: 0, raw: true }), query: 'tail=600&turns=0&raw=1&loadingOk=1&olderFromOk=1' },
  { what: 'an older page', ask: () => fetchSessionHistoryBefore(SID, ROWS[0]!.timestamp, 'ask'), query: `before=${encodeURIComponent(ROWS[0]!.timestamp)}&beforeId=ask&turns=20&loadingOk=1` },
]
const sent = () => mocks.apiGet.mock.calls.map(([, params]) => new URLSearchParams(params as Record<string, string>).toString())

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-04-01T09:00:00.000Z') })
  mocks.on.clear()
  mocks.apiGet.mockReset()
  mocks.apiGet.mockImplementation(async () => ({ messages: structuredClone(ROWS), cursor: 2 }))
  forgetWrittenAnswers()
  noteChatReadsWritten(SID, true)
})
afterEach(() => { vi.useRealTimers() })

describe('which reads ask for the replies as written', () => {
  it.each(READS)('both experiments off: $what is sent as it always was', async ({ ask, query }) => {
    await ask()
    expect(sent()).toEqual([query])
    expect(writtenAnswersOf(SID)).toEqual({ list: [], waiting: false })
  })

  it.each(READS)('only thread cards on, and the chat known to be drawn plain: $what is sent as it always was', async ({ ask, query }) => {
    mocks.on.add('threads_chat_cards')
    noteChatReadsWritten(SID, false)
    await ask()
    expect(sent()).toEqual([query])
  })

  it.each(['chat_hidden_parts', 'threads_chat_cards'].flatMap((id) => READS.map((r) => ({ id, ...r }))))('$id on, in a chat that reads them or cannot tell yet: $what', async ({ id, ask, query, open }) => {
    mocks.on.add(id)
    await ask()
    const q = new URLSearchParams(sent()[0])
    expect([q.get('raw'), q.get('written')]).toEqual(open ? ['1', '1'] : [new URLSearchParams(query).get('raw'), null])
    q.delete('written')
    if (open) q.delete('raw')
    expect(q.toString(), 'nothing else of it changed').toBe(query)
  })
})

it('a page held before the click hands on its host and the mark its question goes back with', async () => {
  mocks.apiGet.mockImplementation(async () => ({ messages: structuredClone(PLAIN), cursor: 2, held: true, heldFrom: 'shed', heldAsk: 'mark-1' }))
  expect(await fetchSessionHistory(SID, { tail: 400, heldOk: true })).toMatchObject({ held: true, heldFrom: 'shed', heldAsk: 'mark-1' })
})

describe('a chat found to be drawn plain while its whole read is out', () => {
  it('asks for it again as it was asked: one request, and the next open brings none', async () => {
    mocks.on.add('threads_chat_cards')
    let done!: (v: unknown) => void
    mocks.apiGet.mockImplementation(() => new Promise((ok) => { done = ok }))
    const first = new AbortController()
    const whole = (signal?: AbortSignal) => fetchSessionHistory(SID, { tail: 400, joinLoading: false, signal })
    const left = whole(first.signal)
    noteChatReadsWritten(SID, false)
    // The chat's effect runs again: it leaves its read and asks anew in the same moment.
    first.abort()
    const again = whole()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent()).toHaveLength(1)
    done({ messages: structuredClone(ROWS), cursor: 2 })
    expect((await again).messages).toEqual(PLAIN)
    await left
    mocks.apiGet.mockImplementation(async () => ({ messages: structuredClone(PLAIN), cursor: 2 }))
    await whole()
    expect(sent()[1]).toBe('tail=400&turns=10&loadingOk=1&olderFromOk=1')
  })
})

describe('what such an answer hands on', () => {
  beforeEach(() => { mocks.on.add('chat_hidden_parts') })
  const whole = () => fetchSessionHistory(SID, { tail: 400, joinLoading: false })
  const screen = () => fetchSessionHistory(SID, { source: 'streams', tail: 400 })

  it.each([
    ['a whole read', {}, whole, true],
    ['a first screen', { snapshot: 'x' }, screen, true],
    ['the copy shown while the host is asked', { stale: true, loading: { from: 'shed' } }, whole, false],
    ['the copy of a host that is away', { stale: true }, whole, false],
  ] as const)('%s: rows with no raw field, and the answer held for the reader only when it is one to read by', async (_what, more, ask, held) => {
    mocks.apiGet.mockImplementation(async () => ({ messages: structuredClone(ROWS), cursor: 2, ...more }))
    const result = await ask()
    expect(result.messages).toEqual(PLAIN)
    expect(writtenAnswersOf(SID).list.map((a) => a.rows)).toEqual(held ? [ROWS] : [])
  })

  it('a first screen with no aside in it may be from before they were kept: not one to read by, unless only cards are drawn', async () => {
    const old = ROWS.map(({ asides: _a, ...row }) => row)
    mocks.apiGet.mockImplementation(async () => ({ messages: structuredClone(old), snapshot: 'x' }))
    await screen()
    expect(writtenAnswersOf(SID).list).toEqual([])
    mocks.on.clear(); mocks.on.add('threads_chat_cards')
    await screen()
    expect(writtenAnswersOf(SID).list).toHaveLength(1)
  })

  it('says one is on its way until it is in, or failed', async () => {
    let fail!: (e: Error) => void
    mocks.apiGet.mockImplementation(() => new Promise((_, no) => { fail = no }))
    const read = whole()
    expect(writtenAnswersOf(SID).waiting).toBe(true)
    fail(new Error('host away'))
    await expect(read).rejects.toThrow('host away')
    expect(writtenAnswersOf(SID)).toEqual({ list: [], waiting: false })
  })

  it('is held a short while, for a few sessions, and not at all once the transcript was rewritten', async () => {
    await whole()
    vi.advanceTimersByTime(HOLD_MS)
    expect(writtenAnswersOf(SID).list, 'after its time').toEqual([])
    for (let i = 0; i <= HELD_SESSIONS; i++) await fetchSessionHistory(`sess-${i}`, { tail: 400 })
    expect(writtenAnswersOf('sess-0').list, 'the oldest session goes first').toEqual([])
    expect(writtenAnswersOf(`sess-${HELD_SESSIONS}`).list).toHaveLength(1)
    let done!: (v: unknown) => void
    mocks.apiGet.mockImplementation(() => new Promise((ok) => { done = ok }))
    const read = whole()
    forgetWrittenAnswers(SID)
    done({ messages: structuredClone(ROWS), cursor: 2 })
    expect((await read).messages).toEqual(PLAIN)
    expect(writtenAnswersOf(SID).list, 'asked before the rewrite').toEqual([])
  })
})
