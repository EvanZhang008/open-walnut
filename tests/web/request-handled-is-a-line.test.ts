/**
 * What he is through with is a line the moment a card opens, whatever else in its Request keeps it whole (2026-12-26, the user,
 * of a grey Request drawn whole: "I do not want these extra things ... do not show them"): beside a decision that waits in a
 * box of its own, words that only tell how the work goes, and a first post the thread keeps no record of. The line says
 * "Acknowledged" only of what he acknowledged. In every view, and nothing he looks at folds. Made-up garden threads.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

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
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { runName } = await import('../../web/src/components/org/request-folds')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack']
const NOBODY = new Set<string>()

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
const open = () => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) }
const shut = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  // What a card was drawn as goes a tick after the last one of its thread.
  await new Promise((r) => { setTimeout(r, 0) })
  document.body.innerHTML = ''
}
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))); open() })
afterEach(async () => { await shut(); requestSwitches(false); localStorage.clear(); for (const k of Object.keys(flags)) delete flags[k] })

type Row = Record<string, unknown>
type View = 'list' | 'conversation' | 'chat'
const serve = (t: Row): Row => ({ ...t, status5: status5Of({ ...t, status5: undefined } as never, NOW) })
async function draw(t: Row, view: View = 'list'): Promise<void> {
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }
  const node = view !== 'conversation'
    ? createElement(ThreadItem, { t, all: [t], shared: NOBODY, tasks: [], state, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, ...(view === 'list' ? { inList: true } : { compact: { onShowAll: () => {}, keysBelow: true } }) } as never)
    : createElement(ConversationList, { threads: [t], root: { current: host }, handle: null, name: 'Garden', shared: NOBODY, tasks: [], state, onFollowUp: () => {}, now: NOW, owner: undefined, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, node)) })
}
const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
/** The lines of handled messages inside a Request, by their name alone. */
const folds = () => [...host.querySelectorAll('[data-testid="org-request-fold"][class] .org-request-fold-name')].map(text)
/** The messages that stand whole, by their words. */
const whole = () => [...host.querySelectorAll('[data-testid="org-request-response"] > .org-request-words')].map(text)
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })

