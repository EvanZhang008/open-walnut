/**
 * An answer he has not had on his screen is read by no press that names more than itself (web/src/components/org/had-on-screen.ts):
 * one that came while he reads another, and one that stood under the view from the start. The count such a key says is what its press
 * reads, the head says "1 new" of what came and goes to it, and once a line of it was in the view it counts like the others. His pick
 * and his Reply read what stood on his screen in their Request and no more, and what he did not have stays unread with its key. Real
 * cards, the store's own rows and writes, on a page whose view the test says. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect, useState } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-not-on-screen'))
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

/** What the cards in the chat read: the list's own state. */
const chat: { state: unknown } = { state: null }
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useOrgThreads: () => chat.state }))
/** What a Reply of a chat card sends, and the fields it is typed in. */
const chatSent: Array<{ threadBox?: { drewTo?: string } }> = [], fields = new Map<string, (text: string) => Promise<boolean>>()
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async (_sid: string, _text: string, _images: unknown, opts: object) => { chatSent.push(opts); return true } }) }))
vi.mock('../../web/src/utils/session-status', async (orig) => ({ ...(await orig<Record<string, unknown>>()), resolveTaskSessionId: () => 'sess-garden-1' }))
vi.mock('../../web/src/contexts/TasksContext', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useStoreTask: () => LEAD }))
vi.mock('../../web/src/components/chat/ReplyComposer', async (orig) => { const real = await orig<{ ReplyComposer: unknown }>(); return { ...real, ReplyComposer: (p: { draftKey?: string; onSend: (text: string) => Promise<boolean> }) => { if (p.draftKey) fields.set(p.draftKey, p.onSend); return createElement(real.ReplyComposer as never, p as never) } } })

