/**
 * Words he writes in a box of a Request stay in that Request (QA, 2026-12-29: under a first post with one more message of the
 * agent, what he replied stood there as it went, and after a reload it was a "Message" of no Request, with the answer to it).
 * The real card on a DOM and the real store: he presses each Reply there is, sends, it is answered, and the page is opened anew. Made-up data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-stays'))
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
const inbox = vi.hoisted(() => ({ letters: [] as object[] }))
vi.mock('../../web/src/components/inbox/letter-store', async (orig) => { const snap = { letters: [] as object[] }; return { ...(await orig<Record<string, unknown>>()), getLetterSnapshot: () => { if (snap.letters !== inbox.letters) snap.letters = inbox.letters; return snap }, subscribeLetters: () => () => {}, loadLetters: async () => {}, patchLetter: () => {} } })
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
/** Each field as last drawn, by its draft: what his Enter there calls. */
const fields = new Map<string, (text: string) => Promise<boolean>>()
vi.mock('../../web/src/components/chat/ReplyComposer', () => ({ ReplyComposer: (p: { testId: string; draftKey?: string; onSend: (text: string) => Promise<boolean> }) => { fields.set(p.draftKey ?? p.testId, p.onSend); return createElement('textarea', { 'data-testid': p.testId, 'data-draft-key': p.draftKey ?? p.testId, readOnly: true } as never) } }))
// A card popped out sends for itself.
let below: (text: string, box?: unknown) => Promise<unknown> = async () => null
vi.mock('../../web/src/components/org/thread-follow-up-send', async (orig) => ({ ...(await orig<Record<string, unknown>>()), replyBelow: (_to: unknown, _k: unknown, text: string, _i: unknown, from: { box?: unknown }) => below(text, from.box) }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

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
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.CSS = { escape: (x: string) => x }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { newestWords } = await import('../../src/core/org/thread-one-wording')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { closeThreadsDb } = await import('../../src/core/org/threads-db.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
const { boxFields } = await import('../../src/core/org/thread-capture.js')
type ThreadBox = import('../../web/src/components/org/thread-follow-up-send').ThreadBox
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NODE = 'task-garden-1', ID = 'th-000000000001'
const NOBODY = new Set<string>()
type View = 'list' | 'by thread' | 'by conversation' | 'popped out'
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay> | null = null
let view: View = 'list'
const visit = newVisit()
const sent: Array<{ ack_answers?: Array<{ id: string }>; unack?: object }> = []
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = '' }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
/** No card is left, in files or in the database: with the database kept, a card written anew was at times read as it was before. */
const emptyHome = async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
}
beforeEach(async () => {
  view = 'list'
  localStorage.clear()
  sent.length = 0
  Object.assign(flags, {
    threads: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true,
    threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_answer_before_ask: true, letters_as_threads: true, threads_time_view: true,
  })
  await emptyHome()
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

/** The thread as the route serves it (org-threads-v1.ts shapeAnswer). */
const served = async (): Promise<Served> => (await store.readThreads(NODE)).threads.map((x) => newestWords(x)).map((t) => ({ ...t, status5: status5Of(t as never, Date.now()) }))[0] as never
let writes: Promise<unknown>[] = []
const update = (id: string, patch: object, card?: string, opts?: { saved?: (t: unknown) => void; skipped?: (s: unknown[]) => void }) => { const w = write(id, patch, card, opts); writes.push(w); return w }
const write = async (_id: string, patch: object, _card?: string, opts?: { saved?: (t: unknown) => void; skipped?: (s: unknown[]) => void }) => {
  sent.push(patch)
  const skipped: unknown[] = []
  await store.patchThread(NODE, ID, { ...patch, ...('ack_answers' in patch ? { ack_skip_stale: true } : {}) } as never, 'human', undefined, { told: (s: unknown[]) => skipped.push(...s) } as never)
  if (skipped.length) opts?.skipped?.(skipped)
  opts?.saved?.(await served())
  return true
}
/** His words, filed as the server files a send from that box. */
const follow = async (_id: string, text: string, _images?: unknown, box?: ThreadBox) => {
  await store.fileThreadMessage(NODE, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID, ...(await boxFields({ threadId: ID, box } as never)) } as never)
  return true
}
below = async (text, box) => { await follow(ID, text, undefined, box as never); const t = await served(); return { thread: t, message: t.messages.at(-1) } }
function Drawn({ t }: { t: Served }) {
  list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {} } as never, NODE, { every: true, placeTillInput: true })
  const popped = view === 'popped out'
  const rows = list.state.threads!.map((x: Thread) => (popped ? { ...x, owner: { task_id: 'task-beds-1', title: 'Beds' } } as never : x))
  return list.provide(view === 'by conversation'
    ? createElement(ConversationList, { threads: rows, root: { current: host }, handle: null, name: 'garden', shared: NOBODY, tasks: [LEAD], state: list.state, onFollowUp: follow, now: Date.now(), owner: LEAD, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
    : createElement(InTimeContext.Provider, { value: view === 'by thread' ? visit : null } as never, createElement('ul', { className: 'org-threads is-keys-below-list' }, rows.map((x: Thread) => createElement(ThreadItem, { key: x.id, t: x, all: rows, shared: NOBODY, tasks: [LEAD], state: list!.state, onFollowUp: follow, name: 'Garden', now: Date.now(), snoozed: false, owner: LEAD, foldable: false, inList: true } as never))) as never)) as never
}
async function draw() {
  const t = await served()
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
const put = async (t: object) => { await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true }); await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [t] })) }

