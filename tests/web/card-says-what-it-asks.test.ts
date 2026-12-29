/**
 * What a card says he must do is on the card, whatever way its words were stored (the user's own cards, counted 2026-12-27; the
 * shapes here are made up): a card that says "Needs you" holds a choice or a field for his own words, in every view.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-asks'))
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
const { newestWords } = await import('../../src/core/org/thread-one-wording')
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
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
const put = async (t: object) => { await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true }); await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [t] })) }

const { openLetterThread, settleLetterThread } = await import('../../src/core/org/letter-thread-model.js')
const { choiceOutcome, openChoiceThread } = await import('../../src/core/org/choice-thread-model.js')
const { settleHeldThread } = await import('../../src/core/org/held-thread-model.js')
const { letterOutcome } = await import('../../src/core/human-inbox/letter-threads.js')
const LT = 'lt-00000000-0000-4000-8000-000000000001'
const Q = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper; oak lasts longer.'
const OPTS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }]
type Raw = Record<string, any>
const BY = `task:${NODE}` as never, EMPTY = { version: 1, taskId: NODE, threads: [] } as never
const letterCard = (): Raw => openLetterThread(EMPTY, { letter: { id: LT, task: NODE, subject: Q, detail: WHY, preview: WHY, options: OPTS as never, createdAt: Date.parse(at(60)) }, by: BY, at: at(60) }).file.threads[0]!
const boardCard = (): Raw => openChoiceThread(EMPTY, { choice: { board: NODE, id: 'wood', title: Q, options: OPTS.map((o) => ({ value: o.id, label: o.label })) }, by: BY, at: at(60) }).file.threads[0]!
const plainCard = (options?: object[]): Raw => ({ ...letterCard(), letter: undefined, opener: { text: WHY, at: at(60), from: 'node', by: BY }, ...(options ? { options } : {}) })
/** Every way a decision was stored that he has not made. */
const CARDS: Record<string, () => Raw> = {
  'its own, with choices': () => plainCard(OPTS),
  'its own, with none': () => plainCard(),
  'a letter': letterCard,
  'a letter over already': () => ({ ...letterCard(), letter: { ...letterCard().letter, done: true } }),
  'a letter set aside': () => ({ ...letterCard(), letter: { ...letterCard().letter, off: true } }),
  'a letter with no mark on the card': () => ({ ...letterCard(), letter: undefined }),
  'a Board choice': boardCard,
}
/** `card` as the store holds it, in `state`: out of needs, its question left open. `bare`: with no choices on the question itself. */
async function hold(card: Raw, state: string, bare: boolean): Promise<Served> {
  await put({ ...card, id: ID }); await store.readThreads(NODE)
  await store.patchThread(NODE, ID, { watch: true } as never, 'human')
  const { status5: _s, ...raw } = await served() as Raw
  const opener = structuredClone(raw.opener)
  for (const r of opener.replies.filter((x: Raw) => x.kind === 'ask')) { if (bare) { delete r.choices; delete r.options } if (state !== 'needs') { r.keptOpen = at(30); r.undecided = true } }
  await emptyHome()
  await put({ ...raw, opener, state, ...(state === 'needs' ? {} : { options: undefined }) })
  return served()
}
const inInbox = (waits: boolean) => { inbox.letters = waits ? [{ id: LT, type: 'action_required', sender: { taskId: NODE }, actions: OPTS, createdAt: Date.parse(at(60)), read: true, thread: [] }] : [] }
const FIELD = 'textarea, [contenteditable], [data-testid$="-input"]'
/** The places where his answer to what the card asks is given. */
const answers = () => [...host.querySelectorAll('[data-testid="org-thread-decision-answer"], [data-testid="org-thread-kept-answer"]')]
const VIEWS: View[] = ['list', 'by conversation', 'above a chat', 'above a chat, opened whole', 'popped out']
const STATES = ['needs', 'answered', 'working', 'pending']

