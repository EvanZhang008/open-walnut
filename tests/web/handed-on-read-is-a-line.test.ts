/**
 * An answer that handed the work on is read like any other (web/src/components/org/request-stands.ts): what he acknowledged is in the
 * line, with the words of his it answers, though nothing ever said how the work it handed on ended. The server lists such words of his
 * as unanswered for good where it was filed as words on the way, so by that list a Request said WIP over a task nobody runs any more. Whether
 * his Request says WIP is who works on it now: a task at work, and it says so; none, and it does not. In every view of a card, both looks,
 * on a page just loaded and on one that was open as he read them. Real React on a DOM; invented garden words.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  Object.defineProperty(globalThis, 'Storage', { value: S, configurable: true, writable: true }); Object.defineProperty(globalThis, 'localStorage', { value: new S(), configurable: true, writable: true }) })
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
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ByTimeContext, InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { noteReleased } = await import('../../web/src/components/org/ack-stay-release')
const { drawAnew, drawsOther } = await import('../../web/src/components/org/drawn-open')
const { requestSwitches } = await import('../helpers/request-page')

type Row = Record<string, any>
const NOW = Date.now(), at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_time_view']
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>'), g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 1
  g.cancelAnimationFrame = () => {}
  g.CSS = { escape: (x: string) => x }
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
let root: { render: (n: unknown) => void; unmount: () => void } | null = null, host: HTMLElement
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))) })
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
  document.body.innerHTML = ''
  requestSwitches(false)
  localStorage.clear()
  for (const k of Object.keys(flags)) delete flags[k]
})

const VIEWS = ['the List', 'By thread', 'By conversation'] as const
type View = (typeof VIEWS)[number]
const TASK = 'task-nets', task = (state: string) => [{ id: TASK, title: 'Nets', phase: state === 'working' ? 'IN_PROGRESS' : 'NEED_ACTION', user_status: { state, actions: [] } }]
const RUNS = task('working'), RESTS = task('waiting')
const List = ({ row, view, tasks }: { row: Row; view: View; tasks: unknown[] }) => {
  const list = useAckStay({ threads: [row], error: null, update: async () => true, split: async () => true, heard: () => {}, subscribeLeft: () => () => {} } as never, 'node-beds', { every: true } as never)
  const all = list.state.threads!, common = { shared: new Set(), tasks, state: list.state, onFollowUp: async () => true, now: NOW, owner: undefined }
  if (view === 'By conversation') return list.provide(createElement(ConversationList, { ...common, threads: all, root: { current: host }, handle: null, name: 'Garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)) as never
  const items = createElement('ul', { className: 'org-threads is-keys-below-list' }, ...all.map((x) => createElement(ThreadItem, { ...common, key: x.id, t: x, all, name: 'Garden', snoozed: false, foldable: false, inList: true } as never)))
  return list.provide(view === 'By thread' ? createElement(InTimeContext.Provider, { value: VISIT }, createElement(ByTimeContext.Provider, { value: NOW }, items)) : items) as never
}
const VISIT = newVisit()
const draw = async (row: Row, view: View, tasks: unknown[]) => {
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { row, view, tasks }))) })
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
}

const ID = 'th-0a1b2c3d7f01', ACK = { acted: { how: 'ack', at: at(1) } }
const PASSED = ['Did the netting come?', 'It is ordered; the nets are on their way.', 'And the poles?', 'The poles come with the netting.']
const FRESH = [1, 2, 3, 4, 5, 6].map((n) => `Bed ${n} is dug.`), ASK = 'Leeks or beans first?'
const reply = (n: number, min: number, text: string, more: Row = {}): Row => ({ name: `A${n}`, id: `rp-0a1b2c3d7e${10 + n}`, n, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
const his = (n: number, min: number, text: string, replies: Row[], more: Row = {}): Row => ({ id: `tm-0a1b2c3d7f${10 + n}`, at: at(min), text, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', req: n + 1, replies, ...more })
interface Made { /** His words were read; not: as they stood before. */ read?: boolean; interim?: boolean; /** What else the card holds: a decision and six answers to read, in a Request or in none; nothing. */ beside: 'a Request' | 'no Request' | 'nothing' }
/** Two messages of his with one answer each, both handed on and nothing said of how that ended, and what else is on the card. */
function card({ read = true, interim = false, beside }: Made): Row {
  const passed = (n: number, min: number, text: string, said: string) => his(n, min, text, [reply(n, min - 5, said, read ? ACK : {})], { answer: { text: said, at: at(min - 5), handedTo: [TASK], ...(interim ? { interim: true } : {}) } })
  const rest = beside === 'nothing' ? [] : [his(3, 200, 'How are the beds?', [...FRESH.map((x, i) => reply(3 + i, 190 - i * 10, x)), reply(20, 120, 'Both are ready to go in.', { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-now', options: ['Leeks', 'Beans'] })], beside === 'a Request' ? { asks: 'Dig the beds' } : {})]
  const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'working', createdAt: at(900), updatedAt: at(1), entriesRead: { description: at(1) }, messages: [passed(1, 400, PASSED[0]!, PASSED[1]!), passed(2, 380, PASSED[2]!, PASSED[3]!), ...rest],
    ...(rest.length ? { state: 'needs', ask: ASK, askId: 'ask-now', needsAt: at(120), options: ['Leeks', 'Beans'].map((label, i) => ({ id: `o${i}`, label })), reply: 'Both are ready to go in.', replyAt: at(120), replyIs: 'reply' } : {}) }
  return { ...t, status5: status5Of(t as never, NOW) }
}

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
const WAITING = /Waiting for the result/g
const requests = () => [...host.querySelectorAll<HTMLElement>('li[data-request]')].filter((x) => !x.parentElement!.closest('li[data-request]'))
const SHUT = '[data-testid="thread-time-handled-key"][aria-expanded="false"], [data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-request-fold"][aria-expanded="false"], [data-testid="org-thread-box-line"], [data-testid="org-thread-handled"][aria-expanded="false"], [data-testid^="thread-time-rest"][aria-expanded="false"], [data-testid^="thread-time-line"][aria-expanded="false"]'
const openAll = async () => { for (let i = 0; i < 8; i++) { const el = host.querySelector(SHUT); if (!el) return; await click(el) } }

/** Nothing of the read ones is in the open, no box is named or says whether it was answered; what asks him stands. Over a task at work, words with no title are their Request's name, and nothing else of them shows. */
function folded(works: boolean, beside: Made['beside'], when: string) {
  const all = text(host)
  if (!works) expect(requests().map(text).filter((x) => x.includes('WIP')), `nobody works on it, ${when}`).toEqual([])
  // A lighter card with nothing else on it comes with its handled ones open: he opened the card to read them.
  if (beside === 'nothing' && host.querySelector('[data-testid="org-thread-handled"][aria-expanded="true"]')) return
  for (const words of works ? [PASSED[1]!, PASSED[3]!] : PASSED) expect(all.includes(words), `"${words}" is in the line, ${when}: ${all}`).toBe(false)
  expect(all.match(WAITING), `whom it was handed to is in the line, ${when}: ${all}`).toBeNull()
  expect(all, when).not.toMatch(/No reply yet/i)
  expect([...host.querySelectorAll('h4, button, .org-request-name, [data-testid="org-thread-entry-head"]')].map(text).filter((x) => /^Message\b/.test(x)), when).toEqual([])
  if (beside === 'nothing') return
  for (const words of [...FRESH, ASK]) expect(all.includes(words), `"${words}" stands open, ${when}: ${all}`).toBe(true)
  expect(host.querySelectorAll('[data-testid="org-answer-option"]').length, when).toBe(2)
}
/** The line opened: his two messages and their answers, each once, and in each Request that has any of them, whom the work went to once and WIP while that one works. */
async function opened(works: boolean, when: string) {
  await openAll()
  const all = text(host), its = requests().map(text).filter((x) => PASSED.some((words) => x.includes(words)))
  for (const words of PASSED) expect(all.split(words).length - 1, `"${words}" once, ${when}: ${all}`).toBe(1)
  expect(its.map((x) => [x.match(WAITING)?.length ?? 0, x.match(/WIP/g)?.length ?? 0]), `${when}: ${all}`).toEqual(its.map(() => [1, works ? 1 : 0]))
}

/** In one Request he asks two things, and only the second is answered; `note`: under the first the agent only said how it goes. */
const LOST = 'How deep do the leeks go?', GOES = 'The tape is out.', THEN = 'And the beans?', DONE = 'A hand deep.'
function skipped(read: boolean, note: boolean): Row {
  const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'working', createdAt: at(900), updatedAt: at(1), entriesRead: { description: at(1) }, messages: [his(1, 400, 'Are the beds dug?', [reply(1, 390, 'All but one.', ACK)], { asks: 'Dig the beds' }),
    his(2, 300, LOST, note ? [reply(2, 290, GOES, { kind: 'update', told: true, acted: { how: 'told', at: at(290) } })] : [], { sameAs: 'tm-0a1b2c3d7f11' }), his(3, 200, THEN, [reply(3, 190, DONE, read ? ACK : {})], { sameAs: 'tm-0a1b2c3d7f11' })] }
  return { ...t, status5: status5Of(t as never, NOW) }
}
/** The same, all of it read, and a decision that waits: while it does the server lists nothing. `chose`: he answered it, the card is back at work, and the question is listed again. */
type Where = 'in its Request' | 'in another Request' | 'in another, two handled ones beside it'
function listedAgain(where: Where, chose: boolean): Row {
  const t = skipped(true, false), asks = reply(20, 120, 'Both are ready to go in.', { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-now', options: ['Leeks', 'Beans'], ...(chose ? { acted: { how: 'choice', at: at(1), ended: true, pick: { label: 'Leeks' } } } : {}) })
  if (where === 'in its Request') t.messages[2].replies.push(asks)
  else t.messages.push(...(where === 'in another Request' ? [] : [his(4, 180, 'Is the path swept?', [reply(4, 170, 'Swept.', ACK)], { asks: 'Sweep the path' })]), his(5, 150, 'What goes in?', [asks], { asks: 'Plant the beds' }))
  const { status5: _before, ...row } = { ...t, ...(chose ? {} : { state: 'needs', ask: ASK, askId: 'ask-now', needsAt: at(120), options: ['Leeks', 'Beans'].map((label, i) => ({ id: `o${i}`, label })), reply: 'Both are ready to go in.', replyAt: at(120), replyIs: 'reply' }) } as Row
  return { ...row, status5: status5Of(row as never, NOW) }
}
describe.each([['today\'s look', false], ['the lighter look', true]] as const)('%s', (_look, light) => {
  beforeEach(() => { flags.threads_light_card = light })
  const CASES = VIEWS.flatMap((view) => (['a Request', 'no Request', 'nothing'] as const).flatMap((beside) => [false, true].flatMap((interim) => [false, true].map((works) => [view, beside, interim ? 'as words on the way' : 'as an answer', works ? 'the task works' : 'the task rests'] as const))))
  it.each(CASES)('%s, beside %s, kept %s, %s: what he read is in the line, on a page just loaded and on one open as he read it', async (view, beside, how, who) => {
    const interim = how === 'as words on the way', works = who === 'the task works', tasks = works ? RUNS : RESTS
    const row = card({ interim, beside })
    // Filed as words on the way, both stay on the server's list for good; filed as an answer, only the hand-off itself is kept.
    expect(row.status5.unanswered).toEqual(interim ? ['tm-0a1b2c3d7f11', 'tm-0a1b2c3d7f12'] : undefined)
    await draw(row, view, tasks)
    folded(works, beside, 'just loaded')
    if (view === 'By conversation' && light && !works) expect([...host.querySelectorAll('[data-testid^="thread-time-rest"]')].map(text).filter((x) => x.includes('WIP')), 'and no line of the list says it either').toEqual([])
    await opened(works, 'just loaded')
    await act(async () => { root!.unmount() })
    root = null
    await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
    document.body.innerHTML = ''
    // Open as he read them: they stand for their minute, then go in the line.
    await draw(card({ read: false, interim, beside }), view, tasks)
    for (const words of [PASSED[1]!, PASSED[3]!]) expect(text(host), 'not read yet').toContain(words)
    await draw(row, view, tasks)
    await act(async () => { noteReleased([ID]) })
    folded(works, beside, 'after its minute')
    await opened(works, 'after its minute')
  })

  it.each(VIEWS.flatMap((view) => [[view, 'nothing at all'], [view, 'only how it goes']] as const))('%s: a question of his that was told %s stands open over a later one that is answered and read, on a page just loaded and on one open as he read it', async (view, what) => {
    const note = what === 'only how it goes', row = skipped(true, note)
    expect(row.status5.unanswered).toEqual(['tm-0a1b2c3d7f12'])
    const stands = (when: string) => {
      const all = text(host), box = requests().map(text)
      expect(all.includes(LOST), `${when}: ${all}`).toBe(true)
      for (const words of [GOES, THEN, DONE]) expect(all.includes(words), `"${words}" is in the line, ${when}: ${all}`).toBe(false)
      expect([box.length, box[0]!.match(/WIP/g)?.length, box[0]!.match(/Acknowledged/g)?.length], `${when}: ${all}`).toEqual([1, 1, 1])
    }
    // By conversation what only waits for the agent is under the list's own line for that.
    const lines = async () => { for (const el of [...host.querySelectorAll('[data-testid^="thread-time-rest"][aria-expanded="false"]')]) await click(el) }
    await draw(row, view, RESTS)
    await lines()
    stands('just loaded')
    await act(async () => { root!.unmount() })
    root = null
    await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
    document.body.innerHTML = ''
    await draw(skipped(false, note), view, RESTS)
    await draw(row, view, RESTS)
    await act(async () => { noteReleased([ID]) })
    await lines()
    stands('after its minute')
  })

  it.each(VIEWS.flatMap((view) => (['in its Request', 'in another Request', 'in another, two handled ones beside it'] as const).map((where) => [view, where] as const)))('%s: a question of his in the line, listed again as he answers a decision %s, stays there while he looks and stands open after the minute of his answer', async (view, where) => {
    const before = listedAgain(where, false), after = listedAgain(where, true)
    expect([before.status5.unanswered, after.status5.unanswered]).toEqual([undefined, ['tm-0a1b2c3d7f12']])
    // On a page just loaded it stands open.
    await draw(after, view, RESTS)
    for (const el of [...host.querySelectorAll('[data-testid^="thread-time-rest"][aria-expanded="false"]')]) await click(el)
    expect(text(host), 'a page just loaded').toContain(LOST)
    await act(async () => { root!.unmount() })
    root = null
    await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
    document.body.innerHTML = ''
    await draw(before, view, RESTS)
    /** Each Request and line on the page, in its order, less the decision he answers: what stands over it and under it. */
    const rows = () => [...host.querySelectorAll<HTMLElement>('li[data-request], [data-testid="org-request-read"], [data-testid="org-request-fold"], [data-testid="org-thread-handled"]')].map((x) => `${x.getAttribute('data-testid')} ${x.getAttribute('data-request') ?? ''} ${x.classList.contains('is-line')}`)
    const was = rows()
    expect(text(host)).not.toContain(LOST)
    await draw(after, view, RESTS)
    expect(text(host), 'as he answers').not.toContain(LOST)
    expect(rows(), 'and nothing else came or went').toEqual(was)
    await act(async () => { noteReleased([ID]) })
    for (const el of [...host.querySelectorAll('[data-testid^="thread-time-rest"][aria-expanded="false"]')]) await click(el)
    expect(text(host), 'after the minute of his answer').toContain(LOST)
    // An item of By conversation keeps its own drawing, out of reach here; a page just loaded is the test above.
    if (view === 'By conversation') return
    const drawing = Array.from({ length: 2000 }, (_, n) => `${n}\n${ID}`).find(drawsOther)
    expect(drawing, 'the card asks for a new drawing').toBeTruthy()
    // As he comes back the page draws it anew.
    await act(async () => { drawAnew(drawing!) })
    await draw(after, view, RESTS)
    expect(text(host), 'he left and came back').toContain(LOST)
  })
})
