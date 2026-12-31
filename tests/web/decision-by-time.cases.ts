/**
 * The made-up cards of the decision tests and the page that draws them: decision-by-time.test.ts asks each what stands where in the
 * List, time-every-message.test.ts asks that nothing the store holds is nowhere in the two ways of Time.
 *
 * The real store writes each card, step by step, a minute apart and more; the real page draws it, on a DOM. Every text says the
 * minute it was said at ("w12"), so what stands where is read off the page. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'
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
import { act, createElement, Fragment } from '../../web/node_modules/react/index.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-by-time'))
/** The page's switches of daily use. */
export const flags: Record<string, boolean> = {}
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
  g.CSS = { escape: (x: string) => x.replace(/[^\w-]/g, '\\$&') }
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
export const { status5Of } = await import('../../src/core/org/thread-status5.js')
export const { messageStatus, statusItemsOf } = await import('../../src/core/org/thread-status5.js')
const { newestWords } = await import('../../src/core/org/thread-one-wording')
const { _forgetNumberMarks } = await import('../../src/core/org/thread-numbers.js')
const { _resetThreadsBackendForTesting } = await import('../../src/core/org/threads-backend.js')
export const store = await import('../../src/core/org/threads-store.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ByTimeContext, InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
export const { clock } = await import('../../web/src/components/org/thread-card-text')
const { drawsOther: drawingDrawsOther, useDrawingOf } = await import('../../web/src/components/org/drawn-open')
let drawing = ''
/** Asked of the card's drawing in this list. */
export const drawsOther = (_id: string): boolean => drawingDrawsOther(drawing)
const Reads = ({ id }: { id: string }) => { drawing = useDrawingOf(id); return null }
const { setAnswerBeforeAsk } = await import('../../src/core/org/answer-before-ask-switch.js')
const { setChoiceReads } = await import('../../src/core/org/choice-reads-switch.js')
await import('../../web/src/components/org/reads-nothing-switch')
await import('../../web/src/components/org/holding-ack-switch')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
export type Row = import('../../web/src/api/org-threads').OrgThread

export const T0 = Date.now() - 10 * 60 * 60_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
export let NODE = '', n = 0, id = ''
const by = () => `task:${NODE}` as const
/** Now is minute `min` of the made-up day. */
export const go = (min: number) => vi.setSystemTime(T0 + min * 60_000)
const OPTIONS = [{ id: 'yes', label: 'Take the bench away', recommended: true as const }, { id: 'no', label: 'Leave the bench' }]
export const PICK = OPTIONS[1]!
const needs = (min: number, more: object = {}) => ({ state: 'needs', ask: `Which bench goes, w${min}?`, reply: `It stands in the way of the path, w${min}.`, options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench', ...more })
const TITLES = new Map<string, string>()

/** His words, at minute `min`: on the card, or the first of it. */
export async function he(min: number, asks?: string): Promise<void> {
  go(min)
  const r = await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: `Please look at the path, w${min}.`, inChat: true, ...(id ? { threadId: id } : {}), key: `qm-${n}-${min}` }))!.commit({ told: false } as never) as unknown as { thread?: { id: string } }
  if (!id) id = (await store.readThreads(NODE)).threads[0]!.id
  void r
  if (asks) TITLES.set((await store.readThreads(NODE)).threads.find((t) => t.id === id)!.messages.at(-1)!.id, asks)
}
const THANKS = 'Ok, thanks, w'
/** His thanks at minute `min` (`re`: typed in that box), which `mark` marks as an agent does: it asks nothing. */
export async function thanks(min: number, re?: string): Promise<void> {
  go(min)
  await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: `${THANKS}${min}.`, inChat: true, ...(id ? { threadId: id } : {}), key: `qm-${n}-${min}`, ...(re ? { box: { re } } : {}) } as never))!.commit({ told: false } as never)
  if (!id) id = (await store.readThreads(NODE)).threads[0]!.id
}
export const mark = () => remade((t) => ({ ...t, messages: t.messages.map((m: any) => (m.text.startsWith(THANKS) ? { ...m, asksNothing: true } : m)) }))
export const says = async (min: number) => { go(min); await store.patchThread(NODE, id, { state: 'answered', reply: `The path is swept, w${min}.` } as never, by()) }
export const asks = async (min: number, more: object = {}) => { go(min); await store.patchThread(NODE, id, needs(min, { decision: 'same', ...more }) as never, by()) }