describe('a decision that waits on him can be answered where it stands', () => {
  it.each(VIEWS)('%s: a choice or a field for his own words, whatever way it was stored', async (v) => {
    const none: string[] = []
    for (const [name, card] of Object.entries(CARDS)) for (const state of STATES) for (const waits of name === 'a letter' ? [true, false] : [false]) {
      await clear(); view = v; inInbox(waits)
      const t = await hold(card(), state, true)
      if (t.status5.thread !== 'decide') continue
      await draw()
      const at5 = `${name}, ${state}${waits ? ', still in the inbox' : ''}`
      if (!answers().some((e) => e.querySelector(FIELD))) none.push(`${at5}: no field`)
      if (/no longer waits/.test(words(host))) none.push(`${at5}: words he cannot act on`)
      if (name === 'a Board choice' && !answers().some((e) => e.querySelector('[data-testid="org-thread-choice"]') && /Larch.*Oak/.test(words(e)))) none.push(`${at5}: not the choices of its Board`)
      const own = name === 'a letter' && waits
      if (own && !answers().some((e) => e.querySelector('[data-testid="org-thread-letter"]') && /Larch.*Oak/.test(words(e)))) none.push(`${at5}: not the letter's own choices`)
    }
    expect(none).toEqual([])
  }, 60_000)

  it('ended by its asker with a reason after a plain answer, it asks no more and the card says why', async () => {
    const why = 'The boards are bought.', letter = { id: LT, subject: Q, thread: [] }
    const ENDS: Array<[() => Raw, (t: Raw) => Raw | undefined]> = [
      [letterCard, (t) => settleLetterThread({ version: 1, taskId: NODE, threads: [t] } as never, ID, letterOutcome({ ...letter, answered: { actionId: 'withdrawn', label: 'Withdrawn', at: Date.now(), freeText: why } } as never, 'withdrawn')!, at(0))?.thread as Raw],
      [boardCard, (t) => settleHeldThread({ version: 1, taskId: NODE, threads: [t] } as never, ID, 'choice', choiceOutcome({ over: true, option: '', text: why, text_by: 'agent' }), at(0))?.thread as Raw],
    ]
    for (const [make, end] of ENDS) {
      await clear(); await emptyHome(); inInbox(false)
      await put({ ...make(), id: ID }); await store.readThreads(NODE)
      await store.patchThread(NODE, ID, { watch: true } as never, 'human')
      await store.patchThread(NODE, ID, { reply: 'The soil is in.', state: 'answered' } as never, `task:${NODE}` as never, { sid: 'sess-garden-1', host: '__local__' } as never, { author: true } as never)
      const ended = end(structuredClone((await store.readThreads(NODE)).threads[0] as Raw))!
      await emptyHome(); await put(ended); await draw()
      expect([(await served()).status5.thread, answers().length]).toEqual(['read', 0])
      await openAll()
      expect(words(host)).toContain(why)
    }
  })

  it('a letter that waits no more, whose card says news since: the news stays on the card, and the question has a field', async () => {
    inInbox(false)
    const { status5: _s, ...raw } = await hold(letterCard(), 'needs', true) as Raw
    await emptyHome()
    await put({ ...raw, reply: 'The boards came.', replyAt: at(10) }); await draw()
    expect(words(host)).toContain('The boards came.')
    expect(answers().some((e) => e.querySelector(FIELD))).toBe(true)
  })
})

const { heldOn } = await import('../../src/core/org/held-ask-view.js')
const { answerMark } = await import('../../src/core/org/answer-mark.js')
const POST = 'The beds are dug and the soil is in.', OLD = 'The larch boards come on Monday.', NEW = 'The boards came; the bed stands.', HIS = 'Which day do the boards come?'
const reply = (name: string, text: string, min: number, more: Raw = {}): Raw => ({ id: `rp-0000000000${name.toLowerCase()}`, name, kind: 'answer', from: 'answer', text, at: at(min), filedAt: at(min), ...more })
const card = (over: Raw): Raw => ({ id: ID, title: 'Raised bed', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(300), updatedAt: at(5), messages: [], watched: { by: 'human', at: at(290) }, ...over })
const post = (more: Raw = {}): Raw => ({ text: POST, at: at(300), from: 'node', by: BY, req: 1, round: 'A', ...more })
/** His question with the answer kept on it as words alone, and the replies beside it. */
const kept = (replies: Raw[], more: Raw = {}): Raw => ({ id: 'tm-000000000001', at: at(200), text: HIS, via: 'follow-up', req: 1, round: 'A', answer: { text: OLD, at: at(190) }, answerFiled: answerMark({ text: OLD, at: at(190) }), replies, ...more })
/** An act of his with no record of the words before it: an older version's, on all he saw there (thread-unrecorded.ts). */
const READ = { acted: { at: at(40), how: 'ack' } }
const wipe = async () => { await clear(); await emptyHome() }
const drawn = () => [...host.querySelectorAll('[data-testid="org-request-response"]')].filter((e) => words(e).trim())
const saysOf = (text: string) => drawn().filter((e) => words(e).startsWith(text)).map((e) => (/Acknowledged/.test(words(e)) ? 'read' : /See newer message/.test(words(e)) ? 'newer' : /Needs you/.test(words(e)) && e.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]') ? 'unread' : `none: ${words(e)}`))
/** Opens what the card folds: its Requests, their lines and its boxes. */
const openAll = async () => {
  await act(async () => { (host.querySelector('[data-testid="org-request-all"]') as HTMLElement | null)?.click() })
  for (let i = 0; i < 4; i++) for (const e of host.querySelectorAll('[aria-expanded="false"]')) if (/^org-(request|response|thread-box-line)/.test(e.getAttribute('data-testid') ?? '')) await act(async () => { (e as HTMLElement).click() })
}
const press = async (text: string) => {
  const key = drawn().find((e) => words(e).startsWith(text))!.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]') as HTMLElement
  await act(async () => { key.click(); await vi.waitFor(() => { if (!writes.length) throw new Error('the press wrote nothing') }); while (writes.length) await writes.shift() })
  await draw()
}

