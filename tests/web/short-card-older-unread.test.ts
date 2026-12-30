/**
 * A short card (the one above a chat, and the one under a chat reply) that says "Needs you" draws what it needs him for: a message he has not
 * read with a key that reads it, or a decision that waits (2026-12-27, a review: he acknowledged the newest answer to a question of
 * his, an older answer to it was still unread, and the card said "Needs you" over nothing).
 * The store's own rows and writes and real presses; then made-up threads, their messages
 * acknowledged in any order, the card of a task below held to the same. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-short-card-older'))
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
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { TopThread } = await import('../../web/src/components/org/TopThread')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { conversationsOf, replyStatusOf } = await import('../../web/src/components/org/conversation-status')
const { standingAsk } = await import('../../src/core/org/thread-requests')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { madeUpThread, seeded } = await import('../helpers/made-up-threads.js')
const { closeThreadsDb } = await import('../../src/core/org/threads-db.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string>; boxes?: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const NODE = 'task-garden-1', ID = 'th-000000000001'
const LEAD = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NOBODY = new Set<string>()
/** Where a card is drawn: its own above a chat and under a chat reply, and one of a task below above a chat and in a list. */
const PLACES = {
  'above a chat': { compact: { onShowAll: () => {} } },
  'under a chat reply': { compact: { onShowAll: () => {}, keysBelow: true } },
  'a task below, above a chat': { popped: true, compact: { onShowAll: () => {} } },
  'a task below, in a list': { popped: true, inList: true },
} as const
type Place = keyof typeof PLACES
let place: Place = 'above a chat'
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay> | null = null
const sent: object[] = []
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = '' }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(async () => {
  localStorage.clear()
  sent.length = 0
  Object.assign(flags, { threads: true }, {
    threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true,
    threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_answer_before_ask: true, letters_as_threads: true, threads_time_view: true,
  })
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

const served = async (): Promise<Served> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as never, Date.now()) }))[0] as never
const writes: Promise<unknown>[] = []
type Opts = { saved?: (t: unknown) => void; skipped?: (s: unknown[]) => void }
const write = async (patch: object, opts?: Opts) => {
  sent.push(patch)
  const skipped: unknown[] = []
  await store.patchThread(NODE, ID, { ...patch, ...('ack_answers' in patch ? { ack_skip_stale: true } : {}) } as never, 'human', undefined, { told: (s: unknown[]) => skipped.push(...s) } as never)
  if (skipped.length) opts?.skipped?.(skipped)
  opts?.saved?.(await served())
  return true
}
const update = (_id: string, patch: object, _card?: string, opts?: Opts) => { const w = write(patch, opts); writes.push(w); return w }
function Drawn({ t: own }: { t: Served }) {
  const { popped, ...at } = PLACES[place] as { popped?: true }
  const t = popped ? { ...own, owner: { task_id: 'task-beds-1', title: 'Beds' } } : own
  list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {} } as never, NODE, { every: true, placeTillInput: true })
  const rows = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads' }, rows.map((x: Thread) => createElement(ThreadItem, { key: x.id, t: x, all: rows, shared: NOBODY, tasks: [LEAD], state: list!.state, onFollowUp: async () => true, name: 'Garden', now: Date.now(), snoozed: false, owner: LEAD, foldable: false, ...at } as never)))) as never
}
async function draw() {
  const t = await served()
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
/** Every message of it he has not read, a first post or a summary from before replies had names too, by its words. */
const toRead = (t: Served): string[] => {
  const c = conversationsOf(t)!
  const said = c.requests.flatMap((v) => v.replies.filter((r) => replyStatusOf(c.of!, r, standingAsk(v.replies, c.of!) === r) === 'read').map((r) => r.text))
  return [...new Set([...said, ...(t.status5.boxes?.description === 'read' ? [(t as { reply?: string }).reply ?? ''] : [])])]
}
/** What the store holds unread, the first post's messages too. */
const unread = async (): Promise<string[]> => { const t = await served(), all = [t.opener, ...t.messages] as unknown as Array<{ replies?: Array<{ id: string; text: string }> } | undefined>; return all.flatMap((m) => (m?.replies ?? []).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text)).sort() }
const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLElement).click()
    await vi.waitFor(() => { if (!writes.length) throw new Error(`the press wrote nothing: ${words(el)}`) })
    while (writes.length) await writes.shift()
    await new Promise((r) => setTimeout(r, 0))
  })
  await draw()
}
const anew = async () => { await clear(); await draw() }
const put = async (t: object) => { await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true }); await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [t] })) }
const KEYS = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"], [data-testid="org-thread-ack-all"]'
const keys = () => [...host.querySelectorAll(KEYS)].filter((e) => e.getAttribute('aria-disabled') !== 'true' && !e.closest('.org-thread[data-ack-stay]'))
const head = () => words(host.querySelector('[data-testid="org-thread-state"]'))
const boxes = () => [...host.querySelectorAll('[data-testid="org-thread-entry"]')]
const decision = () => host.querySelector('.org-thread-box.is-decision, [data-testid="org-thread-options"], [data-testid="org-thread-letter-card"], [data-testid="org-thread-choice-card"]')

