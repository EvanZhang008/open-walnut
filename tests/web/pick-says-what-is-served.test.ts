/**
 * A message of a card says on the page what the served status of it says, from his pick on: words that only say the
 * decision again are read with his answer (src/core/org/choice-reads-seen.ts repeatsSeen), so their box greys with the
 * decision, right after the press, once the server has answered, and on a page opened anew. 2026-12-25: the first update
 * went on saying "Needs you" with its Acknowledge, the card ungreyed, under a head that said WIP. Since 2026-12-29 his pick
 * reads every other message of its Request his card had drawn too (request-replied.ts), and leaves another
 * Request's to him. The real card in its list's stay (useAckStay.tsx), drawn from a thread the store
 * serves, a real pick filed in it. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { framesDone, timerFrames } from '../helpers/timer-frames.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pick-page'))
vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

/** The page's frames, counted, so a test waits for the one a press asked for. */
const frames = timerFrames()
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class {
    cb: (e: unknown[]) => void
    constructor(cb: (e: unknown[]) => void) { this.cb = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.requestAnimationFrame = frames.request
  g.cancelAnimationFrame = frames.cancel
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { boxGreyed, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { setChoiceReadsRead, setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NODE = 'task-garden-1'
const ID = 'th-000000000001'
const POST = 'rp-0000000000aa'
const PICK = 'The south bed'
const SOIL = 'The soil was measured this morning: both beds take forty bulbs in four rows.'
const BEDS = `${SOIL}\n\nThe south bed warms first and drains well.`
const asks = { state: 'needs', needsAt: at(10), askId: 'ak-1', ask: 'Which bed takes the bulbs?', options: [{ id: 'a', label: PICK }, { id: 'b', label: 'The north bed' }] }
const post = (text: string, replies?: object[]) => ({ by: 'task:bulbs', opener: { id: POST, text, at: at(60), from: 'node', by: 'task:bulbs', ...(replies ? { req: 1, round: 'A', replies: [{ name: 'A1', id: POST, at: at(60), filedAt: at(60), kind: 'update', text, from: 'opener' }, ...replies] } : {}) } })
const ask = { name: 'A2', id: 'rp-0000000000bb', at: at(10), filedAt: at(10), kind: 'ask', text: BEDS, from: 'ask', ask: asks.ask, askId: asks.askId, options: asks.options.map((o) => o.label) }
const HOSE = 'tm-000000000001'
const hose = { id: HOSE, at: at(50), text: 'is the hose mended', asks: 'The hose', via: 'chat', readsNothing: true, req: 2, replies: [{ name: 'A1', id: 'rp-0000000000cc', at: at(40), filedAt: at(40), kind: 'answer', from: 'answer', text: 'Mended, it holds the pressure.' }], answer: { text: 'Mended, it holds the pressure.', at: at(40), part: true } }
const said = { reply: BEDS, replyAt: at(10) }

/** Each card, and the messages his pick leaves to read. */
const CARDS: Array<[string, readonly string[], object]> = [
  ['the first update, said again by the decision', [], { ...post(SOIL), ...said, messages: [] }],
  ['the same, its replies numbered', [], { ...post(SOIL, [ask]), ...said, messages: [] }],
  ['the same beside an answer he has not read in another Request', [HOSE], { ...post(SOIL, [ask]), ...said, messages: [hose] }],
  ['a first update of the same Request that says something else', [], { ...post('A new hose came.', [ask]), ...said, messages: [] }],
]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay> | null = null
const clear = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
}
beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false) })
beforeEach(async () => {
  localStorage.clear()
  Object.assign(flags, { threads: true }, {
    threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true,
    threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true,
  })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})
afterEach(async () => {
  await clear()
  for (const k of Object.keys(flags)) delete flags[k]
})

/** The card as the list route serves it. */
const served = async (): Promise<Served> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as never, Date.now()) }))[0] as never
function List({ t }: { t: Served }) {
  list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, NODE)
  const drawn = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, drawn.map((x) => createElement(ThreadItem, { key: x.id, t: x, all: drawn, shared: new Set(), tasks: [LEAD], state: list!.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false, inList: true } as never)))) as never
}
async function draw(t: Served, anew = false) {
  if (anew || !root) { await clear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

/** The list hears of a press in the task after the frame that shows it (ack-stay-store.tsx press): that frame, then that task. */
const listHears = async () => { await framesDone(act, frames); await framesDone(act, frames) }

/** What the card says: whether it is greyed whole, its head's word, and each message still asking to be read, by its word (a Request says it on its first line) or by a live Acknowledge. */
function says() {
  const whole = cardGreyed(list!.greyed, ID)
  const rows = [...host.querySelectorAll('[data-testid="org-thread-entry"]:not([data-kind="decision"])')]
  const read = rows.filter((r) => !!r.querySelector('[data-testid="org-conversation-status"][data-status="read"], [data-testid="org-request-state"][data-needs]')).map((r) => r.getAttribute('data-entry'))
  const keys = whole ? [] : rows.filter((r) => { const id = r.getAttribute('data-ack-id'); return !!r.querySelector('[data-testid="org-thread-entry-ack"]') && !boxGreyed(list!.greyed, ID, id!) }).map((r) => r.getAttribute('data-ack-id'))
  return { whole, head: host.querySelector('[data-testid="org-thread-state"]')!.textContent, read, keys }
}
const NEEDS = 'Needs you'

describe('a decision with an unread update beside it, once he picks', () => {
  it.each(CARDS)('%s', async (_what, left, card) => {
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [{ id: ID, title: 'Bulbs', titled: true, createdAt: at(90), updatedAt: at(10), ...asks, ...card }] }))
    const before = await served()
    await draw(before)
    expect(says(), 'before his pick the update asks to be read').toMatchObject({ whole: false, head: NEEDS, read: expect.arrayContaining(['opener', ...left]), keys: expect.arrayContaining(['opener', ...left]) })
    const said = { whole: !left.length, head: left.length ? NEEDS : 'WIP', read: [...left], keys: [...left] }
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = list!.state.hold!(ID, 'choice', PICK) })
    await listHears()
    expect(says(), 'right after the press').toEqual(said)
    // Refused, his pick reads nothing: everything asks him as before.
    await act(async () => { settle!(false) })
    expect(says(), 'the pick did not go').toMatchObject({ whole: false, head: NEEDS, read: expect.arrayContaining(['opener', ...left]), keys: expect.arrayContaining(['opener', ...left]) })
    await act(async () => { settle = list!.state.hold!(ID, 'choice', PICK) })
    await listHears()
    await store.fileThreadMessage(NODE, { text: PICK, via: 'follow-up', threadId: ID, at: new Date().toISOString() } as never)
    const after = await served()
    expect(after.status5.thread).toBe(left.length ? 'read' : 'wip')
    expect(after.status5.messages[POST]).toBe('acknowledged')
    await act(async () => { settle!(true) })
    await draw(after)
    expect(says(), 'once the server answered').toEqual(said)
    await draw(after, true)
    expect(says(), 'on a page opened anew').toEqual({ ...said, whole: false })
  })
})
