/**
 * "Acknowledge all" reads every message of the card he has not read, each by itself, whatever he greyed before (2026-12-27, a
 * review: a box held two unread messages, he acknowledged the newest by its own key, and the card's key took the box for
 * done with: the older one was neither counted nor read, and in the Time view the box stood grey over it). The store's own
 * rows and writes, the list's own hook and real presses, in the list, by conversation and above a chat; then made-up threads
 * with some messages acknowledged one by one in any order. And the messages in the box of a decision that waits, which has no
 * mark of its own: the key left them out, unread, while it said "all" (2026-12-27, the next review). Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ack-all-each'))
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
/** How often a message was matched with the replies the thread keeps: the work of a draw. */
const work = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../web/src/components/org/request-each', async (orig) => {
  const real = await orig<typeof import('../../web/src/components/org/request-each')>()
  return { ...real, eachOf: (...a: Parameters<typeof real.eachOf>) => { work.n++; return real.eachOf(...a) } }
})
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
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { madeUpThread, seeded } = await import('../helpers/made-up-threads.js')
const { closeThreadsDb } = await import('../../src/core/org/threads-db.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NODE = 'task-garden-1', ID = 'th-000000000001'
const NOBODY = new Set<string>()
type View = 'list' | 'by conversation' | 'above a chat' | 'above a chat, opened whole' | 'popped out'
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay> | null = null
let view: View = 'list'
const sent: Array<{ ack_answers?: Array<{ id: string }>; unack?: object }> = []
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = '' }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(async () => {
  view = 'list'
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
function Drawn({ t }: { t: Served }) {
  list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {} } as never, NODE, { every: true, placeTillInput: true })
  const popped = view === 'popped out'
  const rows = list.state.threads!.map((x: Thread) => (popped ? { ...x, owner: { task_id: 'task-beds-1', title: 'Beds' } } as never : x))
  return list.provide(view === 'by conversation'
    ? createElement(ConversationList, { threads: rows, root: { current: host }, handle: null, name: 'garden', shared: NOBODY, tasks: [LEAD], state: list.state, onFollowUp: async () => true, now: Date.now(), owner: LEAD, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
    : createElement('ul', { className: 'org-threads is-keys-below-list' }, rows.map((x: Thread) => createElement(ThreadItem, { key: x.id, t: x, all: rows, shared: NOBODY, tasks: [LEAD], state: list!.state, onFollowUp: async () => true, name: 'Garden', now: Date.now(), snoozed: false, owner: LEAD, foldable: false, ...(view === 'list' || popped ? { inList: true } : view === 'above a chat, opened whole' ? {} : { compact: { onShowAll: () => {}, keysBelow: true } }) } as never)))) as never
}
async function draw() {
  const t = await served()
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  marksSayTheRings()
}
/** A card says that one of its rings stands after a message's word (stay-ring.tsx): the sheet reads it, and draws none beside the Undo then. */
const IN_ROW = ".org-conversation-status[data-status='acknowledged'] + .thread-ack-stay-seat > .thread-ack-stay-time, .org-request-foot > .thread-ack-stay-time, .org-conversation-status .thread-ack-stay-time"
function marksSayTheRings(): void {
  for (const card of host.querySelectorAll('.org-thread, .thread-time-item')) expect(card.hasAttribute('data-ring-row'), words(card)).toBe(!!card.querySelector(IN_ROW))
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
/** What the store holds unread, the first post's messages too. */
const unread = async (): Promise<string[]> => { const t = await served(), all = [t.opener, ...t.messages] as unknown as Array<{ replies?: Array<{ id: string; text: string }> } | undefined>; return all.flatMap((m) => (m?.replies ?? []).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text)).sort() }
const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLElement).click()
    await vi.waitFor(() => { if (!writes.length) throw new Error(`the press wrote nothing: ${words(el)}`) }, { timeout: 20_000 })
    while (writes.length) await writes.shift()
    await new Promise((r) => setTimeout(r, 0))
  })
  await draw()
}
const put = async (t: object) => { await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true }); await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [t] })) }
const REQUEST = '[data-testid="org-thread-entry"]', OWN = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]'
/** The keys he can press now, on a message or on a box of several; none on what is greyed. */
const keys = (el: Element = host) => [...el.querySelectorAll(OWN)].filter((e) => e.getAttribute('aria-disabled') !== 'true' && !e.closest('.org-thread[data-ack-stay], .is-greyed, .is-line'))
const single = (el?: Element) => keys(el).filter((e) => !/all/.test(words(e)))
const boxesWithKeys = () => [...host.querySelectorAll(`${REQUEST}, [data-testid="org-thread-said-before"]`)].filter((e) => keys(e).length > 0)
const foot = () => host.querySelector('[data-testid="org-thread-ack-all"]')
const boxOf = (text: string) => [...host.querySelectorAll(REQUEST)].find((e) => words(e).includes(text))!
/** The key in the row of the message itself, wherever that stands: over a decision too. */
const keyAt = (text: string) => [...host.querySelectorAll('[data-testid="org-request-response"]')].filter((e) => words(e).includes(text)).flatMap((e) => single(e))[0]!
const keyOf = (text: string) => { const piece = [...boxOf(text).querySelectorAll('[data-testid="org-request-response"]')].find((e) => words(e).includes(text)); return single(piece)[0] ?? single(boxOf(text))[0]! }
const undoKeys = () => [...host.querySelectorAll('[data-testid="thread-ack-stay-undo"]')]

