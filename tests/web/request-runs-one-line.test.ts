/**
 * What is done with takes one line however many Requests it is, a message in no Request looks like one, and what is done
 * with by no press of the reader folds once it is out of view. Neighbouring "Acknowledged" rows fold together, a message
 * in no Request included, so that an odd row between them does not leave each on a line of its own. Real React on
 * a DOM; made-up garden threads.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { named } from '../../src/core/org/which-message-name.js'

// Where a draft is kept: there before the page's modules read it.
vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  const g = globalThis as any; Object.defineProperty(g, 'Storage', { value: S, configurable: true, writable: true }); Object.defineProperty(g, 'localStorage', { value: new S(), configurable: true, writable: true }) })
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k], experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined) }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { requestsWithFacts } = await import('../../src/core/org/requests-served')
const { lostIn, requestsName } = await import('../../web/src/components/org/request-folds')
const { noteCleared, noteReleased } = await import('../../web/src/components/org/ack-stay-release')
const { boxReplyDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { writeDraft } = await import('../../web/src/utils/drafts')
const { firstDrawn, foldsOf } = await import('../../web/src/components/org/drawn-open')
const { splitForHim, useForHim } = await import('../../web/src/components/org/time-for-him')
const { requestSwitches } = await import('../helpers/request-page')

const { byConversation } = await import('../../web/src/components/org/thread-time-model')
const FACTS = { everyAck: true, once: true, status: true, decision: (x: unknown) => ({ stored: x, decides: false }) } as never

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack']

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
  // What a card was drawn as goes a tick after the last one of its thread.
  await new Promise((r) => { setTimeout(r, 0) })
  document.body.innerHTML = ''
  requestSwitches(false)
  localStorage.clear()
  for (const k of Object.keys(flags)) delete flags[k]
})



const reply = (n: string, minAgo: number, text: string, acted?: object) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e${n.padStart(2, '0')}`, at: at(minAgo), filedAt: at(minAgo), kind: 'update', text, from: 'summary', placed: true, ...(acted ? { acted } : {}) })
const ACK = (min: number) => ({ how: 'ack', at: at(min) })
/** Requests `read` all acknowledged, then one with an unread answer; `loose`: the first post, the agent's own, read too; `untitled`: the first so many have no title. */
const row = (n: number, { loose = false, untitled = 0, last = undefined as object | undefined } = {}) => {
  const messages = Array.from({ length: n }, (_, i) => ({ id: `tm-0a1b2c3d4f${String(i).padStart(2, '0')}`, at: at(100 - i * 5), text: `Plant bed ${i + 1}.`, title: `Bed ${i + 1}`, ...(i < untitled ? {} : { asks: `Bed ${i + 1} planted` }), via: 'chat', by: 'human', req: i + 1, round: 'A', replies: [reply(`${i + 1}`, 99 - i * 5, `Bed ${i + 1} is planted.`, i < n - 1 ? ACK(50) : last)] }))
  const opener = loose ? { id: 'rp-0a1b2c3d4eff', from: 'node', by: 'agent', at: at(101), text: 'Seeds came today.', req: 90, round: 'A', replies: [{ name: 'A1', at: at(101), filedAt: at(101), kind: 'answer', text: 'Seeds came today.', from: 'opener', acted: ACK(50) }] } : undefined
  const t = named({ id: 'th-0a1b2c3d4f08', title: 'Beds', titled: true, state: last ? 'working' : 'answered', createdAt: at(110), updatedAt: at(5), messages, ...(opener ? { opener } : {}) })
  return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
}
async function draw(t: object, tasks: object[] = []): Promise<void> {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks, state: { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never))) })
}
/** Each line, and how many stand behind it. */
const lines = () => [...host.querySelectorAll('[data-testid="org-request-read"]')].map((x) => `${x.textContent!.trim()} (${x.parentElement!.getAttribute('data-holds')})`)
const entries = () => [...host.querySelectorAll('[data-testid="org-thread-entry"]')]
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })

/** What is watched for leaving his sight, on a page where everything is in it: each call says so of the late ones. */
const watched = () => {
  const seen: Array<(out: boolean) => Promise<void>> = []
  const g = globalThis as unknown as Record<string, unknown>
  g.IntersectionObserver = class {
    els: Element[] = []
    constructor(private cb: (e: object[]) => void) { seen.push((out) => act(async () => { const late = this.els.filter((x) => x.matches('[data-request]')); if (late.length) this.cb(late.map((target) => ({ target, isIntersecting: !out }))) })) }
    observe(x: Element) { this.els.push(x) }
    disconnect() { this.els = [] }
  }
  const rects = { getClientRects: () => [1], getBoundingClientRect: () => ({ top: 0, bottom: 10, height: 10, left: 0, right: 10, width: 10 }) }
  Object.assign((window as unknown as { Element: { prototype: object } }).Element?.prototype ?? {}, rects)
  Object.assign((globalThis as unknown as { document: { body: { constructor: { prototype: object } } } }).document.body.constructor.prototype, rects)
  return { seen, end: () => { delete g.IntersectionObserver } }
}
const line = () => host.querySelector('[data-testid="org-request-read"]')!
const card = (n: number) => host.querySelector(`[data-request="tm-0a1b2c3d4f0${n - 1}"]`)!