/** What of the answers is in the view now, by their words; the rest stand under it. */
const inView = new Set<string>()
const ANSWER = '[data-testid="org-request-response"], [data-testid="chat-thread-card"], .org-thread-box.is-decision'
const shows = (el: Element): boolean => el.matches?.(ANSWER) && [...inView].some((w) => (el.textContent ?? '').includes(w))
/** What the list does in its own layout effect, after its cards': put him back where he was. */
let putsBack: (() => void) | null = null
const watchers = new Set<Watch>()
class Watch {
  els = new Set<Element>()
  constructor(public cb: (e: unknown[]) => void) { watchers.add(this) }
  observe(el: Element) { this.els.add(el) }
  unobserve(el: Element) { this.els.delete(el) }
  disconnect() { this.els.clear() }
}
/** Where an answer stands, in a view 800 px tall. */
const rectOf = (one: Element) => { const el = one.closest?.(ANSWER) ?? one, top = !el.matches?.(ANSWER) ? 0 : shows(el) ? 100 + 40 * [...document.querySelectorAll(ANSWER)].indexOf(el) : 5000, height = el.matches?.(ANSWER) ? 40 : 800; return { x: 0, y: top, left: 0, right: 600, width: 600, top, bottom: top + height, height } }

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  Object.assign(dom.window, { innerWidth: 1000, innerHeight: 800 })
  ;(dom.document as unknown as Record<string, unknown>).elementsFromPoint = (_x: number, y: number) => [...document.querySelectorAll(ANSWER)].filter((el) => { const r = rectOf(el); return y >= r.top && y < r.bottom })
  ;(dom.window.HTMLElement as unknown as { prototype: Record<string, unknown> }).prototype.getBoundingClientRect = function (this: Element) { return rectOf(this) }
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = Watch
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { heardOn } = await import('../../web/src/components/org/thread-drawn-now')
const { KEY_WAITS, SIGHT, newsUnseen, onScreen } = await import('../../web/src/components/org/had-on-screen')
const { hadTo } = await import('../../web/src/components/org/words-begun')
const { boxReplyDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { draftKeysChanged, writeDraft } = await import('../../web/src/utils/drafts')
SIGHT.ms = 4
SIGHT.every = 0
const { LongAnswersOf, useLongAnswers } = await import('../../web/src/components/org/long-answer')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { stayAnsweredInChat } = await import('../../web/src/components/org/answered-in-chat-stay')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { DrawnCardsContext, drawnCardsStore } = await import('../../web/src/components/sessions/chat-card-fold')
const { boxFields } = await import('../../src/core/org/thread-capture.js')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { drewTime, drewNot, pressWire, threadPressOf } = await import('../../src/core/org/box-ref.js')
const { drawnTo } = await import('../../src/core/org/request-replied.js')
const { setChoiceReadsRead, setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { closeThreadsDb } = await import('../../src/core/org/threads-db.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NODE = 'task-garden-1', ID = 'th-000000000001', NOBODY = new Set<string>()
const TODAY = {
  threads: true, threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true,
  threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_answer_before_ask: true, letters_as_threads: true, threads_time_view: true,
}
const LOOKS = { today: TODAY, lighter: { ...TODAY, threads_light_card: true } } as const
type View = 'list' | 'by conversation' | 'a task below' | 'in the chat'
let root: { render: (n: unknown) => void; unmount: () => void } | null = null, host: HTMLElement, view: View = 'list'
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = '' }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false) })
let round = 0
beforeEach(async () => {
  view = 'list'
  setChoiceReadsRead(() => !!flags.threads_choice_reads_box)
  putsBack = null
  paints = true
  went = []
  failures = new Map()
  rows = []
  gate = Promise.resolve()
  round++
  localStorage.clear()
  inView.clear()
  Object.assign(flags, TODAY)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

const served = async (): Promise<Served> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, drawn_to: drawnTo(t as never), status5: status5Of(t as never, Date.now()) }))[0] as never
let writes: Promise<unknown>[] = []
/** His writes that did not go, by thread. */
let failures: ReadonlyMap<string, object> = new Map()
const update = (_id: string, patch: object, _card?: string, opts?: { saved?: (t: unknown) => void; skipped?: (s: unknown[]) => void }) => {
  const w = (async () => {
    const skipped: unknown[] = []
    await store.patchThread(NODE, ID, { ...patch, ...('ack_answers' in patch ? { ack_skip_stale: true } : {}) } as never, 'human', undefined, { told: (s: unknown[]) => skipped.push(...s) } as never)
    if (skipped.length) opts?.skipped?.(skipped)
    opts?.saved?.(await served())
    return true
  })()
  writes.push(w)
  return w
}
/** His words or his press as the page sends them, filed as the route files them. */
let went: Array<{ text: string; box?: { drewTo?: string }; press?: { pick?: string; drewTo?: string } }> = []
const onFollowUp = (_id: string, text: string, _images?: unknown, box?: { drewTo?: string }, _on?: unknown, _seen?: unknown, press?: { pick?: string; drewTo?: string }) => {
  went.push({ text, ...(box ? { box } : {}), ...(press ? { press } : {}) })
  const w = (async () => { await gate; await store.fileThreadMessage(NODE, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: 'sess-garden-1', ...(press && threadPressOf(pressWire(press)) ? { press: threadPressOf(pressWire(press)) } : {}), ...(box ? await boxFields({ threadId: ID, box } as never) : {}) } as never); return true })()
  writes.push(w)
  return w
}
/** The server answers once this is over. */
let gate: Promise<void> = Promise.resolve()
/** The chat's rows, each one message of the agent, filed as the replies `are`; `tag`: it ends on the question. */
let rows: Array<{ text: string; at: string; are: number[]; tag?: object }> = []
const cardsStore = drawnCardsStore()
/** The decision of a chat card, with a stay of its own over the page's rows, as ThreadRefCard.tsx DecisionCard draws it. */
function Decision({ decisionOnly }: { decisionOnly: { keep?: string } }) {
  const { state, provide } = useAckStay(chat.state as never, `ref:${NODE}:${ID}`, { node: NODE, ...(decisionOnly.keep ? { keep: decisionOnly.keep } : {}), rests: (t: Thread) => t.state !== 'needs', answeredAs: stayAnsweredInChat, noClock: true } as never)
  return provide(createElement(ThreadDecisionOnly, { t: state.threads![0], owner: LEAD, shared: NOBODY, state, onFollowUp, now: Date.now(), tasks: [LEAD], ...decisionOnly } as never))
}
/** The chat's cards read the page's rows themselves. */
function InChat({ state }: { state: object }) {
  chat.state = state
  const value = { chat: NODE, showOwn: () => {}, replyField: ChatCardReplyRow, refCard: Decision }
  return createElement(ReplyThreadContext.Provider, { value } as never, createElement(DrawnCardsContext.Provider, { value: cardsStore } as never, rows.map((r, i) =>
    createElement(ChatThreadCard, { key: i, piece: { kind: 'card', thread: ID, text: r.text, closed: true, ...(r.tag ? { tag: r.tag } : {}) }, rowAt: r.at, rowId: `msg-${round}-${i}`, rowThreads: [{ id: ID, turnAt: r.at, replies: r.are.map((n) => `rp-${round}000000000a${n}`) }], rowStreaming: false, scope: `card-${i}`, streaming: false, md: {} } as never))))
}
function Drawn({ t: given }: { t: Served }) {
  // The card as the page draws it from his press on, till the server's row is there.
  const [act, setAct] = useState<{ on: Served; words: string; at: string; drewTo?: string } | null>(null)
  const t = act?.on === given ? heardOn(given, undefined, act.words, act.at, undefined, undefined, undefined, act.drewTo) as Served : given
  const leave = (_id: string, _how: string, words = '', _card?: string, _pictures?: number, drewTo?: string) => { setAct({ on: given, words, at: new Date().toISOString(), ...(drewTo ? { drewTo } : {}) }); return () => {} }
  useLayoutEffect(() => { putsBack?.() })
  const page = { threads: [t], error: null, failureOf: (id: string) => failures.get(id) ?? null, update, split: async () => true, heard: () => {}, leave } as never
  const list = useAckStay(page, NODE, { every: true, placeTillInput: true })
  const drawn = list.state.threads!.map((x: Thread) => (view === 'a task below' ? { ...x, owner: { task_id: 'task-beds-1', title: 'Beds' } } as never : x))
  if (view === 'in the chat') return list.provide(createElement(InChat, { state: page }))
  return list.provide(view === 'by conversation'
    ? createElement(ConversationList, { threads: drawn, root: { current: host }, handle: null, name: 'garden', shared: NOBODY, tasks: [LEAD], state: list.state, onFollowUp, now: Date.now(), owner: LEAD, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
    : createElement('ul', { className: 'org-threads is-keys-below-list' }, drawn.map((x: Thread) => createElement(ThreadItem, { key: x.id, t: x, all: drawn, shared: NOBODY, tasks: [LEAD], state: list.state, onFollowUp, name: 'Garden', now: Date.now(), owner: LEAD, foldable: false, inList: true } as never))))
}
/** The view is painted, and he stays there for as long as it takes to have what is in it. */
const paint = async (stays = true) => {
  await act(async () => { for (const w of watchers) { const all = [...w.els].filter((el) => el.matches(ANSWER)); if (all.length) w.cb(all.map((target) => ({ target, isIntersecting: shows(target), intersectionRatio: shows(target) ? 1 : 0, boundingClientRect: rectOf(target), rootBounds: null }))) } if (stays) await new Promise((r) => setTimeout(r, SIGHT.ms * 3)) })
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function draw() {
  const t = await served()
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  if (paints) await paint()
  await settle()
}
let paints = true
/** He scrolls: these answers are in the view now. */
async function scrollTo(...words: string[]) {
  inView.clear()
  for (const w of words) inView.add(w)
  await paint()
  await settle()
}
const said = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const press = async (el: Element | null | undefined) => {
  await act(async () => { (el as HTMLElement).click(); await vi.waitFor(() => { if (!writes.length) throw new Error(`the press wrote nothing: ${said(el)}`) }, { timeout: 20_000 }); while (writes.length) await writes.shift(); await new Promise((r) => setTimeout(r, 0)) })
  await draw()
}

const PEAR = 'The pear holds nine fruits.', PLUM = 'The plum has lost two branches.', QUINCE = 'The quince stands dry.'
const reply = (n: number, text: string, ago: number) => ({ id: `rp-${round}000000000a${n}`, name: `A${n}`, n, at: at(ago), filedAt: at(ago), kind: 'answer', text, from: 'answer', placed: true })
const ask = (n: number, replies: Array<ReturnType<typeof reply>>) => ({ id: `tm-0000000000b${n}`, at: at(60 - n), text: `How is tree ${n}?`, asks: `Fruit tree ${n}`, via: 'chat', readsNothing: true, req: n, round: 'A', replies })
/** The thread as the store has it from now on. */
const put = async (messages: Array<{ replies: Array<{ text: string; at: string }> }>, more: object = {}) => {
  const last = messages.flatMap((m) => m.replies).pop()!
  closeThreadsDb()
  await fsp.rm(`${WALNUT_HOME}/org`, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [{ id: ID, title: 'Fruit trees', state: 'answered', messages, createdAt: at(80), updatedAt: at(1), reply: last.text, replyAt: last.at, latest: 'As of today', latest_at: last.at, titled: true, nextN: 9, ...more }] }))
}
const unread = async (): Promise<string[]> => { const t = await served(); return t.messages.flatMap((m) => ((m as unknown as { replies?: Array<{ text: string; acted?: object }> }).replies ?? []).filter((r) => !r.acted).map((r) => r.text)) }
const all = () => [...host.querySelectorAll('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack-all"]')].filter((k) => /Acknowledge (all|\d)/.test(said(k)))
const news = () => host.querySelector('[data-testid="thread-light-news"]')
const answer = (text: string) => [...host.querySelectorAll('[data-testid="org-request-response"]')].find((e) => said(e).includes(text))!
const own = (text: string) => answer(text).querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')

for (const where of ['list', 'by conversation', 'a task below'] as const) {
  it(`${where}: one that came in his Request is told of, read by no key for several, and counts once he had it on his screen`, async () => {
    view = where
    inView.add(PEAR)
    await put([ask(1, [reply(1, PEAR, 20)])])
    await draw()
    expect(news()).toBeNull()
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 2)])])
    await draw()
    expect(all().map(said)).toEqual([])
    expect(said(host), 'nor room for that key beside the Reply').not.toContain('Acknowledge all')
    expect(said(news())).toBe('1 new')
    expect(news()!.querySelector('.task-unread-dot')).not.toBeNull()
    await scrollTo(PLUM)
    expect(news()).toBeNull()
    expect(all().map(said)).toEqual(['Acknowledge all 2'])
    await press(all()[0])
    expect(await unread()).toEqual([])
  })
}