describe('words kept with no reply of their own say their status, as every other message', () => {
  const WHOLE: View[] = ['list', 'by conversation', 'above a chat, opened whole']
  const show = async (v: View, t: Raw) => { view = v; await put(t); await draw() }

  it.each(WHOLE)('%s: a first post kept as its text alone, never read, has its own Acknowledge, which reads it and nothing else', async (v) => {
    await show(v, card({ opener: post({ replies: [reply('A2', NEW, 190)] }) }))
    expect([saysOf(POST), saysOf(NEW)]).toEqual([['unread'], ['unread']])
    await press(POST)
    expect([saysOf(POST), saysOf(NEW)]).toEqual([['read'], ['unread']])
    expect((await served()).status5.messages).toEqual({ 'rp-0000000000a2': 'read' })
  })

  it('the last thing on a card: his press greys it there, with its Undo in its row', async () => {
    await show('list', card({ opener: post({ replies: [] }) }))
    await press(POST)
    expect(saysOf(POST)).toEqual(['read'])
    expect(drawn().find((e) => words(e).startsWith(POST))!.textContent).toContain('Undo')
  })

  it('a first post he has not read stays his to read when he reads another', async () => {
    await show('list', card({ opener: post({ replies: [] }), messages: [kept([reply('A1', NEW, 100)], { req: 2, via: 'chat', readsNothing: true })] }))
    expect([saysOf(POST), saysOf(OLD), saysOf(NEW)]).toEqual([['unread'], ['unread'], ['unread']])
    for (const text of [OLD, NEW]) await press(text)
    expect([saysOf(POST), saysOf(OLD), saysOf(NEW)]).toEqual([['unread'], ['read'], ['read']])
    expect((await served()).status5.thread).toBe('read')
    await press(POST)
    expect([saysOf(POST), (await served()).status5.thread]).toEqual([['read'], 'done'])
  })

  it.each(WHOLE)('%s: an answer kept on his message, beside a later one, the same', async (v) => {
    await show(v, card({ messages: [kept([reply('A1', NEW, 100)])] }))
    expect([saysOf(OLD), saysOf(NEW)]).toEqual([['unread'], ['unread']])
    await press(OLD)
    expect([saysOf(OLD), saysOf(NEW)]).toEqual([['read'], ['unread']])
    expect((await served()).status5.messages['rp-0000000000a1']).toBe('read')
  })

  it.each(WHOLE)('%s: one he was through with is never his to read again', async (v) => {
    for (const messages of [[kept([reply('A1', NEW, 100, READ), reply('A2', 'And a lid?', 50)])], [kept([reply('A1', NEW, 100)], { readAt: at(150) })]]) {
      await clear(); await emptyHome()
      await show(v, card({ messages }))
      expect(saysOf(OLD).filter((s) => s !== 'read')).toEqual([])
      expect(drawn().filter((e) => !/Acknowledged|Needs you/.test(words(e))).map(words)).toEqual([])
    }
  })

  it('one press reads one message: the later one read, the words before it stay his to read, and what he pressed keeps its Undo', async () => {
    for (const [old, t] of [[POST, card({ opener: post({ replies: [reply('A2', NEW, 190)] }) })], [OLD, card({ messages: [kept([reply('A1', NEW, 100)])] })]] as Array<[string, Raw]>) {
      await wipe(); await show('list', t); await press(NEW)
      expect([saysOf(old), saysOf(NEW)]).toEqual([['unread'], ['read']])
      expect(words(drawn().find((e) => words(e).startsWith(NEW)))).toContain('Undo')
      expect((await served()).status5.thread).toBe('read')
      await clear(); await draw()
      expect(saysOf(old)).toEqual(['unread'])
    }
  })

  it.each(WHOLE)('%s: with a newer message of its Request in its place, it never comes back to him: it is a line among the others, and says See newer message', async (v) => {
    const done = { acted: { at: at(50), how: 'done', in: at(60) } }, later = (own: Raw[]) => [reply('A5', NEW, 100, done), ...own]
    const SHAPES: Array<[string, Raw]> = [
      [POST, card({ opener: post({ replies: later([reply('A6', 'The lid is next.', 60)]) }) })],
      [OLD, card({ messages: [kept(later([reply('A6', 'The lid is next.', 60)]))] })],
      // Its Request has a second message of his, and the replies stand under that one.
      [OLD, card({ messages: [kept([], { via: 'chat', readsNothing: true }), kept(later([reply('A6', 'The lid is next.', 60)]), { id: 'tm-000000000002', via: 'chat', readsNothing: true, at: at(180), text: 'And the lid?', answer: undefined, answerFiled: undefined })] })],
    ]
    for (const [text, t] of SHAPES) {
      await wipe(); await show(v, t)
      expect(saysOf(text).filter((s) => s !== 'newer')).toEqual([])
      expect([...host.querySelectorAll('[data-testid="org-request-fold"]')].reduce((n, el) => n + Number(el.getAttribute('data-holds')), 0)).toBeGreaterThanOrEqual(2)
      expect((await served()).status5.messages['rp-0000000000a6']).toBe('read')
      for (const e of host.querySelectorAll('[data-testid="org-request-read"]')) await act(async () => { (e as HTMLElement).click() })
      expect(saysOf(text)).toEqual(['newer'])
    }
  })

  it('an act of his with no record beside it is an older version\'s and read what stood before it, whenever that was', async () => {
    for (const when of ['2026-12-20T00:00:00.000Z', at(40), '2027-03-01T00:00:00.000Z']) for (const [old, make] of [[POST, (r: Raw[]) => card({ opener: post({ replies: r }) })], [OLD, (r: Raw[]) => card({ messages: [kept(r)] })]] as Array<[string, (r: Raw[]) => Raw]>) {
      await wipe(); await show('list', make([reply('A2', NEW, 100, { acted: { at: when, how: 'ack' } })]))
      expect((await served()).status5.thread, when).toBe('done')
      await openAll(); expect(saysOf(old)).toEqual(['read'])
    }
  })

  it('his words to a later reply read the words before it in that Request alone, and his answer given on another card none', async () => {
    await show('list', card({ opener: post({ replies: [reply('A2', NEW, 190)] }), messages: [kept([reply('B1', 'Two boards are left.', 100)], { req: 2, round: 'B', via: 'chat', readsNothing: true })] }))
    await store.fileThreadMessage(NODE, { text: 'Good, keep those two for the shed door.', at: new Date().toISOString(), via: 'follow-up', threadId: ID, re: 'tm-000000000001', reReplies: ['B1'], sid: 'sess-garden-1' } as never)
    await draw()
    expect([saysOf(POST), saysOf(NEW)]).toEqual([['unread'], ['unread']])
    expect(saysOf(OLD)[0]).toMatch(/Replied$/)
    await wipe()
    await show('list', card({ opener: post({ replies: [reply('A2', WHY, 190, { kind: 'ask', from: 'ask', ask: Q, askId: 'wood', options: ['Larch', 'Oak'], acted: { at: at(50), how: 'choice', pick: { label: 'Oak' }, there: { thread: 'th-000000000002' } } })] }) }))
    expect(saysOf(POST)).toEqual(['unread'])
  })

  it('a later note that is done of itself, naming no newer message, takes the place of nothing', async () => {
    for (const acted of [{ at: at(50), how: 'done' }, { at: at(50), how: 'done', in: at(299) }]) {
      await wipe(); await show('list', card({ opener: post({ at: at(290), replies: [reply('A2', 'Which tap? No longer asked: the tap is in.', 50, { kind: 'update', from: 'ask', placed: true, acted })] }) }))
      expect([saysOf(POST), (await served()).status5.thread]).toEqual([['unread'], 'read'])
      await wipe(); await show('list', card({ messages: [kept([reply('A1', 'Watered today.', 50, { kind: 'update', acted })])] }))
      expect([saysOf(OLD), (await served()).status5.thread]).toEqual([['unread'], 'read'])
    }
  })

  it('a reply that says one sentence of it is not it: the whole text has its own status and key', async () => {
    const BILL = 'Done. The bill is 400 dollars; please pay it by Friday.', short = reply('A1', 'Done.', 100)
    for (const t of [card({ messages: [kept([short], { answer: { text: BILL, at: at(190) }, answerFiled: undefined })] }), card({ opener: post({ text: BILL, replies: [] }), messages: [kept([short], { req: 2, via: 'chat', readsNothing: true, answer: undefined, answerFiled: undefined })] })]) {
      await wipe(); await show('list', t)
      expect([saysOf(BILL), saysOf('Done.').length]).toEqual([['unread'], 2])
      await press(BILL)
      expect(saysOf(BILL)).not.toContain('unread')
      expect(saysOf('Done.')).toContain('unread')
      expect((await served()).status5.thread).toBe('read')
    }
  })

  it('counts as unread for its card until he read it, and one that a later reply says whole is read with that reply', async () => {
    await show('list', card({ messages: [kept([])] }))
    expect((await served()).status5).toMatchObject({ thread: 'read', boxes: { 'tm-000000000001': 'read' } })
    expect(saysOf(OLD)).toEqual(['unread'])
    await clear(); await emptyHome()
    await show('list', card({ messages: [kept([reply('A1', `${OLD} ${NEW}`, 100)])] }))
    expect(drawn().filter((e) => !/Acknowledged|Needs you/.test(words(e))).map(words)).toEqual([])
    await press(OLD)
    expect(await served()).toMatchObject({ status5: { thread: 'done' } })
  })
})

