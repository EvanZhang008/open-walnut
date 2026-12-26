/**
 * The page's half of a chat held by the server before the click (core/sessions/history-held-before-click.ts):
 * an open says it takes such an answer, and once it drew one (`held`) asks the host what came since.
 * Nothing new moves nothing on the page; anything new, a row that says something else, or no answer is
 * read on as at a turn's end. A read that rebuilds the chat never takes a held answer.
 * Rendered the way tests/web/turn-end-read-hook.test.ts renders the hook.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Opts = { since?: number; source?: string; heldOk?: boolean; fromHost?: boolean; reviseIds?: string[] }
const fake = vi.hoisted(() => ({
  asks: [] as Array<{ sid: string } & Opts>,
  open: { messages: [] as unknown[], held: false },
  cached: undefined as undefined | { messages: unknown[]; msgCount: number },
  news: [] as Array<(() => unknown)>,
  line: [] as string[],
  down: false,
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sid: string, opts: Opts = {}) => {
    fake.asks.push({ sid, ...opts })
    if (opts.source) return { messages: fake.open.messages.slice(-1), total: fake.open.messages.length }
    if (opts.since !== undefined) return (fake.news.shift() ?? (() => ({ messages: [], cursor: opts.since, delta: true })))()
    if (fake.down) return { messages: fake.open.messages, stale: true, staleReason: 'away' }
    return { messages: fake.open.messages, cursor: fake.open.messages.length, total: fake.open.messages.length, delta: false, ...(fake.open.held && opts.heldOk ? { held: true } : {}) }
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
  Object.assign(fake, { asks: [], open: { messages: [row('u-1'), row('a-1')], held: true }, cached: undefined, news: [], line: [], down: false })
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
let rows: Array<Record<string, unknown>> = []
function Chat({ sid, version = 0 }: { sid: string; version?: number }) {
  const { messages, stale: now } = useSessionHistory(sid, version, true)
  rows = messages as never
  stale = now
  shown = messages.map((m) => m.text)
  draws++
  return null
}
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const open = async (sid = 's-1', version = 0) => { await act(async () => { root.render(createElement(Chat, { sid, version })) }); await wait(100) }
const deltas = () => fake.asks.filter((a) => a.since !== undefined)

describe('an open answered from a held page', () => {
  it('asks once for what is new, after its rows are drawn, and draws nothing when there is none', async () => {
    await open()
    expect(fake.asks.filter((a) => !a.source && a.since === undefined).map((a) => a.heldOk)).toEqual([true])
    expect(shown).toEqual(['u-1', 'a-1'])
    expect(deltas()).toEqual([])
    const before = draws
    await wait(2_000)
    expect(deltas().map((a) => [a.since, a.fromHost])).toEqual([[2, true]])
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

  it('rows it lacked are read on, and shown', async () => {
    const news = () => ({ messages: [row('u-2'), row('a-2')], cursor: 4, delta: true })
    fake.news = [news, news]
    await open()
    await wait(2_000)
    expect(shown).toEqual(['u-1', 'a-1', 'u-2', 'a-2'])
    expect(fake.line).toEqual(['held', 'short', 'read changed'])
    // Both of the host itself: what another window read moments before may lack what was just said.
    expect(deltas().map((a) => a.fromHost)).toEqual([true, true])
    await act(async () => { root.render(createElement(Chat, { sid: 's-1', version: 1 })) })
    await wait(100)
    expect(deltas()).toHaveLength(3)
    expect(deltas()[2]!.fromHost, 'a turn\'s end after it reads as ever').toBeUndefined()
  })

  it('a row still open when it was held, answered again: the same words draw nothing, others are shown', async () => {
    const tool = (done: boolean) => row('a-1', { unsettled: true, tools: [{ id: 't', name: 'Bash', ...(done ? { result: 'done' } : {}) }] })
    fake.open.messages = [row('u-1'), tool(false)]
    fake.news = [() => ({ messages: [], revisedMessages: [tool(false)], cursor: 2, delta: true })]
    await open()
    const before = draws
    await wait(2_000)
    expect(deltas()).toHaveLength(1)
    expect(deltas()[0]!.reviseIds).toEqual(['a-1'])
    expect(draws).toBe(before)
    const later = () => ({ messages: [], revisedMessages: [tool(true)], cursor: 2, delta: true })
    fake.news = [later, later]
    fake.asks = []
    await open('s-2')
    await wait(2_000)
    expect(deltas()).toHaveLength(2)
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
    fake.news = [() => ({ messages: [row('u-2')], cursor: 3, delta: true }), () => ({ messages: [row('u-2')], cursor: 50, delta: true })]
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
    fake.news = [more, more]
    await open('s-1', 1)
    await wait(2_000)
    expect(shown).toHaveLength(4)
    Object.assign(fake, { asks: [], cached: { messages: [row('u-1'), row('a-1')], msgCount: 2 } })
    // The panel's turn count is the last chat's for one draw, then the new one's.
    await act(async () => { root.render(createElement(Chat, { sid: 's-2', version: 1 })) })
    await act(async () => { root.render(createElement(Chat, { sid: 's-2', version: 0 })) })
    await wait(100)
    expect(fake.asks.every((a) => a.since === undefined)).toBe(true)
    expect(fake.asks.at(-1)).toMatchObject({ sid: 's-2', heldOk: true })
  })

  it('after a short page, a chat left and come back to begins as any open', async () => {
    const more = () => ({ messages: [row('u-2'), row('a-2')], cursor: 4, delta: true })
    fake.news = [more, more]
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

  it('a host that does not answer: read on as at a turn\'s end, which says the chat may be old', async () => {
    const refused = () => { throw Object.assign(new Error('the host does not answer'), { status: 503 }) }
    ;(window as unknown as { __staleBannerGraceMs?: number }).__staleBannerGraceMs = 0
    for (const [sid, away] of [['s-1', () => ({ messages: [], delta: true, stale: true, staleReason: 'away' })], ['s-2', refused]] as const) {
      Object.assign(fake, { news: [away, away], asks: [], line: [] })
      await open(sid)
      expect(stale).toBe(null)
      fake.down = true
      await wait(500)
      expect(deltas()).toHaveLength(2)
      expect(shown).toEqual(['u-1', 'a-1'])
      expect(stale).toBeTruthy()
      expect(fake.line).toEqual(['held', 'failed', 'failed'])
      expect(deltas().map((a) => a.fromHost)).toEqual([true, true])
      // The banner's own retry reads whole, from the host: told as the read that reached it.
      fake.down = false
      await wait(12_000)
      expect(stale).toBe(null)
      expect(fake.line).toEqual(['held', 'failed', 'failed', 'read same'])
      expect(fake.asks.at(-1)!.heldOk).toBeUndefined()
    }
  })

  it('a chat left before the ask sends none', async () => {
    await open()
    fake.open.held = false
    await open('s-2')
    await wait(2_000)
    expect(deltas().filter((a) => a.sid === 's-1')).toEqual([])
  })
})