const SID = 'sess-garden-1', BY = `task:${NODE}` as never
type Raw = Record<string, any>
const r = (n: number, text: string, min: number, more: Raw = {}): Raw => ({ id: `rp-00000000000${n}`, name: `A${n}`, at: at(min), filedAt: at(min), text, kind: 'answer', from: 'answer', sid: SID, ...more })
const his = (n: number, text: string, min: number, replies: Raw[], more: Raw = {}): Raw => ({ id: `tm-00000000000${n}`, at: at(min), text, via: 'chat', req: n + 1, round: 'A', asks: `Title ${n}`, readsNothing: true, replies, ...more })
const post = (more: Raw[] = [], text = 'The beds are dug.'): Raw => ({ text, at: at(200), from: 'node', by: BY, req: 1, round: 'A', replies: [r(1, text, 200, { kind: 'update', from: 'opener' }), ...more] })
const card = (more: Raw): Raw => ({ id: ID, title: 'Raised bed', titled: true, by: 'agent', state: 'answered', createdAt: at(200), updatedAt: at(30), reply_by: BY, messages: [], ...more })
const WOOD = { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'ask-00000000wood', options: ['Larch', 'Oak'] }
const ASKS = { state: 'needs', ask: WOOD.ask, askId: WOOD.askId, options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], needsAt: at(30), reply: 'Larch is cheaper.', replyAt: at(30) }
const NEXT = { reply: 'The soil is in.', replyAt: at(60) }, LAST = { reply: 'The boards are sawn.', replyAt: at(40) }
const SHAPES: Record<string, () => Raw> = {
  'a first post alone': () => card({ opener: post() }),
  'a first post and one more message of the agent': () => card({ opener: post([r(2, NEXT.reply, 60, { kind: 'update', from: 'summary' })]), ...NEXT }),
  'the same, the last one read': () => card({ opener: post([r(2, NEXT.reply, 60, { kind: 'update', from: 'summary', acted: { how: 'ack', at: at(50) } })]), ...NEXT }),
  'a first post and two more': () => card({ opener: post([r(2, NEXT.reply, 60, { kind: 'update', from: 'summary' }), r(3, LAST.reply, 40, { kind: 'update', from: 'summary' })]), ...LAST }),
  'a first post, one more, and a Request of his': () => card({ opener: post([r(2, NEXT.reply, 60, { kind: 'update', from: 'summary' })]), ...NEXT, messages: [his(1, 'Which day?', 100, [r(4, 'On Monday, at noon.', 90)])] }),
  'a first post, and a Request of his with a later message': () => card({ opener: post(), ...LAST, messages: [his(1, 'Which day?', 100, [r(4, 'On Monday, at noon.', 90), r(5, LAST.reply, 40, { kind: 'update', from: 'summary' })])] }),
  'two Requests of his': () => card({ ...LAST, messages: [his(1, 'Which day?', 100, [r(4, 'On Monday, at noon.', 90)]), his(2, 'With a lid?', 80, [r(5, LAST.reply, 40, { from: 'summary' })])] }),
  'a first post with a decision': () => card({ ...ASKS, opener: post([r(2, ASKS.reply, 30, WOOD)]) }),
  'a decision that is the first post itself': () => card({ ...ASKS, opener: { ...post([], ASKS.reply), at: at(30), replies: [r(2, ASKS.reply, 30, WOOD)] } }),
  'a Request of his with a decision': () => card({ ...ASKS, messages: [his(1, 'Which wood?', 100, [r(4, 'Two would do.', 90), r(5, ASKS.reply, 30, WOOD)])] }),
}
const HIS = 'And who brings the tools?', SAID = 'The neighbour brings them.'
/** The Request `text` is drawn in: its number. */
const requestsWith = (text: string): Array<string | null> => [...host.querySelectorAll('[data-request]')].filter((x) => words(x).includes(text)).map((x) => x.getAttribute('data-n'))
const LINES = ['org-request-earlier', 'org-thread-handled', 'org-thread-box-line', 'thread-time-rest', 'thread-time-rest-wip', 'thread-time-rest-done', 'thread-time-line', 'org-thread-show', 'org-request-read'].map((id) => `[data-testid="${id}"]:not([aria-expanded="true"])`).join(', ')
const press = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await act(async () => { await new Promise((done) => setTimeout(done, 0)) }) }
const openAll = async () => { for (let i = 0; i < 30; i++) { const el = host.querySelector(LINES); if (!el) return; await press(el) } }
const open = async (name: string, light: boolean) => { await clear(); localStorage.clear(); fields.clear(); flags.threads_light_card = light; await draw(); await openAll() }
const REPLY = '[data-request] [data-testid="org-thread-box-reply"]'

