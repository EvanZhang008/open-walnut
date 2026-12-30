/**
 * A task reports a question again with other words under it while he looks at its card (2026-12-27): on every place that draws a
 * card, the new words stand where the old ones stood, and nothing comes in beside the decision. The store's own rule
 * (core/org/report-said.ts), the served view and the page's own components; invented garden data. In a browser, with the
 * places measured: tests/e2e/browser/thread-asked-again-new-words.spec.ts.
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
const { endsDrawing } = await import('../../web/src/components/org/drawn-open')
const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { heldOn } = await import('../../src/core/org/held-ask-view')
const { sayOnPlace } = await import('../../src/core/org/report-said')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ASK = 'Which wood for the shop fence?', FIRST = 'Larch is the cheaper one. Oak lasts twice as long at the gate.', NEW = 'The porter asked at the shop again. It has no oak before Monday.'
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
/**
 * Takes the card off the page and waits till the page has let go of how it was drawn (drawn-open.ts keeps that a moment, for a card
 * that only moves to another group). Drawn again sooner, it is no new drawing, and the words he is done with stand open.
 */
const leavesThePage = async () => {
  await act(async () => { root!.unmount() })
  root = null
  await vi.waitFor(() => expect(endsDrawing(CARD)).toBe(true))
}
afterEach(async () => {
  if (root) await leavesThePage()
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
})

const CARD = 'th-0c1b2c3d4e5f', ID = 'ask-0c1b2c', OPTIONS = ['Larch', 'Oak'].map((label, i) => ({ id: `o${i + 1}`, label }))
/** The card Walnut opened for its task's question, as the store has it; and once the report said other words under it. */
const made = (): Loose => ({
  id: CARD, title: ASK, titled: true, state: 'pending', by: 'agent', createdAt: at(50), updatedAt: at(50), askThread: { id: ID, at: at(50) },
  reportAsk: { id: ID, at: at(50), ask: ASK, options: ['Larch', 'Oak'], explained: FIRST }, messages: [],
  opener: { id: 'tm-0c1b2c3d4e5f', text: FIRST, at: at(50), from: 'task', by: 'agent', req: 1, round: 'A', n: 1, replies: [{ name: 'A1', id: 'rp-0c1b2c3d4e5f', n: 2, at: at(50), filedAt: at(50), kind: 'ask', from: 'ask', text: FIRST, ask: ASK, askId: ID, options: ['Larch', 'Oak'] }] },
})
const anew = (t: Loose, words: string, min: number): Loose => sayOnPlace(t, { id: ID, ask: ASK, explained: words }, at(min), at(min))
/** As he is served it. */
const served = (t: Loose, more: string, owner?: object): Loose => { const x = heldOn(t, { id: ID, ask: ASK, more, options: OPTIONS } as never, at(1)) as Loose; return { ...x, ...(owner ? { owner } : {}), status5: status5Of(x as never, NOW) } }
const task = { id: 'garden', title: 'Mend the fence', project: 'Garden', user_status: { state: 'needs', actions: [] } }, below = { task_id: 'fence', title: 'The fence' }
const state = { threads: [], error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} }
const SURFACES: Array<[string, object | undefined, (t: Loose) => unknown]> = [
  ['the card', undefined, (t) => createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: false, inList: true } as never)],
  ['the pop-out card', below, (t) => createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: false } as never)],
  ['the card in the chat', undefined, (t) => createElement(ThreadDecisionOnly, { t, owner: task, shared: new Set(), state, onFollowUp: async () => true, now: NOW, tasks: [] } as never)],
]
const draw = async (node: unknown) => { await act(async () => { root!.render(createElement(MemoryRouter, null, node as never)) }); await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) }) }
const times = (w: string) => host.textContent!.split(w).length - 1
const boxes = () => host.querySelectorAll('[data-testid="org-thread-entry"], [data-testid="org-request-read"]').length