it('the key reads and counts the two he had on his screen, and its Undo stands with them', async () => {
  inView.add(PEAR).add(PLUM)
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
  await draw()
  expect(all().map(said)).toEqual(['Acknowledge all 2'])
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19), reply(3, QUINCE, 1)])])
  await draw()
  expect(all().map(said)).toEqual(['Acknowledge all 2'])
  await press(all()[0])
  expect(await unread()).toEqual([QUINCE])
  expect(said(answer(QUINCE))).toContain('Needs you')
  expect(said(answer(PEAR)) + said(answer(PLUM))).toContain('Undo')
})

it('a Request says that its key for several waits for his sight, for as long as that alone keeps it away', async () => {
  const waits = () => [...host.querySelectorAll(`[${KEY_WAITS}]`)].map((el) => (el as HTMLElement).dataset.n)
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)]), ask(2, [reply(3, QUINCE, 18)])])
  await draw()
  expect(waits(), 'none of its two seen; the one with a single answer has that answer\'s own key').toEqual(['1'])
  await scrollTo(PEAR)
  expect([waits(), all().map(said)], 'one of the two seen').toEqual([['1'], []])
  await scrollTo(PLUM)
  expect([waits(), all().map(said)], 'both seen: the key is there, and the mark is gone').toEqual([[], ['Acknowledge all 2']])
  await press(all()[0])
  expect([waits(), await unread()], 'both read').toEqual([[], [QUINCE]])
})