const ACK = { how: 'ack', at: at(3) }
const reply = (n: number, minAgo: number, words: string, more: Row = {}) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e${String(n).padStart(2, '0')}`, at: at(minAgo), filedAt: at(minAgo), kind: 'answer', text: words, from: 'answer', placed: true, ...more })
const told = (n: number, minAgo: number, words: string) => reply(n, minAgo, words, { kind: 'update', from: 'summary', told: true, acted: { how: 'told', at: at(minAgo) } })
const his = (n: number, minAgo: number, words: string, more: Row = {}) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(minAgo), text: words, via: 'chat', by: 'human', ownAnswer: true, req: n, round: 'A', ...more })
const thread = (n: number, messages: Row[], more: Row = {}) => serve({ id: `th-0a1b2c3d6e0${n}`, title: 'Beds', titled: true, state: 'answered', createdAt: at(500), updatedAt: at(2), messages, ...more })

const ASK = 'Which bed gets the beans?'
const decision = () => thread(1, [his(1, 90, 'Dig both beds.', { asks: 'Both beds', replies: [
  reply(1, 80, 'The first bed is dug.', { acted: ACK }), reply(2, 70, 'The second bed is dug.', { acted: ACK }),
  reply(3, 60, ASK, { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1', options: ['East', 'West'] }),
] })], { state: 'needs', ask: ASK, askId: 'ask-1', needsAt: at(60), options: [{ id: 'o1', label: 'East' }, { id: 'o2', label: 'West' }] })

/** He asked twice in one Request: an answer to read, and words that only tell beside the question nobody answered. */
const waits = (more: Row[] = [], n = 2) => thread(n, [
  his(1, 90, 'Does the bed drain?', { asks: 'Drain', replies: [reply(1, 80, 'It drains by noon.'), reply(2, 75, 'The gravel is in.', { acted: ACK })] }),
  his(2, 50, 'and how deep is it', { sameAs: 'tm-0a1b2c3d4f01', replies: [told(4, 40, 'Still at it: the tape is out.'), told(5, 30, 'One side is measured.'), ...more] }),
], { state: 'working' })

const POST = 'The beds this winter.'
/** The agent opened the thread; the record of that first post is gone from a long one (`kept`: it is there). */
const posted = (replies: Row[], n = 3, read = true) => thread(n, [], { ...(read ? { entriesRead: { opener: at(400) } } : {}), opener: { id: 'rp-0a1b2c3d4eff', from: 'node', by: 'agent', at: at(400), text: POST, req: 9, round: 'A', replies } })

it('a Request that stands whole for a decision in its own box: what he handled in it is a line', async () => {
  await draw(decision())
  expect(folds()).toEqual(['Acknowledged \u00b7 2'])
  expect(host.querySelector('[data-request]')!.textContent).not.toContain('The first bed is dug.')
  expect(host.querySelector('.is-decision')!.textContent).toContain(ASK)
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(whole()).toEqual(expect.arrayContaining(['The first bed is dug.', 'The second bed is dug.']))
})

it.each(['list', 'conversation'] as View[])('words that only tell how the work goes, beside a question nobody answered, are a line that claims nothing: %s', async (view) => {
  await draw(waits(), view)
  expect(whole().filter((x) => x !== 'No reply yet')).toEqual(['It drains by noon.'])
  // Apart by his second question, or in items of their own: each line says only what is true of what is in it.
  expect(folds()).toEqual(['Acknowledged \u00b7 1', '2 updates'])
  expect(host.textContent).toContain('No reply yet')
  await click([...host.querySelectorAll('[data-testid="org-request-read"]')].pop()!)
  expect(whole()).toEqual(expect.arrayContaining(['Still at it: the tape is out.', 'One side is measured.']))
})

it('one that comes while he looks stands whole, and is in the line when the card is drawn anew', async () => {
  await draw(waits())
  const more = waits([told(6, 1, 'Both sides are measured.')])
  await draw(more)
  expect(folds()).toEqual(['Acknowledged \u00b7 1', '2 updates'])
  expect(whole()).toContain('Both sides are measured.')
  await shut(); open()
  await draw(more)
  expect(folds()).toEqual(['Acknowledged \u00b7 1', '3 updates'])
})

it.each(['list', 'conversation'] as View[])('a first post the thread keeps no record of is a line where something else asks him: %s', async (view) => {
  await draw(posted([told(16, 90, 'The frost came early.'), reply(18, 50, 'The first bed is dug.', { kind: 'update', from: 'summary' })], view === 'list' ? 3 : 4), view)
  expect(whole()).toEqual(['The first bed is dug.'])
  expect(folds()).toEqual(['2 updates'])
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(whole()).toContain(POST)
})

it.each(['list', 'conversation'] as View[])('a first post with no record that he has not read stands whole beside the news under it: %s', async (view) => {
  const n = view === 'list' ? 8 : 9, news = reply(18, 50, 'The first bed is dug.', { kind: 'update', from: 'summary' })
  await draw(posted([news], n, false), view)
  expect([folds(), whole()]).toEqual([[], [POST, 'The first bed is dug.']])
})

it('the line never turns into Acknowledged by an answer that comes: he pressed nothing', async () => {
  await draw(waits([], 10))
  expect(folds()).toEqual(['Acknowledged \u00b7 1', '2 updates'])
  await draw(waits([reply(7, 1, 'It is two feet deep.')], 10))
  expect(folds()).toEqual(['Acknowledged \u00b7 1', '2 updates'])
})

it('what he presses in a Request that waits on a decision stays as it is till the card is drawn anew', async () => {
  const t = (read: boolean) => { const d = decision() as { messages: Array<{ replies: Row[] }> } & Row; d.id = 'th-0a1b2c3d6e05'; const [m] = d.messages; return serve({ ...d, messages: [{ ...m, replies: m!.replies.map((r) => (r.name === 'A2' && !read ? { ...r, acted: undefined } : r)) }] }) }
  await draw(t(false))
  expect([folds(), whole()]).toEqual([['Acknowledged \u00b7 1'], ['The second bed is dug.']])
  await draw(t(true))
  expect([folds(), whole()]).toEqual([['Acknowledged \u00b7 1'], ['The second bed is dug.']])
  await shut(); open()
  await draw(t(true))
  expect([folds(), whole()]).toEqual([['Acknowledged \u00b7 2'], []])
})

it('a first post he has not read stands whole, and the server asks nothing of him for one with no record', async () => {
  await draw(posted([reply(1, 400, POST, { kind: 'update', from: 'opener' })], 6))
  expect([folds(), whole()]).toEqual([[], [POST]])
  expect((posted([], 7).status5 as { thread: string }).thread).toBe('done')
})

it('the one box of the card above a chat brings back none of what he handled', async () => {
  for (const t of [decision(), waits()]) {
    await shut(); open()
    await draw(t, 'chat')
    expect(host.textContent).not.toMatch(/bed is dug|gravel|tape is out|measured/)
  }
})

it('a line counts what he did nothing on by itself', () => {
  const none = { word: 'Acknowledged', none: true as const }
  expect(runName([none])).toBe('1 update')
  expect(runName([none, { word: 'Replied' }, none])).toBe('Replied \u00b7 1, 2 updates')
  expect(runName([{ word: 'Replied (Chose East)', chose: true }, { word: 'Acknowledged' }, none])).toBe('Replied (Chose East), Acknowledged \u00b7 1, 1 update')
})