it.each(SURFACES)('the same question with another explanation while he looks: %s says the new words where the old ones stood, and nothing beside them', async (_name, owner, card) => {
  const was = made(), now = anew(was, NEW, 5)
  await draw(card(served(was, FIRST, owner)))
  expect([times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([1, 0])
  const beside = boxes()
  // The status says the new words a moment before the card has them: nothing is drawn of that.
  await draw(card(served(was, NEW, owner)))
  expect([times('Oak lasts twice'), times('no oak before Monday'), boxes()], host.textContent!).toEqual([1, 0, beside])
  await draw(card(served(now, NEW, owner)))
  expect([times('Oak lasts twice'), times('no oak before Monday'), boxes()], host.textContent!).toEqual([0, 1, beside])
  // Drawn anew, the older words are in no line, never in sight, never in the decision.
  await anewPage()
  await draw(card(served(now, NEW, owner)))
  expect([times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([0, 1])
})

const openLines = async () => { for (const b of [...host.querySelectorAll('[data-testid="org-request-read"]')] as Loose[]) if (b.getAttribute('aria-expanded') !== 'true') { await act(async () => { b.dispatchEvent(new (window as Loose).Event('click', { bubbles: true })) }); await act(async () => { await new Promise((r) => { setTimeout(r, 20) }) }) } }
const lines = (): string[] => [...host.querySelectorAll('[data-testid="org-request-fold"]')].map((x: Loose) => `${x.querySelector('[data-testid="org-request-read"] .wn-disclosure-label').textContent.trim()} (${x.getAttribute('data-holds')})`)
/** A card a version till 2026-12-29 left: the words the report said before are a message of their own, read. */
const older = (t: Loose, words: string, min: number): Loose => ({ ...t, opener: { ...t.opener, replies: [...t.opener.replies, { name: 'A9', id: 'rp-0c1b2c3d4e99', n: 9, at: at(min), filedAt: at(min), kind: 'update', from: 'summary', text: words, noAnswer: true, placed: true, acted: { at: at(min), how: 'legacy' }, stoodUnder: ID }] } })
const anewPage = async () => { await leavesThePage(); root = createRoot(host) }

it('replaced words have no line; those an older version left as a message have one, which says what every folded line says and opens to each once', async () => {
  const card = SURFACES[0]![2]
  await draw(card(served(anew(made(), NEW, 5), NEW)))
  expect([lines(), times('Oak lasts twice')]).toEqual([[], 0])
  await anewPage()
  await draw(card(served(older(anew(made(), NEW, 5), FIRST, 6), NEW)))
  expect(lines()).toEqual(['Acknowledged (1)'])
  await openLines()
  expect([times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([1, 1])
  await anewPage()
  // One he pressed Acknowledge on himself says so.
  const t = older(anew(made(), NEW, 5), FIRST, 6), read = { ...t, opener: { ...t.opener, replies: t.opener.replies.map((r: Loose) => (r.stoodUnder ? { ...r, acted: { at: at(2), how: 'ack' } } : r)) } }
  await draw(card(served(read, NEW)))
  expect(lines()).toEqual(['Acknowledged (1)'])
})

it('the first words he was told under his message, whose question is put otherwise since: one message beside the decision, his to read, and folded once he acted', async () => {
  const row = (n: number, more: Loose): Loose => ({ name: `A${n}`, id: `rp-0c1b2c3d4e9${n}`, n, at: at(50 - n), filedAt: at(50 - n), from: 'answer', placed: true, askId: ID, ask: ASK, options: ['Larch', 'Oak'], ...more })
  const t = (acted?: Loose): Loose => {
    const x: Loose = { id: CARD, title: 'Fence', titled: true, state: 'needs', ask: ASK, askId: ID, options: OPTIONS, needsAt: at(20), reply: NEW, replyAt: at(20), by: 'agent', createdAt: at(60), updatedAt: at(20), last: 'rp-0c1b2c3d4e92',
      messages: [{ id: 'tm-0c1b2c3d4e99', at: at(60), text: 'Which wood is it?', via: 'chat', by: 'human', delivery: { state: 'delivered' }, seen: at(59), req: 1, round: 'A', n: 9, replies: [row(1, { kind: 'answer', text: FIRST, ...(acted ? { acted } : {}) }), row(2, { kind: 'ask', from: 'summary', text: NEW, at: at(20), filedAt: at(20) })] }] }
    return { ...x, status5: status5Of(x as never, NOW) }
  }
  const card = SURFACES[0]![2]
  await draw(card(t()))
  expect([times('Oak lasts twice'), times('no oak before Monday')]).toEqual([1, 1])
  await anewPage()
  await draw(card(t({ at: at(5), how: 'reply' })))
  expect([times('Oak lasts twice'), times('no oak before Monday')]).toEqual([0, 1])
})

it('words that stand again, reported A, B, A, B: the ones he reads now stand, once', async () => {
  let t = made()
  for (const [k, w] of [NEW, FIRST, NEW].entries()) t = anew(t, w, 9 - k)
  await draw(SURFACES[0]![2](served(t, NEW)))
  expect([lines(), times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([[], 0, 1])
})

it.each([['folded', false], ['open', true]] as const)('words behind the line stand again while he looks: the line, %s, stays as he sees it till the page is drawn anew', async (_how, open) => {
  const card = SURFACES[0]![2], b = older(anew(made(), NEW, 9), FIRST, 10), a = anew(b, FIRST, 5)
  await draw(card(served(b, NEW)))
  if (open) await openLines()
  const beside = [lines(), boxes()]
  await draw(card(served(a, FIRST)))
  expect([lines(), boxes()]).toEqual(beside)
  expect([times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([open ? 2 : 1, 0])
  await anewPage(); await draw(card(served(a, FIRST))); await openLines()
  expect([times('Oak lasts twice'), times('no oak before Monday')], host.textContent!).toEqual([1, 0])
})

it('what the phone is sent, and the words kept: the new ones once, the old ones whole with them, and none of those that stand now', () => {
  let t = made()
  for (const [i, words] of [NEW, FIRST, NEW, FIRST, NEW].entries()) t = anew(t, words, 9 - i)
  expect(served(t, NEW).reply).toBe(`${ASK}\n\n${NEW}`)
  expect(t.opener.replies.map((r: Loose) => [r.kind, r.text, !!r.acted, r.wordings.map((w: Loose) => w.text)])).toEqual([['ask', NEW, false, [FIRST]]])
})