it('two questions asked on an open page stand in the Request going on till they have titles, then each is its own at once, as on a page just loaded', async () => {
  type Row = { messages: Array<Record<string, unknown> & { id: string; replies?: Array<Record<string, unknown>> }> }
  const full = row(4) as unknown as Row, unread = (m: Row['messages'][number]) => ({ ...m, readAt: undefined, replies: m.replies?.map(({ acted: _a, readAt: _r, ...r }) => r) })
  const at = (titled: number, n = 4) => {
    const messages = full.messages.slice(0, n).map((m, i) => { if (i < 2) return m; const { asks, ...rest } = unread(m); return i < titled ? { ...rest, asks } : rest })
    const t = { ...full, messages }
    return { ...t, status5: status5Of(t as never, NOW) }
  }
  const order = () => [...host.querySelectorAll('[data-request]')].map((x) => `${x.getAttribute('data-request')} ${x.querySelector('.org-request-head')?.textContent ?? ''}`)
  await draw(at(2, 2)); await draw(at(2))
  const waiting = order()
  expect(waiting.filter((x) => /planted/.test(x)).some((x) => /Bed [34] /.test(x)), waiting.join('; ')).toBe(false)
  await draw(at(3))
  expect(order().filter((x) => x.includes('Request 3 Bed 3 planted'))).toHaveLength(1)
  await draw(at(4))
  // The two he was done with before are one line on a page just loaded.
  const his = () => order().filter((x) => /Request [34] /.test(x)), kept = his()
  await act(async () => { root!.render(null) })
  await draw(at(4))
  expect(kept, 'a page kept open and one just loaded').toEqual(his())
  expect(kept).toHaveLength(2)
})

it('names a run of them, whatever their numbers', () => {
  expect(requestsName([1, 2, 3])).toBe('Requests 1 to 3')
  expect(requestsName([1, 2, 5])).toBe('3 requests')
  expect(requestsName([4])).toBe('Request 4')
  expect(requestsName([])).toBe('')
})

it('ten he is done with are one line, the one he has not read stands open under it, and Expand all opens every one', async () => {
  await draw(row(11))
  expect(lines()).toEqual(['Acknowledged (10)'])
  expect(host.querySelector('[data-testid="org-request-read"]')!.getAttribute('aria-label'), 'which they are, for one who hears the page').toBe('Acknowledged: Requests 1 to 10')
  expect(entries().length, host.textContent!).toBe(1)
  expect(host.textContent).toContain('Bed 11 is planted.')
  await click(host.querySelector('[data-testid="org-request-all"]')!)
  for (let i = 1; i <= 11; i++) expect(host.textContent, `bed ${i}`).toContain(`Bed ${i} is planted.`)
})

it('one he asked again in and got no answer stands by itself and says WIP, never among the handled ones', async () => {
  const t = row(4) as unknown as { messages: Array<Record<string, unknown>> }
  // All four read; the third asked once more, with nothing said after it.
  t.messages = t.messages.map((m, i) => ({ ...m, readAt: at(3), replies: [reply(String(i + 1), 100 - i * 5 - 1, `Bed ${i + 1} is planted.`, ACK(3))] }))
  t.messages.push({ id: 'tm-0a1b2c3d4fff', at: at(4), text: 'And who waters bed 3?', asks: 'Bed 3 planted', sameAs: 'tm-0a1b2c3d4f02', req: 3, round: 'A', via: 'chat', by: 'human' })
  await draw({ ...t, state: 'working', status5: status5Of({ ...t, state: 'working' } as never, NOW) })
  expect(lines()).toEqual(['Acknowledged (3)', 'Acknowledged (2)'])
  // It was asked last, so it stands after them, by itself, and what he asked is in sight: over it, what he is through with is a line.
  expect(entries().map((x) => x.textContent!.replace(/\s+/g, ' '))).toEqual([expect.stringMatching(/^Request 3 Bed 3 planted\s*WIP.*And who waters bed 3\?/)])
})

/** `t` as the server serves it: its Requests kept as records, each with what it says. */
const served = (t: { messages: Array<Record<string, unknown>> }, over: object = {}) => {
  const reqs = t.messages.map((m, i) => ({ id: `rq-0a1b2c3d4f0${i}`, n: i + 1, title: m.asks, at: m.at, ...(i === 1 ? over : {}) }))
  const kept = { ...t, state: 'answered', reqs, messages: t.messages.map((m, i) => ({ ...m, in: reqs[i].id, replies: (m.replies as object[]).map((r) => ({ ...r, in: reqs[i].id })) })) }
  const status5 = status5Of(kept as never, NOW)
  return { ...kept, status5, requests: requestsWithFacts(kept as never, status5, NOW).requests }
}
/** What the line of each Request says after its name. */
const says = () => [...host.textContent!.matchAll(/Request \d Bed \d planted(Acknowledged|WIP|Needs you)/g)].map((x) => x[1])
it('one the agent says it works on says WIP in its line, as the card does, though no sentence of his waits there; one he is through with says so', async () => {
  const wip = served(row(3) as never, { said: 'wip' })
  expect(wip.requests.map((r) => r.says), 'what the phone is told').toEqual(['done', 'wip', 'read'])
  await draw(wip)
  expect(says(), host.textContent!).toEqual(['Acknowledged', 'WIP', 'Needs you'])
})
it('one handed to a task that is done says no WIP', async () => {
  const t = served(row(3) as never, { said: 'wip', with: ['garden-helper'] }), helper = (phase: string) => [{ id: 'garden-helper', title: 'Cut the boards', phase }]
  await draw(t, helper('IN_PROGRESS'))
  expect(says(), 'while it works').toEqual(['Acknowledged', 'WIP', 'Needs you'])
  await act(async () => { root!.render(null) })
  await draw(t, helper('COMPLETE'))
  expect(host.textContent, 'once it is done').not.toContain('WIP')
})

it('his "ok, thanks" after the answer to what he asked again asks nothing: the Request is in the line of the handled ones', async () => {
  const t = row(4) as unknown as { messages: Array<Record<string, unknown>> }
  // The answer to his second question is stored under his first one, for the whole Request (no `placed`), so the server says it is answered; his thanks came last.
  t.messages = t.messages.map((m, i) => ({ ...m, readAt: at(1), replies: [reply(String(i + 1), 100 - i * 5 - 1, `Bed ${i + 1} is planted.`, ACK(3)), ...(i === 2 ? [{ ...reply('9', 6, 'The neighbour waters it.', ACK(5)), placed: undefined }] : [])] }))
  t.messages.push({ id: 'tm-0a1b2c3d4fff', at: at(8), text: 'And who waters bed 3?', asks: 'Bed 3 planted', sameAs: 'tm-0a1b2c3d4f02', req: 3, round: 'A', via: 'chat', by: 'human' })
  t.messages.push({ id: 'tm-0a1b2c3d4ffe', at: at(4), text: 'ok, thanks', reactsTo: { req: 3 }, via: 'chat', by: 'human' })
  const status5 = status5Of({ ...t, state: 'answered' } as never, NOW)
  expect(status5.unanswered).toBeUndefined()
  await draw({ ...t, state: 'answered', status5 })
  expect(lines()).toEqual(['Acknowledged (4)'])
})

