/**
 * The card's own key counts what is left on two Requests or more (web/src/components/org/CardAckAll.tsx): one left has its own
 * Acknowledge, and a second key for the same press was one too many (2026-12-25, the user: "I do not want these extra
 * things"). Real React on a DOM; invented garden words.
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
const { status5Of } = await import('../../src/core/org/thread-status5')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { drawAnew, useDrawingOf } = await import('../../web/src/components/org/drawn-open')
const { useStayHeld } = await import('../../web/src/components/org/ConversationStatus')
const { useListClear } = await import('../../web/src/components/org/stay-clear-all')
const { requestSwitches } = await import('../helpers/request-page')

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
  g.HTMLElement = dom.window.HTMLElement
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


const BEDS = [1, 2, 3]
/** The Requests that have a title. */
let titles = new Set(BEDS)
/** Three Requests with one answer each; `read`: those he acknowledged. */
const row = (read: readonly number[]) => {
  const t = { id: 'th-0a1b2c3d4f07', title: 'Beds', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), messages: BEDS.map((n) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(60 - n * 10), text: `Dig bed ${n}.`, title: `Bed ${n}`, ...(titles.has(n) ? { asks: `When is bed ${n} dug` } : {}), via: 'chat', by: 'human', req: n, round: 'A',
    replies: [{ name: `A${n}`, id: `rp-0a1b2c3d4e0${n}`, at: at(58 - n * 10), filedAt: at(58 - n * 10), kind: 'answer', text: `Bed ${n} is dug.`, from: 'summary', placed: true, ...(read.includes(n) ? { acted: { how: 'ack', at: at(1) } } : {}) }] })) }
  return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
}

let server = row([])
/** A reader of the list's own context, drawn in it. */
let under: unknown = null
/** What each press sent. */
const sent: object[] = []
let list: ReturnType<typeof useAckStay>
function List({ t, gone }: { t: object; gone?: boolean }) {
  list = useAckStay({ threads: [t], error: null, update: async (_id: string, p: object, _c?: string, o?: { saved?: (t: object) => void }) => { sent.push(p); o?.saved?.(server); return true }, split: async () => true, heard: () => {} } as never, 'node-beds', { every: true } as never)
  const all = gone ? [] : list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, under, ...all.map((x) => createElement(ThreadItem, { key: x.id, t: x, all, shared: new Set(), tasks: [], state: list.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never)))) as never
}
const draw = (t: object) => act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
const press = async (n: number, read: readonly number[]) => {
  server = row(read)
  const ack = host.querySelector(`[data-request="tm-0a1b2c3d4f0${n}"] :is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"])`)!
  await act(async () => { ack.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await draw(server)
}
const key = () => host.querySelector('[data-testid="org-thread-ack-all"]')?.textContent ?? null
const room = () => host.querySelectorAll('.org-thread-ack-all-room').length
const own = () => host.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]').length

it('counts two left, gives way to the last one\'s own key with its room kept, and is not there when he comes back', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  await draw(row([]))
  expect(key(), host.textContent!).toContain('Acknowledge 3 requests')
  await press(3, [3])
  expect(key()).toContain('Acknowledge 2 requests')
  await press(2, [2, 3])
  expect(key(), 'one left').toBeNull()
  expect(room(), 'nothing beside it moves').toBe(1)
  expect(own()).toBeGreaterThan(0)
  await act(async () => { root!.unmount() })
  root = createRoot(host)
  await draw(server)
  expect([key(), room()], 'he comes back').toEqual([null, 0])
  expect(host.textContent).toContain('Bed 1 is dug.')
})

// 2026-12-26: two boxes with no title and five answers said "Acknowledge 2 replies", and his press read all five.
it.each([['none has a title', []], ['one has none', [1, 3]]])('says no number where a box it reads is no Request: %s', async (_what, titled) => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  titles = new Set(titled)
  await draw(row([]))
  expect(key(), host.textContent!).toBe('Acknowledge all')
  await press(2, [2])
  expect(key(), 'the same words as his presses go on').toBe('Acknowledge all')
  titles = new Set(BEDS)
})

