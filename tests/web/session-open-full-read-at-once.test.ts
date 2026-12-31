/**
 * An open's full read leaves the page in the moment the open sends it, whatever else the page does.
 * The chat is current only once that read is drawn, so any wait here is a wait of the person's.
 *
 * Two waits stood between "sent" (sessionOpenCurrentRecorder, the log row's sentMs) and the fetch
 * (fetchStartMs), both in web/src/api/client.ts:
 *  - even a free connection was handed over in a microtask: a read asked for in the click's commit
 *    left only after everything that click drew was drawn;
 *  - with the shared connections busy (the open's own small reads are enough) the full read queued
 *    behind them, though their answers had long come and only waited for the busy page to read them.
 * So the rule is held for every way the hook sends that read, through the real hook, the real read
 * path and the real connection gate: the fetch is made before one microtask runs, with the shared
 * connections free and with every one of them held by a read that never answers.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { flushSync } from '../../web/node_modules/react-dom/index.js'

type Row = { role: string; text: string; msgId: string }
const fake = vi.hoisted(() => ({
  memory: null as null | Record<string, unknown>,
  idb: null as null | Record<string, unknown>,
  /** The open said "sent", and no microtask has run since. */
  sending: false,
  sent: 0,
  /** A full read's answer never comes; it only ends when it is cut. */
  hang: false,
}))
vi.mock('@/cache/session-cache', () => ({ trackSession: () => {}, getHistoryCache: () => fake.memory ?? undefined, setHistoryCache: () => {} }))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: () => Promise.resolve(fake.idb) }))
// A socket that never says anything: every listener is taken, none is called.
vi.mock('@/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('@/utils/session-open-latency', () => ({
  hasReadableOpenRows: (rows: unknown[]) => rows.length > 0,
  rowsChange: () => ({}),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => () => {},
  sessionOpenCurrentRecorder: () => {
    fake.sent++
    fake.sending = true
    queueMicrotask(() => { fake.sending = false })
    return Object.assign(() => {}, { drop: () => {} })
  },
  sessionOpenStageRecorder: () => () => {},
  noteFullReadCut: () => {},
}))

const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')
const { noteLoadShown, pressed, resetPressServedForTests } = await import('../../web/src/utils/press-served')
const { apiGet, fetchLaneRaised, getFetchQueueStats, SHARED_FETCH_SLOTS } = await import('../../web/src/api/client')

const rows: Row[] = [{ role: 'user', text: 'Ship the fix', msgId: 'm-1' }, { role: 'assistant', text: 'Shipped.', msgId: 'm-2' }]
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const isFullRead = (url: string) => url.includes('/history?') && url.includes('loadingOk=1') && !url.includes('source=')

let fullReads: Array<'at once' | 'later'> = []
let held: Array<(r: Response) => void> = []
/** Every fetch, in the order it was made. */
let urls: string[] = []
let root: ReturnType<typeof createRoot> | undefined
let session = 0

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document })
})
beforeEach(() => {
  Object.assign(fake, { memory: null, idb: null, sending: false, sent: 0, hang: false })
  fullReads = []
  held = []
  urls = []
  // The person clicked: what opens is his ask, not what the page load brings back.
  resetPressServedForTests()
  pressed()
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    urls.push(url)
    if (url.startsWith('/api/held/')) return new Promise<Response>((resolve) => { held.push(resolve) })
    if (isFullRead(url)) fullReads.push(fake.sending ? 'at once' : 'later')
    if (isFullRead(url) && fake.hang) return new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true }) })
    return Promise.resolve(answer({ messages: rows, total: rows.length, ...(isFullRead(url) ? { cursor: rows.length } : {}) }))
  }))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  flushSync(() => root?.unmount())
  // Each answer lets a waiting one out, which is held in its turn.
  await vi.waitFor(() => {
    for (const resolve of held.splice(0)) resolve(answer({}))
    expect(getFetchQueueStats()).toEqual({ inFlight: 0, queued: 0 })
  })
  resetPressServedForTests()
  vi.unstubAllGlobals()
})

function Chat({ id }: { id: string }) {
  useSessionHistory(id, 0, true)
  return null
}
/** The click's own task: the render, its commit and its effects, with no microtask in between. */
const openChat = () => { flushSync(() => { root!.render(createElement(Chat, { id: `s-at-once-${++session}` })) }) }

const WAYS: Array<[string, () => void]> = [
  ['a chat held in memory', () => { fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 } }],
  ['a chat stored in IndexedDB', () => { fake.idb = { messages: rows, msgCount: 2, baseOffset: 0 } }],
  ['a chat the page never read, after its first screen', () => {}],
]

