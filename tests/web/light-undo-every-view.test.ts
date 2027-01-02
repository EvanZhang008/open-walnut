/**
 * His press of this visit keeps its Undo wherever the lighter card draws that answer (threads_light_card; he pressed
 * Acknowledge By conversation, went to the List and came back, and the answer, opened, had none), until his Clear all. Real React on
 * a DOM, the store's own rows and writes. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext, Fragment } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-light-undo-views'))
vi.hoisted(() => {
  const all = new Map<string, string>(), g = globalThis as unknown as Record<string, unknown>
  g.localStorage = { getItem: (k: string) => all.get(k) ?? null, setItem: (k: string, v: string) => { all.set(k, String(v)) }, removeItem: (k: string) => { all.delete(k) }, clear: () => { all.clear() }, key: (i: number) => [...all.keys()][i] ?? null, get length() { return all.size } }
})
const flags: Record<string, boolean> = {}
vi.mock('@/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: (dom.window as unknown as { Element: unknown }).Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  g.CSS = { escape: (x: string) => x.replace(/[^\w-]/g, '\\$&') }
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { useAckStay, AckClearContext } = await import('../../web/src/components/org/useAckStay')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { closeThreadsDb } = await import('../../src/core/org/threads-db.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Raw = Record<string, any>

const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const NODE = 'task-garden-1'
let serial = 0, ID = ''
const LEAD = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const reply = (n: number, min: number, text: string): Raw => ({ id: `rp-00000000000${n}`, name: `A${n}`, kind: 'answer', from: 'answer', placed: true, text, at: at(min), filedAt: at(min) })
const his = (n: number, min: number, text: string, replies: Raw[]): Raw => ({ id: `tm-00000000000${n}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks: `Title ${n}`, replies, answer: { text: replies.at(-1)!.text, at: replies.at(-1)!.at, part: true } })
const SAID = ['The hose is mended.', 'The gate swings free.', 'The boards came early.']
const SHAPES: Record<string, () => Raw[]> = {
  'one answer and no more': () => [his(1, 100, 'Mend the hose', [reply(1, 90, SAID[0]!)])],
  'one Request of two': () => [his(1, 100, 'Mend the hose', [reply(1, 90, SAID[0]!)]), his(2, 80, 'Free the gate', [reply(2, 70, SAID[1]!)])],
  'one answer of two in a Request': () => [his(1, 100, 'Mend the hose', [reply(1, 90, SAID[0]!), reply(2, 70, SAID[1]!)])],
  'three answers in two Requests': () => [his(1, 100, 'Mend the hose', [reply(1, 90, SAID[0]!), reply(2, 70, SAID[1]!)]), his(2, 60, 'Saw the boards', [reply(3, 50, SAID[2]!)])],
}
type View = 'List' | 'By conversation'
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement, view: View = 'By conversation', writes: Promise<unknown>[] = []
const served = async (): Promise<Raw> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as never, Date.now()) }))[0]!
const write = async (patch: Raw, opts?: { saved?: (t: unknown) => void }) => {
  await store.patchThread(NODE, ID, { ...patch, ...(patch.ack_answers ? { ack_skip_stale: true } : {}) } as never, 'human')
  opts?.saved?.(await served())
  return true
}
const update = (_id: string, patch: Raw, _card?: string, opts?: { saved?: (t: unknown) => void }) => { const w = write(patch, opts); writes.push(w); return w }
let list: ReturnType<typeof useAckStay>, clearAll: (() => void) | undefined
function Clear() { const c = useContext(AckClearContext); clearAll = c?.run; return null }
function Page({ t }: { t: Raw }) {
  list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {}, subscribeLeft: () => () => {}, failureOf: () => null } as never, NODE, { every: true, placeTillInput: true })
  const common = { shared: new Set<string>(), tasks: [LEAD], state: list.state, onFollowUp: async () => true, now: NOW, owner: LEAD }
  return list.provide(createElement(Fragment, null, createElement(Clear), view === 'List'
    ? createElement('ul', { className: 'org-threads is-keys-below-list' }, list.state.threads!.map((x) => createElement(ThreadItem, { ...common, key: x.id, t: x, all: list.state.threads, name: 'Garden', snoozed: false, foldable: true, inList: true } as never)))
    : createElement(ConversationList, { ...common, threads: list.state.threads, root: { current: host }, handle: null, name: 'garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never))) as never
}
async function draw(): Promise<void> {
  const t = await served()
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Page, { t }))) })
  await settle()
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const press = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
/** A press that writes: till the store has it and the page has drawn its answer. */
const acts = async (el: Element | null | undefined) => {
  await act(async () => { (el as HTMLElement).click(); await vi.waitFor(() => { if (!writes.length) throw new Error('the press wrote nothing') }); while (writes.length) await writes.shift() })
  await draw()
}
const LINES = ['org-request-read', 'org-thread-handled', 'org-thread-box-line', 'thread-time-rest', 'thread-time-rest-wip', 'thread-time-rest-done', 'thread-time-handled-key', 'thread-time-line', 'org-thread-show'].map((id) => `[data-testid="${id}"]:not([aria-expanded="true"])`).join(', ')
const openAll = async () => { for (let i = 0; i < 20; i++) { const el = host.querySelector(LINES); if (!el) return; await press(el) } }
const answers = () => [...host.querySelectorAll('[data-testid="org-request-response"]')], the = (words: string) => answers().find((x) => x.textContent!.includes(words))
const undoOf = (el: Element | undefined) => el?.querySelector('[data-testid="thread-ack-stay-undo"]')
/** The way back of an answer: its Undo where it stands, and in a line he opened, where it says its time alone, a row of its menu. */
const backOf = async (el: Element | undefined): Promise<Element | null | undefined> => {
  const undo = undoOf(el)
  if (undo) return undo
  const key = el?.querySelector('[data-testid="org-thread-box-more"]')
  if (!key) return null
  await press(key)
  return [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent!.includes('Mark unread'))
}
/** Shuts the menu that is open. */
const shut = async (el: Element | undefined) => { if (document.querySelector('[role="menuitem"]')) await press(el?.querySelector('[data-testid="org-thread-box-more"]')) }
const go = async (v: View) => { view = v; await draw(); await openAll() }

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(async () => {
  for (const k of ['threads', 'threads_card_boxes', 'threads_box_input', 'threads_one_card', 'threads_conversation_status', 'threads_requests', 'threads_fold_by_state', 'threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_answer_before_ask', 'threads_time_view', 'threads_sweep', 'threads_light_card']) flags[k] = true
  localStorage.clear()
  // Another thread each time: what a Clear all let go is known by its id for a while.
  ID = `th-${String(++serial).padStart(12, '0')}`
  view = 'By conversation'
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})
afterEach(async () => { if (root) await act(async () => { root!.unmount() }); root = null; document.body.innerHTML = ''; for (const k of Object.keys(flags)) delete flags[k] })