it('one that stood under the view as the card was drawn is no news, and is left out as well', async () => {
  inView.add(PEAR)
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
  await draw()
  expect(news()).toBeNull()
  expect(all()).toEqual([])
  // Its own key reads it all the same.
  await press(own(PLUM))
  expect(await unread()).toEqual([PEAR])
})

it('the card key counts no Request with one he has not had on his screen', async () => {
  inView.add(PEAR)
  await put([ask(1, [reply(1, PEAR, 20)])])
  await draw()
  await put([ask(1, [reply(1, PEAR, 20)]), ask(2, [{ ...reply(2, PLUM, 2), name: 'A1' }])])
  await draw()
  expect(all().map(said)).toEqual([])
  expect(said(news())).toBe('1 new')
  await scrollTo(PLUM)
  expect(all().map(said)).toEqual(['Acknowledge 2 requests'])
  await press(all()[0])
  expect(await unread()).toEqual([])
})

it('the lighter card: its foot reads the one he had on his screen and says one stays', async () => {
  Object.assign(flags, LOOKS.lighter)
  inView.add(PEAR)
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
  await draw()
  const foot = () => host.querySelector('[data-testid="org-thread-ack-all"]')
  expect(said(foot())).toContain('Acknowledge 1')
  expect(foot()!.closest('[title]')?.getAttribute('title')).toBe('1 answer further down stays unread')
  await press(foot())
  expect(await unread()).toEqual([PLUM])
})

it('Enter presses no key of one he has not had on his screen', async () => {
  const el = document.createElement('li')
  el.className = 'org-thread'
  el.innerHTML = '<div data-testid="org-request-response"><button data-testid="org-thread-entry-ack">Acknowledge</button></div>'
  document.body.appendChild(el)
  ;(el.querySelector('button') as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [{}]
  const { sweepAckOf, unseenLeft } = await import('../../web/src/components/org/thread-sweep-frame')
  expect(sweepAckOf(el)?.keys.length).toBe(1)
  el.firstElementChild!.setAttribute('data-not-on-screen', '')
  expect(sweepAckOf(el)).toBeNull()
  expect(unseenLeft(el)).toBe(true)
})

it('one that was in the view only till the list put him back where he was is none he has had', async () => {
  inView.add(PEAR).add(PLUM)
  putsBack = () => { inView.delete(PLUM) }
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
  await draw()
  expect(all()).toEqual([])
  await scrollTo(PLUM)
  expect(all().map(said)).toEqual(['Acknowledge all 2'])
})

it('nor one the view went by on its way to his place', async () => {
  inView.add(PEAR).add(PLUM)
  paints = false
  SIGHT.ms = 80
  try {
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
    await draw()
    await paint(false)
    inView.delete(PLUM)
    await paint()
    await settle()
    expect(all()).toEqual([])
  } finally { SIGHT.ms = 4 }
})

it('a line of its words, not the room round them, is what he has had', () => {
  const el = document.createElement('div'), view = (top: number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, right: 600, width: 600, top, bottom: top + height, height }) })
  el.setAttribute('data-testid', 'org-request-response')
  el.innerHTML = '<div class="org-request-words">Two lines of it.</div>'
  document.body.appendChild(el)
  const words = el.firstElementChild!, at = document.elementsFromPoint
  document.elementsFromPoint = () => [words]
  for (const [top, seen] of [[700, true], [780, true], [788, false], [795, false]] as const) {
    Object.assign(el, view(top - 14, 68)); Object.assign(words, view(top, 40))
    expect(onScreen(el as never), `its first line at ${top} of 800`).toBe(seen)
  }
  // Long ones in a short view: a strip between what is pinned over them, and one too small for a line.
  Object.assign(words, view(-2000, 4000))
  for (const [from, to, seen] of [[500, 560, true], [200, 260, true], [505, 508, false]] as const) {
    document.elementsFromPoint = (_x: number, y: number) => (y > from && y < to ? [words] : [])
    expect(onScreen(el as never), `clear from ${from} to ${to}`).toBe(seen)
  }
  document.elementsFromPoint = at
})

it('the Card view: a press shows what came first only while that has not been on his screen, nor stands there', async () => {
  inView.add(PEAR)
  await put([ask(1, [reply(1, PEAR, 20)])])
  await draw()
  expect(newsUnseen(host, at(20)), 'none drawn yet').toBe(true)
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 2)])])
  await draw()
  expect(newsUnseen(host, at(20))).toBe(true)
  inView.add(PLUM)
  expect(newsUnseen(host, at(20)), 'it stands before him at his press').toBe(false)
  await scrollTo(PLUM)
  await scrollTo(PEAR)
  expect(newsUnseen(host, at(20)), 'he had it, and went back').toBe(false)
  // It says more since, out of his sight.
  await put([ask(1, [reply(1, PEAR, 20), reply(2, `${PLUM}\n\nThe third is cut as well.`, 1)])])
  await draw()
  expect(newsUnseen(host, at(2))).toBe(true)
})

