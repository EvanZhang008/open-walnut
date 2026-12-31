/**
 * The Threads pane of a node on a DOM, for the tests that count which of its cards draw (thread-pane-one-card-draws.test.ts,
 * thread-cards-minute.test.ts): real React over the pane's list (OrgThreads, place chat-pane, beside the chat) and the node's
 * store (useOrgThreads), 36 made-up threads unless a case sets its own (`api.list`), its server, events and switches here. A case
 * sets the rest on `rig`; every case starts and ends on a page of its own. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useRef, useSyncExternalStore } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental'

function frozen<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) for (const v of Object.values(Object.freeze(x))) frozen(v)
  return x
}
const flags: Record<string, boolean> = {}
const api = vi.hoisted(() => ({ calls: 0, list: [] as unknown[], patches: [] as unknown[], hold: null as Promise<void> | null, one: null as unknown, oneOut: null as Promise<void> | null, patchOut: null as Promise<void> | null, server: false, sent: [] as Array<{ base?: string; order?: string[]; threads?: unknown[]; each?: unknown }> }))
// `api.server`: the list is asked for and answered as in use, by the page's own reader and the route's own answer (what changed, or whole).
vi.mock('@/api/client', async (orig) => {
  const real = await orig<{ apiGet: (path: string, params?: Record<string, string>, opts?: unknown) => Promise<unknown> }>()
  const { deltaAnswer } = await import('../../../src/web/routes/threads-delta-answer.js')
  return {
    ...real,
    apiGet: async (path: string, params?: Record<string, string>, opts?: unknown) => {
      if (!api.server || !path.endsWith('/threads')) return real.apiGet(path, params, opts)
      const said = JSON.parse(JSON.stringify(deltaAnswer({ threads: api.list }, params!.known!, { each: params!.each === '1' })))
      api.sent.push(said)
      return said
    },
  }
})
/** The reads being answered now (none of one that `api.hold` keeps out). */
const reading = vi.hoisted(() => new Set<Promise<unknown>>())
type RealApi = { fetchOrgThreads: (node: string) => Promise<unknown>; forgetHeldThreads: () => void }
const realApi = () => vi.importActual<RealApi>('@/api/org-threads')
vi.mock('@/api/org-threads', () => ({
  // Every read answers fresh objects, as a JSON body does (after `hold`, when a case keeps the first read out).
  // Frozen: what the page works out of a row is kept with it (thread-kept.ts), so a write in place throws here.
  fetchOrgThreads: async (node: string) => {
    api.calls++
    if (api.hold) await api.hold
    const read = (async () => frozen(api.server ? await (await realApi()).fetchOrgThreads(node) : JSON.parse(JSON.stringify(api.list))))()
    reading.add(read)
    try { return await read } finally { reading.delete(read) }
  },
  forgetHeldThreads: () => undefined,
  // A write is out until `patchOut`, when a case keeps it so.
  // `one`: a thread read on its own, as the store answers it once the list holds it no more; after `oneOut`, when a case keeps that read out.
  fetchOrgThread: async () => { if (api.oneOut) await api.oneOut; return frozen(JSON.parse(JSON.stringify(api.one))) },
  patchOrgThread: async (_n: string, id: string, patch: unknown) => {
    api.patches.push(patch)
    if (api.patchOut) await api.patchOut
    const t = (api.list as Array<{ id: string }>).find((x) => x.id === id)
    return { thread: JSON.parse(JSON.stringify(t)) }
  },
  replyOnOrgThread: async (_n: string, id: string) => ({ thread: JSON.parse(JSON.stringify((api.list as Array<{ id: string }>).find((x) => x.id === id))) }),
  splitOrgThread: async () => undefined,
  fetchWatchedBelow: async () => [],
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (d: unknown) => void) => {
    const ref = useRef(fn)
    ref.current = fn
    useEffect(() => {
      const h = (d: unknown) => ref.current(d)
      if (!bus.has(name)) bus.set(name, new Set())
      bus.get(name)!.add(h)
      return () => { bus.get(name)!.delete(h) }
    }, [name])
  },
  useWebSocket: () => ({}),
}))
vi.mock('../../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
// The page's minute clock (a line's own age reads it), turned with the list's by the cases that turn time: its timer waits a real minute.
const minute = vi.hoisted(() => ({ at: null as number | null, told: new Set<() => void>() }))
vi.mock('@/utils/minute-clock', async (orig) => {
  const real = await orig<typeof import('../../../web/src/utils/minute-clock')>()
  const listen = (cb: () => void) => { minute.told.add(cb); const off = real.subscribeMinute(cb); return () => { minute.told.delete(cb); off() } }
  const none = () => () => {}, read = () => minute.at ?? real.minuteNow()
  return { ...real, useMinuteNow: (on = true) => useSyncExternalStore(on ? listen : none, read, read) }
})
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../../web/node_modules/react-router-dom')
const { OrgThreads } = await import('../../../web/src/components/org/OrgThreads')
const { useOrgThreads, resetOrgThreadsForTest } = await import('../../../web/src/components/org/useOrgThreads')
const { CHAT_IN_VIEW, ChatBeside } = await import('../../../web/src/components/org/thread-chat-beside')
const { ThreadsFoundContext } = await import('../../../web/src/components/org/threads-found')
const { makeTaskRowsForTests, TaskRowsProviderForTests } = await import('../../../web/src/contexts/TasksContext')
const { applyApprovalEvent, resetApprovalsForTest } = await import('../../../web/src/components/approvals/approvals-store')

const { exchangesWorkedOut } = await import('../../../src/core/org/thread-view')
const { setKeptFreeze } = await import('../../../src/core/org/thread-kept')
setKeptFreeze(frozen)

const NODE = 'task-garden-node'
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const OWNER = { id: NODE, title: 'Garden', status: 'todo', phase: 'IN_PROGRESS', session_id: 'sess-garden-1' } as Record<string, unknown>
const CROPS = ['tomato', 'bean', 'pea', 'squash', 'kale', 'leek', 'onion', 'carrot', 'beet', 'chard']

/** Thread n of the made-up list: answered, needs him, or working, with an answer under his question. */
function threadOf(n: number): OrgThread {
  const id = `th-garden${String(n).padStart(4, '0')}`
  const crop = CROPS[n % CROPS.length]
  const state = n % 5 === 0 ? 'needs' : n % 5 === 1 ? 'working' : 'answered'
  return {
    id, title: `Water the ${crop} bed ${n}`, titled: true, state, createdAt: at(300 - n), updatedAt: at(100 - n),
    tasks: [`task-bed-${String(n).padStart(4, '0')}`], reply: `The ${crop} bed ${n} gets two litres a day.`, replyIs: 'reply', replyAt: at(100 - n),
    messages: [{ id: `tm-garden${String(n).padStart(4, '0')}`, at: at(200 - n), text: `How much water for the ${crop} bed ${n}?`, via: 'chat', answer: { text: `Two litres a day for bed ${n}.`, at: at(100 - n) } }],
  } as unknown as OrgThread
}

const counts = () => ((globalThis as { __walnutRenderCounts?: Record<string, number> }).__walnutRenderCounts ??= {})
/** The cards drawn since the last call, by thread id. */
function cardsDrawn(): string[] {
  const c = counts()
  const ids = Object.keys(c).filter((k) => k.startsWith('ThreadCard@') && c[k]! > 0).map((k) => k.slice('ThreadCard@'.length))
  for (const k of Object.keys(c)) delete c[k]
  return ids.sort()
}

/** How often the list itself was drawn since the last call (cardsDrawn takes the count away too). */
function listDraws(): number {
  const n = counts()['OrgThreads'] ?? 0
  delete counts()['OrgThreads']
  return n
}

/** What a case sets, and what the page of the case is. */
const rig = {
  owner: OWNER,
  root: undefined as ReturnType<typeof createRoot> | undefined,
  host: undefined as unknown as HTMLElement,
  state: null as ReturnType<typeof useOrgThreads> | null,
  /** The search's layer over the list (threads-found.tsx), when a case shows it: its slot and its hits. */
  found: null as { slot: HTMLElement; rows: Array<{ node: string; threadId: string; title: string; closed: boolean }>; query: string } | null,
  /** The list's clock, when a case turns it (else the list's own). */
  clock: null as number | null,
  /** Every group and list of the pane open, when a case reads the cards in them. */
  foldMemory: null as { opened: ReadonlySet<string>; set: () => void } | null,
  /** The page's task store, for the cases where a task is written and no thread is. */
  store: null as ReturnType<typeof makeTaskRowsForTests> | null,
}
const followUp = async () => true
const ALL_OPEN = { opened: new Set(['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived', 'triage', 'snoozed', 'hidden', 'closed']), set: () => {} }
function Pane() {
  rig.state = useOrgThreads(NODE, true)
  // The rows as every draw gets them, the changed ones and those his press is ahead of the server on too: a write in place throws.
  frozen(rig.state.threads)
  const list = createElement(ChatBeside.Provider, { value: CHAT_IN_VIEW }, createElement(OrgThreads, { name: 'Garden', owner: rig.owner as never, state: rig.state, onFollowUp: followUp, place: 'chat-pane', ...(rig.clock ? { now: rig.clock } : {}), ...(rig.foldMemory ? { foldMemory: rig.foldMemory } : {}) }))
  const page = createElement(MemoryRouter, null, rig.found ? createElement(ThreadsFoundContext.Provider, { value: rig.found }, list) : list)
  return rig.store ? createElement(TaskRowsProviderForTests, { value: rig.store }, page) : page
}
/**
 * The page at rest after what was done: every read asked for is answered, and the page's own waits (its cards a frame at a
 * time, its delays) ran, by the fake clock (beforeEach): no wait of real time, so a busy host changes nothing.
 */
const atRest = async (ms = 40, rounds = 8) => { for (let i = 0; i < rounds; i++) await act(async () => { await vi.advanceTimersByTimeAsync(ms); await Promise.all(reading) }) }
/** `work` that waits on the page's own clock (a write goes out once his press is painted), to its end. */
async function through(work: () => Promise<unknown>): Promise<void> {
  let over = false, done!: Promise<unknown>
  await act(async () => { done = work(); done.then(() => { over = true }, () => { over = true }) })
  while (!over) await atRest(20, 1)
  await done
}
const emit = async (name: string, data: unknown) => { await act(async () => { for (const h of bus.get(name) ?? []) h(data) }) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'KeyboardEvent']) g[k] ??= (dom.window as unknown as Record<string, unknown>)[k]
  const proto = (dom.window as unknown as { Element: { prototype: Record<string, unknown> } }).Element.prototype
  proto.getClientRects ??= () => []
  proto.getBoundingClientRect ??= () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  g.CSS = { supports: () => false, escape: (x: string) => x }
  g.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 4) as unknown as number
  g.cancelAnimationFrame = (id: number) => clearTimeout(id)
  ;(dom.window as unknown as Record<string, unknown>).requestAnimationFrame = g.requestAnimationFrame
  ;(dom.window as unknown as Record<string, unknown>).cancelAnimationFrame = g.cancelAnimationFrame
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  // Each case starts a second into a wall minute, and time passes by `atRest` alone: a case that crossed a minute by itself
  // drew cards for the minute (seen on a loaded host: 46 other cards drew on one update).
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: Math.ceil(Date.now() / 60_000) * 60_000 + 1_000 })
  rig.owner = OWNER
  ;(globalThis as { __walnutRenderCounts?: Record<string, number> }).__walnutRenderCounts = {}
  resetOrgThreadsForTest()
  resetApprovalsForTest()
  bus.clear()
  api.calls = 0
  api.patches = []
  api.hold = null
  api.one = null
  api.oneOut = null
  api.patchOut = null
  api.server = false
  api.sent = []
  api.list = Array.from({ length: 36 }, (_, i) => threadOf(i + 1))
  rig.host = document.createElement('div')
  document.body.appendChild(rig.host)
  rig.root = createRoot(rig.host)
})
afterEach(async () => {
  await act(async () => { rig.root?.unmount() })
  // What the page still had to do as it goes, or the next case has what it kept (drawn-open.ts).
  await act(async () => { await vi.runOnlyPendingTimersAsync() })
  vi.useRealTimers()
  rig.root = undefined
  rig.state = null
  rig.found = null
  rig.store = null
  rig.clock = null
  minute.at = null
  rig.foldMemory = null
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

/** One thread gets the node's next answer, as its agent's thread_update files it. */
function replyOn(id: string, words: string) {
  api.list = (api.list as OrgThread[]).map((t) => (t.id === id ? { ...t, reply: words, replyAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: 'answered' } as OrgThread : t))
}

async function mountPane(): Promise<string[]> {
  await act(async () => { rig.root!.render(createElement(Pane)) })
  await atRest()
  // The pane draws its cards a few at a time, the ones furthest down last, and one read as drawn by the update is wrong: till a round draws none.
  const all = new Set(cardsDrawn())
  for (let quiet = 0; quiet < 2;) {
    await atRest(40, 2)
    const more = cardsDrawn()
    quiet = more.length ? 0 : quiet + 1
    for (const id of more) all.add(id)
  }
  return [...all].sort()
}

/** The list drawn new: the one on the page goes, and with it what the page keeps of its cards a moment longer (drawn-open.ts). */
async function mountNew(): Promise<string[]> {
  await act(async () => { rig.root!.unmount() })
  await atRest(40, 1)
  rig.root = createRoot(rig.host)
  return mountPane()
}

/** The bed the made-up thread's work is about: a task:updated of it reads the node again. */
const taskOf = (id: string) => `task-bed-${id.slice(-4)}`
const byTestId = (el: Element, id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const cardOf = (id: string) => rig.host.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]`) as HTMLElement
const fire = async (el: Element, type: string) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true })) }) }
/** His words in a card's field, the way a key sets them (the value through its own setter, then the input event). */
async function typeIn(field: HTMLElement, text: string) {
  if (field.isContentEditable || field.getAttribute('contenteditable') === 'true') field.textContent = text
  else {
    const proto = Object.getPrototypeOf(field) as object
    const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (set) set.call(field, text); else (field as HTMLTextAreaElement).value = text
  }
  await fire(field, 'input')
}

const SWITCHES: Array<[string, () => void]> = [
  ['the switches as they ship', () => {}],
  ['every experiment on', () => { for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true }],
]

export { flags, api, minute, NODE, NOW, at, OWNER, CROPS, counts, cardsDrawn, listDraws, rig, ALL_OPEN, Pane, atRest, emit, through, replyOn, mountPane, mountNew, taskOf, byTestId, cardOf, fire, typeIn, SWITCHES, exchangesWorkedOut, applyApprovalEvent, makeTaskRowsForTests, OrgThreads, useOrgThreads, realApi }