it('the first post is a Request in that line too, and drawn as the others are', async () => {
  await draw(row(4, { loose: true }))
  expect(lines()).toEqual(['Acknowledged (4)'])
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(entries().every((x) => x.classList.contains('is-request')), host.innerHTML.slice(0, 3000)).toBe(true)
})

it('on a card with no Request words with no title are plain messages with no name; the first title makes one Request of the card, in the box it had', async () => {
  await draw(row(4, { untitled: 4 }))
  expect(lines()).toEqual(['Acknowledged (3)'])
  expect(host.textContent).not.toMatch(/Request \d/)
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  const order = () => [...host.querySelectorAll('[data-request]')].map((x) => x.getAttribute('data-request'))
  const his = card(4)
  expect(order()).toHaveLength(4)
  expect([his.querySelector('.org-request-name'), his.querySelector('.org-request-title'), his.classList.contains('is-plain')]).toEqual([null, null, true])
  expect(his.querySelector('[data-testid="org-request-about"]')).toBeNull()
  const t = row(4, { untitled: 3 }) as unknown as { messages: Array<{ asksAbout?: string }> }
  t.messages[3]!.asksAbout = 'The one by the wall, before the frost.'
  await draw(t)
  expect(card(4), 'the same box').toBe(his)
  expect(his.classList.contains('is-plain')).toBe(false)
  // Those no agent titled were there before it, and are in it: the one Request there is.
  expect(order()).toEqual([his.getAttribute('data-request')])
  await click(his.querySelector('[data-testid="org-request-read"]')!)
  for (const n of [1, 2, 3, 4]) expect(his.textContent).toContain(`Bed ${n} is planted.`)
  expect(his.querySelector('.org-request-head')!.textContent).toBe('Request 1 Bed 4 planted')
  expect(his.querySelector('[data-testid="org-request-about"]')!.textContent).toBe('The one by the wall, before the frost.')
  // Another title and a description that is that very title: the head line alone changes.
  t.messages[3] = { ...t.messages[3], asks: 'Bed 4 planted early', asksAbout: 'Bed 4 planted early' } as never
  await draw({ ...t, messages: [...t.messages] })
  expect(card(4)).toBe(his)
  expect(his.querySelector('.org-request-head')!.textContent).toBe('Request 1 Bed 4 planted early')
  expect(his.querySelector('[data-testid="org-request-about"]')).toBeNull()
  // Any other description stands as written, however near the title it reads.
  t.messages[3] = { ...t.messages[3], asksAbout: 'Bed 4 planted early.' } as never
  await draw({ ...t, messages: [...t.messages] })
  expect(card(4)).toBe(his)
  expect(his.querySelector('[data-testid="org-request-about"]')!.textContent).toBe('Bed 4 planted early.')
})

// Nothing folds by its place on the page: what was handled stands till its minute is over (request-stands.ts).
it('one done with elsewhere while the card is open stays as he sees it, out of his sight too', async () => {
  const { seen, end } = watched()
  await draw(row(2))
  await draw(row(2, { last: { how: 'legacy', at: at(1) } }))
  expect(host.textContent, 'in front of him').toContain('Bed 2 is planted.')
  for (const s of seen) await s(false)
  expect(host.textContent).toContain('Bed 2 is planted.')
  for (const s of seen) await s(true)
  expect(host.textContent, 'out of his sight').toContain('Bed 2 is planted.')
  end()
})

// Whenever the page is hidden, what is shown grayed out folds again, so it is folded when he comes back (decided 2026-12-29).
describe('as he leaves the page', () => {
  const shows = (state: 'hidden' | 'visible') => act(async () => { Object.defineProperty(document, 'visibilityState', { value: state, configurable: true }); document.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('visibilitychange')) })
  afterEach(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }) })
  it('what he is done with folds as the window is hidden, whoever opened it, and not as he comes back', async () => {
    const { end } = watched()
    await draw(row(2))
    await draw(row(2, { last: { how: 'legacy', at: at(1) } }))
    expect(host.textContent, 'he looks').toContain('Bed 2 is planted.')
    await shows('hidden')
    expect(host.textContent, 'gone').not.toContain('Bed 2 is planted.')
    await shows('visible')
    expect(host.textContent, 'back').not.toContain('Bed 2 is planted.')
    await click(line())
    await click(card(1).querySelector('[data-testid="org-thread-box-line"]')!)
    expect(host.textContent, 'he opened it').toContain('Bed 1 is planted.')
    await shows('visible')
    expect(host.textContent, 'it stands while he looks').toContain('Bed 1 is planted.')
    await shows('hidden')
    expect(host.textContent, 'gone again').not.toContain('Bed 1 is planted.')
    end()
  })
  it('what he has not read stays, and so does a card he types in', async () => {
    const { end } = watched()
    await draw(row(2))
    expect(host.textContent).toContain('Bed 2 is planted.')
    await shows('hidden')
    expect(host.textContent, 'not read').toContain('Bed 2 is planted.')
    await draw(row(2, { last: { how: 'legacy', at: at(1) } }))
    await click(host.querySelector('[data-testid="org-thread-box-reply"]')!)
    const field = host.querySelector('textarea')!
    Object.defineProperty(document, 'activeElement', { value: field, configurable: true })
    await shows('hidden')
    delete (document as unknown as { activeElement?: unknown }).activeElement
    expect(host.textContent, 'he types here').toContain('Bed 2 is planted.')
    end()
  })
})

