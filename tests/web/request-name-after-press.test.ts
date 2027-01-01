/**
 * The name of a Request says "Acknowledged" once every answer in it is read (2026-12-25, a walk of one press on the newest of
 * three: the two others unread, and "Acknowledged" beside the Request's name). Real React on a DOM; made-up garden threads.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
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
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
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


const reply = (n: number, minAgo: number, text: string) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e0${n}`, at: at(minAgo), filedAt: at(minAgo), kind: 'update', text, from: 'summary', placed: true })
const BEDS = ['The first bed is dug.', 'The second bed is dug.', 'The third bed is dug.']
const row = (read: readonly number[]) => {
  const t = named({ id: 'th-0a1b2c3d4f07', title: 'Three beds', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), reply: BEDS[2], replyAt: at(10), messages: [{ id: 'tm-0a1b2c3d4f07', at: at(60), text: 'Dig the three beds.', asks: 'The beds', via: 'chat', by: 'human', req: 1, round: 'A', replies: BEDS.map((x, i) => ({ ...reply(i + 1, 30 - i * 10, x), ...(read.includes(i + 1) ? { acted: { how: 'ack', at: at(1) } } : {}) })) }] })
  return { ...t, status5: status5Of(t as never, NOW) } as never as { id: string }
}

let server = row([])
let list: ReturnType<typeof useAckStay>
function List({ t }: { t: object }) {
  list = useAckStay({ threads: [t], error: null, update: async (_id: string, _p: object, _c?: string, o?: { saved?: (t: object) => void }) => { o?.saved?.(server); return true }, split: async () => true, heard: () => {} } as never, 'node-beds', { every: true } as never)
  const all = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, all.map((x) => createElement(ThreadItem, { key: x.id, t: x, all, shared: new Set(), tasks: [], state: list.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, inList: true } as never)))) as never
}
const draw = (t: object) => act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
const press = async (n: number, read: readonly number[]) => {
  server = row(read)
  await act(async () => { await list.state.update(server.id, { ack_answers: [{ id: `#1 A${n}`, at: at(40 - n * 10) }] } as never, undefined, { box: `#1 A${n}` } as never) })
  await draw(server)
}
const name = () => host.querySelector('.org-request-title')!.textContent!

it('says so after his last press on it, and never while another answer of it is unread', async () => {
  Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true])))
  await draw(row([]))
  expect(host.querySelectorAll('[data-testid="org-response-ack"]').length, host.textContent!).toBe(3)
  const before = name()
  await press(3, [3])
  expect(name(), 'two unread').toBe(before)
  expect(host.querySelectorAll('[data-testid="org-response-ack"]').length).toBe(2)
  await press(2, [2, 3])
  expect(name(), 'one unread').not.toContain('Acknowledged')
  await press(1, [1, 2, 3])
  expect(name(), 'none unread').toContain('Acknowledged')
})
