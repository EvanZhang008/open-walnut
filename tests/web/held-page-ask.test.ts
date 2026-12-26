/**
 * The page's half of a chat held by the server before the click (core/sessions/history-held-before-click.ts):
 * an open says it takes such an answer, and asks the host at once what came since (`held`). Nothing new
 * moves nothing on the page; anything new, or a row that says something else, is laid on it from that one
 * answer. A slow answer is said on the page when the server says it, never before. A read that rebuilds the chat never takes a held answer.
 * Rendered the way tests/web/turn-end-read-hook.test.ts renders the hook.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { POLLED_HOST_READ_MS } from '../../src/core/hosts/polled-read-wait.js'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Opts = { since?: number; source?: string; heldOk?: boolean; fromHost?: boolean; ahead?: string; reviseIds?: string[] }
const fake = vi.hoisted(() => ({
  asks: [] as Array<{ sid: string } & Opts>,
  open: { messages: [] as unknown[], held: false },
  cached: undefined as undefined | { messages: unknown[]; msgCount: number },
  news: [] as Array<(() => unknown)>,
  line: [] as string[],
  down: false,
  wholeMs: 0,
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sid: string, opts: Opts = {}) => {
    fake.asks.push({ sid, ...opts })
    if (opts.source) return { messages: fake.open.messages.slice(-1), total: fake.open.messages.length }
    if (opts.since !== undefined) return (fake.news.shift() ?? (() => ({ messages: [], cursor: opts.since, delta: true })))()
    if (fake.wholeMs) await new Promise((r) => setTimeout(r, fake.wholeMs))
    if (fake.down) return { messages: fake.open.messages, stale: true, staleReason: 'away' }
    return { messages: fake.open.messages, cursor: fake.open.messages.length, total: fake.open.messages.length, delta: false, ...(fake.open.held && opts.heldOk ? { held: true, heldAsk: `mark-${fake.asks.length}` } : {}) }
  },
  fetchSessionHistoryBefore: async () => ({ messages: [], reachedStart: true }),
}))
vi.mock('@/cache/session-cache', () => ({ trackSession: () => {}, getHistoryCache: () => fake.cached, setHistoryCache: () => {} }))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: async () => null }))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))
vi.mock('@/utils/session-open-latency', () => ({
  hasReadableOpenRows: (rows: unknown[]) => rows.length > 0,
  rowsChange: () => ({}),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => () => {},
  sessionOpenCurrentRecorder: () => Object.assign(() => { fake.line.push('current') }, {
    held: () => { fake.line.push('held'); return { asked: (a: string) => { fake.line.push(a) }, read: (changed: boolean) => { fake.line.push(`read ${changed ? 'changed' : 'same'}`) }, drop: () => {} } },
    drop: () => {},
  }),
  sessionOpenStageRecorder: () => () => {},
}))
const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
const row = (id: string, o: Record<string, unknown> = {}) => ({ role: id.startsWith('u') ? 'user' : 'assistant', text: id, msgId: id, ...o })
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  Object.assign(fake, { asks: [], open: { messages: [row('u-1'), row('a-1')], held: true }, cached: undefined, news: [], line: [], down: false, wholeMs: 0 })
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
let shown: unknown[] = []
let draws = 0
let stale: unknown = null
let failed: unknown = null
let says: Array<string | null> = []
let rows: Array<Record<string, unknown>> = []
function Chat({ sid, version = 0 }: { sid: string; version?: number }) {
  const { messages, stale: now, error, loadingFrom } = useSessionHistory(sid, version, true)
  if (says.at(-1) !== loadingFrom) says.push(loadingFrom)
  rows = messages as never
  stale = now
  failed = error
  shown = messages.map((m) => m.text)
  draws++
  return null
}
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const open = async (sid = 's-1', version = 0) => { await act(async () => { root.render(createElement(Chat, { sid, version })) }); await wait(100) }
/** The host's answer, `ms` after it was asked. */
const after = (ms: number, v: unknown) => () => new Promise((r) => setTimeout(() => r(v), ms))
const nothingNew = { messages: [], cursor: 2, delta: true }
/** What the server answers a question its host has not answered by the request ceiling. */
const stillLoading = after(POLLED_HOST_READ_MS, { messages: [], delta: true, stale: true, staleReason: 'slow', loading: { from: 'the greenhouse' } })
const deltas = () => fake.asks.filter((a) => a.since !== undefined)