it('words he types in a Request inside the open line keep their field, and close with none of it hidden', async () => {
  await draw(row(5))
  await click(line())
  await click(card(2).querySelector('[data-testid="org-thread-box-line"]')!)
  await click(card(2).querySelector('[data-testid="org-thread-box-reply"]')!)
  const field = card(2).querySelector('textarea')
  expect(field, card(2).outerHTML).toBeTruthy()
  await act(async () => { writeDraft(boxReplyDraftKey('th-0a1b2c3d4f08', card(2).getAttribute('data-entry')!), 'Water it please') })
  await draw(row(5))
  expect(card(2).querySelector('textarea') === field).toBe(true)
  expect(lines()).toEqual(['AcknowledgedCollapse (4)'])
  await click(line())
  expect(card(2).querySelector('textarea') === field, 'shut, the line lets go of the words he did not send').toBe(true)
})

it('one he reads stays open, and so does another beside it, done with elsewhere, out of his sight', async () => {
  const { seen, end } = watched()
  await draw(row(2))
  await draw(row(2, { last: { how: 'legacy', at: at(1) } }))
  await click(card(1).querySelector('[data-testid="org-thread-box-line"]')!)
  expect(host.textContent).toContain('Bed 1 is planted.')
  for (const s of seen) await s(true)
  expect(host.textContent, 'the one he reads').toContain('Bed 1 is planted.')
  expect(host.textContent, 'the other').toContain('Bed 2 is planted.')
  end()
})

it('a Request with nothing left for him but its open decision says Needs you, never Acknowledged, and is in no line while that waits: only what he handled in it is', async () => {
  const ASK = 'Which bed gets the beans?'
  for (const before of [[], [reply('4', 30, 'Both beds are dug.', ACK(25))]]) {
    const t = row(3) as never as { messages: Array<{ replies: object[] }> } & Record<string, unknown>
    t.messages[2]!.replies = [...before, { ...reply('3', 20, ASK), kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1', options: ['East', 'West'] }]
    Object.assign(t, { id: `th-0a1b2c3d4f5${before.length}`, state: 'needs', ask: ASK, askId: 'ask-1', needsAt: at(20), options: [{ id: 'o1', label: 'East' }, { id: 'o2', label: 'West' }] })
    delete t.status5
    t.status5 = status5Of(t as never, NOW)
    await draw(t)
    // Whether he acknowledged what came before the question or nothing did: the Request stands with his words over the question, and the rest of it is one line there.
    expect(lines(), String(before.length)).toEqual(['Acknowledged (2)', ...(before.length ? [`Acknowledged (${before.length})`] : [])])
    expect([card(3).hasAttribute('data-folded'), card(3).hasAttribute('data-grey')]).toEqual([false, false])
    const name = card(3).querySelector('.org-request-title')!.textContent!
    expect(name).toContain('Needs you')
    expect(name).not.toMatch(/Acknowledged|No reply/)
    const decision = host.querySelector('.is-decision')!
    expect(decision.textContent).toContain(ASK)
    expect(host.querySelector('.org-thread-head')!.textContent! + decision.textContent, 'said once at least, where he decides').toContain('Needs you')
    // One he has not read in it: the Request stands open for that one, and says so.
    const news = structuredClone(t) as unknown as typeof t
    news.messages[2]!.replies = [reply('5', 28, 'The seeds are here.'), ...news.messages[2]!.replies]
    Object.assign(news, { id: `th-0a1b2c3d4f6${before.length}` })
    delete news.status5
    news.status5 = status5Of(news as never, NOW)
    await draw(news)
    expect(host.textContent).toContain('The seeds are here.')
    expect(host.querySelectorAll('[data-needs-him]').length).toBe(1)
  }
})

it('an answer he has not read stands over the decision it was given before, outside what his choice greys', async () => {
  const t = row(1) as never as { messages: Array<Record<string, unknown>> } & Record<string, unknown>
  const ASK = 'The van is free on two days.'
  Object.assign(t.messages[0]!, { readsNothing: true, via: 'follow-up', answer: { text: ASK, at: at(20), part: true }, replies: [
    { ...reply('1', 40, 'All of it fits in one van.'), kind: 'answer', from: 'answer' },
    { ...reply('2', 20, ASK), kind: 'ask', from: 'answer', ask: 'Which day?', askId: 'ask-1', options: ['Monday', 'Friday'] },
  ] })
  Object.assign(t, { state: 'needs', ask: 'Which day?', askId: 'ask-1', needsAt: at(20), reply: ASK, replyAt: at(20), options: [{ id: 'o1', label: 'Monday' }, { id: 'o2', label: 'Friday' }] })
  const { status5: _was, whichMessage: _had, ...bare } = t, its = named(bare)
  await draw({ ...its, status5: status5Of(its as never, NOW) })
  const news = [...host.querySelectorAll('[data-testid="org-request-response"]')].find((x) => x.textContent!.includes('All of it fits in one van.'))!
  expect(news.querySelector('[data-testid="org-response-ack"]'), news.outerHTML).toBeTruthy()
  expect(news.closest('.is-decision'), 'his choice greys the decision box whole').toBeNull()
  expect(host.querySelector('.is-decision')!.textContent).toContain('Which day?')
})

it('after Expand all, one he folds stays folded', async () => {
  await draw(row(4))
  const all = () => host.querySelector('[data-testid="org-request-all"]')!
  await click(all())
  expect(all().textContent).toBe('Collapse all')
  await click(line())
  expect(host.textContent).not.toContain('Bed 1 is planted.')
  expect(all().textContent).toBe('Expand all')
})

it('news in an open line leaves the others as they are; shut, it stands between two lines', () => {
  const runs = (news?: string) => [...'abcde'].map((key) => ({ key, rests: key !== news }))
  const no = () => false, open = (line: string) => line === 'a'
  const said = (m: ReadonlyMap<string, string>) => [...'abcde'].map((k) => m.get(k) ?? '-').join('')
  for (const id of ['th-one', 'th-two']) firstDrawn(id, { open: [], earlier: [] }, no, () => [])
  expect(said(foldsOf('th-one', runs(), no, no))).toBe('aaaaa')
  expect(said(foldsOf('th-one', runs('c'), open, no))).toBe('aaaaa')
  expect(said(foldsOf('th-one', runs('c'), no, no))).toBe('aa-dd')
  expect(said(foldsOf('th-one', runs(), no, no)), 'done with again while he looks: by itself').toBe('aa-dd')
  expect(said(foldsOf('th-two', runs(), no, (k) => k === 'b')), 'one he has open').toBe('-bccc'.replace('b', '-'))
})

let scroll = 0, away = false
const H = (li: Element) => (li.matches('.org-request-fold, .is-line') ? 40 : 400)
/** A list 600 px high; the card's pinned name 40 px; a line 40 px, a whole Request 400 px. */
function layout() {
  const g = globalThis as any, obs: any[] = [], was = { style: g.getComputedStyle, IO: g.IntersectionObserver }
  g.IntersectionObserver = class { els: Element[] = []; constructor(public cb: any) { obs.push(this) } observe(x: Element) { this.els.push(x) } disconnect() { this.els = [] } }
  g.getComputedStyle = (el: Element) => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : k === 'overflowY' ? (el === host ? 'auto' : 'visible') : '') })
  const P: any = document.body.constructor.prototype
  const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 500, width: 500 })
  const rect = function (this: Element) {
    if (this === host) return box(0, 600)
    const card = this.closest('.org-thread')
    if (!card) return box(0, 600)
    const lis = [...card.querySelectorAll('.org-thread-boxes > li')]
    const topOf = (li: Element) => 40 - scroll + lis.slice(0, lis.indexOf(li)).reduce((n, x) => n + H(x), 0)
    if (this === card) return box(-scroll, 40 + lis.reduce((n, x) => n + H(x), 0))
    if (this.closest('.org-thread-head')) return box(Math.max(0, -scroll), 40)
    const li = lis.find((x) => x === this || x.contains(this))
    if (!li) return box(-scroll, 0)
    return this === li ? box(topOf(li), H(li)) : box(topOf(li), 30)
  }
  for (const p of new Set([P, (window as any).Element?.prototype, (window as any).HTMLElement?.prototype].filter(Boolean))) {
    Object.defineProperty(p, 'getBoundingClientRect', { value: rect, configurable: true, writable: true })
    Object.defineProperty(p, 'getClientRects', { value: () => (away ? [] : [1]), configurable: true, writable: true })
  }
  Object.defineProperty(host, 'scrollHeight', { value: 5000, configurable: true })
  Object.defineProperty(host, 'clientHeight', { value: 600, configurable: true })
  Object.defineProperty(host, 'scrollTop', { get: () => scroll, set: (v) => { scroll = v }, configurable: true })
  return { obs, end: () => { g.getComputedStyle = was.style; if (was.IO) g.IntersectionObserver = was.IO; else delete g.IntersectionObserver } }
}
/** `n` Requests, those of `open` with `acted` on their answer (none: unread), the others acknowledged. */
const some = (n: number, open: number[], acted?: object) => {
  const t = row(n) as any
  t.messages.forEach((m: any, i: number) => { m.replies = [reply(`${i + 1}`, 99 - i * 5, `Bed ${i + 1} is planted.`, open.includes(i + 1) ? acted : ACK(50))] })
  t.status5 = status5Of({ ...t, status5: undefined } as never, NOW)
  return t as { id: string }
}
const ELSEWHERE = { how: 'legacy', at: at(1) }
const said = (o: any, el: Element, isIntersecting: boolean) => act(async () => { o?.cb([{ target: el, isIntersecting }]) }) // none watches the card while nothing folds by itself