const said = (n: number, ago: number, text: string, more: object = {}) => ({ name: `A${n}`, n, id: `rp-0a1b2c3d4e2${n}`, at: at(ago), filedAt: at(ago), kind: 'update', from: 'summary', text, ...more })
const asked = (n: number, ago: number, more: object = {}) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(ago), text: `Dig bed ${n}.`, asks: `Bed ${n}`, via: 'chat', by: 'human', readsNothing: true, answer: { text: `Bed ${n} is dug.`, at: at(ago - 1), part: true }, ...more })
const answer = { kind: 'answer', from: 'answer' }
const TRIMMED = 'Trimmed on Monday.', METRES = 'The hedge is two metres.', HALF = 'Bed 1 is half dug.', BED1 = 'Bed 1 is dug.', BED2 = 'Bed 2 is dug.'
/** The first post with an older message a merge put in its box, over what he asked. */
const post = (messages: object[]) => ({ id: ID, title: 'Hedge trim', titled: true, state: 'answered', createdAt: at(20), updatedAt: at(1), nextN: 9, messages,
  opener: { text: TRIMMED, at: at(18), from: 'node', by: 'task:node-beds', req: 14, round: 'A', id: 'rp-0a1b2c3d4e21', replies: [said(1, 18, TRIMMED, { kind: 'answer', from: 'opener' }), said(2, 19, METRES)] } })
const two = asked(1, 15, { req: 15, round: 'A', replies: [said(3, 14.5, HALF), said(4, 14, BED1, answer)] }), one = asked(2, 10, { req: 16, round: 'A', replies: [said(5, 9, BED2, answer)] })
/** Each card, the box of two messages, and all it holds. */
const CARDS: Array<[string, object, { newest: string; older: string }, string[]]> = [
  ['two messages in the first post, his own words unnumbered', post([asked(1, 15), asked(2, 10)]), { newest: TRIMMED, older: METRES }, [TRIMMED, METRES, BED1, BED2]],
  ['two messages in the first post, and in a question of his', post([two, one]), { newest: TRIMMED, older: METRES }, [TRIMMED, METRES, HALF, BED1, BED2]],
  ['two answers to one question of his', post([two, one]), { newest: BED1, older: HALF }, [TRIMMED, METRES, HALF, BED1, BED2]],
]