describe('an open answered from a held page', () => {
  it('asks once for what is new, as its rows are handed over, and draws nothing when there is none', async () => {
    fake.news = [after(300, nothingNew)]
    await open()
    expect(fake.asks.filter((a) => !a.source && a.since === undefined).map((a) => a.heldOk)).toEqual([true])
    expect(shown).toEqual(['u-1', 'a-1'])
    // With the mark of this very answer: the server may have asked the host already.
    expect(deltas().map((a) => [a.since, a.fromHost, a.ahead])).toEqual([[2, true, `mark-${1 + fake.asks.findIndex((a) => a.heldOk)}`]])
    const before = draws
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(draws).toBe(before)
    expect(fake.line).toEqual(['held', 'same'])
  })

  it('the same from the page\'s own copy of the chat', async () => {
    fake.cached = { messages: [row('u-1'), row('a-1')], msgCount: 2 }
    await open()
    await wait(2_000)
    expect(fake.asks.map((a) => a.heldOk ?? (a.since !== undefined ? 'delta' : 'other'))).toEqual([true, 'delta'])
  })

  it('an answer of its host needs no second ask', async () => {
    fake.open.held = false
    await open()
    await wait(5_000)
    expect(deltas()).toEqual([])
    expect(fake.line).toEqual(['current'])
  })

  it('rows it lacked are shown from that one answer: its host is asked no second time', async () => {
    fake.news = [after(300, { messages: [row('u-2'), row('a-2')], cursor: 4, delta: true })]
    await open()
    expect(shown).toEqual(['u-1', 'a-1'])
    await wait(320)
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(fake.line).toEqual(['held', 'short', 'read changed'])
    // A turn's end after it reads on from there, as ever.
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await wait(100)
    expect(deltas().map((a) => [a.since, a.fromHost, typeof a.ahead])).toEqual([[2, true, 'string'], [4, undefined, 'undefined']])
  })

  it('rows it lacked come with the whole chat when the host cannot answer by the rows held', async () => {
    fake.news = [after(300, { messages: [row('u-1'), row('a-1', { text: 'said anew' }), row('a-2')], cursor: 3, total: 3, delta: false })]
    await open()
    await wait(2_000)
    expect(shown).toEqual(['u-1', 'said anew', 'a-2'])
    expect(fake.asks.filter((a) => !a.source)).toHaveLength(2)
    expect(fake.line).toEqual(['held', 'short', 'read changed'])
  })

  describe('its host slow', () => {
    it.each([
      ['a chat this page has none of', false, nothingNew],
      ['a chat this page has a copy of', true, nothingNew],
      ['a page that lacked rows', false, { messages: [row('u-2')], cursor: 3, delta: true }],
    ])('an answer that takes a second and a half is said nowhere: %s', async (_what, copy, news) => {
      says = []
      if (copy) fake.cached = { messages: [row('u-1'), row('a-1')], msgCount: 2 }
      fake.news = [after(1_500, news)]
      await open()
      const before = draws
      await wait(1_300)
      expect(draws).toBe(before)
      await wait(5_000)
      expect(says).toEqual([null])
      expect(shown).toHaveLength(2 + news.messages.length)
      expect(deltas()).toHaveLength(1)
    })

    it('no answer by the server\'s ceiling: said then, as for any chat with its rows on the page, until the read it joins is in', async () => {
      says = []
      fake.news = [stillLoading]
      await open()
      await wait(POLLED_HOST_READ_MS - 200)
      expect(says).toEqual([null])
      expect(shown).toEqual(['u-1', 'a-1'])
      fake.wholeMs = 2_000
      fake.open.messages = [row('u-1'), row('a-1'), row('u-2')]
      await wait(200)
      expect(says).toEqual([null, 'the greenhouse'])
      expect(shown).toEqual(['u-1', 'a-1'])
      await wait(3_000)
      expect(says).toEqual([null, 'the greenhouse', null])
      expect(shown).toEqual(['u-1', 'a-1', 'u-2'])
      expect(fake.line).toEqual(['held', 'failed', 'read changed'])
    })
  })

  it('a row still open when it was held, answered again: the same words draw nothing, others are shown', async () => {
    const tool = (done: boolean) => row('a-1', { unsettled: true, tools: [{ id: 't', name: 'Bash', ...(done ? { result: 'done' } : {}) }] })
    fake.open.messages = [row('u-1'), tool(false)]
    fake.news = [after(300, { messages: [], revisedMessages: [tool(false)], cursor: 2, delta: true })]
    await open()
    const before = draws
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(deltas()[0]!.reviseIds).toEqual(['a-1'])
    expect(draws).toBe(before)
    fake.news = [after(300, { messages: [], revisedMessages: [tool(true)], cursor: 2, delta: true })]
    fake.asks = []
    await open('s-2')
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(rows.at(-1)).toMatchObject({ tools: [{ id: 't', result: 'done' }] })
  })

  it('that row without the thread line the page has of it says nothing else', async () => {
    const tool = { unsettled: true, tools: [{ id: 't', name: 'Bash' }] }
    fake.open.messages = [row('u-1'), row('a-1', { ...tool, thread: { id: 'th-1', title: 'A bed' } })]
    fake.news = [() => ({ messages: [], revisedMessages: [row('a-1', tool)], cursor: 2, delta: true })]
    await open()
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(fake.line).toEqual(['held', 'same'])
  })

  it('news that does not fit the rows held: the chat is read whole again, from its host', async () => {
    fake.news = [after(300, { messages: [row('u-2')], cursor: 50, delta: true })]
    await open()
    fake.open.messages = [row('u-1'), row('a-1'), row('u-2'), row('a-2')]
    await wait(2_000)
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    expect(fake.asks.at(-1)).toMatchObject({ sid: 's-1' })
    expect(fake.asks.at(-1)!.since).toBeUndefined()
    expect(fake.asks.at(-1)!.heldOk).toBeUndefined()
    expect(fake.line).toEqual(['held', 'short', 'read changed'])
  })

  it('after a short page, the same panel moved to another chat begins it as any open', async () => {
    const more = () => ({ messages: [row('u-2'), row('a-2')], cursor: 4, delta: true })
    fake.news = [more]
    await open('s-1', 1)
    await wait(2_000)
    expect(shown).toHaveLength(4)
    Object.assign(fake, { asks: [], cached: { messages: [row('u-1'), row('a-1')], msgCount: 2 } })
    // The panel's turn count is the last chat's for one draw, then the new one's.
    await act(async () => { root.render(createElement(Chat, { sid: 's-2', version: 1 })) })
    await act(async () => { root.render(createElement(Chat, { sid: 's-2', version: 0 })) })
    await wait(100)
    // Its whole read, then the question after it, at each of the two draws: no turn end's delta.
    expect(fake.asks.map((a) => [a.sid, a.heldOk ? 'whole' : a.fromHost ? 'question' : 'turn end']).flat()).toEqual(['s-2', 'whole', 's-2', 'question', 's-2', 'whole', 's-2', 'question'])
  })

  it('after a short page, a chat left and come back to begins as any open', async () => {
    const more = () => ({ messages: [row('u-2'), row('a-2')], cursor: 4, delta: true })
    fake.news = [more]
    await open()
    await wait(2_000)
    expect(shown).toHaveLength(4)
    fake.open.held = false
    await open('s-2', 1)
    Object.assign(fake, { asks: [], cached: { messages: [row('u-1'), row('a-1')], msgCount: 2 } })
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 0 })) })
    await wait(100)
    expect(fake.asks.length).toBeGreaterThan(0)
    expect(fake.asks.every((a) => a.since === undefined)).toBe(true)
  })

  it('a host that does not answer: the page says the chat may be old, as at a turn\'s end', async () => {
    const refused = () => { throw Object.assign(new Error('the host does not answer'), { status: 503 }) }
    ;(window as unknown as { __staleBannerGraceMs?: number }).__staleBannerGraceMs = 0
    for (const [sid, away] of [['s-1', () => ({ messages: [], delta: true, stale: true, staleReason: 'away' })], ['s-2', refused]] as const) {
      Object.assign(fake, { news: [async () => { await new Promise((r) => setTimeout(r, 300)); return away() }], asks: [], line: [] })
      await open(sid)
      expect(stale).toBe(null)
      fake.down = true
      await wait(500)
      expect(deltas().map((a) => a.fromHost)).toEqual([true])
      expect(shown).toEqual(['u-1', 'a-1'])
      expect(stale).toBeTruthy()
      expect(fake.line).toEqual(['held', 'failed'])
      // The banner's own retry reads whole, from the host: told as the read that reached it.
      fake.down = false
      await wait(12_000)
      expect(stale).toBe(null)
      expect(fake.line).toEqual(['held', 'failed', 'read same'])
      expect(fake.asks.at(-1)!.heldOk).toBeUndefined()
    }
  })

  it('the network lost its question: the rows stay with no error, and the chat is read again by itself', async () => {
    ;(window as unknown as { __staleBannerGraceMs?: number }).__staleBannerGraceMs = 0
    fake.news = [async () => { throw new TypeError('Failed to fetch') }]
    fake.open.messages = [row('u-1'), row('a-1')]
    await open()
    expect(failed).toBe(null)
    expect(stale).toBeTruthy()
    expect(shown).toEqual(['u-1', 'a-1'])
    fake.open.messages = [row('u-1'), row('a-1'), row('a-2')]
    await wait(12_000)
    expect(shown).toEqual(['u-1', 'a-1', 'a-2'])
    expect([failed, stale]).toEqual([null, null])
    expect(fake.line).toEqual(['held', 'failed', 'read changed'])
  })

  it('a turn that ends while the host is still being read: the turn is shown once, and the loading line goes', async () => {
    says = []
    const both = { messages: [row('u-2'), row('a-2')], cursor: 4, delta: true }
    // Its question told "still loading", and the whole read that follows out when the turn ends.
    fake.news = [stillLoading, after(300, both)]
    await open()
    fake.wholeMs = 3_000
    await wait(POLLED_HOST_READ_MS)
    expect(says.at(-1)).toBe('the greenhouse')
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await wait(400)
    expect(deltas().map((a) => [a.since, a.fromHost])).toEqual([[2, true], [2, undefined]])
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    expect(says.at(-1)).toBe(null)
    await wait(5_000)
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    expect(says.at(-1)).toBe(null)
    expect(deltas()).toHaveLength(2)
  })

  it('a turn that ends while its question is still out: the turn is read once, none twice', async () => {
    const both = { messages: [row('u-2'), row('a-2')], cursor: 4, delta: true }
    fake.news = [after(1_000, both), after(300, both)]
    await open()
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await wait(3_000)
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    expect(deltas()).toHaveLength(2)
  })

  it('a stale answer moves no cursor: the turn after it is read from the same row', async () => {
    fake.news = [() => ({ messages: [], delta: true, stale: true, staleReason: 'away' })]
    await open()
    expect(fake.line).toEqual(['held', 'failed'])
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await wait(100)
    expect(deltas().map((a) => a.since)).toEqual([2, 2])
  })

  it('a chat left while its ask is out takes nothing from it', async () => {
    fake.news = [after(500, { messages: [row('u-2')], cursor: 3, delta: true })]
    await open()
    Object.assign(fake.open, { held: false, messages: [row('u-9')] })
    await open('s-2')
    await wait(2_000)
    expect(shown).toEqual(['u-9'])
    expect(fake.line).toEqual(['held', 'current'])
  })
})
