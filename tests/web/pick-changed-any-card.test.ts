/**
 * A pick on a decision can be changed at once, whatever else stands on its card: an unread answer beside it must not disable the
 * choices until the page is drawn anew. A card greyed whole is drawn from its live row, which holds the pick; one where the decision
 * alone is greyed is drawn as at the press, so it must itself say that another option can still be picked.
 * Every state of a card, in the list and by conversation: the store's own writes, the list's own hook, the card every list draws. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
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
const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { fileMessage } = await import('../../src/core/org/threads-model')
const { withRequests } = await import('../../src/core/org/thread-requests-write')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const POTS = ['Zinc', 'Clay', 'Wood'], HOOKS = ['By the door', 'In the shed']
const TUB = 'Which tub for the thyme?', RAKE = 'Where does the rake hang?'
const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_ack_every_card']

type Loose = any // eslint-disable-line @typescript-eslint/no-explicit-any -- the store's rows as a test writes them
let root: { render: (n: unknown) => void; unmount: () => void }
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  for (const k of ['Element', 'HTMLElement', 'Node']) g[k] = (dom.window as Loose)[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  requestSwitches(true)
  for (const k of ON) flags[k] = true
  vi.useFakeTimers({ toFake: ['Date'], now: NOW - 5 * 60_000 })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
  vi.useRealTimers()
})

const said = (n: number, name: string, min: number, text: string, more: object = {}): Loose => ({ name, id: `rp-0c1b2c3e000${n}`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', text, by: 'agent', ...more })
const his = (n: number, min: number, text: string, replies: object[]): Loose => ({ id: `tm-0c1b2c3e000${n}`, at: at(min), text, asks: text, via: 'chat', req: n, round: 'A', readsNothing: true, replies })
const question = (ask: string, options: string[], askId: string, more: object = {}) => ({ kind: 'ask', from: 'ask', ask, options, askId, ...more })
const LEFT = { undecided: true, keptOpen: at(30) }
/** The card that waits on `ask`, with `beside` on it. */
const card = (ask: string, options: string[], beside: object[]): Loose => ({
  id: 'th-0c1b2c3e0001', title: 'Pots', titled: true, by: 'agent', state: 'needs', needsAt: at(30), ask, askId: 'ask-new', options: options.map((label, i) => ({ id: `o${i + 1}`, label })), reply: `About it: ${ask}`, replyAt: at(30), reply_by: 'agent', createdAt: at(200), updatedAt: at(30),
  messages: [...beside, his(2, 180, 'What do we plant the herbs in?', [said(2, 'A1', 30, `About it: ${ask}`, question(ask, options, 'ask-new'))])],
})
/** The agent wrote on with the question open. */
const keptOpen = ({ ask: _ask, askId: _id, options: _options, needsAt: _at, ...t }: Loose): Loose => ({
  ...t, state: 'working', reply: 'The mulch is on its way.', replyAt: at(28), updatedAt: at(28), messages: t.messages.map((m: Loose) => ({ ...m, replies: m.replies.map((r: Loose) => (r.kind === 'ask' ? { ...r, ...LEFT } : r)) })),
})
const beds = (more: object = {}) => his(1, 190, 'How do the beds look?', [said(1, 'A1', 120, 'The beds are dug over.', more)])
/** What stands on the card beside the decision on the tub that he picks on. */
const STATES: Record<string, () => Loose> = {
  'nothing else': () => card(TUB, POTS, []),
  'an answer he read': () => card(TUB, POTS, [beds({ acted: { how: 'ack', at: at(100) } })]),
  'an answer he has not read': () => card(TUB, POTS, [beds()]),
  'an update he has not read': () => card(TUB, POTS, [beds({ kind: 'update', from: 'summary' })]),
  'an older decision still open': () => card(TUB, POTS, [beds(question(RAKE, HOOKS, 'ask-old', LEFT))]),
  // The agent is at work again and both questions are kept open: the newest is the decision's box, the older one stands in its Request (KeptAnswer.tsx).
  'an older decision, both kept open': () => keptOpen(card(TUB, POTS, [beds(question(RAKE, HOOKS, 'ask-old', LEFT))])),
  'a newer decision, both kept open': () => keptOpen(card(RAKE, HOOKS, [beds(question(TUB, POTS, 'ask-old', LEFT))])),
}

let list: Loose
const sent: Loose[] = []
/** `alone`: the decision by itself, as a chat's card and By conversation draw it. */
function List({ t, filing, alone }: { t: object; alone?: boolean; filing: (text: string, box: Loose, about: Loose) => void }) {
  list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} } as never, 'garden', { every: true, placeTillInput: true } as never)
  const all = list.state.threads!
  const onFollowUp = async (_id: string, text: string, _images: unknown, box: Loose, _o: unknown, _seen: unknown, about: Loose) => { sent.push({ text, box, about }); filing(text, box, about); return true }
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, all.map((x: Loose) => (alone ? createElement(ThreadDecisionOnly, { key: x.id, t: x, owner: undefined, shared: new Set(), state: list.state, onFollowUp, now: NOW, tasks: [], said: '' } as never) : createElement(ThreadItem, { key: x.id, t: x, all, shared: new Set(), tasks: [], state: list.state, onFollowUp, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never))))) as never
}
const tick = () => new Promise((r) => { setTimeout(r, 0) })
const option = (label: string) => Array.from(host.querySelectorAll('[data-testid="org-answer-option"]')).filter((el) => el.textContent!.includes(label)) as Loose[]
const press = async (label: string) => { const [el] = option(label); expect(el, host.textContent!).toBeTruthy(); const key = Object.keys(el).find((k) => k.startsWith('__reactProps'))!; await act(async () => { el[key].onClick({ preventDefault() {}, stopPropagation() {} }); await tick() }) }