for (const [look, set] of Object.entries(LOOKS)) {
  it(`${look}: one he had that says more out of his sight is his to read again, with its key, and is told of`, async () => {
    Object.assign(flags, set)
    inView.add(PEAR).add(PLUM)
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
    await draw()
    expect([...drewNot(hadTo(await served() as never))]).toEqual([])
    inView.delete(PLUM)
    const MORE = `${PLUM}\n\nThe third is cut as well, so it needs a post.`
    await put([ask(1, [reply(1, PEAR, 20), reply(2, MORE, 1)])])
    await draw()
    expect(said(news())).toBe('1 new')
    expect([...drewNot(hadTo(await served() as never))]).toEqual([`rp-${round}000000000a2`])
    expect(said(host)).not.toContain('Acknowledge all')
    await scrollTo(MORE)
    expect(news()).toBeNull()
    expect([...drewNot(hadTo(await served() as never))]).toEqual([])
  })
}

it('"2 new" goes to the first and says "1 new" of the other till he has been there', async () => {
  inView.add(PEAR)
  await put([ask(1, [reply(1, PEAR, 20)])])
  await draw()
  await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 3), reply(3, QUINCE, 2)])])
  await draw()
  expect(said(news())).toBe('2 new')
  await act(async () => { (news() as HTMLElement).click() })
  await scrollTo(PLUM)
  expect(said(news())).toBe('1 new')
  await scrollTo(QUINCE)
  expect(news()).toBeNull()
})

it('a card counts what came from when it first stood open, not from when its folded line was drawn', async () => {
  const row = (...ago: number[]) => ({ id: ID, messages: [{ id: 'm', at: at(90), replies: ago.map((x) => ({ at: at(x) })) }] }) as unknown as Thread
  let of: ReturnType<typeof useLongAnswers> | null = null
  function Card({ t, open }: { t: Thread; open: boolean }) { of = useLongAnswers(t, false); return createElement(LongAnswersOf.Provider, { value: of }, open ? createElement(Open, { t }) : null) }
  function Open({ t }: { t: Thread }) { useLongAnswers(t); return null }
  const el = document.createElement('div')
  host = document.createElement('div')
  root = createRoot(host) as never
  await act(async () => { root!.render(createElement(Card, { t: row(30), open: false })) })
  await act(async () => { root!.render(createElement(Card, { t: row(30, 20), open: true })) })
  of!.notSeen('a2', { el, at: at(20), decides: false })
  expect(of!.came()).toEqual([])
  await act(async () => { root!.render(createElement(Card, { t: row(30, 20, 2), open: true })) })
  of!.notSeen('a3', { el, at: at(2), decides: false })
  expect(of!.came().map((x) => x.at)).toEqual([at(2)])
})

// ── What his pick and his Reply read ──
/** The question, another one in each case: the page keeps by its words which it was answered on. */
let ASK = ''
beforeEach(() => { ASK = `Larch or oak for stake ${round}?` })
const WHY = 'Larch is cheaper; oak lasts longer.', OPTS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }]
const asks = (n: number, ago: number) => ({ ...reply(n, WHY, ago), kind: 'ask', from: 'ask', ask: ASK, askId: 'stakes', options: OPTS.map((o) => o.label), choices: OPTS })
const DECIDES = (ago: number) => ({ state: 'needs', ask: ASK, askId: 'stakes', needsAt: at(ago), options: OPTS })
const option = (label = 'Larch') => [...host.querySelectorAll('button')].filter((b) => said(b).endsWith(label)).at(-1)
/** His press, and what the page draws of it before the server has answered. */
const pick = async (label?: string): Promise<() => Promise<void>> => {
  let open = () => {}
  const sent = went.length
  gate = new Promise((r) => { open = r })
  await act(async () => { (option(label) as HTMLElement).click(); await vi.waitFor(() => { if (went.length === sent) throw new Error('nothing was sent') }, { timeout: 20_000 }) })
  await settle()
  return async () => { await act(async () => { open(); while (writes.length) await writes.shift() }); await draw() }
}
const reach = () => went[0]!.press?.drewTo ?? went[0]!.box?.drewTo ?? ''

/** `x` as a decision that no id names: one put up by another than its own session, with threads_pop_up off. */
const unnamed = <T extends object>(x: T): T => { const { askId: _, ...rest } = x as T & { askId?: string }; return rest as T };
for (const [look, set] of Object.entries(LOOKS)) for (const where of ['list', 'by conversation'] as const) for (const as of [(x: object) => x, unnamed]) {
  it(`${look}, ${where}${as === unnamed ? ', a decision with no id' : ''}: his pick reads what he had on his screen of its Request, an answer under it he did not have stays unread with its key`, async () => {
    Object.assign(flags, set)
    view = where
    inView.add(PEAR).add(QUINCE).add(ASK)
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19), reply(3, QUINCE, 18), as(asks(4, 10)) as never])], as(DECIDES(10)))
    await draw()
    const answered = await pick()
    expect([...drewNot(reach())], 'what the send names').toEqual([`rp-${round}000000000a2`])
    expect(drewTime(reach()) >= at(10)).toBe(true)
    const own1 = (text: string) => answer(text)?.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')
    expect(own1(PLUM), 'its own key, before the server has answered').toBeTruthy()
    await answered()
    expect(await unread(), 'the question he answered is over, though one before it was not on his screen').toEqual([PLUM])
    expect(own1(PLUM), 'and after').toBeTruthy()
    // With no id there is no telling where another pick would go (pick-change.ts): his first one stands.
    if (as === unnamed) return
    // Another option as his pick reads no more than the first did, on the page and on the server.
    const changed = await pick('Oak')
    expect([went.length, [...drewNot(went[1]!.box?.drewTo)]]).toEqual([2, [`rp-${round}000000000a2`]])
    expect(own1(PLUM), 'its own key as he changes his pick').toBeTruthy()
    await changed()
    expect(await unread()).toEqual([PLUM])
    expect(own1(PLUM), 'and after that').toBeTruthy()
  })
}