for (const [name, n, open, from] of [['its title the first in view', 1, [1], 0], ['a line over it', 2, [2], 0], ['an unread one under it', 3, [2], 100]] as const) {
  it(`back from another page, what he is done with stays as he left it: ${name}`, async () => {
    scroll = 0; away = false
    const { obs, end } = layout()
    await draw(some(n, [...open]))
    await draw(some(n, [...open], ELSEWHERE))
    scroll = from
    const list = host.querySelector('.org-thread')!, o = obs.filter((x) => x.els.includes(list)).pop()
    await said(o, list, true)
    away = true
    await said(o, list, false)
    away = false
    expect(host.textContent, 'whole while he was here').toContain(`Bed ${open[0]} is planted.`)
    await said(o, list, true)
    expect(host.textContent).toContain(`Bed ${open[0]} is planted.`)
    end()
  })
}

it('the finished Request he reads stays where it is, and another finished one over it, out of his sight, stays open', async () => {
  scroll = 0; away = false
  const { obs, end } = layout()
  await draw(some(3, [2, 3]))
  await draw(some(3, [2, 3], ELSEWHERE))
  scroll = 580
  const top = card(3).getBoundingClientRect().top, out = card(2)
  await said(obs.filter((x) => x.els.includes(out)).pop(), out, false)
  expect(card(2)?.matches('.is-line') ?? true, 'it folded').toBe(false)
  expect(card(3).getBoundingClientRect().top).toBe(top)
  end()
})

it('Time: what is not for him is under the line, what he had in front of him or opened there stays where it is', () => {
  const split = (his: string, top: string[], rest: string[]) => splitForHim([...'abcd'], (x) => x, (x) => his.includes(x), { top: new Set(top), rest: new Set(rest) })
  expect(split('bd', [], [])).toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
  expect(split('d', ['b'], []), 'he did b in this visit').toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
  expect(split('bcd', ['b', 'd'], ['c']), 'news on one he has open under the line').toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
})

it('Time: the line shuts over nothing that is for him', async () => {
  let his = 'a', now = {} as ReturnType<typeof useForHim<string>>
  const Probe = () => { now = useForHim('v', 0, [...'abc'], (x) => x, (x) => his.includes(x)); return null }
  const again = () => act(async () => { root!.render(createElement(Probe)) })
  await again()
  await act(async () => now.setOpen(true))
  his = 'ab'
  await again()
  expect(now.rest, 'news on one under the open line stays there').toEqual(['b', 'c'])
  await act(async () => now.setOpen(false))
  expect(now).toMatchObject({ top: ['a', 'b'], rest: ['c'] })
})