describe.each(WAYS)("an open's full read leaves in the moment it is sent: %s", (_way, given) => {
  it.each([['free', 0], ['all held by reads that never answer', SHARED_FETCH_SLOTS]])('the shared connections %s', async (_state, busy) => {
    given()
    // Two more wait behind them, so a full read that joined the line would stand at its end.
    if (busy) for (let i = 0; i < busy + 2; i++) void apiGet(`/api/held/${i}`).catch(() => {})
    if (busy) expect(getFetchQueueStats()).toEqual({ inFlight: busy, queued: 2 })
    openChat()
    await vi.waitFor(() => expect(fake.sent, 'the open sent its full read').toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fullReads).toEqual(['at once'])
  })
})

it("the click's own task makes the fetch: it does not wait for the rest of what the click draws", () => {
  fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 }
  openChat()
  expect(fullReads).toEqual(['at once'])
})

describe('a page load, before the person has pressed anything: its chats go out as every other read does', () => {
  beforeEach(() => { resetPressServedForTests() })
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
  const letOneGo = async () => { held.shift()!(answer({})); await settled() }

  it.each(WAYS)('with a connection free, in a microtask of its own: %s', async (_way, given) => {
    given()
    openChat()
    await vi.waitFor(() => expect(fullReads).toEqual(['later']))
  })

  it('with the shared connections busy, in its turn: after what was asked before it, before what came after, the kept one left idle', async () => {
    fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 }
    for (let i = 0; i < SHARED_FETCH_SLOTS + 2; i++) void apiGet(`/api/held/${i}`).catch(() => {})
    openChat()
    void apiGet('/api/held/after').catch(() => {})
    await settled()
    expect(fake.sent).toBe(1)
    expect(getFetchQueueStats()).toEqual({ inFlight: SHARED_FETCH_SLOTS, queued: 4 })
    const before = urls.length
    for (let i = 0; i < 3; i++) await letOneGo()
    expect(urls.slice(before).map((u) => (isFullRead(u) ? 'full' : u))).toEqual([`/api/held/${SHARED_FETCH_SLOTS}`, `/api/held/${SHARED_FETCH_SLOTS + 1}`, 'full', '/api/held/after'])
  })

  it("once the load's chats show, a full read that still waits goes beside the slots", async () => {
    fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 }
    for (let i = 0; i < SHARED_FETCH_SLOTS + 2; i++) void apiGet(`/api/held/${i}`).catch(() => {})
    openChat()
    await settled()
    expect(fullReads).toEqual([])
    // What session-open-latency.ts does as the last of them has its first content.
    expect(noteLoadShown()).toBe(true)
    fetchLaneRaised()
    await settled()
    expect(fullReads).toEqual(['later'])
    expect(noteLoadShown(), 'once a page').toBe(false)
  })

  it("a press during the load leaves the load's own full reads in the line: the places beside the slots are for what it opens", async () => {
    fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 }
    for (let i = 0; i < SHARED_FETCH_SLOTS + 2; i++) void apiGet(`/api/held/${i}`).catch(() => {})
    openChat()
    await settled()
    pressed()
    fetchLaneRaised()
    await settled()
    expect(fullReads).toEqual([])
  })

  it('a first screen still has the kept connection', async () => {
    for (let i = 0; i < SHARED_FETCH_SLOTS + 2; i++) void apiGet(`/api/held/${i}`).catch(() => {})
    openChat()
    await vi.waitFor(() => expect(urls.at(-1)).toContain('source=streams'))
  })
})

it("a click that joins a full read the page load left waiting sends it beside the slots: the next chat's first screen goes at once", async () => {
  resetPressServedForTests()
  fake.memory = { messages: rows, msgCount: 2, baseOffset: 0 }
  fake.hang = true
  for (let i = 0; i < SHARED_FETCH_SLOTS; i++) void apiGet(`/api/held/${i}`).catch(() => {})
  const show = (...ids: string[]) => { flushSync(() => { root!.render(ids.map((id, i) => createElement(Chat, { id, key: i }))) }) }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
  show('s-loaded')
  await settled()
  expect(fullReads, 'the page load\'s full read waits its turn').toEqual([])

  pressed()
  show('s-loaded', 's-loaded')
  await settled()
  expect(fullReads, 'one read for both, sent for the click').toHaveLength(1)

  fake.memory = null
  show('s-loaded', 's-loaded', 's-next')
  await settled()
  expect(urls.some((u) => u.includes('/s-next/') && u.includes('source=streams'))).toBe(true)
  fake.hang = false
})
