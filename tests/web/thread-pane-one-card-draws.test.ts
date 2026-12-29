/**
 * One thread's update draws that thread's card, never the other cards of the Threads pane
 * (2026-12-16, the user: typing in a full-screen panel whose Threads pane held about 60 threads
 * was "very lagg"). Measured: every reply an agent filed on ONE thread drew all 49 cards of the
 * pane in one commit (2,420 components, long tasks of 200 to 550 ms), and keys typed meanwhile
 * stalled. Each read built new objects for unchanged threads, and the list handed every card a
 * new clock, a new list, a new state and a new fold place on every update.
 *
 * Mounted with real React on a DOM: the pane's list (OrgThreads, place chat-pane, beside the chat)
 * over the node's store (useOrgThreads), 60 made-up threads, with the switches off and with every
 * experiment on. Then one thread's update arrives the way the page learns of it, and the cards
 * drawn are counted by thread (render-count.ts countRenderOf 'ThreadCard'). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useRef, useSyncExternalStore } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../src/core/experimental'

function frozen<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) for (const v of Object.values(Object.freeze(x))) frozen(v)
  return x
}
const flags: Record<string, boolean> = {}
const api = vi.hoisted(() => ({ calls: 0, list: [] as unknown[], patches: [] as unknown[], hold: null as Promise<void> | null, server: false, sent: [] as Array<{ base?: string; order?: string[]; threads?: unknown[]; each?: unknown }> }))
// `api.server`: the list is asked for and answered as in use, by the page's own reader and the route's own answer (what changed, or whole).
vi.mock('@/api/client', async (orig) => {
  const real = await orig<{ apiGet: (path: string, params?: Record<string, string>, opts?: unknown) => Promise<unknown> }>()
  const { deltaAnswer } = await import('../../src/web/routes/threads-delta-answer.js')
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
type RealApi = { fetchOrgThreads: (node: string) => Promise<unknown>; forgetHeldThreads: () => void }
const realApi = () => vi.importActual<RealApi>('../../web/src/api/org-threads')
vi.mock('@/api/org-threads', () => ({
  // Every read answers fresh objects, as a JSON body does (after `hold`, when a case keeps the first read out).
  // Frozen: what the page works out of a row is kept with it (thread-kept.ts), so a write in place throws here.
  fetchOrgThreads: async (node: string) => {
    api.calls++
    if (api.hold) await api.hold
    return frozen(api.server ? await (await realApi()).fetchOrgThreads(node) : JSON.parse(JSON.stringify(api.list)))
  },
  forgetHeldThreads: () => undefined,
  fetchOrgThread: async () => null,
  patchOrgThread: async (_n: string, id: string, patch: unknown) => {
    api.patches.push(patch)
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
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
// The page's minute clock (a line's own age reads it), turned with the list's by the cases that turn time: its timer waits a real minute.
const minute = vi.hoisted(() => ({ at: null as number | null, told: new Set<() => void>() }))
vi.mock('@/utils/minute-clock', async (orig) => {
  const real = await orig<typeof import('../../web/src/utils/minute-clock')>()
  const listen = (cb: () => void) => { minute.told.add(cb); const off = real.subscribeMinute(cb); return () => { minute.told.delete(cb); off() } }
  const none = () => () => {}, read = () => minute.at ?? real.minuteNow()
  return { ...real, useMinuteNow: (on = true) => useSyncExternalStore(on ? listen : none, read, read) }
})
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { CHAT_IN_VIEW, ChatBeside } = await import('../../web/src/components/org/thread-chat-beside')
const { ThreadsFoundContext } = await import('../../web/src/components/org/threads-found')
const { makeTaskRowsForTests, TaskRowsProviderForTests } = await import('../../web/src/contexts/TasksContext')
const { applyApprovalEvent, resetApprovalsForTest } = await import('../../web/src/components/approvals/approvals-store')

const { exchangesWorkedOut } = await import('../../src/core/org/thread-view')
const { setKeptFreeze } = await import('../../src/core/org/thread-kept')
setKeptFreeze(frozen)

const NODE = 'task-garden-node'
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const OWNER = { id: NODE, title: 'Garden', status: 'todo', phase: 'IN_PROGRESS', session_id: 'sess-garden-1' } as Record<string, unknown>
let owner = OWNER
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

/** The same numbers at every run, 0 to 1. */
function numbers(seed: number): () => number {
  let s = seed
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
}
/** Thread n of a list as full as a busy node's: 20 to 60 messages over two days, each answered, 14 of 45 with a task, 11 changed within the hour. */
function fullThread(n: number, next: () => number, ago: (min: number) => string): OrgThread {
  const id = `th-garden${String(n).padStart(4, '0')}`, crop = CROPS[n % CROPS.length]
  const newest = n % 4 === 0 ? 2 + next() * 56 : 70 + next() * 1400
  const ages = Array.from({ length: 20 + Math.floor(next() * 41) }, () => newest + 1 + next() * (2880 - newest)).sort((a, b) => b - a)
  ages[ages.length - 1] = newest + 3
  const messages = ages.map((age, i) => {
    const last = i === ages.length - 1, answered = last ? newest : age - Math.min(1, age / 2)
    return { id: `tm-garden${n}x${i}`, at: ago(age), text: `Question ${i} on the ${crop} bed ${n}?`, via: 'chat', answer: { text: `Answer ${i} on the ${crop} bed ${n}.`, at: ago(answered), ...(last ? {} : { readAt: ago(answered / 2 + newest / 2) }) } }
  })
  return {
    id, title: `Water the ${crop} bed ${n}`, titled: true, state: n % 5 === 0 ? 'needs' : n % 5 === 1 ? 'working' : 'answered', createdAt: ago(2900), updatedAt: ago(newest),
    ...(n % 3 === 1 && n < 42 ? { tasks: [`task-bed-${String(n).padStart(4, '0')}`] } : {}), reply: `The ${crop} bed ${n} gets two litres a day.`, replyIs: 'reply', replyAt: ago(newest), messages,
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

let root: ReturnType<typeof createRoot> | undefined
let host: HTMLElement
let state: ReturnType<typeof useOrgThreads> | null = null
const followUp = async () => true
/** The search's layer over the list (threads-found.tsx), when a case shows it: its slot and its hits. */
let found: { slot: HTMLElement; rows: Array<{ node: string; threadId: string; title: string; closed: boolean }>; query: string } | null = null
/** The list's clock, when a case turns it (else the list's own). */
let clock: number | null = null
/** Every group and list of the pane open, when a case reads the cards in them. */
let foldMemory: { opened: ReadonlySet<string>; set: () => void } | null = null
const ALL_OPEN = { opened: new Set(['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived', 'triage', 'snoozed', 'hidden', 'closed']), set: () => {} }
/** The page's task store, for the cases where a task is written and no thread is. */
let store: ReturnType<typeof makeTaskRowsForTests> | null = null
function Pane() {
  state = useOrgThreads(NODE, true)
  // The rows as every draw gets them, the changed ones and those his press is ahead of the server on too: a write in place throws.
  frozen(state.threads)
  const pane = createElement(ChatBeside.Provider, { value: CHAT_IN_VIEW }, createElement(OrgThreads, { name: 'Garden', owner: owner as never, state, onFollowUp: followUp, place: 'chat-pane', ...(clock ? { now: clock } : {}), ...(foldMemory ? { foldMemory } : {}) }))
  const page = createElement(MemoryRouter, null, found ? createElement(ThreadsFoundContext.Provider, { value: found }, pane) : pane)
  return store ? createElement(TaskRowsProviderForTests, { value: store }, page) : page
}
const settle = async (ms = 40, rounds = 8) => { for (let i = 0; i < rounds; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }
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
  // Each case starts a second into a wall minute, the clock moving at its real pace: a case that crossed
  // a minute drew every card by design (thread-item-same.ts sameMinute), so it failed now and then on a
  // loaded host (seen in a full run: 46 other cards drew on one update).
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true, now: Math.ceil(Date.now() / 60_000) * 60_000 + 1_000 })
  owner = OWNER
  ;(globalThis as { __walnutRenderCounts?: Record<string, number> }).__walnutRenderCounts = {}
  resetOrgThreadsForTest()
  resetApprovalsForTest()
  bus.clear()
  api.calls = 0
  api.patches = []
  api.hold = null
  api.server = false
  api.sent = []
  api.list = Array.from({ length: 60 }, (_, i) => threadOf(i + 1))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.useRealTimers()
  root = undefined
  state = null
  found = null
  store = null
  clock = null
  minute.at = null
  foldMemory = null
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

/** One thread gets the node's next answer, as its agent's thread_update files it. */
function replyOn(id: string, words: string) {
  api.list = (api.list as OrgThread[]).map((t) => (t.id === id ? { ...t, reply: words, replyAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: 'answered' } as OrgThread : t))
}

async function mountPane(): Promise<string[]> {
  await act(async () => { root!.render(createElement(Pane)) })
  await settle()
  // The pane draws its cards a few at a time, the ones furthest down last. On a loaded host the last of them came after this
  // and were read as drawn by the update (2026-12-25: "of 57", then the 3 missing ones): wait till a round draws none.
  const all = new Set(cardsDrawn())
  for (let quiet = 0; quiet < 2;) {
    await settle(40, 2)
    const more = cardsDrawn()
    quiet = more.length ? 0 : quiet + 1
    for (const id of more) all.add(id)
  }
  return [...all].sort()
}

/** The bed the made-up thread's work is about: a task:updated of it reads the node again. */
const taskOf = (id: string) => `task-bed-${id.slice(-4)}`
const byTestId = (el: Element, id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const cardOf = (id: string) => host.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]`) as HTMLElement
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

/**
 * Every way the page learns of one thread's change. The events are the hook's own (each useEvent
 * of useOrgThreads.ts, read from its source below); the rest are his actions on the card and the
 * node's own task replaced by a status write (its thread counts move with every reply).
 */
const WAYS: Record<string, (target: string) => Promise<void>> = {
  'org-threads:changed': async (t) => { replyOn(t, 'The bed is mulched and watered.'); await emit('org-threads:changed', { taskId: NODE }) },
  'org-threads:queued': async (t) => { await emit('org-threads:queued', { taskId: NODE, queued: { [t]: { 'sess-garden-1': [`tm-garden${t.slice(-4)}`] } } }) },
  'task:updated': async (t) => { replyOn(t, 'The trellis is tied.'); await emit('task:updated', { task: { id: taskOf(t), title: 'Tie the trellis', status: 'in_progress' } }) },
  'task:completed': async (t) => { replyOn(t, 'The compost is turned.'); await emit('task:completed', { task: { id: taskOf(t), title: 'Turn the compost' } }) },
  'task:deleted': async (t) => { replyOn(t, 'The old pots are gone.'); await emit('task:deleted', { taskId: taskOf(t) }) },
  '_ws:reconnected': async (t) => { replyOn(t, 'Seedlings are hardened off.'); await emit('_ws:reconnected', {}) },
  'a status write of the node\'s own task': async (t) => {
    replyOn(t, 'Slug traps are set.')
    owner = { ...owner, updated_at: new Date().toISOString(), user_status: { threads: { needs: 13, answered: 34 } } }
    await emit('org-threads:changed', { taskId: NODE })
    await act(async () => { root!.render(createElement(Pane)) })
  },
  'his Acknowledge': async (t) => {
    const card = cardOf(t)
    const ack = [...card.querySelectorAll('button[data-testid]')].find((b) => /ack/i.test(b.getAttribute('data-testid')!) && !/undo/i.test(b.getAttribute('data-testid')!))
    expect(ack, 'the card has an Acknowledge').toBeTruthy()
    await fire(ack!, 'click')
  },
  'his Snooze': async (t) => { await act(async () => { await state!.update(t, { snooze: new Date(Date.now() + 86_400_000).toISOString() }) }) },
  // His Follow up as the page hears it once it went (useLeaveCard.ts words: state.heard). The send itself
  // cannot be pressed in this DOM (the chat input's editor takes no typed words here: its Send never
  // went, so a press-only case drew nothing and proved nothing); the browser specs press it for real.
  'his Follow up heard': async (t) => {
    await act(async () => { state!.heard(t, undefined, 'Use the rain barrel first.') })
  },
  'the first character typed in a card\'s field': async (t) => {
    // The lighter card's field opens from its key (threads_light_card).
    const opens = byTestId(cardOf(t), 'org-thread-reply-key')
    if (opens) await act(async () => { opens.click() })
    const field = byTestId(cardOf(t), 'org-thread-follow-input') ?? byTestId(cardOf(t), 'org-thread-box-follow-input')
    expect(field, 'the card has a Follow up field').toBeTruthy()
    const input = (field!.matches('textarea, input, [contenteditable]') ? field : field!.querySelector('textarea, input, [contenteditable]')) as HTMLElement
    await typeIn(input, 'W')
  },
}

/** The ways that change no thread: the card's own field draws, the card itself need not. */
const KEYS_ONLY = new Set(['the first character typed in a card\'s field'])

const SWITCHES: Array<[string, () => void]> = [
  ['the switches as they ship', () => {}],
  ['every experiment on', () => { for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true }],
]

describe('a card keeps what it drew only by rules that cover it', () => {
  it('every prop of ThreadItem has its rule (thread-item-same.ts ITEM_PROPS), and the list hands its cards the memoized item', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    const sig = /export function ThreadItem\(\{([^}]*)\}/.exec(src)![1]!
    const props = sig.split(',').map((x) => x.split(/[=:]/)[0]!.trim()).filter(Boolean).sort()
    const { ITEM_PROPS } = await import('../../web/src/components/org/thread-item-same')
    expect(Object.keys(ITEM_PROPS).sort()).toEqual(props)
    // The list's cards: the memoized item, handed the cards' state (cards-state.ts), never the list's own.
    const list = src.slice(src.indexOf('function OrgThreadsCards('))
    expect(list).toMatch(/<ListThreadItem key=\{t\.id\}[^>]*state=\{cardsState\}/)
    expect(list).not.toMatch(/<ThreadItem /)
  })

  it('a card reads the whole list only where its rule looks (follows, its parent line, its approvals)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    const body = src.slice(src.indexOf('function ThreadCard('), src.indexOf('function ThreadSoon('))
    // Comments and the words of strings left out: each line that names the list itself.
    const code = body.split('\n').map((l) => l.replace(/\{\/\*.*?\*\/\}/g, '').replace(/\/\/.*$/, '').replace(/(['`"]).*?\1/g, ''))
    const reads = code.filter((l) => /(?<![\w.])all(?![\w:])/.test(l)).map((l) => l.trim().slice(0, 70))
    // Its signature, then exactly the readers below, the parent line's rule asked twice (whether the card has one, and the line): a new one needs its rule in thread-item-same.ts.
    expect(reads.length, reads.join(' | ')).toBe(6)
    // The lighter card's details, which hold that same parent line.
    expect(body).toMatch(/<LightDetails [^>]*all=\{all\}/)
    expect(body).toMatch(/all\.find\(\(x\) => x\.id === t\.follows\)/)
    expect(body).toMatch(/useParentLine\(t, all\)/)
    expect(body).toMatch(/<ThreadParentLine t=\{t\} all=\{all\}/)
    expect(body).toMatch(/<ThreadApprovals t=\{t\} all=\{all\}/)
  })
})

