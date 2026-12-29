/**
 * A decision is a message (2026-12-29, the user, of a card an agent opened with a decision: "a decision is just a message; it
 * should always sort by time"): whoever opened the card and whatever came of the decision, it stands in a Request, in its place by
 * time among all that was said there, and the Requests stand by the time of their first message. No exception.
 *
 * The real store writes each card, step by step, a minute apart and more; the real card draws it, on a DOM. Every text says the
 * minute it was said at ("w12"), so what stands where is read off the page. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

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
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-by-time'))
/** The page's switches of daily use. */
const flags: Record<string, boolean> = {}
const on = (k: string) => !!flags[k]
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: on, experimentalOn: on, experimentOnAt: (k: string) => (on(k) ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
const inbox: { letters: unknown[] } = { letters: [] }
vi.mock('../../web/src/components/inbox/letter-store', () => ({ getLetterSnapshot: () => inbox, loadLetters: async () => {}, subscribeLetters: () => () => {}, patchLetter: () => {} }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}

const { WALNUT_HOME } = await import('../../src/constants.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { choiceHisWords, choiceOutcome, choiceThreadId, openChoiceThread } = await import('../../src/core/org/choice-thread-model.js')
const { settleHeldInWords } = await import('../../src/core/org/held-his-words.js')
const { writeHeldThread } = await import('../../src/core/org/held-threads.js')
const { letterThreadId, openLetterThread } = await import('../../src/core/org/letter-thread-model.js')
const { letterHisWords, letterOutcome } = await import('../../src/core/human-inbox/letter-threads.js')
const { prepareThreadCapture } = await import('../../src/core/org/thread-capture.js')
const { status5Of } = await import('../../src/core/org/thread-status5.js')
const { messageStatus, statusItemsOf } = await import('../../src/core/org/thread-status5.js')
const { newestWords } = await import('../../src/core/org/thread-one-wording')
const { _forgetNumberMarks } = await import('../../src/core/org/thread-numbers.js')
const { _resetThreadsBackendForTesting } = await import('../../src/core/org/threads-backend.js')
const store = await import('../../src/core/org/threads-store.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { clock } = await import('../../web/src/components/org/thread-card-text')
const { drawsOther } = await import('../../web/src/components/org/drawn-open')
const { setAnswerBeforeAsk } = await import('../../src/core/org/answer-before-ask-switch.js')
const { setChoiceReads } = await import('../../src/core/org/choice-reads-switch.js')
await import('../../web/src/components/org/reads-nothing-switch')
await import('../../web/src/components/org/holding-ack-switch')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
type Row = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.now() - 10 * 60 * 60_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
let NODE = '', n = 0, id = ''
const by = () => `task:${NODE}` as const
/** Now is minute `min` of the made-up day. */
const go = (min: number) => vi.setSystemTime(T0 + min * 60_000)
const OPTIONS = [{ id: 'yes', label: 'Take the bench away', recommended: true as const }, { id: 'no', label: 'Leave the bench' }]
const PICK = OPTIONS[1]!
const needs = (min: number, more: object = {}) => ({ state: 'needs', ask: `Which bench goes, w${min}?`, reply: `It stands in the way of the path, w${min}.`, options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench', ...more })
const TITLES = new Map<string, string>()

/** His words, at minute `min`: on the card, or the first of it. */
async function he(min: number, asks?: string): Promise<void> {
  go(min)
  const r = await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: `Please look at the path, w${min}.`, inChat: true, ...(id ? { threadId: id } : {}), key: `qm-${n}-${min}` }))!.commit({ told: false } as never) as unknown as { thread?: { id: string } }
  if (!id) id = (await store.readThreads(NODE)).threads[0]!.id
  void r
  if (asks) TITLES.set((await store.readThreads(NODE)).threads.find((t) => t.id === id)!.messages.at(-1)!.id, asks)
}
const says = async (min: number) => { go(min); await store.patchThread(NODE, id, { state: 'answered', reply: `The path is swept, w${min}.` } as never, by()) }
const asks = async (min: number, more: object = {}) => { go(min); await store.patchThread(NODE, id, needs(min, { decision: 'same', ...more }) as never, by()) }

const LETTER = (min: number) => ({ id: 'lt-bench-1', task: NODE, subject: 'The old bench', detail: `Which bench goes, w${min}?`, preview: `Which bench goes, w${min}?`, createdAt: T0 + min * 60_000, options: OPTIONS })
/** Who opened the card, and what the decision is asked under; it is asked at minute 10. */
const OPENS: Record<string, () => Promise<void>> = {
  'he wrote, asked under his message': async () => { await he(1, 'The path'); await asks(10) },
  'he wrote and was answered, asked under the answer': async () => { await he(1, 'The path'); await says(5); await asks(10) },
  'he wrote twice, asked after both': async () => { await he(1, 'The path'); await says(3); await he(5, 'The gate'); await says(7); await asks(10) },
  'the agent opened with a text, asked later': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; await asks(10) },
  'the agent opened with a text he read, asked later': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; go(3); await store.patchThread(NODE, id, { ack_answer: 'opener', ack_answer_at: at(1) } as never, 'human'); await asks(10) },
  'the agent opened with a text and the decision after it, in one go': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden and saw the bench, w10.', ...needs(10) } as never, by())).id },
  'the agent opened with a text, then he wrote, asked under his': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; await he(5, 'The gate'); await asks(10) },
  'the agent opened with the decision itself': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: `It stands in the way of the path, w10.`, ...needs(10) } as never, by())).id },
  // 2026-12-29: one he can only type an answer to stood twice once the agent wrote on, the second time under what it wrote.
  'he wrote, asked under his message with nothing to pick': async () => { await he(1, 'The path'); await asks(10, { options: [] }) },
  'he wrote, asked by the words alone': async () => { await he(1, 'The path'); await asks(10, { options: [], ask: undefined, reply: 'The path is ready. Which bench goes, w10?' }) },
  'the agent opened with the decision, by its words alone': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'The path is ready. Which bench goes, w10?', state: 'needs', user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' } as never, by())).id },
  'the agent opened with the decision, nothing to pick': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'It stands in the way of the path, w10.', ...needs(10), options: [] } as never, by())).id },
  'the agent opened with the decision, no text beside it': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: `Which bench goes, w10?`, state: 'needs', options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' } as never, by())).id },
  'a letter': async () => { go(10); id = letterThreadId('lt-bench-1'); await writeHeldThread(NODE, id, (cur) => openLetterThread(cur, { letter: LETTER(10), by: by(), at: at(10) } as never)) },
  'a Board choice': async () => { go(10); id = choiceThreadId('board-beds', 'bench'); await writeHeldThread(NODE, id, (cur) => openChoiceThread(cur, { choice: { board: 'board-beds', id: 'bench', task: NODE, title: 'Which bench goes, w10?', options: OPTIONS.map((o) => ({ value: o.id, label: o.label })) }, by: by(), at: at(10) } as never)) },
}
const HELD: Record<string, 'letter' | 'choice'> = { 'a letter': 'letter', 'a Board choice': 'choice' }
async function answered(opens: string, words: string | null): Promise<void> {
  go(20)
  const held = HELD[opens]
  if (!held) { await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: words ?? PICK.label, inChat: true, threadId: id, key: `qm-${n}-a` }))!.commit({ told: false } as never); return }
  const min = at(20), now = Date.parse(min), answer = { option: words ? '' : PICK.id, ...(words ? { text: words } : { label: PICK.label }), at: min }
  const letter = { id: 'lt-bench-1', subject: 'The old bench', thread: words ? [{ from: 'human', text: words, at: now }] : [], ...(words ? {} : { answered: { actionId: PICK.id, label: PICK.label, at: now } }) } as never
  const [outcome, his] = held === 'choice' ? [choiceOutcome(answer as never), words ? choiceHisWords('board-beds', 'bench', answer as never, (x) => x) : undefined] : [letterOutcome(letter, 'withdrawn')!, letterHisWords(letter)]
  await writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, held, outcome, his, min); return r && { file: r.file, changed: 'settled' as const } })
}
/** `t` as the store would hold it otherwise: shapes counted on real cards that its doors no longer write. */
const remade = async (as: (t: Record<string, any>) => Record<string, any>) => { const file = `${WALNUT_HOME}/org/threads/${NODE}.json`, f = JSON.parse(await fsp.readFile(file, 'utf8')); f.threads = f.threads.map((t: Record<string, any>) => (t.id === id ? as(t) : t)); await fsp.writeFile(file, JSON.stringify(f)) }
const isAsk = (r: { kind: string }) => r.kind === 'ask'
Object.assign(OPENS, {
  // 2026-12-29, his own card: asked at 1:25, stored under what he wrote at 1:27.
  'stored under words he wrote after it was asked': async () => {
    await he(1, 'The path'); await says(5); await asks(10); await he(12, 'The gate')
    await remade((t) => { const ask = t.messages.flatMap((m: any) => m.replies ?? []).find(isAsk), back = { ...ask }; delete back.acted; delete back.undecided; delete back.keptOpen
      return { ...t, state: 'needs', ask: ask.ask, askId: ask.askId, needsAt: ask.at, options: OPTIONS, messages: t.messages.map((m: any, i: number) => { const { took: _t, onQuestion: _q, chose: _c, ...rest } = m; return { ...rest, replies: [...(m.replies ?? []).filter((r: any) => !isAsk(r)), ...(i === t.messages.length - 1 ? [back] : [])] } }) } })
  },
  'stored under his first words, which came after it': async () => {
    await he(12, 'The gate'); await asks(13)
    await remade((t) => ({ ...t, needsAt: at(10), reply: 'It stands in the way of the path, w10.', replyAt: at(10), ask: 'Which bench goes, w10?', messages: t.messages.map((m: any) => ({ ...m, ...(m.answer ? { answer: { ...m.answer, at: at(10), text: 'It stands in the way of the path, w10.' } } : {}), replies: (m.replies ?? []).map((r: any) => (isAsk(r) ? { ...r, at: at(10), filedAt: at(10), ask: 'Which bench goes, w10?', text: 'It stands in the way of the path, w10.' } : r)) })) }))
  },
  'held by no message: no first post, his words, asked by the thread alone': async () => {
    await he(1, 'The path'); await says(3); await he(5, 'The gate'); await says(7); await asks(10)
    await remade((t) => ({ ...t, messages: t.messages.map((m: any) => ({ ...m, replies: (m.replies ?? []).filter((r: any) => !isAsk(r)) })) }))
  },
})
/** What else the first post keeps, as the store files it: a question that is over, an update to read, a word on the way, an answer he acknowledged. */
const KEPT: Record<string, (min: number) => object> = {
  ended: (min) => ({ kind: 'ask', from: 'ask', text: `The hedge is high, w${min}.`, ask: `Trim the hedge, w${min}?`, askId: `ask-hedge-${min}`, options: ['Trim it', 'Leave it'], choices: [{ id: 'o1', label: 'Trim it' }, { id: 'o2', label: 'Leave it' }], acted: { at: at(min + 0.5), how: 'done' } }),
  unread: (min) => ({ kind: 'update', from: 'summary', text: `The gate has a new lock, w${min}.` }),
  told: (min) => ({ kind: 'update', from: 'summary', text: `On my way to the shed, w${min}.`, told: true, said: true }),
  read: (min) => ({ kind: 'answer', from: 'answer', text: `The well is clean, w${min}.`, acted: { at: at(min + 0.5), how: 'ack' } }),
}
/** Up to three of those in every mix, all before the decision (minutes 4 to 6), all after it (12 to 14), or on both sides. */
const MIXES = (() => {
  const kinds = Object.keys(KEPT), of = (k: number): string[][] => (k === 0 ? [[]] : of(k - 1).flatMap((xs) => kinds.slice(xs.length ? kinds.indexOf(xs.at(-1)!) + 1 : 0).map((x) => [...xs, x])))
  return [1, 2, 3].flatMap(of).flatMap((xs) => [xs.map((x, i) => [x, 4 + i] as const), xs.map((x, i) => [x, 12 + i] as const), ...(xs.length > 1 ? [xs.map((x, i) => [x, i % 2 ? 12 + i : 4 + i] as const)] : [])])
})()
const opened = async (min: number, more: object) => { go(min); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', ...more } as never, by())).id }
const POSTS: Record<string, () => Promise<void>> = {
  'opened with a question that is over': async () => { await opened(2, { text: 'Paint the fence, w2?', ...needs(2, { ask: 'Paint the fence, w2?', reply: 'Paint the fence, w2?' }) }); await asks(10, { decision: 'new', separate_reason: 'another matter' }) },
  'opened with a text': async () => { await opened(1, { text: 'I walked the garden, w1.', state: 'answered' }); await asks(10) },
  'opened with the decision': async () => opened(10, { text: 'It stands in the way of the path, w10.', ...needs(10) }),
}
const MIXED: string[] = []
for (const [post, open] of Object.entries(POSTS)) for (const mix of MIXES) {
  if (post === 'opened with the decision' && mix.some(([, min]) => min < 10)) continue
  const name = `${post}, beside ${mix.map(([k, min]) => `${k} w${min}`).join(', ')}`
  MIXED.push(name)
  OPENS[name] = async () => {
    await open()
    await remade((t) => ({ ...t, opener: { ...t.opener, replies: [...(t.opener.replies ?? []), ...mix.map(([k, min]) => ({ name: `Z${min}`, at: at(min), filedAt: at(min), placed: true, id: `rp-${min}`, by: by(), ...KEPT[k]!(min) }))].sort((x: any, y: any) => x.at.localeCompare(y.at)) } }))
  }
}
/** What came of it, at minute 20. */
const THEN: Record<string, (opens: string) => Promise<void>> = {
  'it waits': async () => {},
  'he picked': (o) => answered(o, null),
  'he typed': (o) => answered(o, 'Ask the neighbour first, w20.'),
  'a newer question took its place': () => asks(20, { ask: 'Which gate goes, w20?', decision: 'new', separate_reason: 'another matter' }),
  'called void': async () => { go(20); await store.patchThread(NODE, id, { state: 'answered', reply: 'The bed was sold, w20.', outdated: 'The bed was sold.' } as never, by()) },
  'he put it off': async () => { go(20); await store.patchThread(NODE, id, { snooze: at(5000) } as never, 'human') },
}
/** What came after that, from minute 30. */
const AFTER: Record<string, () => Promise<void>> = {
  nothing: async () => {},
  'a reply': () => says(30),
  'his new words': () => he(30),
  'a new Request, answered': async () => { await he(30, 'The shed'); await says(40) },
}

const read = async (): Promise<Row> => {
  const t = newestWords((await store.readThreads(NODE)).threads.find((x) => x.id === id)! as never) as unknown as Row
  const titled = { ...t, messages: t.messages.map((m) => (TITLES.has(m.id) ? { ...m, asks: TITLES.get(m.id) } : m)) }
  return { ...titled, status5: status5Of(titled as never, Date.now()) } as unknown as Row
}
let root: { render: (n: unknown) => void; unmount: () => void } | null = null, host: HTMLElement
let list: ReturnType<typeof useAckStay>
function List({ t }: { t: Row }) {
  const owner = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
  list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, NODE)
  const drawn = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, drawn.map((x) => createElement(ThreadItem, { key: x.id, t: x, all: drawn, shared: new Set(), tasks: [owner], state: list.state, onFollowUp: async () => true, name: 'Garden', now: Date.now(), snoozed: false, owner, foldable: false, inList: true } as never)))) as never
}
const clear = async () => { if (root) await act(async () => { root!.unmount() }); root = null; document.body.innerHTML = ''; await new Promise((r) => setTimeout(r, 0)) }
async function draw(t: Row, anew = true): Promise<void> {
  if (anew) { await clear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
/** Every line he can open, opened: what is folded stands in its place too. */
async function openAll(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const shut = [...host.querySelectorAll('[data-testid="org-thread-boxes"] [aria-expanded="false"], [data-testid="org-thread-handled"][aria-expanded="false"], [data-testid="org-thread-handled-list"] [aria-expanded="false"]')].filter((k) => k.getAttribute('data-testid') !== 'org-request-more' && !/Snooze|More for|menu/i.test(`${k.getAttribute('aria-label')} ${k.getAttribute('aria-haspopup')}`))
    if (!shut.length) return
    await act(async () => { shut[0]!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  }
}
const minutes = (s: string) => [...s.matchAll(/\bw(\d+)/g)].map((m) => Number(m[1]))
/** The card's boxes in order: the Request each is, and the minute of every thing said in it, as it stands. */
const stands = (of = '[data-testid="org-thread-boxes"] > ol:not([data-testid="org-thread-handled-list"]) > li') => [...host.querySelectorAll(of)].map((li) => {
  // The name of an open line says again what stands under it. What he typed in a question's own field stands in that field till the card is drawn anew: it is that question's.
  const own = li.cloneNode(true) as Element
  for (const key of [...own.querySelectorAll('[data-testid="org-request-read"][aria-expanded="true"], [data-testid="org-thread-decision-answer"]')]) key.remove()
  const said = (e: Element) => minutes(e.textContent ?? '').filter((m, i, all) => m !== all[i - 1]), all = said(own), text = own.textContent ?? ''
  // What he handled on both sides of a decision is one line, over it (RequestCard.tsx handledRuns): opened, what is in it is by time, and so is the rest.
  const lines = [...own.querySelectorAll('.org-request-fold')].map((e) => { const its = said(e); e.remove(); return its })
  return { request: li.getAttribute('data-request'), n: li.getAttribute('data-n'), said: all, rows: [said(own), ...lines], text }
})
/** What breaks the rule on the card as it is drawn; none: []. `times`: every line on it is open, so each says when; `waits`: a decision waits on it. */
function breaks(times: boolean, waits = false): string[] {
  const out: string[] = [], boxes = stands(), now = Date.now()
  const options = [...host.querySelectorAll('[data-testid="org-answer-option"]')]
  for (const o of options) if (!o.closest('[data-request]')) { out.push('the decision is in no Request'); break }
  for (const b of [...boxes, ...stands('[data-testid="org-thread-handled-list"] > li')]) {
    if (!b.request) out.push(`a box in no Request: ${b.said}`)
    if (b.rows.some((row) => row.some((m, i) => i > 0 && m < row[i - 1]!))) out.push(`out of order in a Request: ${b.said}`)
    if (times) for (const m of new Set(b.said)) if (!b.text.includes(clock(at(m), now))) out.push(`no time for w${m}`)
  }
  const all = boxes.map((b) => b.text).join('\n')
  for (const q of ['Which bench goes, w10?', 'Which gate goes, w20?']) if (all.split(q).length > 2) out.push(`said ${all.split(q).length - 1} times: ${q}`)
  if (waits && !host.querySelector('[data-request] [data-kind="decision"] :is(textarea, [data-testid="org-answer-option"])')) out.push('the decision has no field')
  const first = boxes.filter((b) => b.said.length).map((b) => Math.min(...b.said))
  if (times && first.some((m, i) => i > 0 && m < first[i - 1]!)) out.push(`the Requests out of order: ${boxes.map((b) => `[${b.said}]`).join(' ')}`)
  return out
}

/** What the store keeps on the card that the page does not show. On a card he put aside a message asks nothing in words and keeps its key, so the key itself is looked for. `open`: each line on it is; else only what is his to read, which stands with its key. */
function lost(t: Row, opened: boolean): string[] {
  const kept = statusItemsOf(t as never).map((x) => ({ x, r: (x as { reply?: { r: { text: string; ask?: string; kind: string } } }).reply?.r })).filter((k) => !!k.r)
  const flat = (x: string) => x.replace(/\s+/g, ''), shown = flat([...host.querySelectorAll('[data-testid="org-thread-title"], [data-testid="org-thread-tldr"], [data-testid="org-thread-boxes"], [data-testid="org-thread-handled-list"]')].map((e) => e.textContent ?? '').join('\n'))
  const mine = kept.filter(({ x }) => opened || messageStatus(x.item, Date.now()) === 'read').map(({ r }) => (r!.kind === 'ask' ? r!.ask ?? r!.text : r!.text.replace(/^You answered: /, '')))
  const keyed = opened ? '' : flat([...host.querySelectorAll('[data-testid="org-request-response"]')].filter((e) => e.getAttribute('data-each') === 'read' || !!e.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')).map((e) => e.textContent ?? '').join('\n'))
  if (!opened) for (const w of new Set(mine)) if (shown.includes(flat(w)) && !keyed.includes(flat(w))) return [`his to read, with no key: ${w}`]
  return [...new Set(mine)].filter((w) => w.split(/(?<=[.?]) /).some((x) => !shown.includes(flat(x)))).map((w) => `${opened ? 'nowhere on the card' : 'his to read, and not in sight'}: ${w}`)
}

/** The minutes said in the open in each Request, no line of what he handled among them: what such a line says of him is not his words. */
const inSight = (): Set<number> => new Set([...host.querySelectorAll('[data-testid="org-thread-boxes"] [data-request]:not([data-folded])')].flatMap((li) => {
  const own = li.cloneNode(true) as Element
  for (const line of [...own.querySelectorAll('[data-testid="org-request-read"]')]) line.remove()
  return minutes(own.textContent ?? '')
}))
/**
 * His own words fold with what he handled, but where the message right before or right after them, in their Request, is not handled yet (2026-12-29:
 * his typed answer was in the line, and the reply to it, unread, stood alone). Asked with every line open; `seen`: what stood in the open before.
 */
function hidden(t: Row, seen: ReadonlySet<number>): string[] {
  const his = new Set((t.messages as Array<{ text: string }>).flatMap((m) => minutes(m.text)))
  const open = new Set(statusItemsOf(t as never).filter((x) => ['read', 'decide'].includes(messageStatus(x.item, Date.now()) as string)).flatMap((x) => { const r = (x as { reply?: { r: { text: string; ask?: string } } }).reply?.r; return minutes(`${r?.text ?? ''} ${r?.ask ?? ''}`) }))
  return stands().flatMap(({ said }) => { const by = [...new Set(said)].sort((a, b) => a - b); return by.filter((m, i) => his.has(m) && !seen.has(m) && (open.has(by[i - 1]!) || open.has(by[i + 1]!))) }).map((m) => `his words in a line, beside what he has not handled: w${m}`)
}

beforeAll(() => { setReadsNothingRead(() => true); setAnswerBeforeAsk(true); setChoiceReads(true); vi.useFakeTimers({ toFake: ['Date'] }) })
afterAll(async () => { vi.useRealTimers(); setReadsNothingRead(() => false); setAnswerBeforeAsk(false); setChoiceReads(false); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
beforeEach(async () => {
  localStorage.clear()
  TITLES.clear()
  Object.assign(flags, Object.fromEntries(['threads', 'threads_card_boxes', 'threads_box_input', 'threads_one_card', 'threads_conversation_status', 'threads_requests', 'threads_ack_stays', 'threads_ack_clear',
    'threads_keys_below', 'threads_request_response', 'threads_time_view', 'threads_choice_reads_box', 'threads_holding_ack', 'threads_leave_at_once', 'brief_off', 'letters_as_threads', 'ask_threads', 'threads_answer_before_ask'].map((k) => [k, true])))
  NODE = `node-bench-${++n}`; id = ''
  go(0)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: false, brief_off: true, letters_as_threads: true } } as never)
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks()
  await refreshPromptInputs()
  inbox.letters = [{ id: 'lt-bench-1', type: 'action_required', createdAt: T0, sender: { taskId: NODE }, actions: OPTIONS, thread: [] }]
})
afterEach(clear)

/** The card as he has it open: drawn as it waits, his answer held as he presses, and each thing that comes after drawn on it. */
async function watched(opens: string, then: string, after: string): Promise<void> {
  await OPENS[opens]!()
  await draw(await read())
  const how = then === 'he picked' ? 'choice' : then === 'he typed' ? 'reply' : null
  let settle: ((ok?: boolean) => void) | undefined
  if (how) { go(20); await act(async () => { settle = list.state.hold!(id, HELD[opens] ? 'answer' : how, how === 'choice' ? PICK.label : 'Ask the neighbour first, w20.') }) }
  await THEN[then]!(opens)
  if (settle) await act(async () => { settle!(true) })
  await draw(await read(), false)
  await AFTER[after]!()
  go(60)
  await draw(await read(), false)
}

const SHAPES = Object.keys(OPENS).flatMap((opens) => Object.keys(THEN).filter((then) => !(opens === 'a letter' && then === 'a newer question took its place')).flatMap((then) => Object.keys(AFTER).filter((after) => !MIXED.includes(opens) || after === 'nothing' || after === 'his new words').map((after) => [opens, then, after] as const))).filter((x) => !process.env.BYTIME_ONLY || x.join('; ').includes(process.env.BYTIME_ONLY))
// A part of the shapes once, each in one of the four ways in turn. BYTIME=1: all of them, in all four ways, those beside other words under the first post in one way each.
const WAYS = [['the card', 'loaded'], ['the lighter card', 'kept open'], ['the card', 'kept open'], ['the lighter card', 'loaded']] as const
for (const [w, [look, open]] of WAYS.entries()) describe(`${look}, ${open}`, () => {
  it.each(SHAPES.filter(([opens], i) => (MIXED.includes(opens) ? (!!process.env.BYTIME || i % 11 === 0) && (i + Math.floor(i / 12)) % 4 === w : !!process.env.BYTIME || i % 2 === Math.floor(i / 8) % 2 && ((i >> 1) + (i >> 3)) % 4 === w)))('%s; %s; %s', async (opens, then, after) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    if (open === 'kept open') await watched(opens, then, after)
    else { await OPENS[opens]!(); await THEN[then]!(opens); await AFTER[after]!(); go(60); await draw(await read()) }
    const waits = (then === 'it waits' || then === 'he put it off') && (after === 'nothing' || after === 'a reply'), shut = breaks(false, waits), name = `${look}, ${open}; ${opens}; ${then}; ${after}`
    if (process.env.BYTIME_HTML?.split('|').includes(name)) console.log(`HTML\t${name}\t${host.innerHTML.replace(/\n/g, ' ')}\nJSON\t${JSON.stringify(await read())}`)
    const t = await read(), gone = lost(t, false)
    const before = stands().map((b) => `${b.request ? '' : 'OUT'}[${b.said}]`).join(' '), seen = inSight()
    await openAll()
    if (process.env.BYTIME_HTML?.split('|').includes(name)) console.log(`OPEN\t${name}\t${host.innerHTML.replace(/\n/g, ' ')}`)
    const broken = [...new Set([...shut, ...gone, ...breaks(true, waits), ...lost(t, true), ...(open === 'loaded' ? hidden(t, seen) : [])])]
    if (process.env.BYTIME) console.log(`SHAPE\t${look}, ${open}\t${opens}\t${then}\t${after}\t${before}\t${stands().map((b) => `${b.request ? '' : 'OUT'}[${b.said}]`).join(' ')}\t${JSON.stringify(broken)}`)
    expect(broken).toEqual([])
  })
})

// 2026-12-29, a tester: he answered one of two open decisions, each in a Request of its own; loaded again, the other stood in his answer's Request.
describe.each(['the card', 'the lighter card'] as const)('%s, two Requests with an open decision each', (look) => {
  const BENCH = 'Which bench goes, w10?', GATE = 'Which gate goes, w14?'
  it.each([null, ...[1, 2].flatMap((n) => (['by an option', 'by his words'] as const).flatMap((how) => ['nothing', 'a reply', 'a new Request, answered'].map((after) => [n, how, after] as const)))])('he answered: %s', async (did) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await he(1, 'The path'); await asks(10); await he(12, 'The gate'); await says(13); await asks(14, { ask: GATE, decision: 'new', separate_reason: 'another matter' })
    // His words about the gate took nothing off the bench.
    await remade((t) => ({ ...t, messages: t.messages.map(({ took: _t, onQuestion: _q, chose: _c, sameAs: _s, ...m }: any) => ({ ...m, replies: (m.replies ?? []).map(({ acted, ...r }: any) => (r.ask === BENCH ? { ...r, undecided: true, keptOpen: at(12) } : { ...r, ...(acted ? { acted } : {}) })) })) }))
    const home = (q: string) => [...host.querySelectorAll('[data-request]')].filter((r) => (r.textContent ?? '').includes(q)).map((r) => r.getAttribute('data-n'))
    if (did) {
      const kept = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!.messages as Array<{ id: string; replies?: Array<{ name: string; ask?: string; askId?: string }> }>
      const m = kept.find((x) => x.replies?.some((r) => r.ask === (did[0] === 1 ? BENCH : GATE)))!, ask = m.replies!.find((r) => r.ask === (did[0] === 1 ? BENCH : GATE))!
      go(20)
      await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: did[1] === 'by an option' ? PICK.label : 'Ask the neighbour first, w20.', inChat: true, threadId: id, key: `qm-${n}-a`, box: { re: m.id, replies: [ask.name] }, press: { ask: ask.askId!, ...(did[1] === 'by an option' ? { pick: PICK.label } : {}) } } as never))!.commit({ told: false } as never)
      await AFTER[did[2]]!()
    }
    go(60)
    const t = await read()
    await draw(t)
    if (process.env.BYTIME) console.log(`TWO\t${look}\t${did}\t${stands().map((b) => `[${b.said}]`).join(' ')}\t${home(BENCH)}\t${home(GATE)}\t${JSON.stringify(t)}`)
    const open = t.messages.flatMap((m: any) => (m.replies ?? []).filter((r: any) => isAsk(r) && !r.acted).map((r: any) => r.ask as string))
    const waits = [...host.querySelectorAll('[data-request]')].flatMap((r) => (r.querySelector('[data-testid="org-answer-option"]:not([disabled])') ? [[r.getAttribute('data-n'), [BENCH, GATE].find((q) => (r.textContent ?? '').includes(q))]] : []))
    const shut = [...breaks(false), ...lost(t, false)]
    if (process.env.BYTIME) console.log(`HT\t${look}\t${did}\t${host.innerHTML.replace(/\n/g, ' ')}`)
    await openAll()
    if (process.env.BYTIME) console.log(`TWO-OPEN\t${look}\t${did}\t${stands().map((b) => `${b.request}[${b.said}]`).join(' ')}\t${home(BENCH)}\t${home(GATE)}`)
    expect([...new Set([...shut, ...breaks(true), ...lost(t, true)])]).toEqual([])
    expect(waits).toEqual(open.map((q) => [q === BENCH ? '1' : '2', q]))
    expect([home(BENCH), home(GATE)]).toEqual([['1'], ['2']])
  })
})