it('in a Request that still has one for him, his presses fold nothing, and his Hide all folds what they greyed in its place', async () => {
  const some = (read: number) => {
    const t = row(1) as never as { messages: Array<{ replies: object[] }> } & Record<string, unknown>
    t.messages[0]!.replies = ['Row one is in.', 'Row two is in.', 'Row three is in.'].map((text, i) => reply(`${i + 1}`, 40 - i * 5, text, i < read ? ACK(3) : undefined))
    Object.assign(t, { id: 'th-0a1b2c3d4f77' })
    delete t.status5
    t.status5 = status5Of(t as never, NOW)
    return t
  }
  const folds = lines
  await draw(some(0))
  expect(host.querySelectorAll('[data-testid="org-response-ack"]').length, host.textContent!).toBe(3)
  await draw(some(2))
  expect(folds()).toEqual([])
  expect(host.textContent).toContain('Row one is in.')
  // Whatever name his presses were made by: here the card's own words (2026-12-26: by the message's name alone, one of them stayed open).
  noteCleared(['th-0a1b2c3d4f77'], [], [['th-0a1b2c3d4f77', 'description']])
  await draw(some(2))
  // The two he pressed: his own words stand over the one still to read under them.
  expect(folds()).toEqual(['Acknowledged (2)'])
  expect(host.textContent).not.toContain('Row one is in.')
  expect(host.textContent).toContain('Row three is in.')
  expect(host.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]').length).toBe(1)
})

it('a line says he is through and nothing of what he chose, among messages he only acknowledged and among other Requests; what never arrived it says', async () => {
  const picked = { how: 'choice', at: at(4), pick: { label: 'On Monday' } }
  const ask = (acted: object) => ({ ...reply('7', 30, 'When should I dig?', acted), kind: 'ask', from: 'ask', ask: 'When should I dig?', askId: 'ask-7', options: ['On Monday', 'On Friday'] })
  const made = (last: object[]) => {
    const t = row(3, { last: ACK(3) }) as never as { messages: Array<{ replies: object[] }> } & Record<string, unknown>
    t.messages[2]!.replies = last
    Object.assign(t, { id: `th-0a1b2c3d4f7${last.length}`, state: 'answered' })
    delete t.status5
    t.status5 = status5Of(t as never, NOW)
    return t
  }
  await draw(made([reply('6', 35, 'The spade is back.', ACK(3)), ask(picked)]))
  expect(lines()).toEqual(['Acknowledged (3)'])
  await draw(made([reply('6', 35, 'The spade is back.', ACK(3)), ask(picked), reply('8', 2, 'It is dug.')]))
  expect(lines()).toEqual(['Acknowledged (2)', 'Acknowledged (2)'])
  expect(lostIn([{ word: 'Acknowledged' }, { word: 'Your answer did not arrive', chose: true, lost: 'Your answer did not arrive' }])).toBe('Your answer did not arrive')
})