describe('a node whose first read has not come', () => {
  it('lists null (not read yet, never an empty list) until the read comes, then draws each card once', async () => {
    let open!: () => void
    api.hold = new Promise<void>((r) => { open = r })
    await act(async () => { root!.render(createElement(Pane)) })
    await settle(10, 3)
    expect(state!.threads, 'no list before the first read').toBeNull()
    expect(host.querySelector('[data-testid="org-thread"]')).toBeNull()
    expect(cardsDrawn()).toEqual([])
    await act(async () => { open() })
    await settle()
    expect(state!.threads!.length).toBe(60)
    const c = counts()
    const draws = Object.entries(c).filter(([k]) => k.startsWith('ThreadCard@'))
    expect(draws.length, 'the pane draws most of its 60 cards').toBeGreaterThan(20)
    expect(draws.filter(([, n]) => n !== 1), 'cards drawn more than once by the first read').toEqual([])
    cardsDrawn()
    // A read after it with nothing changed keeps the list, so no card draws again.
    const before = state!.threads
    await emit('_ws:reconnected', {})
    await settle()
    expect(state!.threads).toBe(before)
    expect(cardsDrawn()).toEqual([])
  })
})

describe('the ways an update arrives are enumerated from the hook', () => {
  it('every event useOrgThreads listens to has its way above', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/useOrgThreads.ts'), 'utf8')
    const events = [...src.matchAll(/useEvent\('([^']+)'/g)].map((m) => m[1]!)
    expect(events.length).toBeGreaterThan(4)
    expect(events.filter((e) => !(e in WAYS))).toEqual([])
  })
})