describe.each(['list', 'by thread', 'by conversation', 'popped out'] as View[])('%s', (v) => {
  it.each(Object.keys(SHAPES))('%s: his words in each box, and the answer to them, stand in the Request of that box once the page is opened anew', async (name) => {
    view = v
    const wrong: string[] = []
    let sentFrom = 0
    for (const light of [true, false]) for (let i = 0; ; i++) {
      await emptyHome(); await put(SHAPES[name]!()); await open(name, light)
      const key = host.querySelectorAll(REPLY)[i]
      if (!key) break
      const n = key.closest('[data-request]')!.getAttribute('data-n'), before = new Set([...host.querySelectorAll('textarea')].map((x) => x.getAttribute('data-draft-key')))
      await press(key)
      const field = [...host.querySelectorAll('textarea')].find((x) => !before.has(x.getAttribute('data-draft-key')))
      if (!field) { wrong.push(`${light} ${i}: no field`); continue }
      await act(async () => { await fields.get(field.getAttribute('data-draft-key')!)!(HIS) })
      const m = (await served()).messages.find((x) => x.text === HIS)!
      const at5 = `${light ? 'the lighter card' : "today's card"}, Reply ${i + 1}, in Request ${n}`
      await open(name, light)
      if (`${requestsWith(HIS)}` !== `${n}`) wrong.push(`${at5}: his words in ${requestsWith(HIS).map((x) => x ?? 'a Message')}`)
      await store.setThreadAnswers(NODE, new Map([[m.id, { text: SAID, at: new Date().toISOString() }]]) as never)
      await open(name, light)
      if (`${requestsWith(HIS)}` !== `${n}` || `${requestsWith(SAID)}` !== `${n}`) wrong.push(`${at5}: answered, his words in ${requestsWith(HIS).map((x) => x ?? 'a Message')}, the answer in ${requestsWith(SAID).map((x) => x ?? 'a Message')} re ${(m as Raw).re} to ${(m as Raw).replyTo?.id}`)
      sentFrom++
    }
    expect(wrong).toEqual([])
    expect(sentFrom, 'no Reply was pressed').toBeGreaterThan(0)
  }, 60_000)
})