describe('the first post of a card, beside a question that has a box of its own, says its own reading', () => {
  const ASKS = 'Larch or oak?'
  const question = (more: Raw = {}): Raw => reply('A2', WHY, 300, { kind: 'ask', from: 'ask', ask: ASKS, askId: 'wood', options: ['Larch', 'Oak'], ...more })
  const first = (more: Raw, asks: Raw): Raw => post({ id: 'rp-0000000000a1', replies: [reply('A1', POST, 300, { kind: 'update', from: 'opener', ...more }), asks] })
  /** The two ways the question stands apart: kept open while the thread is elsewhere, and asked by the task's own item. */
  const APART: Record<string, (more: Raw) => Raw> = {
    'kept open': (more) => card({ reply: NEW, replyAt: at(100), opener: first(more, question({ undecided: true, keptOpen: at(110) })) }),
    'asked by the task': (more) => heldOn(card({ reply: undefined, reportAsk: { id: 'wood', ask: ASKS, options: ['Larch', 'Oak'], at: at(300) }, opener: first(more, question()) }) as never, { id: 'wood', ask: ASKS, more: WHY, options: OPTS } as never, at(300)) as Raw,
  }
  const HOW = Object.keys(APART).flatMap((how) => (['list', 'by conversation'] as View[]).map((v) => [how, v] as const))

  it.each(HOW)('%s, %s: not read, it has its own Acknowledge, which reads it and leaves the question; "Needs you" stands on the question', async (how, v) => {
    view = v; await put(APART[how]!({})); await draw()
    const its = (await served()).status5.messages
    expect([its['rp-0000000000a1'], its['rp-0000000000a2']]).toEqual(['read', 'decide'])
    expect(saysOf(POST)).toEqual(['unread'])
    expect(answers().some((e) => /Larch.*Oak/.test(words(e)))).toBe(true)
    await press(POST)
    expect(saysOf(POST)).toEqual(['read'])
    const after = (await served()).status5
    expect([after.messages['rp-0000000000a1'], after.messages['rp-0000000000a2'], after.thread]).toEqual(['acknowledged', 'decide', 'decide'])
  })

  it.each(HOW)('%s, %s: read before, it asks for nothing', async (how, v) => {
    view = v; await put(APART[how]!(READ)); await draw()
    expect((await served()).status5.messages['rp-0000000000a1']).toBe('acknowledged')
    expect(saysOf(POST).filter((s) => s !== 'read')).toEqual([])
  })

  it('counts on the key of the card, and his answer to the question reads it too', async () => {
    await put(APART['kept open']!({})); await draw()
    expect(words(host)).toContain('Acknowledge all')
    const { status5: _s, ...raw } = structuredClone(await served()) as Raw
    raw.opener.replies[1].acted = { at: at(1), how: 'choice', pick: { label: 'Oak' } }
    expect(status5Of(raw as never, NOW).messages['rp-0000000000a1']).toBe('acknowledged')
  })

  it('read last, with nothing else to read there, it leaves the card open: the question still waits', async () => {
    const { answersReadOn } = await import('../../web/src/components/org/thread-left')
    for (const how of Object.keys(APART)) {
      const { reply: _r, replyAt: _a, ...only } = APART[how]!({})
      await clear(); await emptyHome()
      await put(only); const t = await served()
      expect(answersReadOn(t, [{ id: 'opener', at: t.opener!.at }], at(0))?.closed, how).toBeUndefined()
      await draw(); await press(POST)
      expect([(await served()).closed, (await served()).status5.thread], how).toEqual([undefined, 'decide'])
      expect(answers().length, how).toBeGreaterThan(0)
    }
  })

  it('where the page draws the two apart (its Requests are off), the thread itself asking, the post says its own reading too', async () => {
    const { setEachMessageRead } = await import('../../src/core/org/reads-nothing.js'), { requestResponseNow } = await import('../../src/core/org/request-response-switch.js')
    const t = card({ state: 'needs', ask: ASKS, askId: 'wood', needsAt: at(300), options: OPTS, reply: WHY, replyAt: at(300), opener: first({}, question()) })
    const its = (raw: Raw) => { const { messages } = status5Of(raw as never, NOW); return [messages['rp-0000000000a1'], messages['rp-0000000000a2']] }
    setEachMessageRead(() => false)
    try { expect([its(structuredClone(t)), its(card({ ...t, opener: first(READ, question()) }))]).toEqual([['read', 'decide'], ['acknowledged', 'decide']]) } finally { setEachMessageRead(requestResponseNow) }
    expect(its(structuredClone(t))).toEqual(['decide', 'decide'])
  })

  it('drawn in the box of its question, as the thread itself asks it, it is that question', async () => {
    await put(card({ state: 'needs', ask: ASKS, askId: 'wood', needsAt: at(300), options: OPTS, reply: WHY, replyAt: at(300), opener: first({}, question()) })); await draw()
    expect((await served()).status5.messages['rp-0000000000a1']).toBe('decide')
    expect(drawn().filter((e) => words(e).startsWith(POST))).toEqual([])
    expect(words(host)).toContain(POST)
  })
})

