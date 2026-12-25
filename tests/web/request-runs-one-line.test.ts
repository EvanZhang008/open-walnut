/**
 * What he is done with takes one line however many Requests it is, a message in no Request looks like one, and what is done
 * with by no press of his folds once he does not see it (2026-12-25, the user, of ten "Acknowledged" rows with an odd one
 * between: "collapse everything together", "even one that belongs to no request should have the same format"). Real React on
 * a DOM; made-up garden threads.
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
const { requestsName } = await import('../../web/src/components/org/request-folds')
const { splitForHim } = await import('../../web/src/components/org/time-for-him')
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



const reply = (n: string, minAgo: number, text: string, acted?: object) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e${n.padStart(2, '0')}`, at: at(minAgo), filedAt: at(minAgo), kind: 'update', text, from: 'summary', placed: true, ...(acted ? { acted } : {}) })
const ACK = (min: number) => ({ how: 'ack', at: at(min) })
/** Requests `read` all acknowledged, then one with an unread answer; `loose`: an update of the agent's own, in none, read too. */
const row = (n: number, { loose = false, last = undefined as object | undefined } = {}) => {
  const messages = Array.from({ length: n }, (_, i) => ({ id: `tm-0a1b2c3d4f${String(i).padStart(2, '0')}`, at: at(100 - i * 5), text: `Plant bed ${i + 1}.`, title: `Bed ${i + 1}`, via: 'chat', by: 'human', req: i + 1, round: 'A', replies: [reply(`${i + 1}`, 99 - i * 5, `Bed ${i + 1} is planted.`, i < n - 1 ? ACK(50) : last)] }))
  const opener = loose ? { id: 'rp-0a1b2c3d4eff', from: 'node', by: 'agent', at: at(101), text: 'Seeds came today.', req: 90, round: 'A', replies: [{ name: 'A1', at: at(101), filedAt: at(101), kind: 'answer', text: 'Seeds came today.', from: 'opener', acted: ACK(50) }] } : undefined
  const t = { id: 'th-0a1b2c3d4f08', title: 'Beds', titled: true, state: last ? 'working' : 'answered', createdAt: at(110), updatedAt: at(5), messages, ...(opener ? { opener } : {}) }
  return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
}
async function draw(t: object): Promise<void> {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state: { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never))) })
}
const lines = () => [...host.querySelectorAll('[data-testid="org-request-read"]')].map((x) => x.textContent!.trim())
const entries = () => [...host.querySelectorAll('[data-testid="org-thread-entry"]')]
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })

it('names a run of them, whatever their numbers', () => {
  expect(requestsName([1, 2, 3], 0)).toBe('Requests 1 to 3')
  expect(requestsName([1, 2, 5], 1)).toBe('3 requests and 1 update')
  expect(requestsName([4], 2)).toBe('Request 4 and 2 updates')
  expect(requestsName([], 2)).toBe('2 updates')
})

it('ten he is done with are one line, the one he has not read stands open under it, and Expand all opens every one', async () => {
  await draw(row(11))
  expect(lines()).toEqual(['Requests 1 to 10Acknowledged'])
  expect(entries().length, host.textContent!).toBe(1)
  expect(host.textContent).toContain('Bed 11 is planted.')
  await click(host.querySelector('[data-testid="org-request-all"]')!)
  for (let i = 1; i <= 11; i++) expect(host.textContent, `bed ${i}`).toContain(`Bed ${i} is planted.`)
})

it('a message in no Request is in that line too, and drawn as the others are', async () => {
  await draw(row(4, { loose: true }))
  expect(lines()).toEqual(['Requests 1 to 3 and 1 updateAcknowledged'])
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(entries().every((x) => x.classList.contains('is-request')), host.innerHTML.slice(0, 3000)).toBe(true)
})

it('one done with elsewhere while the card is open stays as he sees it, and is a line once it is out of his sight', async () => {
  const seen: Array<(out: boolean) => Promise<void>> = []
  const g = globalThis as unknown as Record<string, unknown>
  g.IntersectionObserver = class {
    els: Element[] = []
    constructor(private cb: (e: object[]) => void) { seen.push((out) => act(async () => { const late = this.els.filter((x) => x.hasAttribute('data-late')); if (late.length) this.cb(late.map((target) => ({ target, isIntersecting: !out }))) })) }
    observe(x: Element) { this.els.push(x) }
    disconnect() { this.els = [] }
  }
  const rects = { getClientRects: () => [1], getBoundingClientRect: () => ({ top: 0, bottom: 10, height: 10, left: 0, right: 10, width: 10 }) }
  Object.assign((window as unknown as { Element: { prototype: object } }).Element?.prototype ?? {}, rects)
  Object.assign((globalThis as unknown as { document: { body: { constructor: { prototype: object } } } }).document.body.constructor.prototype, rects)
  await draw(row(2))
  await draw(row(2, { last: { how: 'legacy', at: at(1) } }))
  expect(host.textContent, 'in front of him').toContain('Bed 2 is planted.')
  expect(host.querySelectorAll('[data-late]').length, host.textContent!).toBe(1)
  for (const s of seen) await s(false)
  expect(host.textContent).toContain('Bed 2 is planted.')
  for (const s of seen) await s(true)
  expect(host.textContent, 'out of his sight').not.toContain('Bed 2 is planted.')
  expect(lines()).toEqual(['Requests 1 to 2Acknowledged'])
  delete g.IntersectionObserver
})

it('Time: what is not for him is under the line, what he had in front of him or opened there stays where it is', () => {
  const split = (his: string, top: string[], rest: string[]) => splitForHim([...'abcd'], (x) => x, (x) => his.includes(x), { top: new Set(top), rest: new Set(rest) })
  expect(split('bd', [], [])).toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
  expect(split('d', ['b'], []), 'he did b in this visit').toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
  expect(split('bcd', ['b', 'd'], ['c']), 'news on one he has open under the line').toEqual({ top: ['b', 'd'], rest: ['a', 'c'] })
})