// The decision alone draws the newest question, and no older one in its Request.
const CASES = Object.keys(STATES).flatMap((name) => [[name, 'the card', false] as const, ...(name.startsWith('a newer') ? [] : [[name, 'its decision alone', true] as const])])
it.each(CASES)('beside %s, on %s: every option is a key once his pick is filed, and each press is his pick', async (name, _place, alone) => {
  sent.length = 0
  let file: Loose = { version: 1, taskId: 'garden', threads: [STATES[name]!()] }, marks: Loose = { req: 9, thread: 9 }, min = 20
  const show = async () => { await act(async () => { root.render(createElement(MemoryRouter, null, createElement(List, { t: { ...file.threads[0], status5: status5Of(file.threads[0], NOW) }, filing, alone } as never))); await tick() }) }
  // As the server files it: a choice under the question it names, another option under the box that holds it.
  const filing = (text: string, box: Loose, about: Loose) => {
    min -= 1
    const next = fileMessage(file, { text, via: 'follow-up', at: at(min), threadId: file.threads[0].id, ...(box ? { re: box.re, reReplies: box.replies } : {}), ...(about?.ask ? { answers: { ask_id: about.ask } } : {}), ...(box ? {} : { chose: true }) } as never) as Loose
    const r = withRequests(file, next.file, { node: 'garden', marks, at: at(min) } as never) as Loose
    file = r.file; marks = r.marks
  }
  const stored = () => file.threads[0].messages.flatMap((m: Loose) => m.replies ?? []).filter((r: Loose) => r.ask === TUB).map((r: Loose) => r.acted?.pick?.label)
  await show()
  for (const label of ['Zinc', 'Clay', 'Wood']) {
    await press(label)
    await show()
    expect(stored(), JSON.stringify(sent)).toEqual([label])
    expect(POTS.map((p) => option(p).map((el) => el.hasAttribute('disabled'))), host.textContent!).toEqual(POTS.map(() => [false]))
    expect(POTS.filter((p) => option(p)[0].hasAttribute('data-chosen'))).toEqual([label])
  }
})

it('once the agent wrote after his pick, no option is a key', async () => {
  let file: Loose = { version: 1, taskId: 'garden', threads: [STATES['an answer he has not read']!()] }
  let marks: Loose = { req: 9, thread: 9 }
  const put = (next: Loose, min: number) => { const r = withRequests(file, next, { node: 'garden', marks, at: at(min) } as never) as Loose; file = r.file; marks = r.marks }
  const show = async () => { await act(async () => { root.render(createElement(MemoryRouter, null, createElement(List, { t: { ...file.threads[0], status5: status5Of(file.threads[0], NOW) }, filing } as never))); await tick() }) }
  const filing = (text: string, _box: Loose, about: Loose) => put((fileMessage(file, { text, via: 'follow-up', at: at(20), threadId: file.threads[0].id, answers: { ask_id: about.ask }, chose: true } as never) as Loose).file, 20)
  await show(); await press('Zinc'); await show()
  const [t] = file.threads
  put({ ...file, threads: [{ ...t, state: 'working', updatedAt: at(10), messages: t.messages.map((m: Loose, i: number) => (i === t.messages.length - 1 ? { ...m, answer: { text: 'The zinc tub is ordered.', at: at(10) } } : m)) }] }, 10)
  await show()
  expect(option('Clay').filter((el) => !el.hasAttribute('disabled'))).toEqual([])
})

// An answered question becomes the words of its box. Its messages must not be drawn anew for that: the pick would lose its mark, and its options would look open to press.
it('of two decisions under one message, his pick on the older one stays marked while the newer one waits, and is his to change once it is filed', async () => {
  const t = card(RAKE, HOOKS, []), [m] = t.messages
  let file: Loose = { version: 1, taskId: 'garden', threads: [{ ...t, messages: [{ ...m, replies: [said(1, 'A1', 120, 'The beds are dug over.'), said(3, 'A2', 60, `About it: ${TUB}`, question(TUB, POTS, 'ask-old', LEFT)), { ...m.replies[0], name: 'A3' }] }] }] }
  const filing = (text: string, _box: unknown, press: Loose) => {
    const next = fileMessage(file, { text, via: 'follow-up', at: at(19), threadId: t.id, press } as never) as Loose
    file = (withRequests(file, next.file, { node: 'garden', marks: { req: 9, thread: 9 }, at: at(19) } as never) as Loose).file
  }
  const show = async () => { await act(async () => { root.render(createElement(MemoryRouter, null, createElement(List, { t: { ...file.threads[0], status5: status5Of(file.threads[0], NOW) }, filing } as never))); await tick() }) }
  const looks = (labels: string[]) => labels.map((p) => option(p).map((el) => [el.hasAttribute('disabled'), el.getAttribute('data-chosen')]))
  await show()
  expect(looks([...POTS, ...HOOKS])).toEqual([...POTS, ...HOOKS].map(() => [[false, null]]))
  const [zinc] = option('Zinc')
  await press('Zinc')
  for (const when of ['at his press', 'filed']) {
    const shut = when === 'at his press'
    expect(looks(POTS), when).toEqual([[[shut, 'true']], [[shut, null]], [[shut, null]]])
    expect(option('Zinc')[0], `${when}: the same key, never one drawn anew`).toBe(zinc)
    expect(looks(HOOKS), when).toEqual(HOOKS.map(() => [[false, null]]))
    await show()
  }
})