const said = (n: number, ago: number, text: string, more: object = {}) => ({ name: `A${n}`, n, id: `rp-0a1b2c3d4e2${n}`, at: at(ago), filedAt: at(ago), kind: 'answer', from: 'answer', text, ...more })
const NEWEST = 'All three beds are dug.', MIDDLE = 'The second bed is dug.', OLDER = 'The first bed is dug.'
/** One question of his and what it was answered, as the store keeps it. */
const beds = (over: object = {}, more: object[] = []) => ({ id: ID, title: 'Dig the beds', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), nextN: 9, reply: NEWEST, replyAt: at(5),
  messages: [{ id: 'tm-0a1b2c3d4f01', at: at(50), text: 'Dig the three beds.', via: 'chat', by: 'human', req: 4, round: 'A', readsNothing: true, answer: { text: NEWEST, at: at(5) }, replies: [said(1, 40, OLDER), said(2, 20, MIDDLE), said(3, 5, NEWEST)] }, ...more], ...over })

describe.each((Object.keys(PLACES) as Place[]).filter((p) => p !== 'a task below, in a list'))('%s', (where) => {
  beforeEach(() => { place = where })
  it('the newest acknowledged, the next one still unread stands there with its own key, till none is left', async () => {
    await put(beds()); await draw()
    for (const [text, left] of [[NEWEST, [OLDER, MIDDLE]], [MIDDLE, [OLDER]], [OLDER, []]] as const) {
      expect(boxes().map(words).filter((x) => x.includes(text)), words(host)).toHaveLength(1)
      for (const x of left) expect(words(host), 'one message at a time').not.toContain(x)
      expect(head()).toContain('Needs you')
      expect(keys().map(words)).toEqual(['Acknowledge'])
      expect(host.querySelectorAll('[data-testid="org-thread-entry-unread"]'), 'its status says it, no second dot').toHaveLength(0)
      await click(keys()[0]!)
      expect(await unread(), 'it reads the one he saw alone').toEqual([...left].sort())
      // While he looks, what he acknowledged stands greyed where it was.
      expect(words(host)).toContain(text)
      expect(keys(), words(host)).toEqual([])
      await anew()
    }
    expect(head()).not.toContain('Needs you')
  })
})

describe('what the short card draws', () => {
  it('two questions, each with an answer he has not read: the newest, greyed where it stands at his press, then the other one', async () => {
    place = 'above a chat'
    await put(beds({}, [{ id: 'tm-0a1b2c3d4f02', at: at(4), text: 'And the path?', via: 'chat', by: 'human', req: 5, round: 'A', readsNothing: true, answer: { text: 'The path is raked.', at: at(3) }, replies: [said(4, 3, 'The path is raked.')] }])); await draw()
    expect(words(host)).toContain('The path is raked.')
    await click(keys()[0]!)
    expect([words(host).includes('The path is raked.'), words(host).includes(NEWEST), keys().length], words(host)).toEqual([true, false, 0])
    await anew()
    expect([words(host).includes(NEWEST), keys().map(words)], words(host)).toEqual([true, ['Acknowledge']])
  })
  it('a question of his nobody answered yet, asked after an answer he has not read: the answer', async () => {
    place = 'above a chat'
    await put(beds({}, [{ id: 'tm-0a1b2c3d4f02', at: at(3), text: 'And the path?', via: 'chat', by: 'human', req: 5, round: 'A', readsNothing: true }])); await draw()
    expect(head()).toContain('Needs you')
    expect([words(host).includes(NEWEST), keys().map(words)], words(host)).toEqual([true, ['Acknowledge']])
    expect(words(host.querySelector('[data-testid="org-thread-earlier-answers"]')), 'his question came after it: no earlier answer').toBe('1 more message')
  })
  it('a decision that waits stands before a message he has not read', async () => {
    place = 'above a chat'
    await put(beds({ state: 'needs', ask: 'Which seed?', askId: 'ask-seed', needsAt: at(4), options: [{ id: 'o1', label: 'Beans' }, { id: 'o2', label: 'Peas' }] })); await draw()
    expect(!!decision(), words(host)).toBe(true)
  })
})