describe.each(CARDS)('%s: he acknowledged the newest of the two', (_what, card, { newest, older }, all) => {
  const less = (...read: string[]) => all.filter((x) => !read.includes(x)).sort()
  it('Acknowledge all reads the older one and the rest, and one Undo brings back exactly those', async () => {
    await put(card); await draw()
    expect(single(), words(host)).toHaveLength(all.length)
    await click(keyOf(newest))
    expect(await unread(), 'his press read one').toEqual(less(newest))
    expect(boxOf(older).hasAttribute('data-grey') || boxOf(older).hasAttribute('data-folded'), 'its box is no grey one').toBe(false)
    expect(words(foot()), words(host)).toBe('Acknowledge 3 requests')
    await click(foot()!)
    expect(await unread(), JSON.stringify(sent.at(-1))).toEqual([])
    expect(undoKeys(), words(host)).toHaveLength(1)
    await click(undoKeys()[0]!)
    expect(await unread(), 'the one he read before stays read').toEqual(less(newest))
  })
  it('its box is counted while the older one is unread, and the last one has its own key alone', async () => {
    await put(card); await draw()
    await click(keyOf(newest))
    for (const x of less(newest, older)) { expect(foot(), `${x} and the older one: ${words(host)}`).not.toBeNull(); await click(keyOf(x)) }
    expect(await unread()).toEqual([older])
    expect([foot(), keys().map(words)], words(host)).toEqual([null, ['Acknowledge']])
    await clear(); await draw()
    expect([foot(), keys().map(words), words(host).includes(older)], 'drawn anew').toEqual([null, ['Acknowledge'], true])
    await click(keys()[0]!)
    expect(await unread()).toEqual([])
  })
  it('by conversation its item is not grey, nor a line, there or drawn anew', async () => {
    view = 'by conversation'
    await put(card); await draw()
    await click(keyOf(newest))
    for (const how of ['on the page', 'drawn anew']) {
      const item = boxOf(older).closest('[data-testid="thread-time-item"]')!
      expect(item.className, `${how}: ${words(item)}`).not.toMatch(/is-greyed|is-line|is-read/)
      expect(keys(item).map(words), how).toEqual(['Acknowledge'])
      await clear(); await draw()
    }
    await click(keyOf(older))
    expect(await unread()).toEqual(less(newest, older))
  })
})

it.each([['one answer', [one], 1], ['two answers', [two], 2], ['two Requests', [two, one], 3]] as const)('each message he acknowledged has its ring after its word, and none stands beside the Undo or at a title: %s', async (_what, messages, n) => {
  for (const seen of ['list', 'by conversation'] as const) {
    view = seen
    await clear(); closeThreadsDb(); await fsp.rm(`${WALNUT_HOME}/org`, { recursive: true, force: true })
    await put({ id: ID, title: 'Beds', titled: true, state: 'answered', createdAt: at(20), updatedAt: at(1), nextN: 9, messages: [...messages] }); await draw()
    const rings = (at: string) => host.querySelectorAll(at)
    expect(rings('.thread-ack-stay-time'), `${seen}: before his press`).toHaveLength(0)
    // Two answers in one Request have a key each, and no key for all.
    do await click(foot() ?? keys()[0]!); while (keys().length)
    expect(await unread(), seen).toEqual([])
    // As the sheet draws them (thread-ack-stay.css): beside the Undo only where no message's word has one.
    const drawn = [...rings('.thread-ack-stay-time')].filter((x) => !x.closest('.thread-ack-stay-label') || x.closest('.org-request-foot') || !x.closest('[data-ring-row]'))
    expect(drawn.map((x) => !!x.closest('.org-request-foot, .org-thread-entry-meta')), `${seen}: ${words(host)}`).toEqual(Array(n).fill(true))
    for (const row of rings('.org-request-foot')) expect(row.querySelectorAll('.thread-ack-stay-time').length, `${seen}, one a message: ${words(row)}`).toBeLessThanOrEqual(1)
    expect(rings('.org-request-title .thread-ack-stay-time'), seen).toHaveLength(0)
    for (let k; (k = undoKeys()[0]);) await click(k)
    expect(rings('[data-ring-row], .thread-ack-stay-time'), `${seen}: his Undo takes them`).toHaveLength(0)
  }
})