for (const [label, set] of SWITCHES) {
  describe(`one thread's update draws only its card (${label})`, () => {
    beforeEach(() => set())

    for (const [way, run] of Object.entries(WAYS)) {
      it(`${way}: its card alone, never another card`, async () => {
        const first = await mountPane()
        expect(first.length, 'the pane draws most of its 60 cards').toBeGreaterThan(20)
        // An answered thread, so every action has its control.
        const target = first.find((id) => Number(id.slice(-4)) % 5 === 2)!
        await run(target)
        await settle()
        const drawn = cardsDrawn()
        expect(drawn.filter((id) => id !== target), `other cards drawn, of ${first.length}`).toEqual([])
        // Not green by drawing nothing: a change of its thread draws its card (a key typed draws only the field).
        if (!KEYS_ONLY.has(way)) expect(drawn.includes(target) || !cardOf(target), 'its own card drew (or left, threads_leave_at_once)').toBe(true)
      })
    }

    it('a card that reads another thread shows that thread\'s change at once (its follow line, its parent line)', async () => {
      const list = api.list as Array<Record<string, unknown>>
      const parent = list[2]!.id as string
      list[6] = { ...list[6], follows: parent }
      list[7] = { ...list[7], branchOf: { id: parent, by: 'agent', at: at(50) } }
      await mountPane()
      const [asker, child] = [list[6]!.id as string, list[7]!.id as string]
      api.list = (api.list as OrgThread[]).map((t) => (t.id === parent ? { ...t, title: 'Net the strawberry rows', updatedAt: new Date().toISOString() } as OrgThread : t))
      await emit('org-threads:changed', { taskId: NODE })
      await settle()
      // On a lighter card both are behind its latest line.
      for (const id of [asker, child]) { const more = byTestId(cardOf(id), 'org-thread-details-key'); if (more) await act(async () => { more.click() }) }
      expect(cardOf(asker).textContent).toContain('Follow-up to \u201cNet the strawberry rows\u201d')
      if (flags.threads_layers) expect(byTestId(cardOf(child), 'org-thread-parent-line')?.textContent).toContain('Net the strawberry rows')
    })

    it('the search\'s layer over the list draws only the changed thread\'s cards too (threads-found.tsx)', async () => {
      const slot = document.createElement('div')
      document.body.appendChild(slot)
      const hits = (api.list as OrgThread[]).filter((t) => Number(t.id.slice(-4)) % 5 === 2).slice(0, 6)
      found = { slot, rows: hits.map((t) => ({ node: NODE, threadId: t.id, title: t.title, closed: false })), query: 'water' }
      await mountPane()
      expect(slot.querySelectorAll('[data-testid="threads-found-hit"]').length, 'the layer draws its hits').toBe(hits.length)
      const target = hits[2]!.id
      replyOn(target, 'The bed is mulched and watered.')
      await emit('org-threads:changed', { taskId: NODE })
      await settle()
      expect(cardsDrawn(), 'only the changed thread\'s cards drew, in the list and in the layer').toEqual([target])
      const foundCard = slot.querySelector(`[data-found-thread="${target}"] [data-testid="org-thread"]`)
      expect(foundCard?.textContent).toContain('The bed is mulched and watered.')
    })

    it('a turn end draws no card: the node\'s count of written turn ends moves, comes and goes, and only a thread that changed draws', async () => {
      const { _resetThreadsDeltaForTesting } = await import('../../src/web/routes/threads-delta-answer.js')
      const counted = (n: number | undefined) => {
        const cards_read = { 'sess-garden-1': n }
        api.list = (api.list as Array<Record<string, unknown>>).map(({ cards_read: _was, ...t }) => (n === undefined ? t : { ...t, cards_read }))
      }
      const read = async (change: () => void): Promise<string[]> => {
        const calls = api.calls
        change()
        cardsDrawn()
        await emit('org-threads:changed', { taskId: NODE, kind: 'cards-read' })
        await settle(40, 4)
        expect(api.calls - calls, 'the node was read').toBe(1)
        return cardsDrawn()
      }
      const [A, B] = ['th-garden0007', 'th-garden0012']
      ;(await realApi()).forgetHeldThreads()
      api.server = true
      counted(1)
      await mountPane()
      const drew: Record<string, string[]> = {}
      drew['only the count moved'] = await read(() => counted(2))
      expect(api.sent.at(-1), 'told once, for all').toMatchObject({ threads: [], each: { cards_read: { 'sess-garden-1': 2 } } })
      drew['the count moved and A changed'] = await read(() => { replyOn(A, 'The bed is mulched.'); counted(3) })
      // The server restarts: its count starts over, and it knows no answer it gave, so it sends the whole list.
      drew['a whole list, the count gone'] = await read(() => { _resetThreadsDeltaForTesting(); counted(undefined) })
      expect(api.sent.at(-1)!.base).toBeUndefined()
      expect(api.sent.at(-1)!.threads).toHaveLength(60)
      // The first turn end after it: every thread comes again, for the count it now carries.
      drew['every thread again, with the count'] = await read(() => counted(1))
      expect(api.sent.at(-1)!.order).toHaveLength(60)
      expect(api.sent.at(-1)!.threads).toHaveLength(60)
      drew['a whole list, the count gone and B changed'] = await read(() => { _resetThreadsDeltaForTesting(); counted(undefined); replyOn(B, 'The canes are up.') })
      drew['every thread again, with the count, and A changed'] = await read(() => { counted(1); replyOn(A, 'The mulch is thicker.') })
      expect(Object.fromEntries(Object.entries(drew).map(([way, ids]) => [way, ids.length > 3 ? `${ids.length} cards` : ids]))).toEqual({
        'only the count moved': [], 'the count moved and A changed': [A], 'a whole list, the count gone': [],
        'every thread again, with the count': [], 'a whole list, the count gone and B changed': [B], 'every thread again, with the count, and A changed': [A],
      })
    })

    it('the words a turn wrote give way to the stored card when the list takes the turn\'s count: in the render that brings its answer, and alone when it brings none', async () => {
      const A = 'th-garden0007', sid = 'sess-garden-1'
      const { CardStreamContext, LiveStore, useLiveFor } = await import('../../web/src/components/org/card-stream')
      const counted = (n: number) => { const cards_read = { [sid]: n }; api.list = (api.list as OrgThread[]).map((t) => ({ ...t, cards_read }) as OrgThread) }
      const store = new LiveStore(), stream = { sid, store }
      const seen: string[] = []
      function Live({ t }: { t: OrgThread }) { seen.push(`${useLiveFor(t) ? 'the words' : 'the stored card'}, ${t.reply}`); return null }
      function Node() {
        const t = useOrgThreads(NODE, true).threads?.find((x) => x.id === A)
        return createElement(CardStreamContext.Provider, { value: stream }, t ? createElement(Live, { t }) : null)
      }
      const turn = async () => {
        store.begin(Date.now())
        await act(async () => { store.put(new Map([[A, { thread: A, words: 'Mulched', writing: true }]])) })
        await act(async () => { store.put(new Map([[A, { thread: A, words: 'Mulched', writing: false }]])) })
        seen.length = 0
      }
      const read = async () => { await emit('org-threads:changed', { taskId: NODE, kind: 'cards-read' }); await settle(20, 3) }
      ;(await realApi()).forgetHeldThreads()
      api.server = true
      counted(1)
      await act(async () => { root!.render(createElement(Node)) })
      await settle(20, 3)
      const was = (api.list as OrgThread[]).find((t) => t.id === A)!.reply
      expect(seen.at(-1)).toBe(`the stored card, ${was}`)
      // The turn answers this thread: its answer and the count come in one list.
      await turn()
      replyOn(A, 'The bed is mulched.')
      counted(2)
      await read()
      expect(seen.at(-1)).toBe('the stored card, The bed is mulched.')
      expect(seen, 'never the old stored card in between').not.toContain(`the stored card, ${was}`)
      // The next turn gives this thread nothing: only the count comes, and its row is the same object.
      await turn()
      await read()
      expect(seen, 'the turn\'s lines are not written yet').toEqual([])
      counted(3)
      await read()
      expect(seen).toEqual(['the stored card, The bed is mulched.'])
    })

    it('a pushed change shows on its card at once', async () => {
      const first = await mountPane()
      const target = first[3]!
      replyOn(target, 'The bed is mulched and watered.')
      await emit('org-threads:changed', { taskId: NODE })
      await settle()
      expect(cardsDrawn()).toContain(target)
      expect(host.textContent).toContain('The bed is mulched and watered.')
    })

    it('a read that brings one thread changed and every other thread equal: unchanged threads keep their objects', async () => {
      await mountPane()
      const before = state!.threads!
      const target = before[5]!.id
      replyOn(target, 'Netting is up over the peas.')
      await emit('org-threads:changed', { taskId: NODE })
      await settle()
      const after = state!.threads!
      expect(after.filter((t) => t.id !== target).every((t) => before.includes(t))).toBe(true)
      expect(after.find((t) => t.id === target)).not.toBe(before.find((t) => t.id === target))
    })

    // 2026-12-28: one press drew the list 4 to 6 times, and each draw read every message of all its threads again
    // for the groups, the counts and the sweep, though one thread had changed or none.
    it('a draw of the list works out the threads that changed, no other', async () => {
      flags.threads_light_card = false // the lighter bar's count (useLightBar.ts) reads a copy of every row: its own work
      const first = await mountPane()
      const target = first.find((id) => Number(id.slice(-4)) % 5 === 2)!
      let was = exchangesWorkedOut()
      replyOn(target, 'Now three litres a day.')
      await emit('org-threads:changed', { taskId: NODE })
      await settle()
      expect(cardsDrawn(), 'the update came').toContain(target)
      // Its row, and the few cuts of it its own card makes for its boxes.
      expect.soft(exchangesWorkedOut() - was, `threads read again, of ${first.length}`).toBeLessThan(10)
      // The list's clock a second on: the list draws, with no thread new.
      was = exchangesWorkedOut()
      listDraws()
      clock = Date.now()
      await act(async () => { root!.render(createElement(Pane)) })
      await settle()
      expect(listDraws(), 'the list drew').toBeGreaterThan(0)
      expect(exchangesWorkedOut() - was, 'a draw with nothing new').toBe(0)
    })

    // 2026-12-28: after each press of his the page writes the node's own task (its status counts its threads), and so does
    // every turn of its agent. Each such write drew the whole list for cards that all stayed as they were.
    it('a status write of the node\'s own task draws no list', async () => {
      await mountPane()
      listDraws()
      owner = { ...OWNER, updated_at: new Date().toISOString(), user_status: { state: 'waiting', now: 'Reading', threads: { needs: 12, answered: 35 } } }
      await act(async () => { root!.render(createElement(Pane)) })
      await settle()
      expect(listDraws(), 'the status alone').toBe(0)
      // Not green by never drawing: its name is on the cards.
      owner = { ...owner, title: 'Kitchen garden' }
      await act(async () => { root!.render(createElement(Pane)) })
      await settle()
      expect(listDraws(), 'its title').toBeGreaterThan(0)
    })

    // 2026-12-28, 42 cards of long answers: agents at work write their own tasks many times a minute, and
    // each such write drew every card and the reply field in it, about half a second of the page each time.
    describe('a task is written and no thread is', () => {
      const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Bed work ${id.slice(-4)}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], user_status: { state: 'waiting', at: at(30) }, ...over })
      const write = async (id: string, over: Record<string, unknown>) => {
        await act(async () => { store!.latest = store!.latest.map((t) => (t.id === id ? { ...t, ...over } as never : t)); for (const l of [...store!.listeners]) l() })
        await settle()
      }
      beforeEach(async () => {
        // The task each thread is with, the node's own, and one no thread is with; every reply says which task wrote it.
        api.list = (api.list as OrgThread[]).map((t) => ({ ...t, reply_by: NODE }) as OrgThread)
        store = makeTaskRowsForTests([row(NODE, OWNER), row('task-elsewhere-1'), ...(api.list as OrgThread[]).map((t) => row(taskOf(t.id)))] as never, false, null)
      })

      const TASK_WRITES: Record<string, { write: () => Promise<void>; of: (first: string[]) => string[] }> = {
        'a status line of the task one thread is with': { write: () => write('task-bed-0003', { updated_at: at(0), user_status: { state: 'waiting', now: 'Measuring the bed', at: at(0) } }), of: () => ['th-garden0003'] },
        'the task one thread is with starts to work': { write: () => write('task-bed-0003', { user_status: { state: 'working', now: 'Digging', at: at(0) } }), of: () => ['th-garden0003'] },
        'a task no thread is with starts to work': { write: () => write('task-elsewhere-1', { user_status: { state: 'working', now: 'Elsewhere', at: at(0) } }), of: () => [] },
        'a status line of the node\'s own task': { write: () => write(NODE, { updated_at: at(0), last_session_update: at(0), user_status: { state: 'waiting', now: 'Reading', at: at(0), threads: { needs: 3, answered: 9 } } }), of: () => [] },
      }
      // The cards say whose move it is, so they draw; the field in each says nothing of it (chat/steady-props.ts).
      it('the node\'s own task changes its phase: the cards draw, and no reply field in them', async () => {
        await mountPane()
        expect(host.querySelectorAll('textarea').length, 'fields on the page').toBeGreaterThan(2)
        delete counts().ChatInput
        await act(async () => { store!.latest = store!.latest.map((t) => (t.id === NODE ? { ...t, phase: 'NEED_ACTION' } as never : t)); for (const l of [...store!.listeners]) l() })
        await settle()
        expect(counts().ChatInput ?? 0).toBe(0)
        expect(cardsDrawn().length, 'not green by drawing nothing').toBeGreaterThan(20)
      })
      for (const [what, { write: go, of }] of Object.entries(TASK_WRITES)) {
        it(`${what}: no card but its own draws`, async () => {
          const first = await mountPane()
          expect(first.length).toBeGreaterThan(20)
          await go()
          const own = of(first)
          const drawn = cardsDrawn()
          expect(drawn.filter((id) => !own.includes(id)), 'other cards drawn').toEqual([])
          // Not green by drawing nothing: its own card says the new status.
          expect(drawn, 'its own card drew').toEqual(own)
        })
      }

      it('a status line of the node\'s own task, named by every thread, draws no list', async () => {
        await mountPane()
        listDraws()
        await write(NODE, { updated_at: at(0), user_status: { state: 'waiting', now: 'Reading', at: at(0), threads: { needs: 3, answered: 9 } } })
        expect(listDraws()).toBe(0)
      })

      it('the node itself starts to work: only a card whose thread is with tasks draws', async () => {
        api.list = (api.list as OrgThread[]).map((t) => (t.id === 'th-garden0006' ? t : { ...t, tasks: [] } as OrgThread))
        expect((await mountPane()).length).toBeGreaterThan(20)
        await write(NODE, { user_status: { state: 'working', now: 'Digging', at: at(0) } })
        // Not green by drawing nothing: with the lookup on, the card that is with tasks says the node works.
        expect(cardsDrawn(), 'only the card with tasks drew').toEqual(flags.threads_working_by_task ? ['th-garden0006'] : [])
      })

      it('the node an answer handed his question to starts and stops: the card says so with no other update', async () => {
        for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true // the layout that draws the row on this card
        // A lead, whose own work backs none of its threads: no other rule draws the card.
        owner = { ...OWNER, org_role: 'lead' }
        store!.latest = store!.latest.map((t) => (t.id === NODE ? { ...t, org_role: 'lead' } as never : t))
        api.list = (api.list as OrgThread[]).map((t) => (t.id === 'th-garden0006' ? { ...t, state: 'working', messages: t.messages.map((m) => ({ ...m, answer: { ...m.answer!, interim: true, handedTo: [NODE] } })) } as OrgThread : t))
        await mountPane()
        const handed = () => cardOf('th-garden0006').querySelector('[data-testid="org-thread-entry-handed"]')!.textContent
        expect(handed()).toContain('not running now')
        await write(NODE, { user_status: { state: 'working', now: 'Digging', at: at(0) } })
        expect(handed()).not.toContain('not running now')
        await write(NODE, { user_status: { state: 'waiting', at: at(0) } })
        expect(handed()).toContain('not running now')
      })
    })

    // 2026-12-28, the user's own list after that: 21 and more of 42 cards still drew at each whole minute. Its threads hold
    // dozens of messages each, whose times pass some half hour nearly every minute, and tasks written all the time.
    describe('threads as full as his', () => {
      const MIN = 60_000, HOUR = 60
      const noon = (() => { const d = new Date(NOW); d.setHours(12, 0, 1, 0); return d.getTime() })()
      const ago = (min: number) => new Date(noon - min * MIN).toISOString()
      beforeEach(() => {
        vi.setSystemTime(noon)
        clock = noon
        const next = numbers(7)
        // With every experiment on each card is several times the work to mount, and half of them say the same.
        api.list = Array.from({ length: flags.threads_light_card ? 23 : 45 }, (_, i) => fullThread(i + 1, next, ago))
        const row = (id: string) => ({ id, title: `Bed work ${id.slice(-4)}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], updated_at: ago(next() * HOUR), user_status: { state: next() < 0.5 ? 'waiting' : 'working', at: ago(next() * HOUR) } })
        store = makeTaskRowsForTests([{ ...row(NODE), ...OWNER }, ...(api.list as OrgThread[]).flatMap((t) => (t.tasks ?? []).map(row))] as never, false, null)
      })
      const turn = async (ms: number) => { clock = noon + ms; vi.setSystemTime(clock); await act(async () => { minute.at = clock; for (const cb of [...minute.told]) cb(); root!.render(createElement(Pane)) }); await settle() }

      /** A card as drawn, less the ages that draw themselves. */
      const drawnAs = (id: string): string => {
        const copy = cardOf(id)?.cloneNode(true) as HTMLElement | undefined
        for (const el of copy?.querySelectorAll('[data-testid="org-thread-time"]') ?? []) el.textContent = ''
        return copy?.outerHTML ?? ''
      }
      const ageOf = (id: string) => byTestId(cardOf(id), 'org-thread-time')?.textContent ?? ''

      it('a minute draws a card only when what it says besides its age changed, and every age still moves', async () => {
        const first = await mountPane()
        expect(first.length).toBeGreaterThan(20)
        let ages = 0
        for (let m = 1; m <= 4; m++) {
          const was = new Map(first.map((id) => [id, [drawnAs(id), ageOf(id)] as const]))
          await turn(m * MIN)
          const drawn = cardsDrawn()
          expect(drawn.filter((id) => drawnAs(id) === was.get(id)?.[0]), `minute ${m}: cards drawn with nothing new on them`).toEqual([])
          expect(drawn.length, `minute ${m}: cards drawn`).toBeLessThanOrEqual(3)
          ages += first.filter((id) => ageOf(id) !== was.get(id)![1]).length
        }
        // Not green with a clock that stands still. (The lighter card's head says no age.)
        if (!flags.threads_light_card) expect(ages, 'ages that moved in four minutes').toBeGreaterThan(20)
      })

      /** What the page says of every card: its words, its group and its marks, in the order drawn. */
      const says = () => [...host.querySelectorAll('[data-testid="org-thread"], [data-testid="org-thread-folded"]')].map((el) => [el.getAttribute('data-thread-id'), el.getAttribute('data-group'), el.getAttribute('data-snoozed'), el.textContent].join(' | '))
      /** Each time in turn: the list as it kept its cards says what a list drawn new at that time says. */
      const sameAsNew = async (mins: readonly number[]) => {
        await mountPane()
        for (const min of mins) {
          await turn(min * MIN)
          const kept = says()
          await act(async () => { root!.unmount() })
          root = createRoot(host)
          await mountPane()
          expect(kept, `${min} minutes on`).toEqual(says())
        }
      }

      /** Each limit the clock passes on a card, five and a half minutes from now: the thread, and the task it reads. */
      const LIMITS: Record<string, { over: Record<string, unknown>; task?: Record<string, unknown> }> = {
        'its snooze ends': { over: { state: 'needs', snoozed: { until: ago(-5.5), at: ago(1), by: 'human' } } },
        'it was closed a day ago': { over: { state: 'answered', closed: { at: ago(24 * HOUR - 5.5), by: 'human' } } },
        'its time in Pending triage ends': { over: { state: 'working', tasks: [], reply: undefined, replyAt: undefined, forNow: ago(24.5), messages: [{ id: 'tm-triage', at: ago(24.5), text: 'And the pots?', via: 'chat' }] } },
        'its reply is an hour late': { over: { state: 'working', tasks: [], reply: undefined, replyAt: undefined, updatedAt: ago(54.5), messages: [{ id: 'tm-late', at: ago(54.5), text: 'And the hoses?', via: 'chat' }] } },
        'its ask is quiet for a day': { over: { state: 'needs', tasks: [], updatedAt: ago(24.5 * HOUR - 5.5), messages: [{ id: 'tm-quiet', at: ago(24.5 * HOUR - 4.5), text: 'Which hose?', via: 'chat', answer: { text: 'The green one or the red one?', at: ago(24.5 * HOUR - 5.5) } }] } },
        'its task is due in less than a day': { over: { state: 'needs', tasks: ['task-bed-0004'], updatedAt: ago(8 * HOUR), messages: [{ id: 'tm-due', at: ago(8 * HOUR + 1), text: 'Which seeds?', via: 'chat', answer: { text: 'Beans or peas?', at: ago(8 * HOUR) } }] }, task: { id: 'task-bed-0004', due_date: ago(-(23.5 * HOUR + 5.5)) } },
        'the question it handed on is an hour late': { over: { state: 'working', tasks: ['task-bed-0004'], updatedAt: ago(54.5), messages: [{ id: 'tm-handed', at: ago(200), text: 'Who cuts the hedge?', via: 'chat', answer: { text: 'Asked the hedge task.', at: ago(199), interim: true, handedTo: ['task-bed-0004'] } }] }, task: { id: 'task-bed-0004', user_status: { state: 'waiting', at: ago(54.5) } } },
        'the snooze of a thread from a task below ends': { over: { state: 'needs', owner: { task_id: 'task-bed-0004', title: 'Hedge work' }, snoozed: { until: ago(-5.5), at: ago(1), by: 'human' } }, task: { id: 'task-bed-0004', parent_task_id: NODE } },
      }
      const moved = (x: unknown, by: number): unknown => (typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(Date.parse(x) + by * MIN).toISOString()
        : Array.isArray(x) ? x.map((y) => moved(y, by)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, moved(v, by)])) : x)
      /** `t` with the limit `what`, passing `by` minutes later than the table says, and with a task of its own. */
      const limited = (t: OrgThread, what: string, by = 0): OrgThread => {
        const { over, task } = LIMITS[what]!, n = t.id.slice(-4), id = `task-limit-${n}`
        if (task) store!.latest = [...store!.latest, { title: `Hedge work ${n}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], ...(moved(task, by) as object), id } as never]
        return { ...t, ...JSON.parse(JSON.stringify(moved(over, by)).replaceAll('task-bed-0004', id).replace(/"id":"tm-(\w+)"/g, `"id":"tm-$1-${n}"`)) as object } as OrgThread
      }

      /** The first `n` of them with their last messages alone: a case about a limit mounts its list again and again. */
      const slim = (n: number): OrgThread[] => (api.list as OrgThread[]).slice(0, n).map((t) => ({ ...t, messages: t.messages.slice(-2) }) as OrgThread)

      it('each limit the clock passes on a card is on it in that minute, as on a list drawn new', async () => {
        foldMemory = ALL_OPEN
        const what = Object.keys(LIMITS), of = slim(16).filter((_, i) => i % 2 === 1)
        api.list = [...of.map((t, i) => limited(t, what[i]!)), ...slim(8).filter((_, i) => i % 2 === 0)]
        await mountPane()
        await turn(4 * MIN)
        const before = says()
        cardsDrawn()
        await turn(6 * MIN)
        const kept = says(), drawn = cardsDrawn()
        // Not green with a limit no card reads: each of these cards says something else after its own.
        const line = (list: string[], id: string) => list.find((x) => x.startsWith(id))?.replace(/\d+[mh] ago/g, '')
        expect(of.map((t, i) => (line(before, t.id) && line(before, t.id) !== line(kept, t.id) ? '' : what[i])).filter(Boolean), 'limits that changed nothing on their card').toEqual([])
        expect(drawn.filter((id) => !of.some((t) => t.id === id)), 'cards drawn with no limit passed').toEqual([])
        await act(async () => { root!.unmount() })
        root = createRoot(host)
        await mountPane()
        expect(kept).toEqual(says())
      })

      it('limits of every kind at times of every kind, details open: at each time the list says what one drawn new says', async () => {
        foldMemory = ALL_OPEN
        const next = numbers(11), what = Object.keys(LIMITS)
        api.list = slim(10).map((t, i) => (i % 5 ? limited(t, what[i % what.length]!, Math.floor(next() * 60)) : t))
        await mountPane()
        for (const k of [...host.querySelectorAll('[data-testid="org-thread-details-key"]')].slice(0, 4)) await act(async () => { (k as HTMLElement).click() })
        await act(async () => { root!.unmount() })
        root = createRoot(host)
        await sameAsNew([...Array.from({ length: 3 }, () => Math.floor(next() * 70)).sort((x, y) => x - y), 11 * HOUR, 26 * HOUR])
      })

      it('an approval waits: another thread\'s update draws that thread\'s card and the one that shows the approval, no other', async () => {
        api.list = slim(16)
        const first = await mountPane()
        const [holds, target] = ['th-garden0004', 'th-garden0002']
        await act(async () => { applyApprovalEvent({ id: 'ap-hose', what: 'Open the main tap', digest: 'd', mode: 'click', requester: { host: 'shed', taskId: 'task-bed-0004' }, createdAt: ago(1), expiresAt: ago(-60), status: 'pending' } as never) })
        await settle()
        expect(first).toContain(holds)
        expect(cardOf(holds).textContent).toContain('Open the main tap')
        cardsDrawn()
        replyOn(target, 'The bed is mulched and watered.')
        await emit('org-threads:changed', { taskId: NODE })
        await settle()
        expect(cardsDrawn().filter((id) => id !== holds)).toEqual([target])
        // A newer thread takes the task that asks: the approval goes with it, off the card that showed it.
        api.list = (api.list as OrgThread[]).map((t) => (t.id === target ? { ...t, tasks: ['task-bed-0004'], updatedAt: new Date(Date.now() + 1_000).toISOString() } as OrgThread : t))
        await emit('org-threads:changed', { taskId: NODE })
        await settle()
        expect(cardOf(holds).textContent).not.toContain('Open the main tap')
        expect(cardOf(target).textContent).toContain('Open the main tap')
      })
    })

    // The same day: each whole minute drew every card of the list, though most of them said "3h ago" before and after.
    describe('the clock moves and nothing else', () => {
      const MIN = 60_000
      const agesFor = (n: number): number => (n <= 3 ? n * 5 : n === 4 ? 23 * 60 + 58 : n === 5 ? 28 : n === 6 ? 179 : 195 + n * 60)
      /** Noon, so no minute of a case turns the day. */
      const noon = (() => { const d = new Date(NOW); d.setHours(12, 0, 1, 0); return d.getTime() })()
      beforeEach(() => {
        vi.setSystemTime(noon)
        clock = noon
        const ago = (min: number) => new Date(noon - min * MIN).toISOString()
        api.list = (api.list as OrgThread[]).map((t) => {
          const age = agesFor(Number(t.id.slice(-4)))
          return { ...t, createdAt: ago(age + 3 * 1440), updatedAt: ago(age), replyAt: ago(age), messages: t.messages.map((m) => ({ ...m, at: ago(age + 2 * 1440), answer: { ...m.answer!, at: ago(age) } })) } as OrgThread
        })
      })
      const turn = async (ms: number) => { clock = noon + ms; vi.setSystemTime(clock); await act(async () => { minute.at = clock; for (const cb of [...minute.told]) cb(); root!.render(createElement(Pane)) }); await settle() }

      it('a minute draws only the cards whose age it moves', async () => {
        const first = await mountPane()
        expect(first.length).toBeGreaterThan(20)
        await turn(MIN)
        const drawn = cardsDrawn()
        expect(drawn.filter((id) => !['0001', '0002', '0003', '0005', '0006'].includes(id.slice(-4))), 'cards whose words the minute did not move').toEqual([])
        // A card of the last hour says its new age, drawn or not: the age draws itself (card-clock.tsx Ago). The lighter card's head says none.
        if (flags.threads_light_card) expect(drawn.length, 'a card of the last hour says its new age').toBeGreaterThan(0)
        else expect(['0002', '0003'].map((n) => byTestId(cardOf(`th-garden${n}`), 'org-thread-time')?.textContent), 'a card of the last hour says its new age').toEqual(['updated 11m ago', 'updated 16m ago'])
      })

      it('every card says what a list drawn new at that time says', async () => {
        // The limits too: a late reply (30 minutes, an hour), an ask gone quiet (a day and a half hour), the day's turn.
        api.list = api.list.slice(0, 12)
        await mountPane()
        for (const min of [1, 2, 3, 31, 62, 24 * 60, 24 * 60 + 40, 9 * 1440]) {
          await turn(min * MIN)
          const kept = host.textContent
          await act(async () => { root!.unmount() })
          root = createRoot(host)
          await mountPane()
          expect(kept, `${min} minutes on`).toBe(host.textContent)
        }
      })
    })
  })
}