const LETTER = (min: number) => ({ id: 'lt-bench-1', task: NODE, subject: 'The old bench', detail: `Which bench goes, w${min}?`, preview: `Which bench goes, w${min}?`, createdAt: T0 + min * 60_000, options: OPTIONS })
/** Who opened the card, and what the decision is asked under; it is asked at minute 10. */
export const OPENS: Record<string, () => Promise<void>> = {
  'he wrote, asked under his message': async () => { await he(1, 'The path'); await asks(10) },
  'he wrote and was answered, asked under the answer': async () => { await he(1, 'The path'); await says(5); await asks(10) },
  'he wrote twice, asked after both': async () => { await he(1, 'The path'); await says(3); await he(5, 'The gate'); await says(7); await asks(10) },
  'the agent opened with a text, asked later': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; await asks(10) },
  'the agent opened with a text he read, asked later': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; go(3); await store.patchThread(NODE, id, { ack_answer: 'opener', ack_answer_at: at(1) } as never, 'human'); await asks(10) },
  'the agent opened with a text and the decision after it, in one go': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden and saw the bench, w10.', ...needs(10) } as never, by())).id },
  'the agent opened with a text, then he wrote, asked under his': async () => { go(1); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'I walked the garden, w1.', state: 'answered' } as never, by())).id; await he(5, 'The gate'); await asks(10) },
  'the agent opened with the decision itself': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: `It stands in the way of the path, w10.`, ...needs(10) } as never, by())).id },
  // A decision with no options takes only a typed answer. It must stand once, also after the agent writes on, and not again under the later text.
  'he wrote, asked under his message with nothing to pick': async () => { await he(1, 'The path'); await asks(10, { options: [] }) },
  'he wrote, asked by the words alone': async () => { await he(1, 'The path'); await asks(10, { options: [], ask: undefined, reply: 'The path is ready. Which bench goes, w10?' }) },
  'the agent opened with the decision, by its words alone': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'The path is ready. Which bench goes, w10?', state: 'needs', user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' } as never, by())).id },
  'the agent opened with the decision, nothing to pick': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: 'It stands in the way of the path, w10.', ...needs(10), options: [] } as never, by())).id },
  'the agent opened with the decision, no text beside it': async () => { go(10); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: `Which bench goes, w10?`, state: 'needs', options: OPTIONS, user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' } as never, by())).id },
  'a letter': async () => { go(10); id = letterThreadId('lt-bench-1'); await writeHeldThread(NODE, id, (cur) => openLetterThread(cur, { letter: LETTER(10), by: by(), at: at(10) } as never)) },
  'a Board choice': async () => { go(10); id = choiceThreadId('board-beds', 'bench'); await writeHeldThread(NODE, id, (cur) => openChoiceThread(cur, { choice: { board: 'board-beds', id: 'bench', task: NODE, title: 'Which bench goes, w10?', options: OPTIONS.map((o) => ({ value: o.id, label: o.label })) }, by: by(), at: at(10) } as never)) },
}
const HELD: Record<string, 'letter' | 'choice'> = { 'a letter': 'letter', 'a Board choice': 'choice' }
export async function answered(opens: string, words: string | null): Promise<void> {
  go(20)
  const held = HELD[opens]
  if (!held) { await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: words ?? PICK.label, inChat: true, threadId: id, key: `qm-${n}-a` }))!.commit({ told: false } as never); return }
  const min = at(20), now = Date.parse(min), answer = { option: words ? '' : PICK.id, ...(words ? { text: words } : { label: PICK.label }), at: min }
  const letter = { id: 'lt-bench-1', subject: 'The old bench', thread: words ? [{ from: 'human', text: words, at: now }] : [], ...(words ? {} : { answered: { actionId: PICK.id, label: PICK.label, at: now } }) } as never
  const [outcome, his] = held === 'choice' ? [choiceOutcome(answer as never), words ? choiceHisWords('board-beds', 'bench', answer as never, (x) => x) : undefined] : [letterOutcome(letter, 'withdrawn')!, letterHisWords(letter)]
  await writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, held, outcome, his, min); return r && { file: r.file, changed: 'settled' as const } })
}
/** `t` as the store would hold it otherwise: older shapes that its doors no longer write but a stored file can still hold. */
export const remade = async (as: (t: Record<string, any>) => Record<string, any>) => { const file = `${WALNUT_HOME}/org/threads/${NODE}.json`, f = JSON.parse(await fsp.readFile(file, 'utf8')); f.threads = f.threads.map((t: Record<string, any>) => (t.id === id ? as(t) : t)); await fsp.writeFile(file, JSON.stringify(f)) }
export const isAsk = (r: { kind: string }) => r.kind === 'ask'
Object.assign(OPENS, {
  // A question can be stored under words written after it was asked: here asked at w10, stored under the words of w12.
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
export const opened = async (min: number, more: object) => { go(min); id = (await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', ...more } as never, by())).id }
const POSTS: Record<string, () => Promise<void>> = {
  'opened with a question that is over': async () => { await opened(2, { text: 'Paint the fence, w2?', ...needs(2, { ask: 'Paint the fence, w2?', reply: 'Paint the fence, w2?' }) }); await asks(10, { decision: 'new', separate_reason: 'another matter' }) },
  'opened with a text': async () => { await opened(1, { text: 'I walked the garden, w1.', state: 'answered' }); await asks(10) },
  'opened with the decision': async () => opened(10, { text: 'It stands in the way of the path, w10.', ...needs(10) }),
}
export const MIXED: string[] = []
for (const [post, open] of Object.entries(POSTS)) for (const mix of MIXES) {
  if (post === 'opened with the decision' && mix.some(([, min]) => min < 10)) continue
  const name = `${post}, beside ${mix.map(([k, min]) => `${k} w${min}`).join(', ')}`
  MIXED.push(name)
  OPENS[name] = async () => {
    await open()
    await remade((t) => ({ ...t, opener: { ...t.opener, replies: [...(t.opener.replies ?? []), ...mix.map(([k, min]) => ({ name: `Z${min}`, at: at(min), filedAt: at(min), placed: true, id: `rp-${min}`, by: by(), ...KEPT[k]!(min) }))].sort((x: any, y: any) => x.at.localeCompare(y.at)) } }))
  }
}
export const BENCH = 'Which bench goes, w10?', GATE = 'Which gate goes, w14?'
/** Two Requests of his, each with a decision of its own (BENCH in the first, GATE in the second), and what he did: he answered the one or the other, then what came after it. */
export type Did = readonly [n: 1 | 2, how: 'by an option' | 'by his words', after: string]
export const DID: readonly Did[] = ([1, 2] as const).flatMap((k) => (['by an option', 'by his words'] as const).flatMap((how) => ['nothing', 'a reply', 'a new Request, answered'].map((after) => [k, how, after] as const)))
export async function twoAsked(did: Did | null): Promise<void> {
  await he(1, 'The path'); await asks(10); await he(12, 'The gate'); await says(13); await asks(14, { ask: GATE, decision: 'new', separate_reason: 'another matter' })
  // His words about the gate took nothing off the bench.
  await remade((t) => ({ ...t, messages: t.messages.map(({ took: _t, onQuestion: _q, chose: _c, sameAs: _s, ...m }: any) => ({ ...m, replies: (m.replies ?? []).map(({ acted, ...r }: any) => (r.ask === BENCH ? { ...r, undecided: true, keptOpen: at(12) } : { ...r, ...(acted ? { acted } : {}) })) })) }))
  if (did) await answerOne(did)
}
/** He answers one of the two, as a press in its box sends it. */
export async function answerOne(did: Did): Promise<void> {
  const kept = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!.messages as Array<{ id: string; replies?: Array<{ name: string; ask?: string; askId?: string }> }>
  const its = did[0] === 1 ? BENCH : GATE, m = kept.find((x) => x.replies?.some((r) => r.ask === its))!, ask = m.replies!.find((r) => r.ask === its)!
  go(20)
  await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: did[1] === 'by an option' ? PICK.label : 'Ask the neighbour first, w20.', inChat: true, threadId: id, key: `qm-${n}-a`, box: { re: m.id, replies: [ask.name] }, press: { ask: ask.askId!, ...(did[1] === 'by an option' ? { pick: PICK.label } : {}) } } as never))!.commit({ told: false } as never)
  await AFTER[did[2]]!()
}
/** What came of it, at minute 20. */
export const THEN: Record<string, (opens: string) => Promise<void>> = {
  'it waits': async () => {},
  'he picked': (o) => answered(o, null),
  'he typed': (o) => answered(o, 'Ask the neighbour first, w20.'),
  'a newer question took its place': () => asks(20, { ask: 'Which gate goes, w20?', decision: 'new', separate_reason: 'another matter' }),
  'called void': async () => { go(20); await store.patchThread(NODE, id, { state: 'answered', reply: 'The bed was sold, w20.', outdated: 'The bed was sold.' } as never, by()) },
  'he put it off': async () => { go(20); await store.patchThread(NODE, id, { snooze: at(5000) } as never, 'human') },
}
/** What came after that, from minute 30. */
export const AFTER: Record<string, () => Promise<void>> = {
  nothing: async () => {},
  'a reply': () => says(30),
  'his new words': () => he(30),
  'a new Request, answered': async () => { await he(30, 'The shed'); await says(40) },
}

export const read = async (): Promise<Row> => {
  const t = newestWords((await store.readThreads(NODE)).threads.find((x) => x.id === id)! as never) as unknown as Row
  const titled = { ...t, messages: t.messages.map((m) => (TITLES.has(m.id) ? { ...m, asks: TITLES.get(m.id) } : m)) }
  return { ...titled, status5: status5Of(titled as never, Date.now()) } as unknown as Row
}
/** The view that draws the card. */
export type Way = 'the List' | 'By thread' | 'By conversation'
let way: Way = 'the List', visit = newVisit()
export const drawnIn = (w: Way): void => { way = w }
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
export let host: HTMLElement
let list: ReturnType<typeof useAckStay>
function List({ t }: { t: Row }) {
  const owner = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
  list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, NODE)
  const drawn = list.state.threads!
  if (way === 'By conversation') return list.provide(createElement(ConversationList, { threads: drawn, root: { current: host }, handle: null, name: 'Garden', shared: new Set(), tasks: [owner], state: list.state, onFollowUp: async () => true, now: Date.now(), owner, toCard: () => {}, whole: () => null, onNeeds: () => {}, waiting: 0 } as never)) as never
  const cards = createElement('ul', { className: 'org-threads is-keys-below-list' }, drawn.map((x) => createElement(ThreadItem, { key: x.id, t: x, all: drawn, shared: new Set(), tasks: [owner], state: list.state, onFollowUp: async () => true, name: 'Garden', now: Date.now(), snoozed: false, owner, foldable: false, inList: true } as never)))
  return list.provide(createElement(Fragment, null, createElement(Reads, { id: String(t.id) }), way === 'By thread' ? createElement(InTimeContext.Provider, { value: visit }, createElement(ByTimeContext.Provider, { value: Date.now() }, cards)) : cards)) as never
}
const clear = async () => { if (root) await act(async () => { root!.unmount() }); root = null; document.body.innerHTML = ''; visit = newVisit(); await new Promise((r) => setTimeout(r, 0)) }
export async function draw(t: Row, anew = true): Promise<void> {
  if (anew) { await clear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
export const press = (on: Element) => act(async () => { on.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
/** Every line he can open, opened: what is folded stands in its place too. */
export async function openAll(): Promise<void> {
  for (let i = 0; i < (way === 'the List' ? 12 : 30); i++) {
    const shut = [...host.querySelectorAll('[data-testid^="thread-time-rest"][aria-expanded="false"], [data-testid="thread-time-handled-key"][aria-expanded="false"], [data-testid="thread-time-line"], [data-testid="org-thread-boxes"] [aria-expanded="false"], [data-testid="org-thread-handled"][aria-expanded="false"], [data-testid="org-thread-handled-list"] [aria-expanded="false"]')].filter((k) => k.getAttribute('data-testid') !== 'org-request-more' && !/Snooze|More for|menu/i.test(`${k.getAttribute('aria-label')} ${k.getAttribute('aria-haspopup')}`))
    if (!shut.length) return
    await press(shut[0]!)
  }
}
export const minutes = (s: string) => [...s.matchAll(/\bw(\d+)/g)].map((m) => Number(m[1]))

/** What the store keeps on the card that the page does not show. On a card he put aside a message asks nothing in words and keeps its key, so the key itself is looked for. `open`: each line on it is; else only what is his to read, which stands with its key. */
export function lost(t: Row, opened: boolean): string[] {
  const kept = statusItemsOf(t as never).map((x) => ({ x, r: (x as { reply?: { r: { text: string; ask?: string; kind: string } } }).reply?.r })).filter((k) => !!k.r)
  const flat = (x: string) => x.replace(/\s+/g, ''), shown = flat([...host.querySelectorAll('[data-testid="thread-time-item"], [data-testid="org-thread-title"], [data-testid="org-thread-tldr"], [data-testid="org-thread-boxes"], [data-testid="org-thread-handled-list"]')].map((e) => e.textContent ?? '').join('\n'))
  const mine = kept.filter(({ x }) => opened || messageStatus(x.item, Date.now()) === 'read').map(({ r }) => (r!.kind === 'ask' ? r!.ask ?? r!.text : r!.text.replace(/^You answered: /, '')))
  const keyed = opened ? '' : flat([...host.querySelectorAll('[data-testid="org-request-response"]')].filter((e) => e.getAttribute('data-each') === 'read' || !!e.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')).map((e) => e.textContent ?? '').join('\n'))
  if (!opened) for (const w of new Set(mine)) if (shown.includes(flat(w)) && !keyed.includes(flat(w))) return [`his to read, with no key: ${w}`]
  return [...new Set(mine)].filter((w) => w.split(/(?<=[.?]) /).some((x) => !shown.includes(flat(x)))).map((w) => `${opened ? 'nowhere on the card' : 'his to read, and not in sight'}: ${w}`)
}

beforeAll(() => { setReadsNothingRead(() => true); setAnswerBeforeAsk(true); setChoiceReads(true); vi.useFakeTimers({ toFake: ['Date'] }) })
afterAll(async () => { vi.useRealTimers(); setReadsNothingRead(() => false); setAnswerBeforeAsk(false); setChoiceReads(false); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
/** A card of its own, on an empty store. */
export const fresh = async (): Promise<void> => {
  drawnIn('the List')
  localStorage.clear()
  delete flags.threads_light_card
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
}
beforeEach(fresh)
afterEach(clear)

/** The card as he has it open: drawn as it waits, his answer held as he presses, and each thing that comes after drawn on it. */
export async function watched(opens: string, then: string, after: string): Promise<void> {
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

export const SHAPES = Object.keys(OPENS).flatMap((opens) => Object.keys(THEN).filter((then) => !(opens === 'a letter' && then === 'a newer question took its place')).flatMap((then) => Object.keys(AFTER).filter((after) => !MIXED.includes(opens) || after === 'nothing' || after === 'his new words').map((after) => [opens, then, after] as const))).filter((x) => !process.env.BYTIME_ONLY || x.join('; ').includes(process.env.BYTIME_ONLY))