it('above a chat a press reads what the card draws and nothing behind it, and the card opened whole counts and reads the older one', async () => {
  view = 'above a chat'
  await put(post([two, one])); await draw()
  await click(keyOf(BED2))
  await clear(); await draw()
  await click(keyOf(BED1))
  expect(await unread()).toEqual([HALF, METRES, TRIMMED].sort())
  view = 'above a chat, opened whole'
  await draw()
  expect(boxOf(HALF).hasAttribute('data-grey') || boxOf(HALF).hasAttribute('data-folded'), words(host)).toBe(false)
  expect(words(foot()), words(host)).toBe('Acknowledge 2 requests')
  await click(foot()!)
  expect(await unread(), JSON.stringify(sent.at(-1))).toEqual([])
})

const ask = (n: number, ago: number) => said(n, ago, 'Beans grow faster.', { kind: 'ask', ask: 'Which seed?', askId: 'ask-0c1b2c3d1' })
const DUG = 'The first bed is dug.', RAKED = 'The second bed is raked.', FED = 'The second bed is fed.', SOWN = 'The third bed is sown.'
const bed = (n: number, ago: number, replies: Array<{ text: string; at: string }>) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(ago), text: `Question ${n} about the beds.`, via: 'chat', by: 'human', readsNothing: true, req: 14 + n, round: 'A', answer: { text: replies.at(-1)!.text, at: replies.at(-1)!.at }, replies })
/** Three questions of his, the second with a decision that waits after `over`, what was said on the way to it. */
const asking = (over: Array<{ text: string; at: string }>) => ({ id: ID, title: 'Dig the beds', titled: true, state: 'needs', ask: 'Which seed?', askId: 'ask-0c1b2c3d1', options: [{ id: 'o1', label: 'Beans' }, { id: 'o2', label: 'Peas' }], needsAt: at(10), createdAt: at(60), updatedAt: at(1), nextN: 20, reply: 'Beans grow faster.', replyAt: at(10),
  messages: [bed(1, 50, [said(1, 40, DUG, answer)]), bed(2, 25, [...over, ask(5, 10)]), bed(3, 9, [said(6, 8, SOWN, answer)])] })
const OVER: Array<[string, Array<{ text: string; at: string }>, string[]]> = [
  ['two answers over the decision', [said(3, 20, RAKED, answer), said(4, 15, FED, answer)], [RAKED, FED]],
  ['one answer over it', [said(4, 15, FED, answer)], [FED]],
  ['an update over it', [said(4, 15, FED)], [FED]],
]
const picks = () => ['Beans', 'Peas'].filter((x) => [...host.querySelectorAll('button')].some((e) => words(e).trim() === x && e.getAttribute('aria-disabled') !== 'true'))
const asks = async () => [(await served() as unknown as { state: string }).state, picks()]
const times = (x: string) => words(host).split(x).length - 1