// A card whose head says "Needs you" must show the open question, also when a later message has the agent at work.
// A short reaction to an answer must not be read as a question that has no answer.
describe('a question he is asked, and his questions nobody answered, are on the card however it came to be drawn', () => {
  const serve = (t: object) => ({ ...t, status5: status5Of(t as never, NOW) }) as never as { id: string }
  const his = (n: number, minAgo: number, text: string, more: object = {}) => ({ id: `tm-0a1b2c3d4f${String(n).padStart(2, '0')}`, at: at(minAgo), text, via: 'chat', by: 'human', ownAnswer: true, req: n, round: 'A', ...more })
  const ans = (n: string, minAgo: number, text: string, acted?: object) => ({ ...reply(n, minAgo, text, acted), kind: 'answer', from: 'answer' })
  const base = (id: string, messages: object[], more: object = {}) => named({ id: `th-0a1b2c3d5${id}`, title: 'Beds', titled: true, state: 'answered', createdAt: at(110), updatedAt: at(2), messages, ...more })
  const ASK = { ask: 'Which shade do we put up?', askId: 'ak-0a1b2c3d01' }, WORDS = 'Both stand in pots at the nursery.'
  const question = (more: object = {}) => ({ name: 'A2', id: 'rp-0a1b2c3d4e22', at: at(70), filedAt: at(70), kind: 'ask', from: 'ask', text: WORDS, ...ASK, options: ['A new net', 'Hurdles'], placed: true, ...more })
  const thanks = (n: number, req: number, minAgo: number) => ({ ...his(n, minAgo, 'ok, thanks', { reactsTo: { req } }), req: undefined })
  const entry = (key: string) => host.querySelector(`[data-testid="org-thread-entry"][data-request="${key}"]`)!
  const [FERNS, ROSES] = ['tm-0a1b2c3d4f01', 'tm-0a1b2c3d4f02']

  const WAYS: Record<string, object[]> = {
    'beside an answer he read': [ans('1', 80, 'Two hours at noon.', ACK(60)), question({ keptOpen: at(50) })],
    'the only thing said there': [question({ keptOpen: at(50) })],
    'with no words but its own': [ans('1', 80, 'Two hours at noon.', ACK(60)), question({ text: '', keptOpen: at(50) })],
  }
  it.each(Object.keys(WAYS))('kept open while the agent is at work, %s: it is asked once, with its choices and his own answer, and needs him', async (way) => {
    const id = `00${Object.keys(WAYS).indexOf(way) + 1}`
    const t = serve(base(id, [his(1, 90, 'What shade do the ferns get?', { asks: 'Shade for the ferns', replies: WAYS[way] }), his(2, 50, 'Did the roses freeze?', { asks: 'Roses', replies: [ans('3', 30, 'They are fine.', ACK(20))] })], { state: 'working', askId: ASK.askId }))
    expect((t as unknown as { status5: { thread: string } }).status5.thread).toBe('decide')
    await draw(t)
    // Asked as any decision that waits (kept-question.ts): in a box of its own, with its choices and his own answer.
    const box = host.querySelector('[data-decision-box]')!
    expect(host.textContent!.split(ASK.ask).length - 1, 'the question, once').toBe(1)
    expect([box.textContent!.includes(ASK.ask), box.textContent!.includes('Needs you') || host.querySelector('[data-testid="org-thread-state"]')!.textContent!.includes('Needs you')]).toEqual([true, true])
    expect([...box.querySelectorAll('[data-testid="org-answer-option"]')].map((x) => x.textContent)).toEqual([expect.stringContaining('A new net'), expect.stringContaining('Hurdles')])
    expect(box.querySelectorAll('textarea').length, 'his own answer, the last of them').toBe(1)
    expect(entry(ROSES).hasAttribute('data-folded'), 'the one he is through with').toBe(true)
    const items = byConversation([t as never], new Set(), NOW, FACTS)
    expect(items.filter((c) => !c.read && JSON.stringify(c.b).includes(ASK.ask)).length, 'by conversation too').toBe(1)
  })
  it('his "ok, thanks" the agent marked as asking nothing, under a question met by the open decision, leaves that question answered', async () => {
    await draw(serve(base('010', [his(1, 90, 'What shade do the ferns get?', { asks: 'Shade for the ferns', replies: [question()] }), { ...thanks(7, 1, 50), asksNothing: { by: 'task:ferns', at: at(49) } }], { state: 'needs', ...ASK, needsAt: at(70), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: WORDS, replyAt: at(70) })))
    expect(host.textContent).not.toContain('No reply yet')
  })
  it.each(['reply', 'slot', 'summary'].flatMap((way) => [[way, false], [way, true]] as Array<[string, boolean]>))('a question the server lists as unanswered is not done with by conversation: the other Request answered by %s, his thanks after it: %s', (way, said) => {
    const last = { ...ans('4', 5, 'The tulips are fine too.'), ...(way === 'summary' ? { from: 'summary' } : {}) }
    const t = serve(base('020', [
      his(1, 100, 'Can the old alarm go off?', { asks: 'Can the old alarm go off?', replies: [ans('1', 90, 'Not yet.', ACK(60))] }),
      his(2, 80, 'Did the roses freeze?', { asks: 'Did the roses freeze?', replies: [ans('2', 70, 'No, they are fine.', ACK(60))] }),
      his(3, 40, 'and who hears the bell', { sameAs: FERNS }),
      ...(said ? [thanks(8, 3, 35)] : []),
      his(4, 30, 'and the tulips', { sameAs: ROSES, replies: [last], ...(way === 'slot' ? { answer: { text: last.text, at: last.at } } : {}) }),
      // Still at work: the server lists his question (thread-status5.ts coveredIn).
    ], { state: 'working', ...(way === 'summary' ? { reply: last.text, replyAt: last.at, latest: 'x' } : {}) }))
    expect((t as unknown as { status5: { unanswered?: string[] } }).status5.unanswered).toEqual(['tm-0a1b2c3d4f03'])
    expect(byConversation([t as never], new Set(), NOW, FACTS).filter((c) => c.b?.messages.some((m) => m.id === 'tm-0a1b2c3d4f03')).map((c) => c.read)).toEqual([false])
  })
})

it('a Request with a question asked later in it says WIP until that is answered, whatever is answered in another Request', async () => {
  const say = (n: string, minAgo: number, text: string, acted?: object) => ({ ...reply(n, minAgo, text, acted), kind: 'answer', from: 'answer' })
  const his = (n: number, minAgo: number, text: string, more: object) => ({ id: `tm-0a1b2c3d4f${String(n).padStart(2, '0')}`, at: at(minAgo), text, via: 'chat', by: 'human', ownAnswer: true, req: n, round: 'A', ...more })
  const [alarm, roses] = ['tm-0a1b2c3d4f01', 'tm-0a1b2c3d4f02']
  const thread = (last: object | undefined, over: object = {}) => {
    const t = { id: 'th-0a1b2c3d4f66', title: 'The old alarm', titled: true, state: last ? 'answered' : 'working', createdAt: at(110), updatedAt: at(2), messages: [
      his(1, 100, 'Can the old alarm go off?', { asks: 'Can the old alarm go off?', replies: [say('1', 90, 'Not yet, wait for one more night.', ACK(60))] }),
      his(2, 80, 'Did the roses freeze?', { asks: 'Did the roses freeze?', replies: [say('2', 70, 'No, they are fine.', ACK(60))] }),
      his(3, 40, 'and who hears the bell', { sameAs: alarm }),
      his(4, 30, 'and the tulips', { sameAs: roses, ...(last ? { replies: [last] } : {}) }),
    ], ...over }
    return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
  }
  const alarmSays = () => host.querySelector(`[data-request="${alarm}"]`)!.textContent!
  await draw(thread(undefined))
  expect(alarmSays()).toContain('WIP')
  for (const acted of [undefined, ACK(1)]) {
    const t = thread(say('4', 5, 'The tulips are fine too.', acted))
    expect((t as never as { status5: { unanswered?: string[] } }).status5.unanswered).toEqual(['tm-0a1b2c3d4f03'])
    await draw(t)
    expect(alarmSays(), acted ? 'the other answer read' : 'the other answer to read').toContain('WIP')
  }
  // Answered in its own Request, by the words under the message after it: it waits no more.
  const own = thread(say('4', 5, 'The tulips are fine too.', ACK(1))) as never as { messages: object[] }
  await draw({ ...own, status5: status5Of({ ...own, messages: [...own.messages, his(5, 4, 'the bell I mean', { sameAs: alarm, replies: [say('5', 3, 'Your neighbour hears it.')] })] } as never, NOW), messages: [...own.messages, his(5, 4, 'the bell I mean', { sameAs: alarm, replies: [say('5', 3, 'Your neighbour hears it.')] })] } as never)
  expect(alarmSays()).not.toContain('WIP')
})

