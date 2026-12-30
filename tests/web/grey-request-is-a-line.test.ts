/**
 * A grey Request (nothing in it waits for him) is one line in every drawing of its card: opened fresh, entered in another list while a
 * card of it is on the page already, and at his Hide all, whatever stands in it and however it came to stand open: a list has to be
 * scrolled past what is done with else. By the rule and not by case: whatever is in the thread, no grey Request may stand whole.
 * Real React on a DOM; invented garden words.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k], experimentOnAt: (k: string) => (flags[k] ? '2025-12-01T00:00:00.000Z' : undefined) }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useListClear } = await import('../../web/src/components/org/stay-clear-all')
const { requestSwitches } = await import('../helpers/request-page')

type Row = Record<string, unknown>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack']

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
/** One list of the page (a pane, or a chat's card), with a store of its own. */
interface Place { host: HTMLElement; draw: (t: Row) => Promise<void>; hideAll: () => Promise<void>; undo: () => Promise<void>; end: () => Promise<void> }
let places: Place[] = []
let server: Row = {}
const serve = (t: Row): Row => ({ ...t, status5: status5Of(t as never, NOW) })
async function place(t: Row): Promise<Place> {
  const host = document.createElement('div'), root = createRoot(host)
  document.body.appendChild(host)
  let clear: { run: () => void; back: { run: () => void } | null } | null = null
  const Reads = () => { clear = useListClear() as never; return null }
  const List = ({ row }: { row: Row }) => {
    const list = useAckStay({ threads: [row], error: null, update: async (_id: string, _p: object, _c?: string, o?: { saved?: (x: object) => void }) => { o?.saved?.(server); return true }, split: async () => true, heard: () => {}, subscribeLeft: () => () => {} } as never, 'node-beds', { every: true } as never)
    const all = list.state.threads!
    return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, createElement(Reads), ...all.map((x) => createElement(ThreadItem, { key: x.id, t: x, all, shared: new Set(), tasks: [], state: list.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never)))) as never
  }
  const draw = (row: Row) => act(async () => { root.render(createElement(MemoryRouter, null, createElement(List, { row }))) }) as unknown as Promise<void>
  const p: Place = { host, draw, hideAll: () => act(async () => { clear!.run() }) as never, undo: () => act(async () => { clear!.back!.run() }) as never, end: () => act(async () => { root.unmount() }) as never }
  places.push(p)
  await draw(t)
  return p
}
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))) })
afterEach(async () => {
  for (const p of places) await p.end()
  places = []
  // What a card was drawn as goes a tick after the last one of its thread.
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
})

