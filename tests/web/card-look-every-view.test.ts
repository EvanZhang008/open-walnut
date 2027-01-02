/**
 * What a card looks like follows what each message on it says, for every kind of card in every view that draws one (the user met each
 * of these faults once, 2026-12): the List, By thread, By conversation, the card above a chat (short, and opened whole), a card
 * popped out and a card in the chat.
 *
 *  1. What he has not read stands in words, never folded to a line by the system.
 *  2. His Acknowledge greys it where it stands: no word of the card goes at the press.
 *  3. Read and grey are one: a message he read is grey, asks for nothing, and is a line the next time the card is drawn.
 *  4. A message starts with its own words: no label stands before each of them.
 *  5. A Request says its title beside its number, and its description under it; words with no title have no number.
 *  6. No message says WIP or whether it is answered: a Request says WIP once, beside its name, while its result is still to come.
 *
 * Real store, real press. Invented garden data. A new kind of card goes into KINDS, a new view into VIEWS.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-views'))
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
/** The letter a card holds, still waiting in the inbox. */
const inbox = vi.hoisted(() => ({ snap: { letters: [] as object[] } }))
vi.mock('../../web/src/components/inbox/letter-store', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getLetterSnapshot: () => inbox.snap, subscribeLetters: () => () => {} }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
/** What the card in the chat reads: the list's own state. */
const chat: { state: unknown } = { state: null }
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useOrgThreads: () => chat.state }))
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
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ByTimeContext, InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { status5Of, STATUS5_WORDS } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { openLetterThread } = await import('../../src/core/org/letter-thread-model.js')
const { openChoiceThread } = await import('../../src/core/org/choice-thread-model.js')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Raw = Record<string, any>

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
/** Each case has a task and a thread of its own: the page and the store keep things by their ids. */
let serial = 0, NODE = '', ID = '', BY = '' as never
const LEAD = { get id() { return NODE }, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never

const VIEWS = ['the List', 'By thread', 'By conversation', 'above a chat', 'above a chat, opened whole', 'popped out', 'in the chat'] as const
type View = (typeof VIEWS)[number]

// ── The kinds of card ──
const POST = 'The beds are dug and the soil is in.', FIRST = 'The larch boards come on Monday.', NEWS = 'The boards came; the bed stands.', MORE = 'The lid is cut, and it fits.'
const HIS = 'Which day do the boards come?', AGAIN = 'And who cuts the lid?'
const reply = (name: string, min: number, text: string, more: Raw = {}): Raw => ({ id: `rp-0000000000${name.toLowerCase()}`, name, kind: 'answer', from: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
const TITLES: Record<number, string> = { 2: 'When do the boards come?', 3: 'Who cuts the lid?' }, ABOUT: Record<number, string> = { 2: 'The larch ones, for the long side.', 3: 'It keeps the frost off the bed.' }
const his = (n: number, min: number, text: string, replies: Raw[], more: Raw = {}): Raw => ({ id: `tm-00000000000${n}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks: TITLES[n], asksAbout: ABOUT[n], replies, ...(replies.length ? { answer: { text: replies[replies.length - 1]!.text, at: replies[replies.length - 1]!.at, part: true } } : {}), ...more })
const card = (over: Raw): Raw => ({ id: ID, title: 'Raised bed', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(300), updatedAt: at(5), messages: [], watched: { by: 'human', at: at(290) }, ...over })
const post = (more: Raw = {}): Raw => ({ id: 'rp-0000000000a1', text: POST, at: at(300), from: 'node', by: BY, req: 1, round: 'A', replies: [reply('A1', 300, POST, { kind: 'update', from: 'opener', placed: undefined })], ...more })
const LETTER = 'lt-00000000-0000-4000-8000-000000000001', OPTS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], ASK = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper; oak lasts longer.'
const empty = () => ({ version: 1, taskId: NODE, threads: [] }) as never
const letter = (): Raw => openLetterThread(empty(), { letter: { id: LETTER, task: NODE, subject: ASK, detail: WHY, preview: WHY, options: OPTS as never, createdAt: NOW - 3_600_000 }, by: BY, at: at(60) }).file.threads[0]!
const board = (): Raw => openChoiceThread(empty(), { choice: { board: NODE, id: 'wood', title: ASK, options: OPTS.map((o) => ({ value: o.id, label: o.label })) }, by: BY, at: at(60) }).file.threads[0]!
const asks = (n: string, min: number) => reply(n, min, WHY, { kind: 'ask', from: 'ask', ask: ASK, askId: 'wood', options: OPTS.map((o) => o.label), choices: OPTS })
const DECIDES = { state: 'needs', ask: ASK, askId: 'wood', needsAt: at(20), options: OPTS, reply: WHY, replyAt: at(20) }

/** Each kind of card: the thread, and what on it he has not read (`news`) or has to decide (`asks`), oldest first. */
interface Kind { t: () => Raw; news: string[]; asks?: string }
const KINDS: Record<string, Kind> = {
  'a first post': { t: () => card({ opener: post() }), news: [POST] },
  'an answer to his question': { t: () => card({ messages: [his(2, 100, HIS, [reply('A2', 60, NEWS)])] }), news: [NEWS] },
  'two answers to one question': { t: () => card({ messages: [his(2, 100, HIS, [reply('A2', 90, FIRST), reply('A3', 60, NEWS)])] }), news: [FIRST, NEWS] },
  'two Requests': { t: () => card({ messages: [his(2, 100, HIS, [reply('A2', 60, NEWS)]), his(3, 50, AGAIN, [reply('A3', 10, MORE)])] }), news: [NEWS, MORE] },
  'words with no title': { t: () => card({ messages: [his(2, 100, HIS, [reply('A2', 60, NEWS)], { asks: undefined, asksAbout: undefined })] }), news: [NEWS] },
  'news on a card still at work': { t: () => card({ state: 'working', messages: [his(2, 100, HIS, [reply('A2', 60, NEWS)]), his(3, 50, AGAIN, [])] }), news: [NEWS] },
  'a question nobody answered, the first post read': { t: () => card({ state: 'working', opener: post(), messages: [his(3, 50, AGAIN, [])] }), news: [POST] },
  'a question at work': { t: () => card({ state: 'working', messages: [his(3, 50, AGAIN, [])] }), news: [] },
  'news on a card that waits': { t: () => card({ state: 'waiting', messages: [his(2, 100, HIS, [reply('A2', 60, NEWS)])] }), news: [NEWS] },
  'an answer beside a decision': { t: () => card({ ...DECIDES, messages: [his(2, 100, HIS, [reply('A2', 60, NEWS), asks('A3', 20)])] }), news: [NEWS], asks: WHY },
  'a letter': { t: () => ({ ...letter(), id: ID }), news: [], asks: WHY },
  'a Board choice': { t: () => ({ ...board(), id: ID }), news: [], asks: ASK },
}

// ── Drawn, and pressed ──
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement, view: View = 'the List', visit = newVisit()
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = ''; visit = newVisit() }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(async () => {
  Object.assign(flags, {
    threads: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true, threads_fold_by_state: true,
    threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_answer_before_ask: true, letters_as_threads: true, threads_time_view: true, threads_chat_cards: true,
  })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: false } })
  await refreshPromptInputs()
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

const served = async (): Promise<Raw> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as never, Date.now()) }))[0] as never
let writes: Promise<unknown>[] = []
const update = (_id: string, patch: object, _card?: unknown, opts?: { saved?: (t: unknown) => void }) => {
  const w = store.patchThread(NODE, ID, { ...patch, ...('ack_answers' in patch ? { ack_skip_stale: true } : {}) } as never, 'human').then(async () => { opts?.saved?.(await served()); return true })
  writes.push(w)
  return w
}
const repliesOf = (t: Raw): Raw[] => [...(t.opener?.replies ?? []), ...t.messages.flatMap((m: Raw) => m.replies ?? [])]
function Drawn({ t, texts }: { t: Raw; texts: string[] }) {
  const list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {}, subscribeLeft: () => () => {}, failureOf: () => null } as never, NODE, { every: true, placeTillInput: true })
  const popped = view === 'popped out'
  const rows = list.state.threads!.map((x) => (popped ? { ...x, owner: { task_id: 'task-beds-1', title: 'Beds' } } as never : x))
  const common = { shared: new Set<string>(), tasks: [LEAD], state: list.state, onFollowUp: async () => true, now: Date.now(), owner: LEAD }
  if (view === 'in the chat') {
    chat.state = list.state
    return createElement(ReplyThreadContext.Provider, { value: { chat: NODE, showOwn: () => {}, replyField: ChatCardReplyRow } as never }, texts.map((text, i) => createElement(ChatThreadCard, { key: text, piece: { kind: 'card', thread: ID, text, closed: true }, rowAt: repliesOf(t).find((r) => r.text === text)!.at, rowId: `msg-bed-${i}`, nth: 0, rowStreaming: false, scope: `card-${i}`, streaming: false, md: {} } as never))) as never
  }
  if (view === 'By conversation') return list.provide(createElement(ConversationList, { ...common, threads: rows, root: { current: host }, handle: null, name: 'garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)) as never
  const way = view === 'above a chat' ? { compact: { onShowAll: () => {}, keysBelow: true } } : view === 'above a chat, opened whole' ? {} : { inList: true }
  const items = createElement('ul', { className: 'org-threads is-keys-below-list' }, rows.map((x) => createElement(ThreadItem, { ...common, key: x.id, t: x, all: rows, name: 'Garden', snoozed: false, foldable: 'inList' in way, ...way } as never)))
  return list.provide(view === 'By thread' ? createElement(InTimeContext.Provider, { value: visit }, createElement(ByTimeContext.Provider, { value: Date.now() }, items)) : items) as never
}
async function draw(texts: string[]) {
  const t = await served()
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t, texts }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
/** The card `kind` in view `v`, drawn for the first time; `read`: he read all of it before, elsewhere. */
async function show(v: View, kind: string, read = false, kinds: Record<string, Kind> = KINDS): Promise<void> {
  await clear(); localStorage.clear(); view = v
  serial += 1; NODE = `task-garden-${serial}`; ID = `th-${String(serial).padStart(12, '0')}`; BY = `task:${NODE}` as never
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [kinds[kind]!.t()] }))
  inbox.snap = { letters: [{ id: LETTER, type: 'action_required', sender: { taskId: NODE }, actions: OPTS, createdAt: NOW - 3_600_000, read: true, thread: [] }] }
  const { news } = kinds[kind]!
  if (read) await store.patchThread(NODE, ID, { ack_skip_stale: true, ack_answers: repliesOf(await served()).filter((r) => news.includes(r.text)).map(({ id, at: a }) => ({ id, at: a })) } as never, 'human')
  await draw(news)
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const ACK = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="chat-thread-card-ack"], [data-testid="org-thread-ack"], [data-testid="org-thread-ack-all"]'
/** A message on the page: one to him, or one of his. */
const MESSAGES = '[data-testid="org-request-response"], .org-request-said'
/** The smallest part of the page that holds `text` and a key that reads it, or its message. */
const messageOf = (text: string): Element | null => [...host.querySelectorAll('[data-testid="org-request-response"], [data-testid="org-thread-entry"], [data-testid="chat-thread-card"], [data-testid="org-thread"]')].filter((e) => words(e).includes(text)).pop() ?? null
/** Grey: on the message, or on what holds it. */
const GREY = '[data-read], [data-grey], [data-ack-stay-box], [data-ack-stay], .is-read, .is-grey'
const isGrey = (el: Element | null) => !!el?.closest(GREY) || !!el?.querySelector(GREY)
async function press(text: string): Promise<boolean> {
  let el = messageOf(text), key: Element | null = null
  while (el && host.contains(el) && !(key = el.querySelector(ACK))) el = el.parentElement
  if (!key) return false
  await act(async () => { (key as HTMLElement).click(); await vi.waitFor(() => { if (!writes.length) throw new Error('the press wrote nothing') }); while (writes.length) await writes.shift() })
  return true
}

/** What the message `text` says of itself. The head of a card in the chat says its thread's status, which another message may keep at "Needs you". */
const ownWord = (text: string): string => words(view === 'in the chat' ? messageOf(text)?.querySelector('[data-testid="chat-thread-card-conversation"]') : messageOf(text))
/** Whether the page holds `text`. */
const reads = (text: string) => words(host).includes(text)
/** The one message a view draws, by design: the short card its newest, a card in the chat the one it was said in. Every other view draws all, and folds what he is done with. */
const ONE = (v: View) => v === 'above a chat' || v === 'in the chat'
/** What he has not read on the card `k` that the view `v` draws, and what it asks him there. */
const newsIn = (v: View, k: Kind): string[] => (v !== 'above a chat' ? k.news : k.asks ? [] : k.news.slice(-1))
const asksIn = (v: View, k: Kind): string[] => (k.asks && v !== 'in the chat' ? [k.asks] : [])
const ALL = [POST, FIRST, NEWS, MORE, HIS, AGAIN, WHY, ASK]

/** A turn's progress and the answer it owed, filed with one time: the thread keeps them as they were said, in a Request at work and under words with no title. */
const AT_ONCE: Record<string, Kind> = Object.fromEntries([['in a Request', {}], ['under words with no title', { asks: undefined, asksAbout: undefined }]].map(([name, over]) => [name as string, { news: [FIRST, NEWS], t: () => card({ state: 'working', messages: [his(2, 100, HIS, [reply('A2', 60, FIRST, { kind: 'update', said: true, noAnswer: true }), reply('A3', 60, NEWS, { kind: 'update', said: true })], { answer: { text: NEWS, at: at(60), part: true, interim: true }, ...over as Raw })] }) }]))
// Each view that draws both; above a chat and in the chat a card is one of them.
describe.each(VIEWS.filter((v) => !ONE(v)))('%s: two messages of one moment', (v) => {
  it.each(Object.keys(AT_ONCE).flatMap((kind) => [[kind, 'the card', false], [kind, 'the lighter card', true]] as const))('%s, %s: in the order the thread keeps them, before and after he read them', async (kind, _look, light) => {
    for (const read of [false, true]) {
      flags.threads_light_card = light
      await show(v, kind, read, AT_ONCE)
      for (const el of host.querySelectorAll('[data-testid="org-request-read"], [aria-expanded="false"]')) await act(async () => { (el as HTMLElement).click() })
      const all = words(host), first = all.indexOf(FIRST), then = all.indexOf(NEWS)
      if (!read || then >= 0) expect(first >= 0 && first < then, `${read ? 'read' : 'new'}: ${all}`).toBe(true)
    }
  })
})

/** An answer a later turn takes back and then says again: two of one moment, the last in the words of the first. */
const SAID_AGAIN: Record<string, Kind> = { again: { news: [FIRST], t: () => card({ messages: [his(2, 100, HIS, [reply('A1', 90, FIRST), reply('A2', 60, NEWS, { replaces: 'A1', corrects: true }), reply('A3', 60, FIRST, { replaces: 'A2', corrects: true })])] }) } }
describe.each(VIEWS.filter((v) => !ONE(v)))('%s: an answer taken back and said again', (v) => {
  it.each([['the card', false], ['the lighter card', true]] as const)('%s: the one that stands is under the one it took back', async (_look, light) => {
    flags.threads_light_card = light
    await show(v, 'again', false, SAID_AGAIN)
    const shut = words(host)
    expect(shut.indexOf('Acknowledged') >= 0 && shut.indexOf('Acknowledged') < shut.indexOf(FIRST), `folded: ${shut}`).toBe(true)
    for (const el of host.querySelectorAll('[data-testid="org-request-read"], [aria-expanded="false"]')) await act(async () => { (el as HTMLElement).click() })
    const all = words(host)
    expect(all.indexOf(NEWS) >= 0 && all.indexOf(NEWS) < all.lastIndexOf(FIRST), `opened: ${all}`).toBe(true)
  })
})

describe.each(VIEWS)('%s', (v) => {
  const kinds = Object.entries(KINDS).filter(([, k]) => newsIn(v, k).length + asksIn(v, k).length > 0), withNews = kinds.filter(([, k]) => newsIn(v, k).length > 0)

  it('what he has not read, and what he is asked, stands in words', async () => {
    const hidden: string[] = []
    for (const [kind, k] of kinds) {
      await show(v, kind)
      for (const text of [...newsIn(v, k), ...asksIn(v, k)]) if (!reads(text)) hidden.push(`${kind}: ${text}`)
    }
    expect(hidden).toEqual([])
  }, 60_000)

  it('his Acknowledge greys what he read, and nothing on the card goes at the press', async () => {
    const wrong: string[] = []
    for (const [kind, k] of withNews) {
      await show(v, kind)
      const all = ALL.filter(reads), news = newsIn(v, k)
      for (const [i, text] of news.entries()) {
        if (!(await press(text))) { wrong.push(`${kind}: no key for "${text}"`); continue }
        // At the press, and as the next read of the thread draws the card again.
        for (const when of ['at the press', 'read again']) {
          if (when === 'read again') {
            await draw(k.news)
            if (/Needs you/.test(ownWord(text))) wrong.push(`${kind}: "${text}", read, still says Needs you`)
          }
          for (const x of all) if (!reads(x)) wrong.push(`${kind}, ${when}: "${x}" is gone`)
          if (!isGrey(messageOf(text))) wrong.push(`${kind}, ${when}: "${text}" is not grey`)
          for (const next of news.slice(i + 1)) if (!/Needs you/.test(words(messageOf(next)))) wrong.push(`${kind}, ${when}: "${next}", not read, no longer says so`)
        }
      }
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it(`what he read before is ${ONE(v) ? 'grey' : 'a line'} as the card is drawn, with no key and no "Needs you"`, async () => {
    const wrong: string[] = []
    for (const [kind, k] of withNews) {
      await show(v, kind, true)
      for (const text of newsIn(v, k)) {
        if (!ONE(v) && reads(text)) wrong.push(`${kind}: "${text}" stands whole`)
        if (ONE(v) && reads(text) && !isGrey(messageOf(text))) wrong.push(`${kind}: "${text}" is not grey`)
      }
      // A whole card he is through with is one line where the view has lines for cards.
      if (!k.asks && (v === 'the List' || v === 'By thread') && !kind.includes('still at work') && host.querySelector('[data-testid="org-thread-entry"]')) wrong.push(`${kind}: the card stands open`)
      // A greyed card in the chat keeps its key's room, the key itself unseen (thread-ack-stay.css).
      if (!k.asks && v !== 'in the chat' && host.querySelector(ACK)) wrong.push(`${kind}: a key with nothing to read`)
      if (!k.asks && /Needs you/.test(words(host))) wrong.push(`${kind}: says Needs you`)
    }
    expect(wrong).toEqual([])
  }, 60_000)

  // A card in the chat holds one message, under its thread's name.
  it.skipIf(v === 'in the chat')('a message starts with its own words: no label before each of them', async () => {
    const labelled: string[] = []
    let seen = 0
    for (const [kind] of v === 'above a chat' ? withNews : kinds) {
      await show(v, kind)
      for (const el of host.querySelectorAll(v === 'above a chat' ? '[data-testid="org-thread-entry"]' : MESSAGES)) {
        seen += 1
        // Its words come first, and where two messages share a box (the short card) nothing stands between them.
        let rest = words(el)
        for (let x = ALL.find((w) => rest.startsWith(w)); x; x = ALL.find((w) => rest.startsWith(w))) rest = rest.slice(x.length).trim()
        if (rest === words(el) || ALL.some((x) => rest.includes(x))) labelled.push(`${kind}: ${words(el).slice(0, 60)}`)
      }
    }
    expect(labelled).toEqual([])
    expect(seen).toBeGreaterThan(5)
  }, 60_000)

  it('no message says WIP, nor is one served with it; a Request says it beside its name alone', async () => {
    const wrong: string[] = []
    let work = 0
    for (const kind of Object.keys(KINDS)) {
      await show(v, kind)
      const { thread, messages, boxes } = (await served()).status5
      if (thread === 'wip') work += 1
      if ([...Object.values(messages), ...Object.values(boxes)].includes('wip')) wrong.push(`${kind}: served on a message`)
      for (const el of host.querySelectorAll(`${MESSAGES}, [data-testid="org-thread-entry"], [data-testid="chat-thread-card-conversation"]`)) {
        const all = [...el.querySelectorAll('*')].filter((x) => !x.children.length && words(x).includes(STATUS5_WORDS.wip) && !(x.closest('[data-request]') === el && x.matches('.org-request-state')))
        if (all.length) wrong.push(`${kind}: ${words(el).slice(0, 80)}`)
      }
    }
    expect(wrong).toEqual([])
    if (v !== 'in the chat') expect(work, 'a card at work is among them').toBeGreaterThan(0)
  }, 60_000)

  // The two short looks draw one message, under the thread's name.
  it.skipIf(ONE(v))('a Request says its title beside its number and its description under it; words with no title have no number, and the first post\'s says its number alone', async () => {
    const wrong: string[] = []
    let named = 0
    for (const [kind] of kinds) {
      await show(v, kind)
      for (const el of host.querySelectorAll('[data-request]')) {
        const name = words(el.querySelector('.org-request-name')), title = words(el.querySelector('[data-testid="org-request-asks"]'))
        // Called what the card is called: that name is over it already.
        const first = el.getAttribute('data-request') === 'opener'
        if (first ? name !== 'Request 1' || !!title : /\d/.test(name) !== !!title) wrong.push(`${kind}: "${name}" with the title "${title}"`)
        if (!title) continue
        named += 1
        const about = ABOUT[Object.values(TITLES).indexOf(title) + 2]
        // Folded to its line, it is its name alone.
        if (!el.hasAttribute('data-folded') && words(el.querySelector('[data-testid="org-request-about"]')) !== about) wrong.push(`${kind}: "${title}" with no description`)
      }
    }
    expect(wrong).toEqual([])
    expect(named).toBeGreaterThan(5)
  }, 60_000)
})