describe.each(OVER)('a decision waits in a question of his, %s', (_what, over, there) => {
  const all = [DUG, ...there, SOWN].sort()
  it.each(['list', 'above a chat, opened whole', 'popped out'] as const)('%s: Acknowledge all reads those too in one write, the decision goes on asking, and one Undo brings back exactly those', async (v) => {
    view = v
    await put(asking(over)); await draw()
    expect(await unread()).toEqual(all)
    for (const x of all) expect(times(x), x).toBe(1)
    expect(single(), words(host)).toHaveLength(all.length)
    expect([words(foot()), foot()!.getAttribute('data-n')], words(host)).toEqual(['Acknowledge all', '3'])
    await click(foot()!)
    expect(await unread(), JSON.stringify(sent)).toEqual([])
    expect(sent, 'each answer named in the one write').toHaveLength(1)
    expect(await asks(), words(host)).toEqual(['needs', ['Beans', 'Peas']])
    expect([keys(), undoKeys().length], words(host)).toEqual([[], 1])
    await click(undoKeys()[0]!)
    expect([await unread(), single().length, foot()?.getAttribute('data-n')], words(host)).toEqual([all, all.length, '3'])
    expect(await asks()).toEqual(['needs', ['Beans', 'Peas']])
  })
  it.each(['list', 'popped out'] as const)('%s: with the other questions read one by one, "all" goes, and those over the decision keep their own keys', async (v) => {
    view = v
    await put(asking(over)); await draw()
    await click(keyAt(DUG))
    expect(foot(), words(host)).not.toBeNull()
    await click(keyAt(SOWN))
    expect([foot(), single().length], words(host)).toEqual([null, there.length])
    for (const x of there) await click(keyAt(x))
    expect([await unread(), await asks()]).toEqual([[], ['needs', ['Beans', 'Peas']]])
  })
  it('by conversation each is an item with its own key, and the decision is one that no key reads', async () => {
    view = 'by conversation'
    await put(asking(over)); await draw()
    for (const x of all) expect(times(x), `${x}: ${words(host)}`).toBe(1)
    for (let n = 0; keys().length && n < 9; n++) await click(keys()[0]!)
    expect([await unread(), await asks()], words(host)).toEqual([[], ['needs', ['Beans', 'Peas']]])
  })
  it('the short card above a chat asks the decision, and has no key that reads what it does not draw', async () => {
    view = 'above a chat'
    await put(asking(over)); await draw()
    expect(await asks()).toEqual(['needs', ['Beans', 'Peas']])
    const drawn = all.filter((x) => times(x) > 0)
    expect(foot(), words(host)).toBeNull()
    for (let n = 0; keys().length && n < 9; n++) await click(keys()[0]!)
    expect(await unread(), words(host)).toEqual(all.filter((x) => !drawn.includes(x)))
    expect(await asks()).toEqual(['needs', ['Beans', 'Peas']])
  })
})

it('a draw of a long card matches each message once for all its keys, counts and greys', async () => {
  const N = 40
  await put({ ...asking([]), state: 'answered', ask: undefined, askId: undefined, options: undefined, needsAt: undefined, reply: 'Row 40 is weeded.', replyAt: at(1), nextN: 99,
    messages: Array.from({ length: N }, (_, i) => ({ ...bed(1, 300 - i * 5, [{ ...said(1, 299 - i * 5, `Row ${i + 1} is weeded.`, answer), id: `rp-0a1b2c3d${String(i).padStart(4, '0')}` }]), id: `tm-0a1b2c3d${String(i).padStart(4, '0')}`, text: `Weed row ${i + 1}.`, req: i + 1 })) })
  for (const how of ['drawn', 'drawn again with nothing new']) {
    work.n = 0
    await draw()
    expect(foot()?.getAttribute('data-n'), words(host)).toBe(String(N))
    expect(work.n, how).toBeLessThanOrEqual(N)
  }
})