const LIME = 'Which bed for the lime?'
/** One more question of the card, kept open beside the one it asks. */
const alsoAsks = (n: number, ago: number) => ({ ...reply(n, LIME, ago), kind: 'ask', from: 'ask', ask: LIME, askId: 'lime-bed', options: ['Near', 'Far'], undecided: true, keptOpen: at(ago) })
const stillAsks = async () => [...(await served()).messages].flatMap((m) => ((m as never as { replies?: Array<{ kind: string; ask?: string; acted?: unknown }> }).replies ?? []).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.ask))
for (const [look, set] of Object.entries(LOOKS)) {
  it(`${look}: his Reply ends no question of the Request that was not on his screen, and one that was, it does`, async () => {
    Object.assign(flags, set)
    for (const saw of [false, true]) {
      await clear()
      inView.clear()
      inView.add(PEAR)
      if (saw) inView.add(LIME)
      await put([ask(1, [reply(1, PEAR, 20), alsoAsks(2, 19)])])
      await draw()
      const t = await served(), to = hadTo(t as never)!
      expect([...drewNot(to)], `on his screen: ${saw}`).toEqual(saw ? [] : [`rp-${round}000000000a2`])
      await store.fileThreadMessage(NODE, { text: 'And the gate?', via: 'follow-up', threadId: ID, at: new Date().toISOString(), re: 'tm-0000000000b1', reReplies: ['A1'], drewTo: to } as never)
      expect(await stillAsks(), `on his screen: ${saw}`).toEqual(saw ? [] : [LIME])
    }
  })

  it(`${look}: of two questions on a card, the one that was not on his screen is named, and never the other`, async () => {
    Object.assign(flags, set)
    inView.add(ASK)
    await put([ask(1, [alsoAsks(2, 19)]), ask(2, [{ ...asks(3, 10), name: 'A1' }])], DECIDES(10))
    await draw()
    expect([...drewNot(hadTo(await served() as never))]).toEqual([`rp-${round}000000000a2`])
    await scrollTo(LIME)
    expect([...drewNot(hadTo(await served() as never))]).toEqual([])
  })

  it(`${look}: a newer answer that says an older one whole is one to him: "1 new", and his Reply reads both`, async () => {
    Object.assign(flags, set)
    const WHOLE = `${PEAR}\n\nThe gate by it is mended too, and it closes.`
    inView.add(QUINCE)
    await put([ask(1, [reply(3, QUINCE, 30)])])
    await draw()
    await put([ask(1, [reply(3, QUINCE, 30), reply(1, PEAR, 5), reply(2, WHOLE, 2)])])
    await draw()
    expect(said(news())).toBe('1 new')
    expect([...drewNot(hadTo(await served() as never))]).toEqual([1, 2].map((n) => `rp-${round}000000000a${n}`))
    await scrollTo(WHOLE)
    expect(news()).toBeNull()
    expect([...drewNot(hadTo(await served() as never))]).toEqual([])
  })
}

// ── He answers here, and then picks in another window ──
const TYPED = 'Neither, use willow'
for (const where of ['list', 'by conversation'] as const) for (const beside of [false, true]) for (const words of [TYPED, 'Larch\nonly at the front']) for (const anew of [false, true]) {
  it(`${where}${beside ? ', another answer still his to read' : ''}: he typed ${JSON.stringify(words)} and picked Oak in another window${anew ? ', where the question stood answered' : ''}: the first card says Oak, and what he typed once`, async () => {
    view = where
    fields.clear()
    inView.add(ASK)
    if (!beside) inView.add(PEAR)
    await put([ask(1, [reply(1, PEAR, 20), asks(2, 10) as never])], DECIDES(10))
    await draw()
    await act(async () => { await [...fields.entries()].find(([key]) => key.includes('decision'))![1](words) })
    await settle()
    await draw()
    const flat = words.replace('\n', ' '), times = (w: string) => said(host).split(w).length - 1
    const chosen = () => [...host.querySelectorAll('[data-chosen], .is-chosen')].map(said)
    expect([chosen(), times(flat), times('Chose Oak')]).toEqual([[], 1, 0])
    // What he has not had on his screen is named there as here.
    const had = { drewTo: reach() }, box = anew ? await boxFields({ threadId: ID, box: { re: 'tm-0000000000b1', replies: ['A2'], ...had } } as never) : { press: threadPressOf(pressWire({ ask: 'stakes', pick: 'Oak', ...had } as never)) }
    await store.fileThreadMessage(NODE, { text: 'Oak', at: new Date(Date.now() + 1000).toISOString(), via: 'follow-up', threadId: ID, sid: 'sess-garden-1', ...box } as never)
    await draw()
    expect(await unread()).toEqual(beside ? [PEAR] : [])
    expect(chosen(), 'marked where he answered').toEqual(['Oak'])
    expect(host.querySelector('[data-testid="thread-stay-said-words"]'), 'no longer his answer').toBeNull()
    expect(times('Chose Oak')).toBeGreaterThan(0)
    expect(times(flat), 'what he typed is a message of his').toBe(1)
  })
}

