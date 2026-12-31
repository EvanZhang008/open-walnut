/**
 * Two answers in a row, and a question put in other words: the greyed boxes that were answered in stay while the thread is on screen,
 * and what comes after them is drawn once. One reply to two typed answers must not stand twice, each with its own Acknowledge; a
 * decision whose explanation is reworded must not fold to two lines with the same question. Uses the store's own writes, the list's
 * own hook and simulated presses; invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { fileMessage } = await import('../../src/core/org/threads-model')
const { withRequests } = await import('../../src/core/org/thread-requests-write')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const WORDS = 'The van is free on two days.', ASK = 'Which day does the van come?', DAYS = ['On Monday', 'On Friday']
const OWN = 'neither, ask the driver for Thursday', NEWS = 'It is arranged, and the gate stays open.'
const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_ack_every_card']

type Loose = any // eslint-disable-line @typescript-eslint/no-explicit-any -- the store's rows as a test writes them
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as Loose).Element
  g.HTMLElement = (dom.window as Loose).HTMLElement
  g.Node = (dom.window as Loose).Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  requestSwitches(true)
  for (const k of ON) flags[k] = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
})

let made = 0
/** One thread as the store writes it: `post`, the agent opened it with the question; else a human message comes first. */
class Thread {
  file: Loose
  marks: Loose = { req: 1, thread: 1 }
  asks = 0
  id = `th-0c1b2c3d${String(++made).padStart(4, '0')}`
  constructor(public post: boolean) {
    this.file = { version: 1, taskId: 'garden', threads: [] }
    const own = { id: this.id, title: 'Plant order', titled: true, createdAt: at(60), updatedAt: at(60) }
    if (!post) this.put({ ...own, state: 'new', by: 'human', messages: [{ id: 'tm-0c1b2c3d0001', at: at(60), text: 'What about the plant order?', via: 'chat' }] }, 60)
    else this.put({ ...own, ...this.question(50, ASK, WORDS), by: 'agent', createdAt: at(50), messages: [], opener: { text: WORDS, at: at(50), from: 'node', by: 'agent' } }, 50)
    if (!post) this.ask(50)
  }
  get t(): Loose { return this.file.threads[0] }
  put(t: Loose, min: number): void { const r = withRequests(this.file, { ...this.file, threads: [t] }, { node: 'garden', marks: this.marks, at: at(min) } as never) as Loose; this.file = r.file; this.marks = r.marks }
  question(min: number, ask: string, reply: string): Loose { return { state: 'needs', needsAt: at(min), ask, askId: `ask-0c1b2c3d${++this.asks}`, options: DAYS.map((label, i) => ({ id: `o${i + 1}`, label })), reply, replyAt: at(min), reply_by: 'agent', updatedAt: at(min) } }
  ask(min: number, ask = ASK, reply = WORDS): this { this.put({ ...this.t, ...this.question(min, ask, reply) }, min); return this }
  /** Answers the open question, as a press on its card sends it. */
  answers(text: string, min: number): this {
    const next = fileMessage(this.file, { text, via: 'follow-up', at: at(min), threadId: this.id, answers: { ask_id: this.t.askId }, ...(DAYS.includes(text.split('\n')[0]!) ? { chose: true } : {}) } as never) as Loose
    this.put(next.file.threads[0], min)
    return this
  }
  /** The agent's own answer to the last human message. */
  replies(text: string, min: number): this {
    const last = this.t.messages.at(-1)
    this.put({ ...this.t, state: 'answered', updatedAt: at(min), messages: this.t.messages.map((m: Loose) => (m === last ? { ...m, answer: { text, at: at(min) } } : m)) }, min)
    return this
  }
  get page(): Loose { return { ...this.t, status5: status5Of(this.t as never, NOW) } }
}


let list: Loose, cur: Thread
function List({ t, k }: { t: object; k: string }) {
  list = useAckStay({ threads: [t], error: null, update: async (_i: string, p: object, _c?: string, o?: Loose) => { o?.saved?.({ ...cur.page, ackUndo: [{ at: new Date(Date.now()).toISOString(), boxes: (p as Loose).ack_answers?.map((a: Loose) => a.id) ?? [] }] }); return true }, split: async () => true, heard: () => {}, leave: () => () => {} } as never, 'garden', { every: true, placeTillInput: true } as never)
  const all = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, all.map((x: Loose) => createElement(ThreadItem, { key: k + x.id, t: x, all, shared: new Set(), tasks: [], state: list.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never)))) as never
}
async function show(x: Thread, k = ''): Promise<void> { cur = x; if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse(x.t.updatedAt) + 30_000); await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t: x.page, k }))) }); await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) }) }
async function reload(x: Thread): Promise<void> { await act(async () => { root!.unmount() }); await new Promise((r) => { setTimeout(r, 0) }); root = createRoot(host); await show(x) }
const choose = async (x: Thread, words: string, min: number, how = 'reply') => {
  await act(async () => { const done = list.state.leave(x.id, how, words, 'card-1'); await new Promise((r) => { setTimeout(r, 0) }); done(true); await new Promise((r) => { setTimeout(r, 0) }) })
  x.answers(words, min); await show(x)
}
afterEach(() => { vi.useRealTimers() })
const Q2 = 'Who opens the gate?', W2 = 'The gate is locked.'