const SHADE = 'Is it the shade or the sun?'
/** Every message of it unread, open, asking nothing: what he reads here he reads by the keys. `decides`: with a decision that waits, asked under one of his questions. */
const allUnread = (random: () => number, i: number, decides = false): object => {
  const t = madeUpThread(random, i) as unknown as Record<string, unknown>
  if (t.state === 'needs') t.state = 'answered'
  for (const k of ['closed', 'known', 'reactedAt', 'needsAt', 'ask', 'options']) delete t[k]
  for (const h of [t.opener, ...(t.messages as object[])] as Array<{ readAt?: string; replies?: Array<{ acted?: object; snoozed?: object; kind?: string }> } | undefined>) if (h) { delete h.readAt; for (const r of h.replies ?? []) { delete r.acted; delete r.snoozed; if (r.kind === 'ask') r.kind = 'answer' } }
  // As a merge leaves them: an older message in the box of the first post, or of a question of his.
  const heads = [t.opener, ...(t.messages as object[])].filter(Boolean) as Array<{ at: string; replies?: object[] }>, into = heads[Math.floor(random() * heads.length)]
  if (into?.replies?.length) into.replies.push({ name: 'A9', id: 'rp-0a1b2c3d4e99', at: into.at, filedAt: into.at, kind: 'update', from: 'summary', text: 'The hose is coiled by the shed door.' })
  const under = decides && (t.messages as Array<{ at: string; replies?: object[]; answer?: object }>).filter((m) => !!m.replies?.length).at(-1)
  if (!under) return { ...t, id: ID }
  const when = new Date(Date.parse(under.at) + 3_600_000).toISOString(), asks = { ask: SHADE, askId: 'ask-0c1b2c3d2' }
  under.replies!.push({ name: 'A8', id: 'rp-0a1b2c3d4e98', at: when, filedAt: when, kind: 'ask', from: 'ask', text: SHADE, ...asks })
  // Filed as the newest answer to his question, as the store files one, what was said before it stands over the decision; else in a box of its own.
  const filed = random() < 0.6
  if (filed) under.answer = { text: SHADE, at: when }
  return { ...t, ...asks, ...(filed ? { reply: SHADE, replyAt: when, updatedAt: when } : {}), id: ID, state: 'needs', needsAt: when, options: [{ id: 'o1', label: 'Shade' }, { id: 'o2', label: 'Sun' }] }
}
it.each([false, true].flatMap((decides) => Array.from({ length: 4 }, (_, i) => ({ part: i, decides }))))('made-up threads, some of it acknowledged one by one in any order, then the key that is left: nothing is unread ($part, a decision waits: $decides)', async ({ part, decides }) => {
  let walked = 0, asking = 0, over = 0
  for (let i = part * 30; i < part * 30 + 30; i++) {
    const random = seeded(i + 1)
    await clear(); sent.length = 0; closeThreadsDb()
    await fsp.rm(`${WALNUT_HOME}/org`, { recursive: true, force: true })
    await put(allUnread(random, i, decides)); await draw()
    if (single().length < 2) continue
    walked++
    const waits = (await served() as unknown as { state: string }).state === 'needs'
    if (waits) asking++
    if ([...host.querySelectorAll('[data-request]')].some((el) => el.querySelector('.is-decision') && keys(el).length)) over++
    const says = () => `thread ${i + 1}: ${JSON.stringify(sent)} ${words(host)}`
    for (let n = Math.floor(random() * single().length); n > 0 && single().length > 1; n--) {
      await click(single()[Math.floor(random() * single().length)]!)
      expect(!!foot(), says()).toBe(boxesWithKeys().length > 1)
    }
    const last = foot() ?? keys().find((e) => /all/.test(words(e))) ?? keys()[0]
    // None left: the same words stood in two places, and one press read both.
    if (last) await click(last)
    // Two over the decision and nothing else unread: each has its own key, and no other stands.
    while (waits && !foot() && keys().length) await click(keys()[0]!)
    // A first post that only says the title again is no message beside the decision: he answers it there (core/org/thread-card-boxes.ts boxesWithDecision).
    const title = (await served()).title
    expect((await unread()).filter((x) => !(waits && x === title)), says()).toEqual([])
    if (waits) expect((await served() as unknown as { state: string }).state, 'no key reads the decision').toBe('needs')
  }
  expect(walked).toBeGreaterThan(3)
  if (decides) expect(asking > 3 && over > 0, `${asking} asked, ${over} with something unread over the decision`).toBe(true)
}, 60_000)