// ── His press as words stand in the field ──
it.each(['taken', 'refused'] as const)('with words in the field and a second answer in, his press on the card\'s own key is said beside the field (%s), and no key comes in there', async (how) => {
  inView.add(PEAR).add(PLUM).add(QUINCE)
  // The card has a key of its own over two Requests, and a decision that waits keeps it live: each Request says what was read in it.
  const trees = (...more: Array<ReturnType<typeof reply>>) => put([ask(1, [reply(3, QUINCE, 15), { ...asks(4, 10), name: 'A2' } as never]), ask(2, [reply(1, PEAR, 8), ...more])], DECIDES(10))
  await trees()
  await draw()
  const second = () => host.querySelector('[data-request][data-n="2"]')!, row = () => second().querySelector('.org-thread-box-end')!, key = () => row().querySelector('[data-testid="org-thread-entry-ack"]')
  await act(async () => { writeDraft(boxReplyDraftKey(ID, second().getAttribute('data-entry')!), 'And the gate?'); draftKeysChanged() })
  await clear()
  await draw()
  await trees(reply(2, PLUM, 2))
  await draw()
  expect([second().querySelectorAll('textarea').length, key()], 'his words stand in it, and no key comes in').toEqual([1, null])
  if (how === 'refused') {
    failures = new Map([[ID, { how: 'ack', why: 'Not saved. Try again.', box: second().getAttribute('data-ack-id')! }]])
    await draw()
    expect(said(row())).toContain('Not saved. Try again.')
  } else {
    await press(host.querySelector('[data-testid="org-thread-ack-all"]'))
    // The press is filed once its grace is over, which a busy machine makes longer.
    await vi.waitFor(async () => { await settle(); expect(await unread()).toEqual([WHY]) }, { timeout: 20_000 })
    // Its Undo comes as the page hears that the press is filed.
    await vi.waitFor(async () => { await settle(); expect([...row().querySelectorAll('button')].map(said)).toContain('Undo') }, { timeout: 20_000 })
  }
  expect(key()).toBeNull()
})

const asksIt = () => ({ state: 'needs', ask: ASK, options: OPTS.map((o) => o.label), latest: ASK })
const inChat = (text: string) => [...host.querySelectorAll('[data-testid="chat-thread-card"]')].find((c) => said(c).includes(text))!
const grey = (card: Element) => card.hasAttribute('data-ack-stay-box')
const ackKey = (card: Element) => card.querySelector('button[data-testid="chat-thread-card-ack"]')
/** Its key, where he can see and press it: a greyed box hides each Acknowledge in it but one marked as his to read (styles/thread-ack-stay.css). */
const liveKey = (card: Element) => { const key = ackKey(card); return !!key && (!key.closest('[data-ack-stay-box]') || !!key.closest('[data-needs-him]')) }
/** Of each card of the chat: grey, or with its Acknowledge. */
const each = () => [...host.querySelectorAll('[data-testid="chat-thread-card"]')].map((c) => (grey(c) ? 'grey' : liveKey(c) ? 'key' : 'neither'))

for (const [look, set] of Object.entries(LOOKS)) {
  it(`${look}, in the chat: his Reply from a card names what of its Request was not on his screen, up to that card`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_box_input: true })
    view = 'in the chat'
    inView.add(PLUM)
    // A card he replied from says so for the rest of the visit: each look has one of its own time.
    const ago = look === 'today' ? 17 : 16
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, ago)])])
    rows = [{ text: PEAR, at: at(20), are: [1] }, { text: PLUM, at: at(ago), are: [2] }]
    await draw()
    const field = [...inChat(PLUM).querySelectorAll('.reply-open-plain, button')].find((b) => said(b) === 'Reply') as HTMLElement
    fields.clear(); chatSent.length = 0
    await act(async () => { field.click(); await new Promise((r) => setTimeout(r, 0)) })
    await act(async () => { await [...fields.values()].at(-1)!('And the gate?') })
    expect(chatSent.map((x) => [drewTime(x.threadBox!.drewTo!), [...drewNot(x.threadBox!.drewTo)]])).toEqual([[at(ago), [`rp-${round}000000000a1`]]])
  })
}