async function open(name: string): Promise<void> {
  const t = { id: ID, title: 'Raised bed', titled: true, state: 'answered', by: `task:${NODE}`, tno: 1, createdAt: at(300), updatedAt: at(5), nextN: 9, messages: SHAPES[name]!() }
  await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [t] }))
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never
  await draw()
}
const FIRST = SAID[0]!, own = (words: string) => the(words)!.querySelector('[data-testid="org-response-ack"]'), undos = () => [...host.querySelectorAll('[data-testid="thread-ack-stay-undo"]')]

describe.each(['By conversation', 'List'] as const)('pressed in the view %s', (from) => {
  const views: View[] = from === 'List' ? ['By conversation', 'List', 'By conversation'] : ['List', 'By conversation', 'List']
  it.each(Object.keys(SHAPES))('%s: the answer, opened, has its way back in each view, and it takes the press back', async (name) => {
    await open(name)
    if (from === 'List') await go('List')
    await acts(own(FIRST))
    expect(undoOf(the(FIRST)), 'where he pressed it').toBeTruthy()
    for (const v of views) {
      await go(v)
      expect(the(FIRST), `${v}: drawn\n${host.textContent}`).toBeTruthy()
      expect(await backOf(the(FIRST)), `${v}: ${the(FIRST)!.outerHTML}`).toBeTruthy()
      await shut(the(FIRST))
      expect(undos().length, `${v}: one press, one Undo at most`).toBeLessThanOrEqual(1)
    }
    await acts(await backOf(the(FIRST)))
    expect(own(FIRST), 'his to read again').toBeTruthy()
  })
  it('two answers, each by its own key: each has its way back in each view', async () => {
    await open('one answer of two in a Request')
    if (from === 'List') await go('List')
    for (const x of SAID.slice(0, 2)) await acts(own(x))
    for (const v of views) { await go(v); for (const x of SAID.slice(0, 2)) { expect(await backOf(the(x)), `${v}: ${the(x)?.outerHTML ?? host.textContent}`).toBeTruthy(); await shut(the(x)) } }
  })
  it('two answers by the one key at the foot: that press has its one Undo at the foot in each view, and it takes both back', async () => {
    await open('one answer of two in a Request')
    if (from === 'List') await go('List')
    const foot = () => [...host.querySelectorAll('[data-testid="org-thread-light-foot"] [data-testid="thread-ack-stay-undo"]')]
    await acts(host.querySelector('[data-testid="org-thread-ack-all"]'))
    expect(foot().map((x) => x.textContent), 'where he pressed it').toEqual(['Undo 2'])
    for (const v of views) { await go(v); expect(foot().map((x) => x.textContent), `${v}\n${host.innerHTML}`).toEqual(['Undo 2']) }
    await acts(foot()[0])
    for (const x of SAID.slice(0, 2)) expect(own(x), `${x} his to read again`).toBeTruthy()
  })
  it('after his Clear all none is left', async () => {
    await open('one answer of two in a Request')
    if (from === 'List') await go('List')
    await acts(host.querySelector('[data-testid="org-thread-ack-all"]'))
    await act(async () => { clearAll!() })
    for (const v of views) { await go(v); expect([...host.querySelectorAll('[data-testid="org-thread-light-foot"] [data-testid="thread-ack-stay-undo"]')].length, v).toBe(0) }
  })
})

it('three answers of two Requests by the card\'s one key: By conversation each of them has a way back', async () => {
  await open('three answers in two Requests')
  await go('List')
  await acts(host.querySelector('[data-testid="org-thread-ack-all"]'))
  await go('By conversation')
  for (const x of SAID) { expect(await backOf(the(x)), `${x}\n${the(x)?.outerHTML ?? host.textContent}`).toBeTruthy(); await shut(the(x)) }
})
