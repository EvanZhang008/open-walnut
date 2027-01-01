/**
 * The card as it is really drawn as Requests, not its model alone (2026-12-25: an option picked beside unread news
 * greyed the whole card while every model case passed): each message the server says asks him has its words in view with
 * a key in its box, and the head says the served word. Real React on a DOM; made-up garden threads.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { named } from '../../src/core/org/which-message-name.js'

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
const { STATUS5_WORDS } = await import('../../src/core/org/status-words')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const NEWS = 'The old net has a tear at one end.'
const ON = ['threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack']

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = dom.window.Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  requestSwitches(true)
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

const reply = (n: number, minAgo: number, kind: string, text: string, more: object = {}) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e0${n}`, at: at(minAgo), filedAt: at(minAgo), kind, text, from: kind === 'answer' ? 'answer' : 'summary', placed: true, ...more })
const thread = (replies: object[], more: object) => named({ id: 'th-0a1b2c3d4f01', title: 'Shade for the ferns', titled: true, createdAt: at(60), updatedAt: at(5), messages: [{ id: 'tm-0a1b2c3d4f01', at: at(60), text: 'What shade do the ferns get?', via: 'chat', req: 1, round: 'A', readsNothing: true, replies }], ...more })
const ask = { ask: 'Which shade do we put up?', askId: 'ak-0a1b2c3d01' }
const asks = (act?: object) => reply(2, 20, 'ask', 'Both stand in pots at the nursery.', { from: 'ask', ...ask, options: ['A new net', 'Hurdles'], ...act })
const news = reply(1, 30, 'update', NEWS)
const post = { id: 'rp-0a1b2c3d4e09', from: 'node', by: 'agent', at: at(59), text: 'A roll of net is left from last year.', req: 9, round: 'A', replies: [{ name: 'A1', at: at(59), filedAt: at(59), kind: 'answer', text: 'A roll of net is left from last year.', from: 'opener' }] }
const shapes: Record<string, [ReturnType<typeof thread>, string]> = {
  'news alone': [thread([news], { state: 'working', reply: NEWS, replyAt: at(30) }), NEWS],
  'news beside a decision that stands': [thread([news, asks()], { state: 'needs', ...ask, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: NEWS, replyAt: at(30) }), NEWS],
  'news beside a decision he made': [thread([news, asks({ acted: { how: 'choice', at: at(10) } })], { state: 'working', reply: 'Both stand in pots at the nursery.', replyAt: at(20) }), NEWS],
  'a first post beside an answer he read': [thread([reply(1, 30, 'answer', 'Hurdles.', { acted: { how: 'ack', at: at(29) } })], { state: 'working', opener: post }), post.text],
}

async function draw(raw: object, every: boolean): Promise<void> {
  Object.assign(flags, Object.fromEntries([...ON, ...(every ? ['threads_ack_every_card'] : [])].map((k) => [k, true])))
  const t = { ...raw, status5: status5Of(raw as never, NOW) } as never
  const card = createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state: { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, card)) })
}
/** What he is through with in a Request is one line in it: he opens the first there is. */
const openLine = () => act(async () => { host.querySelector('[data-testid="org-request-read"]')!.dispatchEvent(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('click', { bubbles: true })) })
const head = () => host.querySelector('[data-testid="org-thread-state"]')?.textContent