describe('two decisions on one card above a chat', () => {
  const asks = (n: number, minAgo: number, ask: string, left = false) => ({ id: `rp-0a1b2c3d5a0${n}`, name: 'A1', at: at(minAgo), filedAt: at(minAgo), placed: true, kind: 'ask', from: 'ask', text: 'Either is fine.', ask, askId: `ask-path-${n}`, options: ['Yes', 'No'], choices: [{ id: 'o1', label: 'Yes' }, { id: 'o2', label: 'No' }], ...(left ? { undecided: true, keptOpen: at(minAgo - 2) } : {}) })
  const card = (state: 'needs' | 'answered', left = true) => ({
    id: ID, title: 'Path and ferns', titled: true, state, createdAt: at(90), updatedAt: at(4), reply: 'Either is fine.', replyAt: at(4),
    ...(state === 'needs' ? { ask: 'Which net goes over the ferns?', askId: 'ask-path-2', needsAt: at(10), options: [{ id: 'o1', label: 'Yes' }, { id: 'o2', label: 'No' }] } : {}),
    messages: [
      { id: 'tm-0a1b2c3d5a01', at: at(80), text: 'How is the path?', via: 'chat', by: 'human', req: 1, round: 'A', readsNothing: true, replies: [asks(1, 70, 'Gravel or bark for the lower path?', left)] },
      { id: 'tm-0a1b2c3d5a02', at: at(20), text: 'And the ferns?', via: 'chat', by: 'human', req: 2, round: 'A', readsNothing: true, replies: [asks(2, 10, 'Which net goes over the ferns?', state === 'answered')] },
    ],
  })
  const top = async (t: object) => {
    const row = { ...t, status5: status5Of(t as never, Date.now()) } as never, state = { threads: [row], error: null, update, split: async () => true, heard: () => {} } as never
    // linkedom lays nothing out: every element is drawn.
    ;(HTMLElement.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [{}]
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(TopThread, { task: LEAD, sessionId: 'sess-garden-1', threads: state, list: [row], at: Date.now(), cursor: { i: 0, t: row, step: () => {}, show: () => {} } } as never))) })
    return words(host.querySelector('[data-testid="top-thread-more-asked"]'))
  }
  it.each([['needs', true, '1 more waits on you'], ['answered', true, '1 more waits on you'], ['needs', false, '']] as const)('the card in %s, an older one left open: %s, its bar says "%s"', async (state, left, says) => {
    expect(await top(card(state, left))).toBe(says)
    expect(words(host)).toContain('Which net goes over the ferns?')
    expect(words(host)).not.toContain('Gravel or bark')
  })
})

it.each((Object.keys(PLACES) as Place[]).flatMap((p) => [0, 1, 2].map((part) => [p, part] as const)))('made-up threads, acknowledged in any order, %s: "Needs you" is over a message to read or a decision (%i)', async (where, part) => {
  place = where
  const wrong: string[] = []
  let asked = 0, pressed = 0
  for (let i = part * 40; i < part * 40 + 40; i++) {
    const random = seeded(i + 1), t = madeUpThread(random, i) as unknown as Record<string, unknown>
    await clear(); sent.length = 0; closeThreadsDb()
    await fsp.rm(`${WALNUT_HOME}/org`, { recursive: true, force: true })
    await put({ ...t, id: ID })
    if (!(await served())) continue
    await draw()
    for (let step = 0; step < 12; step++) {
      const now = await served()
      if (!/Needs you/.test(head())) break
      asked++
      const says = `thread ${i + 1} step ${step} (${now.state})`, drawn = words(host)
      // A message with a key: its words stand over it (the card's own key reads a card whose head says them).
      const reads = keys().filter((k) => { const b = k.closest('[data-testid="org-thread-entry"]'); return !b || !!b.querySelector('.markdown, .org-thread-box-words, p')?.textContent?.trim() })
      if (!reads.length) { if (!decision()) wrong.push(`${says}: ${JSON.stringify(toRead(now))} is unread, drawn ${drawn}`) }
      // What it names is his to read: his press leaves less of it.
      else if (random() < 0.5) {
        await click(reads[0]!)
        const was = toRead(now), is = toRead(await served())
        if (!was.some((x) => !is.includes(x))) wrong.push(`${says}: the press read nothing ${JSON.stringify(sent.at(-1))}, unread ${JSON.stringify(is)}, drawn ${drawn}`)
        await anew()
        continue
      }
      // Any of his unread ones, as he may read them elsewhere (the chat, the card opened whole).
      const all = [now.opener, ...now.messages] as unknown as Array<{ req?: number; replies?: Array<{ id: string; name: string; text: string }> } | undefined>
      const open = all.flatMap((m) => (m?.replies ?? []).filter((r) => m?.req !== undefined && now.status5.messages[r.id] === 'read').map((r) => ({ req: m!.req!, name: r.name, words: r.text })))
      if (!open.length) break
      pressed++
      await write({ ack_replies: [open[Math.floor(random() * open.length)]!] })
      await anew()
    }
  }
  expect(wrong, wrong.slice(0, 4).join('\n')).toEqual([])
  expect([asked > 20, pressed > 2], `${asked} looks, ${pressed} read elsewhere`).toEqual([true, true])
}, 60_000)