it('words that only tell how the work goes are no answer: beside them, live or loaded anew, its Request says WIP, or that it needs him', async () => {
  const words = 'Still at it: the tape is out again.'
  const t = { id: 'th-0a1b2c3d4f09', title: 'Beds', titled: true, state: 'working', createdAt: at(110), updatedAt: at(5), messages: [
    { id: 'tm-0a1b2c3d4f01', at: at(100), text: 'Does the bed drain?', via: 'chat', req: 1, round: 'A', ownAnswer: true, asks: 'Drain', replies: [{ ...reply('1', 99, 'It drains.'), kind: 'answer', from: 'answer', acted: ACK(98) }] },
    { id: 'tm-0a1b2c3d4f02', at: at(20), text: 'and how deep is it', via: 'chat', req: 2, round: 'A', ownAnswer: true, sameAs: 'tm-0a1b2c3d4f01', replies: [{ ...reply('2', 5, words), kind: 'update', from: 'summary', told: true, acted: { at: at(5), how: 'told' } }] },
  ] }
  const drawn = { ...t, status5: status5Of(t as never, NOW) }
  expect(drawn.status5.unanswered).toEqual(['tm-0a1b2c3d4f02'])
  await draw(drawn)
  expect(entries().map((x) => x.textContent!.replace(/\s+/g, ' '))).toEqual([expect.stringMatching(/^Request 1 Drain\s*WIP\s*Acknowledged\s*and how deep is it/)])
  expect(entries()[0]!.textContent, 'words that only tell are in the line').not.toContain(words)
  // Beside words he has to read, which answer none of his and stand in its Request: what he asked stands all the same.
  const news = { ...t, messages: [t.messages[0]!, { ...t.messages[1]!, replies: [{ ...reply('3', 8, 'The spade is back.'), kind: 'answer', from: 'summary', noAnswer: true }, ...t.messages[1]!.replies] }] }
  await draw({ ...news, status5: status5Of(news as never, NOW) })
  const said = entries().map((x) => x.textContent!)
  expect(said, said.join('\n')).toHaveLength(1)
  expect(said[0]!.replace(/\s+/g, ' ')).toMatch(/Needs you.*Acknowledged.*and how deep is it.*The spade is back\..*Needs you/)
  expect(said[0]!.match(/WIP/g), 'his question waits').toHaveLength(1)
  expect(said[0]).not.toContain(words)
  await click(entries()[0]!.querySelector('[data-testid="org-request-read"]')!)
  expect(entries().map((x) => x.textContent!).join('\n')).toContain(words)
})

it.each([['to read', undefined], ['read', ACK(3)]] as Array<[string, object | undefined]>)('words of the agent that answer none of his, %s, are never the answer of the question they stand under', async (_how, acted) => {
  const words = 'The corner house hears it first.'
  const say = (n: string, min: number, text: string, more: object = {}) => ({ ...reply(n, min, text), kind: 'answer', from: 'answer', ...more })
  const his = (n: number, min: number, text: string, more: object) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(min), text, via: 'chat', req: n, round: 'A', ownAnswer: true, ...more })
  const t = named({ id: 'th-0a1b2c3d4f08', title: 'Beds', titled: true, state: 'answered', createdAt: at(110), updatedAt: at(5), reply: words, replyAt: at(5), reply_by: 'task:x', messages: [
    his(1, 100, 'Can the alarm go off?', { asks: 'Alarm', replies: [say('1', 99, 'Answer one.', { acted: ACK(98) })] }),
    his(2, 90, 'Did the roses freeze?', { asks: 'Roses', replies: [say('2', 89, 'Answer two.', { acted: ACK(88) })] }),
    his(3, 20, 'who hears the bell', { sameAs: 'tm-0a1b2c3d4f01' }),
    his(4, 15, 'and the tulips', { sameAs: 'tm-0a1b2c3d4f02', replies: [say('4', 5, words, { from: 'summary', noAnswer: true, ...(acted ? { acted } : {}) })] }),
  ] })
  const drawn = { ...t, status5: status5Of(t as never, NOW) }
  await draw(drawn)
  const says = entries().map((x) => x.textContent!)
  // The two questions wait, and the words, which answer neither, stand in the Request that holds them: read, behind its line.
  expect(says, says.join('\n')).toHaveLength(2)
  const own = says.find((x) => x.includes('Roses'))!
  expect([own.includes('Needs you'), own.includes('WIP'), own.includes(words)]).toEqual([!acted, true, !acted])
  expect(says.find((x) => x !== own)).toContain('WIP')
  // By conversation too, neither question is done with.
  const waits = byConversation([drawn as never], new Set(), NOW, FACTS).filter((c) => (c.run ?? [c.b!]).some((b) => b.messages.some((m) => m.id === 'tm-0a1b2c3d4f03' || m.id === 'tm-0a1b2c3d4f04')))
  expect(waits.map((c) => c.read)).toEqual([false, false])
})

// Marking a message unread removes the Collapse key beside its Request's name. On a narrow screen the name then wraps to fewer lines, so its height is kept to stop everything under it from moving up.
it('a Request he opened and then marked unread keeps the height of its name, whatever goes from beside it', async () => {
  await draw(row(2, { last: ACK(1) }))
  await click(host.querySelector('[data-testid="org-request-all"]')!)
  const name = () => card(2).querySelector('.org-request-title') as HTMLElement
  expect(name().textContent, host.textContent!).toContain('Collapse')
  expect(name().getAttribute('style') ?? '').toBe('')
  Object.defineProperty(name(), 'offsetHeight', { value: 76, configurable: true })
  await draw(row(2))
  expect(name().textContent).toContain('Needs you')
  expect(name().textContent).not.toContain('Collapse')
  expect(name().getAttribute('style')).toMatch(/min-height:\s*76px/)
  // Read again and folded by its own key, it is a line like any other, of its own height.
  await draw(row(2, { last: ACK(1) }))
  await click(name().querySelector('button')!)
  expect(name()?.getAttribute('style') ?? '').toBe('')
})