it('one he just acknowledged stays open with its Undo when the next answer comes in its Request', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  /** One Request with `n` answers; `read`: those he acknowledged. */
  const one = (n: number, read: readonly number[]) => {
    const words = (i: number) => `Row ${i} is raked and level.`
    const t = { id: 'th-0a1b2c3d4f08', title: 'Rows', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), messages: [{ id: 'tm-0a1b2c3d4f11', at: at(50), text: 'Rake the rows.', title: 'Rows', via: 'chat', by: 'human', req: 1, round: 'A',
      replies: Array.from({ length: n }, (_, k) => k + 1).map((i) => ({ name: `A${i}`, id: `rp-0a1b2c3d4e1${i}`, at: at(40 - i), filedAt: at(40 - i), kind: 'answer', text: words(i), from: 'summary', placed: true, ...(read.includes(i) ? { acted: { how: 'ack', at: at(1) } } : {}) })) }] }
    return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
  }
  const says = (i: number) => host.textContent!.split(`Row ${i} is raked and level.`).length - 1
  await draw(one(2, []))
  expect([says(1), says(2)]).toEqual([1, 1])
  server = one(2, [2])
  const keys = host.querySelectorAll('[data-testid="org-response-ack"]')
  await act(async () => { keys[keys.length - 1]!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await draw(server)
  expect([says(1), says(2)], 'greyed in its place').toEqual([1, 1])
  server = one(3, [2])
  await draw(server)
  expect([says(1), says(2), says(3)], host.textContent!).toEqual([1, 1, 1])
})

// 2026-12-26: three threads merged into one, all he had read in none: the first post's box held two messages, and the key named one of them. They are one Request now, with one key for all (2026-12-28).
it('names every message he has not read, the ones that share a box too', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  const said = (n: number, ago: number, text: string, more: object = {}) => ({ name: `A${n}`, n, id: `rp-0a1b2c3d4e2${n}`, at: at(ago), filedAt: at(ago), kind: 'update', from: 'summary', text, ...more })
  const card = { id: 'th-0a1b2c3d4f09', title: 'Hedge trim', titled: true, state: 'answered', createdAt: at(20), updatedAt: at(5), nextN: 4, reply: 'One gap by the gate.', replyAt: at(17), messages: [],
    opener: { text: 'Trimmed on Monday.', at: at(18), from: 'node', by: 'task:node-beds', req: 14, round: 'A', id: 'rp-0a1b2c3d4e29', replies: [
      said(1, 18, 'Trimmed on Monday.', { kind: 'answer', from: 'opener' }), said(2, 19, 'The hedge is two metres.', { was: { thread: 'th-0a1b2c3d4f0a', n: 1 } }), said(3, 17, 'One gap by the gate.', { was: { thread: 'th-0a1b2c3d4f0b', n: 1 } })] } }
  const t = { ...card, status5: status5Of(card as never, NOW) } as never as { id: string }
  server = t
  await draw(t)
  sent.length = 0
  await act(async () => { host.querySelector('[data-testid="org-thread-entry-ack"]')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  const named = JSON.stringify(sent)
  for (const at_ of [at(18), at(19), at(17)]) expect(named, host.textContent!).toContain(at_)
})

// 2026-12-26: after the Undo of his Clear all the Request he had acknowledged came back as its line, with no grey and no Undo of its own.
it.each([
  ['whole and greyed, as it stood in front of him', false],
  // The page folds one he is through with once its card is out of his sight (request-folds.tsx).
  ['as the line it was by then, out of his sight since', true],
])('the Undo of his Hide all brings a Request he acknowledged back %s', async (_as, away) => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  /** Two messages with no title, as the server serves one stored with its answer beside it; the first one read or not. */
  const barrel = (read: boolean) => {
    const q = (n: number, ago: number, text: string, said: string, seen: boolean) => ({ id: `tm-0a1b2c3d4f3${n}`, at: at(ago), text, via: 'chat', readsNothing: true, answer: { text: said, at: at(ago - 1), part: true }, ...(seen ? { readAt: at(1) } : {}) })
    const t = { id: 'th-0a1b2c3d4f0c', title: 'Rain barrel', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), messages: [q(1, 48, 'Is the rain barrel full?', 'It is half full.', read), q(2, 46, 'After the storm?', 'Full, and the overflow runs to the pond.', false)] }
    return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
  }
  const first = () => host.querySelector('[data-request="tm-0a1b2c3d4f31"]')!
  let clear: import('../../web/src/components/org/stay-clear-all').ListClear | null = null, about = '', drawing = ''
  // What the card holds of its description, as OrgThreads.tsx asks it.
  const Reads = ({ now }: { now: string }) => { clear = useListClear(); drawing = useDrawingOf('th-0a1b2c3d4f0c'); about = useStayHeld('th-0a1b2c3d4f0c', now); return null }
  under = createElement(Reads, { now: 'The barrel under the shed roof.' })
  await draw(barrel(false))
  server = barrel(true)
  await act(async () => { first().querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await draw(server)
  expect(first().hasAttribute('data-ack-stay-box'), first().outerHTML).toBe(true)
  if (away) {
    drawAnew(drawing)
    await draw(server)
    expect(first().hasAttribute('data-folded'), first().outerHTML).toBe(true)
  }
  await act(async () => { clear!.run() })
  await draw(server)
  expect(first().hasAttribute('data-folded'), first().outerHTML).toBe(true)
  // Its description, rewritten while it stands cleared, is no part of what he acknowledged: it comes back as it is now.
  under = createElement(Reads, { now: 'The barrel, moved beside the pond.' })
  await draw(server)
  await act(async () => { clear!.back!.run() })
  await draw(server)
  expect([first().hasAttribute('data-folded'), first().hasAttribute('data-ack-stay-box'), first().textContent!.includes('It is half full.')], first().outerHTML).toEqual([away, !away, !away])
  expect(about).toBe('The barrel, moved beside the pond.')
  under = null
})

// The card gone whole: made anew by the Undo, it must not be drawn by what is read by then.
it('the Undo of his Hide all brings a card he acknowledged whole back as it stood, its Request no line', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  const liner = (read: boolean) => {
    const t = { id: 'th-0a1b2c3d4f0d', title: 'Pond liner', titled: true, state: read ? 'done' : 'answered', createdAt: at(60), updatedAt: at(5), messages: [{ id: 'tm-0a1b2c3d4f41', at: at(48), text: 'Is the liner sound?', via: 'chat', readsNothing: true, answer: { text: 'The liner has one small tear.', at: at(47), part: true }, ...(read ? { readAt: at(1) } : {}) }] }
    return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
  }
  const first = () => host.querySelector('[data-request="tm-0a1b2c3d4f41"]')
  let clear: import('../../web/src/components/org/stay-clear-all').ListClear | null = null
  under = createElement(() => { clear = useListClear(); return null })
  await draw(liner(false))
  server = liner(true)
  await act(async () => { host.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"]')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await draw(server)
  expect([first()!.hasAttribute('data-folded'), host.textContent!.includes('one small tear')], host.innerHTML).toEqual([false, true])
  await act(async () => { clear!.run() })
  // The list this card left: nothing of it is on the page, so what is kept of its drawing goes.
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t: server, gone: true } as never))) })
  await act(async () => { await new Promise<void>((done) => { setImmediate(() => setTimeout(done, 0)) }) })
  expect(first()).toBeNull()
  await act(async () => { clear!.back!.run() })
  await draw(server)
  expect([first()!.hasAttribute('data-folded'), host.textContent!.includes('one small tear')], first()!.outerHTML).toEqual([false, true])
  under = null
})