const times = (w: string) => host.textContent!.split(w).length - 1
/** What the lines of what he is done with say at their end: nothing, but of an answer that never reached the agent. */
const lines = () => Array.from(host.querySelectorAll('[data-testid="org-request-read"] .org-request-state'), (el) => el.textContent)

it.each([['the agent opened the thread with', true], ['asked under words of his', false]])('one reply to two typed answers in a row stands once, with one key: a decision %s', async (_name, post) => {
  const x = new Thread(post); await show(x)
  await choose(x, OWN, 30); x.ask(25, Q2, W2); await show(x); await choose(x, 'the porter', 20)
  x.replies(NEWS, 10); await show(x)
  expect(times(NEWS), host.textContent!).toBe(1)
  expect(host.textContent).not.toMatch(/Acknowledge all/)
  await reload(x)
  expect(times(NEWS), host.textContent!).toBe(1)
})

it.each([true, false].flatMap((reworded) => ([['typed', OWN, 'reply', true], ['typed', OWN, 'reply', false], ['a pick', DAYS[0]!, 'choice', true], ['a pick', DAYS[0]!, 'choice', false]] as const).map((x) => [reworded, ...x] as const)))('a decision, its explanation reworded (%s) or not, is one line once he answered it: %s, %s, %s, opened by the agent %s', async (reworded, _n, sent, how, post) => {
  const x = new Thread(post)
  if (reworded) x.put({ ...x.t, reply: 'Both days suit the garden, and the beds are dug.', replyAt: at(40), reply_by: 'agent', updatedAt: at(40) }, 40)
  await reload(x); await choose(x, sent, 30, how)
  // While the thread is on screen, a pick's greyed box is the question and no line says it again; over a typed answer the question stands once.
  if (how === 'choice') expect(lines(), host.textContent!).toEqual([]); else expect(times(ASK), host.textContent!).toBe(1)
  x.replies(NEWS, 20); await reload(x)
  // Handled, it is one line that says no more than that; a press shows the question and what he chose.
  expect([lines(), Array.from(host.querySelectorAll('[data-testid="org-request-read"]'), (el) => el.textContent)], host.textContent!).toEqual([[], ['Acknowledged']])
  await act(async () => { host.querySelector('[data-testid="org-request-read"]')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  expect(times(sent), host.textContent!).toBeGreaterThan(0)
  expect(times(NEWS), host.textContent!).toBe(1)
})

// What a report says under a question has a time of its own (core/org/choice-reads.ts saidUnderAt). It must not apply to every question put twice,
// since that would move decisions no report said anything under. Such a card draws one decision, nothing replaced, at its own time.
it.each([['written again by the agent', (x: Thread) => { x.put({ ...x.t, state: 'working', updatedAt: at(40) }, 40); x.ask(20) }, 'Needs you11:40 AM'],
  ['filed a second time under the first', (x: Thread) => {
    const t = x.t, on = t.messages[0], first = on.replies.find((r: Loose) => r.kind === 'ask')
    const again = { ...first, id: 'rp-0c1b2c3d0099', n: 99, name: `A${on.replies.length + 1}`, at: at(20), filedAt: at(20) }
    x.file = { ...x.file, threads: [{ ...t, messages: [{ ...on, replies: [...on.replies, again] }] }] }
  }, 'Needs you11:10 AM']] as const)('one question asked twice in the same words, with no report between, is one decision at its own time: %s', async (_name, twice, time) => {
  const x = new Thread(false)
  twice(x)
  for (const draw of [show, reload]) {
    await draw(x)
    expect(host.textContent).not.toMatch(/Replaced by a newer question|No longer asked/)
    expect(host.querySelectorAll('[data-decision-box]').length, host.textContent!).toBe(1)
    expect(times(WORDS), host.textContent!).toBe(1)
    expect(host.textContent).toContain(time)
  }
})