const ID = 'th-0a1b2c3d7f01', FIRST = 'tm-0a1b2c3d7f11', ASK = 'What goes in the first bed?', BEDS = ['Leeks', 'Beans']
const options = BEDS.map((label, i) => ({ id: `o${i}`, label }))
const reply = (n: number, min: number, text: string, more: Row = {}): Row => ({ name: `A${n}`, id: `rp-0a1b2c3d7e${String(n).padStart(2, '0')}`, n, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
const READ = { acted: { how: 'ack', at: at(100) } }
/** What may stand in the Request beside the rest, each of it handled. */
const PARTS: Record<string, Row[]> = {
  'an answer he read': [reply(1, 290, 'The first bed is dug.', READ)],
  'words that only tell': [reply(2, 280, 'Still at it: the tape is out.', { kind: 'update', told: true, acted: { how: 'told', at: at(280) } })],
  'a decision he picked': [reply(3, 270, 'Which spade for the edge?', { kind: 'ask', from: 'ask', ask: 'Which spade for the edge?', askId: 'ask-edge', options: ['The flat one', 'The round one'], acted: { how: 'choice', at: at(210), ended: true, pick: { label: 'The flat one' } } })],
  'a decision a newer one replaced': [reply(4, 260, 'Where does the hose go?', { kind: 'ask', from: 'ask', ask: 'Where does the hose go?', askId: 'ask-hose', options: ['Left', 'Right'], acted: { how: 'legacy', at: at(200) } })],
  'words that name none of his': [reply(5, 250, 'The compost is in.', { kind: 'update', noAnswer: true, ...READ })],
}
const mine = (id: string, min: number, text: string, more: Row = {}): Row => ({ id, at: at(min), text, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', ...more })
const row = (messages: Row[], more: Row = {}): Row => serve({ id: ID, title: 'Beds by the wall', titled: true, state: 'answered', createdAt: at(400), updatedAt: at(1), entriesRead: { description: at(1) }, messages, ...more })
const first = (replies: Row[]) => mine(FIRST, 300, 'Plant the beds by the wall.', { req: 1, asks: 'Plant the beds', replies })
/** Another Request, still his to read: the card holds more than what he is done with. */
const other = (n = 1) => mine('tm-0a1b2c3d7f12', 40, 'And the hedge?', { req: 2, round: 'B', asks: 'The hedge', replies: [reply(60 + n, 30 - n, `The hedge is cut, part ${n}.`)] })
const asks = (min: number) => reply(9, min, ASK, { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-bed', options: BEDS })
const needs = { state: 'needs', ask: ASK, askId: 'ask-bed', needsAt: at(60), options, reply: ASK, replyAt: at(60), replyIs: 'reply' }
const picked = (min: number, more: Row = {}) => ({ ...asks(min), acted: { how: 'choice', at: at(0), ended: true, pick: { label: 'Leeks' } }, ...more })
const decided = { asked: ASK, askId: 'ask-bed', label: 'Leeks', at: at(0), options }

/** THE rule: the grey Requests that stand whole. */
const greyWhole = (p: Place) => [...p.host.querySelectorAll('li[data-testid="org-thread-entry"][data-grey]:not(.is-line)')].map((x) => `${x.getAttribute('data-request')} ${x.querySelector('.org-request-name')?.textContent}`)
/** A Request that says it needs him has in its own box what he can read or decide, with its key; and one Request is one box. */
const wrong = (p: Place) => {
  const heads = [...p.host.querySelectorAll('li[data-request]')].map((x) => ({ x, name: x.querySelector('.org-request-name')?.textContent ?? '', says: x.querySelector('.org-request-title .org-request-state, .org-request-title [data-testid="org-conversation-status"]')?.textContent ?? '' }))
  const empty = heads.filter(({ x, says }) => says.includes('Needs you') && !x.querySelector(':is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-answer-option"]):not([disabled])')).map(({ name }) => `${name} needs him for nothing`)
  const numbers = heads.map(({ name }) => name).filter((n) => /^Request \d/.test(n))
  return [...empty, ...numbers.filter((n, i) => numbers.indexOf(n) !== i).map((n) => `${n} twice`)]
}
const all = (p: Place) => [...p.host.querySelectorAll('li[data-request]')].length
const click = async (p: Place, sel: string) => {
  const el = p.host.querySelector(sel)
  expect(el, `${sel} in ${p.host.textContent}`).not.toBeNull()
  await act(async () => { el!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
}
const names = Object.keys(PARTS)
/** Every way to put them together. */
const MIXES = Array.from({ length: 2 ** names.length - 1 }, (_, i) => names.filter((_n, k) => (i + 1) & (1 << k)))

describe('no grey Request stands whole', () => {
  it.each(MIXES.map((m) => [m.join(', '), m] as const))('the card opened fresh, with %s', async (_name, mix) => {
    const p = await place(row([first(mix.flatMap((k) => PARTS[k]!)), other()]))
    expect(greyWhole(p)).toEqual([])
    expect(wrong(p)).toEqual([])
    expect(p.host.textContent, 'what he has not read is there').toContain('The hedge is cut, part 1.')
    // He opens all of it, then hides it.
    if (p.host.querySelector('[data-testid="org-request-all"]')) await click(p, '[data-testid="org-request-all"]')
    await p.hideAll()
    expect(greyWhole(p), 'after Hide all').toEqual([])
    expect(p.host.textContent, 'what he has not read is there').toContain('The hedge is cut, part 1.')
  })

  it.each(['his choice', 'his Acknowledge'].flatMap((how) => ['this list', 'the other list'].map((from) => [how, from] as const)))('done with in front of him by %s: it stays as he looks, and is a line in the list he enters next and at Hide all, pressed in %s', async (how, from) => {
    const choice = how === 'his choice', rest = [...PARTS['an answer he read']!, ...PARTS['a decision he picked']!]
    const p = await place(choice ? row([first([...rest, asks(60)]), other()], needs) : row([first([...rest, reply(8, 60, 'The second bed is dug.')]), other()]))
    server = choice ? row([first([...rest, picked(60)]), other()], { decided: [decided], picks: [decided] }) : row([first([...rest, reply(8, 60, 'The second bed is dug.', { acted: { how: 'ack', at: at(0) } })]), other()])
    await click(p, choice ? '[data-testid="org-answer-option"]' : `[data-request="${FIRST}"] :is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"])`)
    expect(wrong(p), 'at his press').toEqual([])
    await p.draw(server)
    expect(wrong(p), 'once the server has it').toEqual([])
    expect(all(p), 'nothing folds as he looks').toBeGreaterThan(1)
    const stood = p.host.querySelector(`li[data-request="${FIRST}"]:not(.is-line)`)
    expect(stood, 'nothing folds as he looks').not.toBeNull()
    // The pane he opens beside it, or the chat's card beside the pane.
    const next = await place(server)
    expect(greyWhole(next), 'entered anew').toEqual([])
    expect(p.host.contains(stood), 'and nothing moves in the one he left standing').toBe(true)
    // Hide all in either of them, his own press still held in the other.
    await (from === 'this list' ? p : next).hideAll()
    await p.draw(server)
    expect(greyWhole(p), 'after Hide all').toEqual([])
    expect(p.host.textContent).toContain('The hedge is cut, part 1.')
  })

  it('two Requests the agent puts together while the card is drawn are one box', async () => {
    const p = await place(row([first(PARTS['an answer he read']!), other()]))
    expect(wrong(p)).toEqual([])
    const { asks: _asks, ...hedge } = other()
    await p.draw(row([first(PARTS['an answer he read']!), { ...hedge, sameAs: FIRST, req: 1, round: 'A' }]))
    expect(wrong(p)).toEqual([])
    expect(p.host.textContent).toContain('The hedge is cut, part 1.')
  })

  it('two Requests he is done with, put together while the card is drawn, stay behind their line', async () => {
    const hedge = mine('tm-0a1b2c3d7f12', 120, 'And the hedge?', { req: 2, round: 'B', asks: 'The hedge', replies: [reply(61, 110, 'The hedge is cut.', READ)] })
    const pond = mine('tm-0a1b2c3d7f13', 40, 'And the pond?', { req: 3, round: 'C', asks: 'The pond', replies: [reply(62, 30, 'The pond is full.')] })
    const p = await place(row([first(PARTS['an answer he read']!), hedge, pond]))
    expect(greyWhole(p)).toEqual([])
    const { asks: _asks, ...joined } = hedge
    await p.draw(row([first(PARTS['an answer he read']!), { ...joined, sameAs: FIRST, req: 1, round: 'A' }, pond]))
    expect(greyWhole(p)).toEqual([])
    expect(p.host.textContent).toContain('The pond is full.')
  })

  it('the Undo of Hide all brings a card back word for word as it stood at his press', async () => {
    const { req: _req, asks: _asks, ...asked } = mine(FIRST, 300, 'Is the liner sound?')
    const said = (more: Row = {}) => row([{ ...asked, replies: [reply(1, 280, 'It has one small tear.', more)] }])
    const p = await place(said())
    server = said({ acted: { how: 'ack', at: at(0) } })
    await click(p, ':is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"])')
    await p.draw(server)
    const stood = p.host.textContent
    expect(stood).toContain('Undo')
    await p.hideAll()
    await p.draw(server)
    await p.undo()
    await p.draw(server)
    expect(p.host.textContent).toBe(stood)
  })
})