describe('one stored reply is one text on the card', () => {
  const FIRST = 'The beds are dug. Rosa waters the ferns until Friday, twice a day.', NEWEST = 'The beds are dug. Rosa waters the ferns until Sunday, as the heat stays.'
  const its = (more: Raw = {}): Raw => reply('A1', NEWEST, 300, { kind: 'update', from: 'opener', ...more })
  const count = (text: string) => words(host).split(text).length - 1
  const SHAPES: Record<string, () => Raw> = {
    // What only the older copy says is under the newest words, as the card's earlier note (`noted`).
    'the first post, its reply written again': () => card({ opener: post({ id: 'rp-0000000000a1', text: FIRST, replies: [its()] }) }),
    'the first post, its reply written again, and the summary': () => card({ reply: NEWEST, replyAt: at(280), opener: post({ id: 'rp-0000000000a1', text: FIRST, replies: [its({ at: at(280) })] }) }),
    'the first post, its summary kept again later with the same words': () => card({ reply: NEWEST, replyAt: at(290), opener: post({ id: 'rp-0000000000a1', text: NEWEST, replies: [its()] }) }),
    'the first post, its reply filed as the summary': () => card({ reply: NEWEST, replyAt: at(290), opener: post({ id: 'rp-0000000000a1', text: NEWEST, replies: [its({ from: 'summary', at: at(290) })] }) }),
    'the answer kept on his message, its reply written again': () => card({ messages: [kept([reply('A1', NEWEST, 190)], { answer: { text: FIRST, at: at(190) }, answerFiled: answerMark({ text: FIRST, at: at(190) }) })] }),
  }
  it.each((['list', 'by conversation', 'above a chat, opened whole'] as View[]).flatMap((v) => Object.keys(SHAPES).map((how) => [how, v] as const)))('%s, %s: drawn once, read with one press', async (how, v) => {
    view = v; await put(SHAPES[how]!()); await draw()
    const noted = how.includes('written again') ? 1 : 0
    expect([count(NEWEST), count(FIRST), saysOf(NEWEST)]).toEqual([1, noted, ['unread']])
    if (noted) expect(words(host)).toMatch(/Earlier.*The beds are dug\. Rosa waters the ferns until Friday/)
    await press(NEWEST)
    expect([count(NEWEST), count(FIRST), saysOf(NEWEST)]).toEqual([1, noted, ['read']])
    expect((await served()).status5.thread).toBe('done')
  })

  /** With a line of its own, so the head takes none of the reply's. */
  const LINE = { latest: 'The ferns are next.', latest_at: at(5) }
  const one = async (text: string) => { await draw(); expect([count(text), saysOf(text)]).toEqual([1, ['unread']]); await press(text); expect([count(text), saysOf(text)]).toEqual([1, ['read']]) }
  it('the summary written again minutes after its reply is that reply, not an update beside it', async () => {
    for (const t of [card({ ...LINE, reply: NEWEST, replyAt: at(90), opener: post({ replies: [reply('A2', NEWEST, 100, { from: 'summary' })] }) }), card({ ...LINE, reply: NEWEST, replyAt: at(90), messages: [kept([reply('A1', NEWEST, 100, { from: 'summary' })], { answer: undefined, answerFiled: undefined })] })]) { await wipe(); await put(t); await one(NEWEST) }
  })

  it('the answer kept on his message, its reply the summary of that moment and written in place of the first', async () => {
    await put(card({ messages: [kept([reply('A1', 'On it.', 195, { told: true, acted: { at: at(195), how: 'told' } }), reply('A2', NEWEST, 190, { from: 'summary', replaces: 'A1' })], { answer: { text: FIRST, at: at(190), part: true }, answerFiled: answerMark({ text: FIRST, at: at(190) }) })] }))
    await one(NEWEST); expect(count(FIRST)).toBe(1)
  })

  it('one answer kept on several messages, its reply written again, stays one answer of one Request', async () => {
    const mine = (n: number, replies: Raw[]) => kept(replies, { id: `tm-00000000000${n}`, req: n, at: at(200 - n), text: `Question ${n}?`, answer: { text: FIRST, at: at(190), part: true }, answerFiled: answerMark({ text: FIRST, at: at(190) }) })
    await put(card({ messages: [mine(1, []), mine(2, []), mine(3, [reply('A1', NEWEST, 190)])] })); await draw()
    expect([count(FIRST), count(NEWEST), host.querySelectorAll('[data-testid="org-thread-entry"]').length]).toEqual([1, 1, 1])
    expect(words(host)).not.toContain('Answered with')
  })

  it('an answer kept on a choice of his is the question it was filed as, in its Request, and says how that ended', async () => {
    const ask = (name: string, text: string, min: number, more: Raw): Raw => reply(name, text, min, { kind: 'ask', from: 'summary', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'], ...more })
    await put(card({ state: 'needs', ask: 'Larch or oak?', askId: 'wood', needsAt: at(190), options: OPTS, reply: 'Oak lasts.', replyAt: at(100), opener: post({ replies: [ask('A2', NEWEST, 190, { acted: { at: at(100), how: 'legacy' } }), ask('A3', 'Oak lasts.', 100, { replaces: 'A2' })] }),
      messages: [kept([], { req: undefined, round: undefined, reactsTo: { req: 1 }, readsNothing: true, answer: { text: FIRST, at: at(190), part: true }, answerFiled: answerMark({ text: FIRST, at: at(190) }) })] })); await draw()
    await openAll()
    expect(count(FIRST)).toBe(1)
    expect(drawn().filter((e) => !/Acknowledged|Needs you|Replaced by|Replied/.test(words(e))).map(words)).toEqual([])
    expect(words(host)).toContain('Replaced by a newer question')
  })

  const MORE = `${FIRST}\n\nThe hose is in the shed; please lock it.`
  const TWICE: Record<string, [string, string]> = {
    'the older copy has one more paragraph': [MORE, FIRST],
    'the older copy has lines between those of the newer': [`The beds are dug.\nThe hose leaks.\nRosa waters the ferns.`, 'The beds are dug.\nRosa waters the ferns.'],
    'the newer has one more paragraph': [FIRST, MORE],
    'no line of one is in the other': ['The larch came late.\nThe saw is dull.', 'Paint the shed on Monday.'],
    'some lines are': ['The beds are dug.\nThe hose leaks.', 'The beds are dug.\nRosa mended the hose.'],
  }
  const PLACES: Record<string, (old: string, now: string, more?: Raw) => Raw> = {
    'the first post': (old, now, more) => card({ ...LINE, opener: post({ id: 'rp-0000000000a1', text: old, replies: [its({ text: now, ...more })] }) }),
    'the first post, also the summary': (old, now, more) => card({ ...LINE, reply: now, replyAt: at(280), opener: post({ id: 'rp-0000000000a1', text: old, replies: [its({ text: now, at: at(280), ...more })] }) }),
    'the answer on his message': (old, now, more) => card({ ...LINE, messages: [kept([reply('A1', now, 190, more)], { answer: { text: old, at: at(190) }, answerFiled: answerMark({ text: old, at: at(190) }) })] }),
    'the answer on his message, also the summary': (old, now, more) => card({ ...LINE, reply: now, replyAt: at(190), messages: [kept([reply('A1', now, 190, { from: 'summary', ...more })], { answer: { text: old, at: at(190) }, answerFiled: answerMark({ text: old, at: at(190) }) })] }),
  }
  const linesOf = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)
  it.each((['list', 'by conversation', 'above a chat, opened whole'] as View[]).flatMap((v) => Object.keys(PLACES).flatMap((where) => Object.keys(TWICE).map((how) => [where, how, v] as const))))('%s, %s, %s: every line of both has its place once, on one message, unread and read', async (where, how, v) => {
    const [old, now] = TWICE[how]!, all = [...new Set([...linesOf(old), ...linesOf(now)])]
    // A card with nothing for him has no row in a conversation.
    for (const more of v === 'by conversation' ? [{}] : [{}, READ]) {
      await wipe(); view = v; await put(PLACES[where]!(old, now, more)); await draw(); await openAll()
      const drawnLines = Object.fromEntries(all.map((l) => [l, count(l)]))
      // A line both have stands again in the earlier note only where neither copy holds the other.
      for (const l of all) expect(drawnLines[l], l).toBe(how === 'some lines are' && l === 'The beds are dug.' ? 2 : 1)
      expect(drawn(), words(host)).toHaveLength(1)
      expect((await served()).status5.thread).toBe(more === READ ? 'done' : 'read')
    }
  })

  it('an update of the very moment of the kept answer is another message: both are drawn, each with its own key', async () => {
    await put(card({ messages: [kept([reply('A1', 'Shall I order the lid?', 190, { kind: 'update', from: 'summary' })])] })); await draw()
    expect([saysOf(OLD), saysOf('Shall I order the lid?')]).toEqual([['unread'], ['unread']])
  })

  it('two answers of one session message, at two times, stay two', async () => {
    await put(card({ messages: [kept([reply('A1', NEWEST, 100, { msgId: 'msg_1' })], { answer: { text: FIRST, at: at(190), msgId: 'msg_1' }, answerFiled: undefined })] })); await draw()
    expect([saysOf(FIRST), saysOf(NEWEST)]).toEqual([['unread'], ['unread']])
  })

  it('the very words of the first post, said again in answer to him, are another message', async () => {
    const ok = 'It is done.'
    await put(card({ ...LINE, reply: ok, replyAt: at(20), opener: post({ id: 'rp-0000000000a1', text: ok, replies: [reply('A1', ok, 300, { kind: 'update', from: 'opener', ...READ })] }),
      messages: [kept([reply('A1', ok, 20, { id: 'rp-0000000000b1', from: 'summary' })], { req: 2, at: at(30), text: 'Is the bed done?', answer: undefined, answerFiled: undefined })] })); await draw()
    expect(saysOf(ok)).toContain('unread')
    expect(words(host)).not.toContain('No reply yet')
    await press(ok)
    expect((await served()).status5.thread).toBe('done')
  })

  it('two replies of their own stay two, however alike they read', async () => {
    await put(card({ opener: post({ id: 'rp-0000000000a1', text: FIRST, replies: [its({ text: FIRST }), reply('A2', NEWEST, 100)] }) })); await draw()
    expect([saysOf(FIRST), saysOf(NEWEST)]).toEqual([['unread'], ['unread']])
  })
})

describe('the line under the title is never the question the card draws', () => {
  const lineOf = () => words(host.querySelector('[data-testid="org-thread-tldr"]'))
  const asked = (more: Raw = {}): Raw => ({ ...plainCard(OPTS), title: 'Raised bed', ...more })
  const SHAPES: Array<[string, string, () => Raw]> = [
    ['with no line of its own', 'needs', () => asked()],
    ['with the question kept as its line', 'needs', () => asked({ latest: Q, latest_at: at(10) })],
    ['with the question kept as its line, and left open', 'answered', () => asked({ latest: `**${Q}**`, latest_at: at(10) })],
    ['a letter with no line of its own', 'needs', () => ({ ...letterCard(), title: 'Raised bed' })],
  ]
  it.each((['list', 'above a chat, opened whole', 'popped out'] as View[]).flatMap((v) => SHAPES.map(([how, state, make]) => [how, v, state, make] as const)))('%s, %s: it stands once', async (_how, v, state, make) => {
    view = v; inInbox(true); await hold(make(), state, false); await draw()
    expect(words(host).split(Q).length - 1).toBe(1)
    expect(lineOf()).toBe('')
    expect(answers().length).toBeGreaterThan(0)
  })

  it.each(['list', 'above a chat, opened whole'] as View[])('%s: nor the words a second question was put with, on a card titled with the first', async (v) => {
    const { status5: _s, ...raw } = structuredClone(await hold(plainCard(OPTS), 'answered', false)) as Raw
    raw.opener.replies.push(reply('A2', 'Both have room.', 20, { kind: 'ask', from: 'ask', ask: 'Which shed holds the tools?', askId: 'shed', options: ['North', 'South'], undecided: true, keptOpen: at(15) }))
    await wipe(); view = v; await put(raw); await draw()
    expect(words(host).split('Both have room.').length - 1).toBe(1)
    expect(lineOf()).toBe('')
  })

  it('says a line of its own as ever, and a row that draws no question says what it asks', async () => {
    await hold(asked({ latest: 'The beds are dug; the wood is next.', latest_at: at(10) }), 'needs', false); await draw()
    expect(lineOf()).toBe('The beds are dug; the wood is next.')
    const { headTldrOf, drawnOnFoldedRow } = await import('../../web/src/components/org/thread-tldr')
    expect(headTldrOf({ title: 'Raised bed', state: 'needs', ask: Q } as never, { drawn: drawnOnFoldedRow() })).toBe(Q)
  })
})

const { runOneShape } = await import('../../src/core/org/thread-one-shape-run.js')
describe('words with no message, given one by the step old_texts (thread-text-said.ts), are drawn as they were', () => {
  const his = (n: number, min: number, more: Raw = {}): Raw => ({ id: `tm-00000000000${n}`, at: at(min), text: HIS, via: 'follow-up', req: 1, round: 'A', ...more })
  const press = (more: Raw = {}): Raw => ({ id: 'tm-000000000007', at: at(150), text: 'ok', via: 'follow-up', reactsTo: { req: 1 }, answer: { text: OLD, at: at(140) }, ...more })
  const SHAPES: Record<string, () => Raw> = {
    'a first post nobody read': () => card({ opener: post({ replies: [reply('A2', NEW, 190)] }) }),
    'a first post, read by his act on a later update': () => card({ opener: post({ replies: [reply('A2', NEW, 190, READ)] }) }),
    'an answer he has not read': () => card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [kept([reply('A2', NEW, 180)])] }),
    'an answer, read by his act on a later one': () => card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [kept([reply('A2', NEW, 180, READ)])] }),
    'an answer, read by what he wrote after it': () => card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [kept([]), his(2, 170, { text: 'And the lid?', replies: [reply('A2', NEW, 160, READ)] })] }),
    'an answer a newer one took the place of': () => card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [kept([reply('A2', NEW, 180, { acted: { at: at(170), how: 'done', in: at(171) } }), reply('A3', 'The lid is on.', 171)])] }),
    'an answer, read by a later act, beside a Request that waits on him': () => card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [kept([reply('A2', NEW, 180, READ)]), his(3, 100, { req: 2, round: 'B', text: 'And the lid?', replies: [reply('B1', 'The lid is on.', 90)] })] }),
  }
  // Its box was one of its own; as each answer to a press said since, it is now in the Request he pressed on, at its time there.
  const PRESSED: Record<string, [Raw, string]> = {
    'marked read': [press({ readAt: at(130) }), ''], 'with no status: read by an old rule, it says so': [press(), ' \u00b7 Acknowledged'],
  }
  /** The card before the step and after it, folded and opened whole, in view `v`. */
  const looks = async (v: View, t: Raw) => {
    const look = async () => { await clear(); await new Promise((r) => { setTimeout(r, 0) }); /* what a card was drawn as goes a tick after it */ view = v; await draw(); const folded = words(host); await openAll(); return { folded, open: words(host), says: drawn().map(words), status: (await served()).status5.thread } }
    await wipe(); await put(t)
    const before = await look(), dry = await runOneShape({ dryRun: true, step: 'old_texts' })
    expect(dry.texts).toMatchObject({ put: { count: 1 }, left: { count: 0 } })
    await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' })
    return { before, after: await look() }
  }
  const WHOLE: View[] = ['list', 'by conversation', 'above a chat, opened whole']
  it.each(Object.keys(SHAPES))('%s: every word, time and status of the card as before', async (name) => {
    for (const v of WHOLE) { const { before, after } = await looks(v, SHAPES[name]!()); expect(after).toEqual(before) }
  }, 60_000)
  it.each(Object.keys(PRESSED))('an answer under a press of his, %s', async (name) => {
    const [m, more] = PRESSED[name]!, t = card({ opener: post({ replies: [reply('A1', POST, 300, { from: 'opener', ...READ })] }), messages: [his(1, 200, { replies: [reply('A2', NEW, 180, READ)] }), m] })
    for (const v of WHOLE) {
      const { before, after } = await looks(v, t)
      expect([after.status, after.says]).toEqual([before.status, before.says.map((x) => (x.startsWith(OLD) ? `${x}${more}` : x))])
      // A card that is done is one folded row in the list by conversation.
      if (v !== 'by conversation') expect(before.says.some((x) => x.startsWith(OLD))).toBe(true)
    }
  }, 60_000)
})