// 2026-12-28, the user: his own words fold with what he handled, but where the message right beside them is not handled yet.
describe.each(['the card', 'the lighter card'] as const)('%s, his typed answer beside the reply to it', (look) => {
  const HIS = 'Ask the neighbour first, w20.', REPLY = 'The path is swept, w30.'
  /** How often his words, the reply and the question stand in the open, no line of what he handled among them. */
  const inOpen = () => {
    const own = host.querySelector('[data-testid="org-thread-boxes"]')!.cloneNode(true) as Element
    for (const line of [...own.querySelectorAll('[data-testid="org-request-read"]')]) line.remove()
    return [HIS, REPLY, 'Which bench goes, w10?'].map((words) => (own.textContent ?? '').split(words).length - 1)
  }
  it('stands while the reply is unread, the question in its line; read as he looks, nothing moves; the next drawing folds it', async () => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await he(1, 'The path'); await asks(10); await answered('', HIS); await says(30)
    go(60)
    await draw(await read())
    expect(inOpen(), 'unread, loaded anew').toEqual([1, 1, 0])
    expect(drawsOther(id), 'a new drawing is the same one').toBe(false)
    const under = (await read()).messages.find((m: any) => (m.replies ?? []).some((r: any) => r.text === REPLY))!.id
    await store.patchThread(NODE, id, { ack_answer: under, ack_answer_at: at(30) } as never, 'human')
    await draw(await read(), false)
    expect(inOpen(), 'read as he looks').toEqual([1, 1, 0])
    expect(drawsOther(id), 'a new drawing folds it').toBe(true)
    await draw(await read())
    expect(inOpen()[0], 'read, loaded anew').toBe(0)
  })
})