// 2026-12-26: a Request held the line "Acknowledged, 2" over what he had yet to read. The card left with his Clear all, and its Undo drew that line open.
it('the Undo of his Hide all leaves a line of messages the line it was, and what he pressed open', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  const rows = (read: readonly number[]) => {
    const t = { id: 'th-0a1b2c3d4f0e', title: 'Rows', titled: true, state: 'answered', ...(read.length > 2 ? { closed: { how: 'acked', at: at(1), by: 'human' } } : {}), createdAt: at(60), updatedAt: at(5), messages: [{ id: 'tm-0a1b2c3d4f51', at: at(50), text: 'Rake the rows.', asks: 'Are the rows raked', via: 'chat', by: 'human', req: 1, round: 'A',
      replies: [1, 2, 3, 4].map((i) => ({ name: `A${i}`, id: `rp-0a1b2c3d4e5${i}`, at: at(40 - i), filedAt: at(40 - i), kind: 'answer', text: `Row ${i} is raked and level.`, from: 'summary', placed: true, ...(read.includes(i) ? { acted: { how: 'ack', at: at(i > 2 ? 1 : 20) } } : {}) })) }] }
    return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
  }
  const stands = () => [host.querySelectorAll('[data-testid="org-request-read"][aria-expanded="false"]').length, ...[1, 2, 3, 4].map((i) => host.textContent!.includes(`Row ${i} is raked`))]
  let clear: import('../../web/src/components/org/stay-clear-all').ListClear | null = null
  under = createElement(() => { clear = useListClear(); return null })
  await draw(rows([1, 2]))
  expect(stands(), host.innerHTML).toEqual([1, false, false, true, true])
  server = rows([1, 2, 3, 4])
  await act(async () => { host.querySelector('[data-testid="org-thread-entry-ack"]')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await draw(server)
  expect(stands(), 'his press folds and opens nothing').toEqual([1, false, false, true, true])
  await act(async () => { clear!.run() })
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t: server, gone: true } as never))) })
  await act(async () => { await new Promise<void>((done) => { setImmediate(() => setTimeout(done, 0)) }) })
  await act(async () => { clear!.back!.run() })
  await draw(server)
  expect(stands(), host.innerHTML).toEqual([1, false, false, true, true])
  under = null
})