for (const [look, set] of Object.entries(LOOKS)) {
  it(`${look}, in the chat: the answer over the decision he picked greys with his press, and stays so once the server has answered`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_leave_at_once: true, threads_choice_reads_box: true })
    view = 'in the chat'
    inView.add(PEAR).add(ASK)
    await put([ask(1, [reply(1, PEAR, 20), asks(2, 10)])], DECIDES(10))
    rows = [{ text: PEAR, at: at(20), are: [1] }, { text: WHY, at: at(10), are: [2], tag: asksIt() }]
    await draw()
    expect(each()[0]).toBe('key')
    const answered = await pick()
    expect(each()).toEqual(['grey', 'grey'])
    await answered()
    expect(each()).toEqual(['grey', 'grey'])
    expect(await unread()).toEqual([])
  })

  it(`${look}, in the chat: the same words kept under two messages of the Request are one to him, and his pick reads both`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_leave_at_once: true, threads_choice_reads_box: true })
    view = 'in the chat'
    const ago = look === 'today' ? 9 : 8
    inView.add(PEAR).add(ASK)
    await put([ask(1, [reply(1, PEAR, 20)]), { ...ask(1, [{ ...reply(5, PEAR, 20), name: 'B1' }, { ...asks(2, ago), name: 'B2' }]), id: 'tm-0000000000b9', at: at(58), round: 'B' }], DECIDES(ago))
    rows = [{ text: PEAR, at: at(20), are: [1, 5] }, { text: WHY, at: at(ago), are: [2], tag: asksIt() }]
    await draw()
    const answered = await pick()
    expect([...drewNot(reach())]).toEqual([])
    await answered()
    expect(each()).toEqual(['grey', 'grey'])
    expect(await unread()).toEqual([])
  })

  it(`${look}, in the chat: one that says more since he had it is named by his pick, till he has had that`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true })
    view = 'in the chat'
    const MORE = `${PLUM}\n\nThe third is cut as well, so it needs a post.`
    inView.add(PEAR).add(PLUM)
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
    rows = [{ text: PEAR, at: at(20), are: [1] }, { text: PLUM, at: at(19), are: [2] }]
    await draw()
    inView.delete(PLUM)
    await put([ask(1, [reply(1, PEAR, 20), reply(2, MORE, 1)])])
    rows = [{ text: PEAR, at: at(20), are: [1] }, { text: MORE, at: at(1), are: [2] }]
    await draw()
    expect([...drewNot(hadTo(await served() as never))]).toEqual([`rp-${round}000000000a2`])
    await scrollTo(MORE)
    expect([...drewNot(hadTo(await served() as never))]).toEqual([])
  })

  it(`${look}, in the chat: one that was never on his screen, or of another Request, stays unread with its key`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_leave_at_once: true, threads_choice_reads_box: true })
    view = 'in the chat'
    inView.add(PLUM).add(QUINCE).add(ASK)
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19), asks(3, 10)]), ask(2, [{ ...reply(4, QUINCE, 15), name: 'A1' }])], DECIDES(10))
    rows = [{ text: PEAR, at: at(20), are: [1] }, { text: PLUM, at: at(19), are: [2] }, { text: QUINCE, at: at(15), are: [4] }, { text: WHY, at: at(10), are: [3], tag: asksIt() }]
    await draw()
    const answered = await pick()
    expect(each()).toEqual(['key', 'grey', 'key', 'grey'])
    await answered()
    expect(each()).toEqual(['key', 'grey', 'key', 'grey'])
    expect(await unread()).toEqual([PEAR, QUINCE])
  })

  it(`${look}, in the chat: words of another Request over the options he picked keep their key on that card`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_leave_at_once: true, threads_choice_reads_box: true })
    view = 'in the chat'
    inView.add(QUINCE)
    await put([ask(1, [{ ...asks(3, 10), text: ASK }]), ask(2, [{ ...reply(4, QUINCE, 10), name: 'A1' }])], DECIDES(10))
    rows = [{ text: QUINCE, at: at(10), are: [3, 4], tag: asksIt() }]
    await draw()
    const answered = await pick()
    expect(each()).toEqual(['key'])
    await answered()
    expect(each()).toEqual(['key'])
    expect(await unread()).toEqual([QUINCE])
    await press(ackKey(inChat(QUINCE)))
    expect([each(), await unread()]).toEqual([['grey'], []])
  })

  it(`${look}, in the chat: his Acknowledge on one reply is of that card alone, though the one under it carries the same time`, async () => {
    Object.assign(flags, set, { threads_chat_cards: true, threads_leave_at_once: true })
    view = 'in the chat'
    // Words of its own: what a card asked here is kept by its words for the page's life.
    const FIG = `The fig stands in the ${look} tub.`, VINE = `The vine is tied to the ${look} wall.`
    inView.add(FIG)
    await put([ask(1, [reply(1, FIG, 20), reply(2, VINE, 20)])])
    rows = [{ text: FIG, at: at(20), are: [1] }, { text: VINE, at: at(20), are: [2] }]
    await draw()
    expect(each()).toEqual(['key', 'key'])
    await press(ackKey(inChat(FIG)))
    expect([each(), await unread()]).toEqual([['grey', 'key'], [VINE]])
  })
}

// The last one here: what stands in sight is had long after it. Asked on every frame of a scroll, what is drawn at a place cost a quarter of the frame.
it('while he scrolls it is looked at once in a while, and once after the last turn of the wheel', async () => {
  inView.add(PEAR)
  paints = false
  SIGHT.ms = 2_000
  SIGHT.every = 80
  const at = document.elementsFromPoint
  let looks = 0
  document.elementsFromPoint = (x: number, y: number) => { looks++; return at.call(document, x, y) }
  // The browser tells of the answers that come and go at every turn of the wheel.
  const turn = () => paint(false)
  try {
    await put([ask(1, [reply(1, PEAR, 20), reply(2, PLUM, 19)])])
    await draw()
    // The one it was drawn with is over.
    await expect.poll(async () => { looks = 0; await turn(); return looks }, { interval: 200 }).toBeGreaterThan(0)
    const one = looks
    for (let i = 0; i < 3; i++) await turn()
    expect(looks, 'none on each turn').toBe(one)
    await expect.poll(() => looks, 'one after the last').toBe(one * 2)
  } finally { document.elementsFromPoint = at; SIGHT.ms = 4; SIGHT.every = 0 }
})