describe.each([['every unread box has its own Acknowledge', true], ['only some do', false]] as const)('a card drawn as Requests, %s', (_, every) => {
  it.each(Object.entries(shapes))('%s: its words are in view in a box with a key, and the head says Needs you', async (_name, [raw, words]) => {
    await draw(raw, every)
    const boxes = Array.from(host.querySelectorAll('[data-testid="org-thread-entry"]')).filter((el) => el.textContent?.includes(words))
    expect(boxes.length, host.textContent ?? '').toBe(1)
    expect(boxes[0]!.querySelectorAll('[data-testid="org-thread-entry-ack"]').length, boxes[0]!.textContent ?? '').toBe(1)
    expect(head()).toBe(STATUS5_WORDS.read)
  })

  it('a decision and the words it came with: one box holds the words once and the choices, with no key beside them', async () => {
    await draw(thread([asks()], { state: 'needs', ...ask, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: 'Both stand in pots at the nursery.', replyAt: at(20) }), every)
    expect(head()).toBe(STATUS5_WORDS.decide)
    expect(host.textContent!.split('Both stand in pots at the nursery.').length - 1, host.textContent!).toBe(1)
    expect(host.querySelectorAll('[data-testid="org-answer-option"]').length, host.textContent!).toBe(2)
    expect(host.querySelectorAll('[data-testid="org-thread-entry-ack"]').length).toBe(0)
  })

  it('a decision whose words the summary does not say: they stand over its choices all the same', async () => {
    const [raw] = shapes['news beside a decision that stands']!
    await draw(raw, every)
    expect(host.textContent!.split('Both stand in pots at the nursery.').length - 1, host.textContent!).toBe(1)
    expect(host.querySelectorAll('[data-testid="org-answer-option"]').length).toBe(2)
  })

  it.each([['the turn that asked it ended', true], ['a call asked it', false]] as const)('a question kept open while the work goes on, %s: its words stand once, over its choices, and his message stays', async (_name, ended) => {
    const words = 'Both stand in pots at the nursery.', since = reply(3, 10, 'update', 'The poles are cut.', { told: true, said: true, acted: { at: at(10), how: 'told' } })
    const raw = thread([asks({ undecided: true, keptOpen: at(10), choices: [{ label: 'A new net', id: 'o1' }, { label: 'Hurdles', id: 'o2' }] }), since], { state: 'working', ...ask, reply: 'The poles are cut.', replyAt: at(10) })
    if (ended) Object.assign(raw.messages[0]!, { answer: { text: words, at: at(20), filedAt: at(20), part: true } })
    await draw({ ...raw, id: `th-0a1b2c3d6f0${ended ? 1 : 2}` }, every)
    expect(host.textContent!.split(words).length - 1, host.textContent!).toBe(1)
    expect(host.querySelector('.org-thread-box.is-decision')!.textContent).toContain(words)
    expect(host.querySelectorAll('[data-testid="org-answer-option"]').length).toBe(2)
    expect(head()).toBe(STATUS5_WORDS.decide)
    // What he wrote that the question came of is in the line of its Request.
    await openLine()
    expect(host.textContent!.split('What shade do the ferns get?').length - 1, host.textContent!).toBe(1)
    expect(host.textContent!.split(words).length - 1, host.textContent!).toBe(1)
  })

  // Review of 2026-12-26: a question that came with no words of its own stood on its line and again under it.
  it.each([['the answer before it is the message\'s own', 'Hurdles, for a start.', 40], ['the question itself is', ask.ask, 20]])('a question with no words of its own, after an answer, is said once: %s', async (_name, text, min) => {
    const raw = thread([reply(1, 40, 'answer', 'Hurdles, for a start.'), reply(2, 20, 'ask', ask.ask, { from: 'ask', ...ask, options: ['A new net', 'Hurdles'] })], { state: 'needs', ...ask, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }] })
    Object.assign(raw.messages[0]!, { answer: { text, at: at(min), part: true } })
    await draw({ ...raw, id: `th-0a1b2c3d5f${min}` }, every)
    // The card's own line under its name says the question too; the decision says it once.
    const box = host.querySelector('.org-thread-box.is-decision')!.textContent!
    expect(box.split(ask.ask).length - 1, box).toBe(1)
    expect(box).not.toContain('Hurdles, for a start.')
    expect(host.textContent!.split('Hurdles, for a start.').length - 1, host.textContent!).toBe(1)
  })

  it('a short thanks right before an open decision stands over it, once, and waits for nothing', async () => {
    const raw = thread([reply(1, 40, 'answer', 'Example answer about the fern.', { acted: { how: 'ack', at: at(30) } }), asks()], { state: 'needs', ...ask, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: 'Example question about the fern bed.', replyAt: at(20) })
    Object.assign(raw.messages[0]!, { answer: { text: 'Example question about the fern bed.', at: at(20), part: true } })
    const messages = [...raw.messages, { id: 'tm-0a1b2c3d4f05', at: at(30), text: 'Example thanks.', via: 'chat', reactsTo: { req: 1 } }]
    await draw({ ...raw, id: 'th-0a1b2c3d5f77', messages }, every)
    const said = host.textContent!
    // The answer he read is in the line; a decision that waits keeps the words before it over it.
    expect(said.split('Example thanks.').length - 1, said).toBe(1)
    expect(said).not.toContain('Example answer about the fern.')
    expect(said).toMatch(/Acknowledged.*Example thanks..*Example question about the fern bed\./)
    await openLine()
    const open = host.textContent!
    expect(open.split('Example thanks.').length - 1, open).toBe(1)
    expect(open).toMatch(/Example answer about the fern\..*Example thanks..*Example question about the fern bed\./)
    // All of it in the one Request, the decision among it.
    expect([...host.querySelectorAll('[data-request]')].filter((el) => el.textContent!.includes('Example thanks.') && el.querySelector('.is-decision')), said).toHaveLength(1)
  })

  // 2026-12-25: a letter's card showed two choices alone, its words folded away as acknowledged.
  it.each([
    // Not in the inbox here, so it is answered in the card's own field (tests/web/card-says-what-it-asks.test.ts has one that still waits).
    ['a letter', { letter: { id: 'lt-ferns', task: 'task-garden', options: [{ id: 'o1', label: 'A new net' }, { id: 'o2', label: 'Hurdles' }] } }, 'org-thread-follow'],
    ['a Board choice', { choice: { id: 'ch-ferns', task: 'task-garden', options: [{ id: 'o1', label: 'A new net' }, { id: 'o2', label: 'Hurdles' }] } }, 'org-thread-choice'],
    ['a decision the agent opened the thread with', { options: [{ label: 'A new net' }, { label: 'Hurdles' }] }, 'org-answer-option'],
  ])('%s: its words stand whole in the box of its choices, in view, once', async (_name, held, choices) => {
    const words = 'Both stand in pots at the nursery. A net lasts two summers, hurdles ten.'
    const own = { name: 'A1', id: 'rp-0a1b2c3d4e05', at: at(20), filedAt: at(20), kind: 'ask', from: 'ask', text: words, ...ask, placed: true }
    await draw({ ...thread([], { state: 'needs', ...ask, needsAt: at(20), reply: words, replyAt: at(20), ...held }), messages: [], opener: { id: own.id, from: 'letter' in held ? 'letter' : 'node', by: 'agent', at: at(20), text: words, req: 1, round: 'A', replies: [own] } }, every)
    expect(head()).toBe(STATUS5_WORDS.decide)
    expect(host.textContent!.split(words).length - 1, host.textContent!).toBe(1)
    const box = Array.from(host.querySelectorAll('[data-testid="org-thread-entry"], .org-thread-box')).find((el) => el.textContent?.includes(words))
    expect(box?.querySelector(`[data-testid^="${choices}"]`), host.innerHTML.slice(0, 4000)).toBeTruthy()
    expect(host.querySelectorAll('[data-testid="org-thread-entry-ack"]').length).toBe(0)
  })

  // 2026-12-25: an update on the way to a decision stood in the Request and again in a box of its own, one copy grey and one unread after his pick.
  it.each([
    ['before his pick', undefined],
    ['after it, read again', { acted: { how: 'choice', at: at(10) } }],
  ])('no reply is drawn twice, %s: the update stands in its Request, with its key there', async (_when, act) => {
    const words = 'Both stand in pots at the nursery.', first = 'Six hurdles are left over.'
    const raw = thread([reply(1, 40, 'answer', first, { acted: { how: 'ack', at: at(35) } }), { ...news, name: 'A3', id: 'rp-0a1b2c3d4e03' }, asks(act)], act ? { state: 'working', ...ask, reply: words, replyAt: at(20) }
      : { state: 'needs', ...ask, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: words, replyAt: at(20) })
    const under = raw.messages[0] as Record<string, unknown>
    await draw(named({ ...raw, whichMessage: undefined, id: act ? 'th-0a1b2c3d5f78' : 'th-0a1b2c3d5f79', messages: [{ ...under, answer: { text: words, at: at(20), part: true } }] }), every)
    expect(head()).toBe(act ? STATUS5_WORDS.read : STATUS5_WORDS.decide)
    // The question he answered is behind the row of what he is done with, whose words come as he opens it.
    for (const text of [NEWS, words]) expect(host.textContent!.split(text).length - 1, `${text} in: ${host.textContent}`).toBe(act && text === words ? 0 : 1)
    const part = Array.from(host.querySelectorAll('[data-testid="org-request-response"]')).find((el) => el.textContent?.includes(NEWS))
    expect(part?.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]').length, host.textContent ?? '').toBe(1)
    expect(host.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]').length, 'one key on the card').toBe(1)
  })

  // 2026-12-25: his short word on an answer is stored as an act on its Request, and stood apart from it once the page was opened anew.
  it.each([
    ['typed in its Request', { re: 'tm-0a1b2c3d4f01', reReplies: ['A1'], inBox: true, readsNothing: true }],
    ['said in the chat, no box named', {}],
  ])('"ok, thanks" %s: a message of his in that Request, once, in its line, and nothing waits for an answer to it', async (when, where) => {
    // A thread of its own each time: one drawn before in this file is remembered as he left it.
    const id = `th-0a1b2c3d4f${every ? 1 : 2}${when.startsWith('typed') ? 1 : 2}`
    const raw = thread([reply(1, 40, 'answer', 'Two hours of it, at noon.')], { state: 'answered', reply: 'Six of them.', replyAt: at(20) })
    const messages = [...raw.messages,
      { id: 'tm-0a1b2c3d4f02', at: at(30), text: 'How many ferns are there?', via: 'chat', req: 2, round: 'A', readsNothing: true, replies: [{ ...reply(1, 20, 'answer', 'Six of them.'), id: 'rp-0a1b2c3d4e07' }] },
      { id: 'tm-0a1b2c3d4f03', at: at(6), text: 'ok, thanks', via: 'follow-up', reactsTo: { req: 1 }, ...where }]
    await draw({ ...raw, id, messages }, every)
    const holds = (n: number) => host.querySelector(`[data-request="tm-0a1b2c3d4f0${n}"]`)?.textContent ?? ''
    expect(host.querySelectorAll('[data-testid="org-thread-entry"]').length, host.textContent!).toBe(2)
    expect(holds(2)).not.toContain('ok, thanks')
    expect(host.textContent).not.toContain('No reply')
    expect(head()).toBe(STATUS5_WORDS.read)
    // It asks for nothing, so it is in the line of its Request, where he finds it.
    expect(host.textContent).not.toContain('ok, thanks')
    await openLine()
    expect(holds(1), host.textContent!).toMatch(/Two hours of it, at noon\..*ok, thanks/)
    expect(host.textContent!.split('ok, thanks').length - 1, host.textContent!).toBe(1)
  })
})