// 2026-12-29: his "ok, thanks", marked by an agent as asking nothing, headed a Request of its own, or stood in the one after it.
const THANKS = 'Ok, thanks, w'
/** His thanks at minute `min` (`re`: typed in that box), and whether an agent has marked it yet. */
async function thanks(min: number, re?: string): Promise<void> {
  go(min)
  await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: `${THANKS}${min}.`, inChat: true, ...(id ? { threadId: id } : {}), key: `qm-${n}-${min}`, ...(re ? { box: { re } } : {}) } as never))!.commit({ told: false } as never)
  if (!id) id = (await store.readThreads(NODE)).threads[0]!.id
}
const mark = () => remade((t) => ({ ...t, messages: t.messages.map((m: any) => (m.text.startsWith(THANKS) ? { ...m, asksNothing: true } : m)) }))
const post = async () => { await opened(1, { text: 'I walked the garden, w1.', state: 'answered' }) }
/** The minutes said in each Request, by its number, every line on it open: null where no agent titled it. */
const SAID: Record<string, { make: () => Promise<void>; is: Array<[string | null, number[]]> }> = {
  'after an answered Request': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8) }, is: [['1', [1, 5, 8]]] },
  'between two Requests': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5, 8]], ['2', [12, 13]]] },
  'twice': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await thanks(9); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5, 8, 9]], ['2', [12, 13]]] },
  'first of all': { make: async () => { await thanks(1); await he(5, 'The path'); await says(7) }, is: [['1', [1, 5, 7]]] },
  'after the first post of an agent': { make: async () => { await post(); await thanks(8); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 8]], ['2', [12, 13]]] },
  'on the first post, after a Request': { make: async () => { await post(); await he(5, 'The gate'); await says(7); await thanks(8, 'opener') }, is: [['1', [1, 8]], ['2', [5, 7]]] },
  'after the reply to a decision he answered': { make: async () => { await he(1, 'The path'); await asks(10); await answered('', 'Ask the neighbour first, w20.'); await says(30); await thanks(35); await he(40, 'The shed'); await says(42) }, is: [['1', [1, 10, 20, 30, 35]], ['2', [40, 42]]] },
  'with an answer under it': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await says(9); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5]], [null, [8, 9]], ['2', [12, 13]]] },
}
describe.each(['the card', 'the lighter card'] as const)('%s, his thanks that asks nothing', (look) => {
  it.each(Object.keys(SAID))('%s', async (name) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await SAID[name]!.make()
    go(60)
    await draw(await read())
    const order = () => stands().map((b) => b.said).join(' | '), was = order()
    await mark()
    await draw(await read(), false)
    expect(order(), 'marked as he looks: nothing moves').toBe(was)
    const t = await read()
    await draw(t)
    const seen = inSight(), shut = [...breaks(false), ...lost(t, false)]
    await openAll()
    expect([...new Set([...shut, ...breaks(true), ...lost(t, true), ...hidden(t, seen)])]).toEqual([])
    // One he is through with is at the card's foot.
    const rows = [...stands(), ...stands('[data-testid="org-thread-handled-list"] > li')].map((b) => [b.n, [...new Set(b.said)].sort((x, y) => x - y)] as const)
    expect(rows.sort((a, b) => a[1][0]! - b[1][0]!)).toEqual(SAID[name]!.is)
  })
})
