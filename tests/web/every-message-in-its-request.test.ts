/**
 * Where a message is stored is where it is drawn: a card is its Requests and the messages in them, and nothing else has a frame or a name.
 * What no Request holds is a plain message by its time. By the rule and not by case, on what is DRAWN: a status that says a Request needs
 * him, over a Request with nothing in it to read, is the failure this guards. Each case says by hand which Request holds which words, so
 * the page's own reading of the store is never what it is checked against. Real React on a DOM; invented garden words.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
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
const { status5Of } = await import('../../src/core/org/thread-status5')
const { withHomes } = await import('../../web/src/components/org/request-home')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { requestSwitches } = await import('../helpers/request-page')
const { answerMark } = await import('../../src/core/org/answer-mark')

type Row = Record<string, unknown>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_time_view']

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.CSS = { escape: (x: string) => x }
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
let ends: Array<() => Promise<void>> = []
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))) })
afterEach(async () => {
  for (const end of ends) await end()
  ends = []
  // What a card was drawn as goes a tick after the last one of its thread.
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
  document.body.innerHTML = ''
  requestSwitches(false)
  localStorage.clear()
  for (const k of Object.keys(flags)) delete flags[k]
})

const LEAD = { id: 'node-beds', title: 'Garden', description: '', status: 'todo', phase: 'TODO', session_ids: [] }
type View = 'List' | 'By conversation' | 'above a chat'
async function draw(t0: Row, view: View, news?: (show: (t: Row) => void) => void): Promise<HTMLElement> {
  const host = document.createElement('div'), root = createRoot(host)
  document.body.appendChild(host)
  const List = () => {
    const [t, show] = useState(t0)
    news?.(show)
    const list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, subscribeLeft: () => () => {} } as never, 'node-beds', { every: true } as never)
    const all = list.state.threads!, shared = new Set<string>()
    return list.provide(view === 'By conversation'
      ? createElement(ConversationList, { threads: all, root: { current: host }, handle: null, name: 'garden', shared, tasks: [LEAD], state: list.state, onFollowUp: async () => true, now: NOW, owner: LEAD, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
      : createElement('ul', { className: 'org-threads is-keys-below-list' }, ...all.map((x) => createElement(ThreadItem, { key: x.id, t: x, all, shared, tasks: [], state: list.state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, ...(view === 'above a chat' ? { compact: { onShowAll: () => {} } } : { inList: true }) } as never)))) as never
  }
  ends.push(() => act(async () => { root.unmount() }) as never)
  await act(async () => { root.render(createElement(MemoryRouter, null, createElement(List))) })
  return host
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
/** Every line of handled ones opened, those inside another after it. A menu is no line. */
async function openAll(host: HTMLElement): Promise<void> {
  for (let i = 0; i < 12; i++) {
    const shut = [...host.querySelectorAll('button[aria-expanded="false"]:not([aria-haspopup])')].filter((x) => /org-request-read|org-thread-box-line|org-thread-handled|org-request-earlier|thread-time-line|thread-time-handled-key|thread-time-rest/.test(`${x.getAttribute('data-testid')} ${x.className}`))
    if (!shut.length) return
    await click(shut[0]!)
  }
}

const ID = 'th-0a1b2c3d7f01', POST = 'opener', FIRST = 'tm-0a1b2c3d7f11', NEXT = 'tm-0a1b2c3d7f12', LOOSE = 'tm-0a1b2c3d7f13', PRESS = 'tm-0a1b2c3d7f14'
const ASK = 'What goes in the first bed?', BEDS = ['Leeks', 'Beans']
const READ = { acted: { how: 'ack', at: at(5) } }
const id = (n: number) => `rp-0a1b2c3d7e${String(n).padStart(2, '0')}`
const reply = (n: number, min: number, text: string, more: Row = {}): Row => ({ name: `A${n}`, id: id(n), n, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
const none = (n: number, min: number, text: string, more: Row = {}): Row => reply(n, min, text, { kind: 'update', from: 'summary', noAnswer: true, ...more })
const his = (mid: string, min: number, text: string, more: Row = {}): Row => ({ id: mid, at: at(min), text, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', ...more })
const row = (messages: Row[], more: Row = {}): Row => { const t = { id: ID, tno: 7, title: 'Beds by the wall', titled: true, state: 'answered', createdAt: at(400), updatedAt: at(1), messages, ...more }; return { ...t, status5: status5Of(t as never, NOW) } }
const post = (replies: Row[], more: Row = {}): Row => ({ opener: { id: id(90), text: 'The beds by the wall are free.', at: at(390), from: 'node', by: 'agent', req: 1, round: 'A', replies: [{ name: 'A1', id: id(90), n: 90, at: at(390), filedAt: at(390), kind: 'answer', from: 'opener', placed: true, text: 'The beds by the wall are free.', ...READ }, ...replies], ...more } })
const picked = (n: number, min: number, ask: string, askId: string): Row => reply(n, min, ask, { kind: 'ask', from: 'ask', ask, askId, options: BEDS, acted: { how: 'choice', at: at(min - 10), ended: true, pick: { label: 'Leeks' } } })

/** `homes`: the words of each message of the agent's, and the Request that holds them; null: none does. `asked`: the same of the question that waits. */
interface Case { t: Row; homes: Record<string, string | null>; his?: Record<string, string | null>; asked?: Record<string, string>; /** What of `t` is in sight with its line shut, top to bottom. */ stand?: string[] }
const first = (replies: Row[], more: Row = {}) => his(FIRST, 300, 'Plant the beds by the wall.', { req: 2, asks: 'Plant the beds', replies, ...more })
const next = (replies: Row[], more: Row = {}) => his(NEXT, 200, 'And the hedge?', { req: 3, round: 'B', asks: 'The hedge', replies, ...more })
const FROST = 'Mind the frost.', loose = (min: number, replies: Row[], more: Row = {}) => his(LOOSE, min, FROST, { req: 9, round: 'C', replies, ...more })
const DOZEN = Array.from({ length: 12 }, (_, i) => none(20 + i, 190 - i * 10, `Why this bed first, part ${i + 1}.`, i < 9 ? READ : {}))
const words = (rs: Row[], to: string | null) => Object.fromEntries(rs.map((r) => [r.text as string, to]))
const RESULT = 'The leeks are in.'
/** His press on a question of the first post, and what came of it, kept beside that question: his own message has a copy of the answer. `askId`: the question's id as the store has it. */
function afterPick(askId: string): Case {
  const result = reply(5, 60, RESULT), asked = { ...picked(4, 80, ASK, askId), acted: { how: 'choice', at: at(askId === 'ask-bed' ? 70 : 71), ended: true, pick: { label: 'Leeks' } } }
  return {
    t: row([his(PRESS, 70, 'Leeks', { via: 'follow-up', chose: true, picked: true, onQuestion: { askId: 'ask-bed' }, took: { ask: ASK, askId: 'ask-bed', options: BEDS }, reactsTo: { req: 1 }, answer: { text: RESULT, at: result.at } })],
      { ...post([picked(3, 380, 'Which spade for the edge?', 'ask-edge'), asked, result, reply(6, 50, 'Still at it: the tape is out.', { kind: 'update', told: true, acted: { how: 'told', at: at(50) } })]), reply: RESULT, replyAt: result.at, replyIs: 'reply' }),
    homes: { [RESULT]: POST },
  }
}
/**
 * A card the agent opened, with a question of its own and one Request of his after it. A question waits under his later words of that Request, where an
 * answer he has not read stands before it. The older question, of the first Request, was ended by one of his messages of the later one (`by`):
 * the one that asked it, his next words, kept with it as nothing was said between, or those the question waits under. `one`: he said it all in one
 * message, that asked the later Request and has the answer and the question under it.
 */
function askedUnderHisAnswer(by: 'asked' | 'beside' | 'under' | 'one'): Case {
  const [KEEP, HEDGE, SIX, SUNNY] = [21, 22, 23, 24].map((n) => `tm-0a1b2c3d7a${n}`) as [string, string, string, string], ended = { asked: 300, beside: 299, under: 280, one: 300 }[by]
  const SOON = 'Two ways to water the hedge are left.', WATER = 'Which way is the hedge watered?', WAYS = ['By hose', 'By can'], typed = { via: 'follow-up', notLive: true }
  const under = [reply(5, 275, SOON, { name: 'B1', from: 'summary', said: true }), reply(6, 220, WATER, { name: 'B2', kind: 'ask', from: 'ask', ask: WATER, askId: 'ask-water', options: WAYS })]
  const t = row([
    his(KEEP, 320, 'Keep some nettles for tea.', { req: 12, replies: [{ ...picked(3, 315, 'How many nettles stay?', 'ask-tea'), acted: { how: 'reply', at: at(ended), ended: true } }, reply(4, 285, 'Six stay.', READ)] }),
    his(HEDGE, 300, 'How is the hedge watered?', { req: 13, asks: 'Water the hedge', replies: by === 'one' ? under : [] }),
    ...(by === 'one' ? [] : [his(SIX, 299, 'Six is enough.', { ...typed, inBox: true, re: KEEP }),
      his(SUNNY, 280, 'It is dry by noon.', { ...typed, req: 14, round: 'B', sameAs: HEDGE, replies: under })]),
  ], { ...post([]), state: 'needs', ask: WATER, askId: 'ask-water', needsAt: at(220), options: WAYS.map((label, i) => ({ id: `o${i}`, label })), reply: WATER, replyAt: at(220), replyIs: 'reply' })
  // What he said and what is stored under it are in one Request, the later one, whichever of his messages ended the older question; that one
  // stays in its own Request, with no copy of his words there (each of his is drawn once).
  return { t, homes: { [SOON]: HEDGE }, asked: { [WATER]: HEDGE }, his: { 'How many nettles stay?': POST, 'How is the hedge watered?': HEDGE, ...(by === 'one' ? {} : { 'It is dry by noon.': HEDGE }) } }
}
/**
 * An answer he has not read, stored under an option he picked in his Request: `of` this Request's own question, which is in the line of what he handled,
 * or of one that another Request asked, which says nothing here.
 */
function answeredPick(of: 'here' | 'another'): Case {
  const [KEEP, HEDGE, PICK] = [31, 32, 34].map((n) => `tm-0a1b2c3d7a${n}`) as [string, string, string], WAYS = ['By hose', 'By can'], SOON = 'Two cans are by the hedge.'
  const picked = (n: number, min: number, ask: string, askId: string) => reply(n, min, ask, { kind: 'ask', from: 'ask', ask, askId, options: WAYS, acted: { how: 'choice', at: at(280), ended: true, pick: { label: 'By can' } } })
  return { t: row([
    his(KEEP, 320, 'Keep some nettles for tea.', { req: 12, replies: [...(of === 'another' ? [picked(3, 315, 'How are the nettles watered?', 'ask-tea')] : []), reply(4, 310, 'Six stay.', READ)] }),
    his(HEDGE, 300, 'How is the hedge watered?', { req: 13, asks: 'Water the hedge', replies: of === 'here' ? [picked(9, 290, 'Is a can fine?', 'ask-can')] : [] }),
    his(PICK, 280, 'By can', { via: 'follow-up', notLive: true, chose: true, req: 14, round: 'B', sameAs: HEDGE, replies: [reply(5, 275, SOON, { name: 'B1', from: 'summary', said: true })] }),
  ], { ...post([]), reply: SOON, replyAt: at(275), replyIs: 'reply' }), homes: { [SOON]: HEDGE } }
}
/**
 * Two sentences of his in a row in one Request, each with an answer stored under it; `a`, `b`: he has read that one. `one`: both answers are the same
 * text, said to both at one moment, so they are drawn as one; `joined`: each of his messages says that answer
 * too, which makes them one exchange, and he has read a word said before it. A sentence stands while an answer under it is unread, whatever he wrote after it.
 */
function twoInARow(a: boolean, b: boolean, one?: 'apart' | 'joined'): Case {
  const [NET, HOE] = [51, 52].map((n) => `tm-0a1b2c3d7a${n}`) as [string, string], A = 'Do the leeks need a net?', B = 'And where is the hoe?', TO_A = one ? 'Both are in the shed.' : 'A net is on.', TO_B = one ? TO_A : 'The hoe is in the shed.'
  const says = one === 'joined' ? { answer: { text: TO_A, at: at(90) } } : {}
  const t = row([first([reply(1, 290, 'The first bed is dug.', READ)]),
    his(NET, 100, A, { req: 8, round: 'B', sameAs: FIRST, ...says, replies: [reply(6, 90, TO_A, { name: 'B1', ...(a ? READ : {}) })] }),
    his(HOE, 99.7, B, { req: 9, round: 'C', sameAs: FIRST, ...says, replies: [...(one === 'joined' ? [none(8, 95, 'Looking in the shed.', READ)] : []), reply(7, one ? 90 : 80, TO_B, { name: 'C1', ...(b ? READ : {}) })] })])
  return { t, homes: { 'The first bed is dug.': FIRST, [TO_A]: FIRST, [TO_B]: FIRST }, his: { [A]: FIRST, [B]: FIRST }, stand: [...new Set([...(a && one !== 'joined' ? [] : [A]), ...(b ? [] : [B]), ...(a ? [] : [TO_A]), ...(b ? [] : [TO_B])])] }
}
/** Three sentences of his in a row, one answer to them all: a reply of the first, and the other two say by its mark that it is theirs. `done`: he has read it. */
function threeInARow(done: boolean): Case {
  const [NET, HOE, CAN] = [61, 62, 63].map((n) => `tm-0a1b2c3d7a${n}`) as [string, string, string], A = 'Do the leeks need a net?', B = 'And where is the hoe?', C = 'And the can?', TO = 'All three are in the shed.'
  const says = { answer: { text: TO, at: at(90) }, answerFiled: answerMark({ text: TO, at: at(90) }) }
  const t = row([first([reply(1, 290, 'The first bed is dug.', READ)]),
    his(NET, 100, A, { req: 8, round: 'B', sameAs: FIRST, ...says, replies: [reply(6, 90, TO, { name: 'B1', from: 'answer', ...(done ? READ : {}) })] }),
    his(HOE, 99, B, { req: 9, round: 'C', sameAs: FIRST, ...says }),
    his(CAN, 98, C, { req: 10, round: 'D', sameAs: FIRST, ...says })])
  return { t, homes: { 'The first bed is dug.': FIRST, [TO]: FIRST }, his: { [A]: FIRST, [B]: FIRST, [C]: FIRST }, stand: done ? [] : [A, B, C, TO] }
}
const CASES: Record<string, () => Case> = {
  'three sentences in a row, one unread answer to them all': () => threeInARow(false),
  'the same, the answer read': () => threeInARow(true),
  'two sentences in a row, the answer to each unread': () => twoInARow(false, false),
  'the same, the answer to the first read': () => twoInARow(true, false),
  'the same, the answer to the second read': () => twoInARow(false, true),
  'the same, one text the answer to both, read as the first\'s': () => twoInARow(true, false, 'apart'),
  'the same, one text the answer to both, in one exchange with what he read before it': () => twoInARow(true, false, 'joined'),
  'an answer to the option he picked on a question of the same Request': () => answeredPick('here'),
  'the same, on a question of another Request': () => answeredPick('another'),
  'a question under his words of a Request that ended an older question as he asked it': () => askedUnderHisAnswer('asked'),
  'the same, ended by his next words, in one box with it': () => askedUnderHisAnswer('beside'),
  'the same, ended by the words the question waits under': () => askedUnderHisAnswer('under'),
  'the same, all of it one message of his': () => askedUnderHisAnswer('one'),
  'a dozen messages that answer nothing under his newest': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), next([reply(2, 195, 'The hedge is cut.', READ), ...DOZEN])]), homes: { 'The first bed is dug.': FIRST, 'The hedge is cut.': NEXT, ...words(DOZEN, NEXT) } }),
  'the same under a question nobody answered': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), next(DOZEN)], { state: 'working' }), homes: { 'The first bed is dug.': FIRST, ...words(DOZEN, NEXT) } }),
  'an answer to his pick, kept under the first post': () => afterPick('ask-bed'),
  'the same, his pick naming a question the store has by another id': () => afterPick('ask-bed-was'),
  'the card\'s last words, kept under the first post': () => { const last = reply(5, 60, 'The path is swept.', { kind: 'update', from: 'summary' }); return { t: row([first([reply(1, 290, 'The first bed is dug.', READ)])], { ...post([last]), reply: last.text, replyAt: last.at }), homes: { 'The first bed is dug.': FIRST, 'The path is swept.': POST } } },
  'words that only tell, beside one to read': () => ({ t: row([first([reply(2, 280, 'Still at it: the tape is out.', { kind: 'update', told: true, acted: { how: 'told', at: at(280) } }), reply(1, 270, 'The first bed is dug.')])]), homes: { 'The first bed is dug.': FIRST } }),
  'an older message to read, a newer one read, of no question': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ), none(7, 280, 'The compost is in.'), none(8, 270, 'The gate is oiled.', READ)])]), homes: { 'The first bed is dug.': FIRST, 'The compost is in.': FIRST, 'The gate is oiled.': FIRST } }),
  // His words with no title of their own are in the Request that was going on as he wrote them, and so is what answers them.
  'words of his no agent titled yet, answered': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), loose(100, [reply(9, 90, 'The fleece is on.')])]), homes: { 'The first bed is dug.': FIRST, 'The fleece is on.': FIRST }, his: { [FROST]: FIRST } }),
  'the same, nobody answered': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), loose(100, [none(9, 90, 'The fleece is on.')])], { state: 'working' }), homes: { 'The first bed is dug.': FIRST, 'The fleece is on.': FIRST }, his: { [FROST]: FIRST } }),
  'the same, between two Requests': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), loose(250, [reply(9, 240, 'The fleece is on.')]), next([reply(2, 195, 'The hedge is cut.')])]), homes: { 'The first bed is dug.': FIRST, 'The fleece is on.': FIRST, 'The hedge is cut.': NEXT }, his: { [FROST]: FIRST } }),
  'the same, before the first Request': () => ({ t: row([loose(350, [reply(9, 340, 'The fleece is on.')]), first([reply(1, 290, 'The first bed is dug.', READ)])]), homes: { 'The first bed is dug.': FIRST, 'The fleece is on.': FIRST }, his: { [FROST]: FIRST } }),
  'the same, about an older Request': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ)]), next([reply(2, 195, 'The hedge is cut.', READ)]), loose(100, [reply(9, 90, 'The fleece is on.')], { onQuestion: { under: FIRST, askId: 'ask-was' } })]), homes: { 'The first bed is dug.': FIRST, 'The hedge is cut.': NEXT, 'The fleece is on.': FIRST }, his: { [FROST]: FIRST } }),
  'the same, on a card with no Request': () => ({ t: row([loose(100, [reply(9, 90, 'The fleece is on.')])]), homes: { 'The fleece is on.': null }, his: { [FROST]: null } }),
  'a Request the agent opened with a message of its own': () => ({ t: row([first([reply(1, 290, 'The first bed is dug.', READ), none(2, 280, 'A frost is coming: cover the beds?', { asks: 'Cover the beds' }), none(3, 270, 'The covers are in the shed.', { replyTo: { id: id(2) } })]), loose(100, [reply(9, 90, 'The fleece is on.')])]), homes: { 'The first bed is dug.': FIRST, 'A frost is coming: cover the beds?': id(2), 'The covers are in the shed.': id(2), 'The fleece is on.': id(2) }, his: { [FROST]: id(2) } }),
  'the same, kept under the first post': () => ({ t: row([], post([reply(1, 290, 'The first bed is dug.'), reply(2, 280, 'A frost is coming: cover the beds?', { asks: 'Cover the beds' })])), homes: { 'The first bed is dug.': POST, 'A frost is coming: cover the beds?': id(2) } }),
  'words of the agent\'s nothing keeps under a message': () => ({ t: row([], { reply: 'The seeds came today.', replyAt: at(60) }), homes: { 'The seeds came today.': null } }),
  'a decision among them': () => {
    const ask = reply(3, 60, ASK, { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-bed', options: BEDS })
    return { t: row([first([reply(1, 290, 'The first bed is dug.', READ), none(7, 280, 'The compost is in.'), ask])], { state: 'needs', ask: ASK, askId: 'ask-bed', needsAt: at(60), options: BEDS.map((label, i) => ({ id: `o${i}`, label })), reply: ASK, replyAt: at(60), replyIs: 'reply' }), homes: { 'The first bed is dug.': FIRST, 'The compost is in.': FIRST } }
  },
}
const MATRIX = Object.keys(CASES).flatMap((name) => (['today', 'lighter'] as const).flatMap((look) => (['List', 'By conversation'] as const).map((view) => [name, look, view] as const)))

/** The innermost elements that say exactly `words`. */
const saying = (host: Element, said: string): Element[] => [...host.querySelectorAll('p, div, span')].filter((x) => x.textContent!.trim() === said && ![...x.children].some((y) => y.textContent!.trim() === said) && !x.closest('.org-request-title, .thread-time-head, .org-thread-head, .org-request-fold-key'))
/** The boxes of a card that stand in no other. */
const boxes = (host: Element): Element[] => [...host.querySelectorAll('li.org-thread-box')].filter((x) => !x.parentElement!.closest('li.org-thread-box'))
const nameOf = (x: Element): string => x.querySelector('.org-request-name')?.textContent?.trim() ?? ''
/** What a box is as a Request: today's look names it by its number, the lighter one by its title alone, its number on the box. */
const requestOf = (x: Element): string => (flags.threads_light_card ? (x.getAttribute('data-n') ? `Request ${x.getAttribute('data-n')}` : '') : nameOf(x))
const HEADS = 'h1, h2, h3, h4, .org-request-name, .org-request-title, [data-testid="org-thread-entry-head"], .org-thread-entry-head'
const KEYS = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]'
const needsHim = (x: Element): boolean => [...x.querySelectorAll('.org-request-state')].some((s) => /Needs you/.test(s.textContent ?? ''))
/** What the store has that he has not acted on, a question aside. */
const unreadIn = (t: Row): Row[] => [t.opener as Row | undefined, ...(t.messages as Row[])].flatMap((m) => (m?.replies as Row[] | undefined) ?? []).filter((r) => !r.acted && r.kind !== 'ask')

/** `x` comes before `y` in the page (linkedom's own compareDocumentPosition goes by depth alone). */
const isBefore = (host: Element, x: Element, y: Element): boolean => { const all = [...host.querySelectorAll('*')]; return all.indexOf(x) < all.indexOf(y) }
/** Where his message `m` stands: in words of its own, and as the option marked on a question he answered with it. */
const hisPlaces = (host: Element, m: Row): { own: Element[]; marked: Element[] } => {
  const own = [...host.querySelectorAll(`[data-message="${m.id}"]`)]
  return { own: own.length || m.chose ? own : saying(host, m.text as string), marked: m.chose ? [...host.querySelectorAll('[data-testid="org-thread-decided-options"] [data-chosen]')].filter((x) => x.textContent!.includes(m.text as string)) : [] }
}
/** What of his is missing or said twice, with every line open. A pick is on the question it answered or in words of its own. */
const lostOrTwice = (host: Element, t: Row): string[] => (t.messages as Row[]).flatMap((m) => { const { own, marked } = hisPlaces(host, m); return own.length > 1 || own.length + marked.length === 0 ? [`"${m.text}" ${own.length} times`] : [] })
/** The answers he has not read that stand with none of his words they are stored under in sight over them, in their Request. */
const unasked = (host: Element, t: Row): string[] => (t.messages as Row[]).flatMap((m) => ((m.replies as Row[] | undefined) ?? []).filter((r) => !r.acted && r.kind !== 'ask' && !r.noAnswer && !r.told).flatMap((r) => saying(host, r.text as string).filter((el) => {
  const box = el.closest('li[data-request]'), { own, marked } = hisPlaces(host, m)
  return ![...own, ...marked].some((x) => x.closest('li[data-request]') === box && isBefore(host, x, el))
}).map(() => `"${r.text}" without "${m.text}"`)))
/** What of `t` is in sight, top to bottom. */
const inSight = (host: Element, t: Row): string[] => [...new Set((t.messages as Row[]).flatMap((m) => [m, ...((m.replies as Row[] | undefined) ?? [])]).map((x) => x.text as string))]
  .flatMap((said) => saying(host, said).map((el) => ({ said, el }))).sort((x, y) => (isBefore(host, x.el, y.el) ? -1 : 1)).map(({ said }) => said)
/** The card before the answers he has not read came. */
const before = (t: Row): Row => { const less = structuredClone(t); for (const m of less.messages as Row[]) if (m.replies) m.replies = (m.replies as Row[]).filter((r) => r.acted); for (const k of ['ask', 'askId', 'options', 'needsAt', 'reply', 'replyAt', 'replyIs']) delete less[k]; less.state = 'working'; less.status5 = status5Of(less as never, NOW); return less }

describe('every message stands in its Request, and nothing else has a frame', () => {
  it.each(MATRIX)('%s (%s look, %s)', async (name, look, view) => {
    if (look === 'lighter') flags.threads_light_card = true
    const { t, homes, his: mine = {}, asked = {}, stand } = CASES[name]!(), host = await draw(t, view)
    const check = (when: string) => {
      const names = boxes(host).map(requestOf).filter((x) => /^Request \d+$/.test(x))
      expect(names, `no Request is headed twice, ${when}`).toEqual([...new Set(names)])
      for (const [said, home] of Object.entries(asked)) expect(saying(host, said).map((el) => el.closest('li[data-request]')?.getAttribute('data-request')), `"${said}" waits in its Request, once, ${when}`).toEqual([home])
      for (const [said, home] of Object.entries({ ...homes, ...mine })) for (const el of saying(host, said)) {
        const box = el.closest('li[data-request]')
        expect(box, `"${said}" is in no box, ${when}`).not.toBeNull()
        if (home === null) expect(nameOf(box!), `"${said}" is a plain message, ${when}`).toBe('')
        else expect(box!.getAttribute('data-request'), `"${said}" is in its Request, ${when}`).toBe(home)
      }
      for (const box of boxes(host)) {
        const label = `${when}: ${box.textContent!.slice(0, 80)}`
        if (/^Request \d+$/.test(requestOf(box))) continue
        expect([...box.querySelectorAll(HEADS)].map((x) => x.textContent), `what is no Request has no name, ${label}`).toEqual([])
        expect(box.classList.contains('is-plain'), `and no frame, ${label}`).toBe(true)
      }
      expect([...host.querySelectorAll('h1, h2, h3, h4, button, .org-request-name, [data-testid="org-thread-entry-head"]')].map((x) => x.textContent!.trim()).filter((x) => /^(Earlier update|Update|Message)\b/.test(x)), `no such heading, ${when}`).toEqual([])
      for (const box of boxes(host)) if (needsHim(box)) expect(box.querySelectorAll(`${KEYS}, [data-testid="org-answer-option"]`).length, `it says it needs him and has nothing for him, ${when}: ${box.textContent!.slice(0, 120)}`).toBeGreaterThan(0)
      expect([...host.querySelectorAll('li.is-request[data-grey]:not(.is-line, .is-plain, [data-opened])')].length, `no grey Request stands whole but one he opened, ${when}`).toBe(0)
    }
    check('as it is drawn')
    expect(unasked(host, t), 'over an answer he has not read stand the words it answers').toEqual([])
    if (stand) expect(inSight(host, t), 'what stands').toEqual(stand)
    // What he has not read is in sight, each with its key, and never behind a line.
    const unread = unreadIn(t)
    for (const r of unread) expect(saying(host, r.text as string).length, `"${r.text}" is in sight, once: ${host.textContent}`).toBe(1)
    for (const r of unread) expect(saying(host, r.text as string)[0]!.closest('li[data-request]')!.querySelectorAll(KEYS).length, `"${r.text}" has a key by it`).toBeGreaterThan(0)
    await openAll(host)
    for (const said of [...Object.keys(homes), ...Object.keys(mine)]) expect(saying(host, said).length, `"${said}" is drawn, once: ${host.textContent}`).toBe(1)
    if (view === 'List') check('with every line open')
    if (view === 'List') expect(lostOrTwice(host, t), 'each message of his once').toEqual([])
  })
  it.each(MATRIX.filter(([name, look, view]) => /^an answer to the option|^the same, on a question of another|^two sentences|^the same, (the answer|one text)/.test(name) || (look === 'today' && view === 'List')))('%s (%s look, %s), come while the page is open', async (name, look, view) => {
    if (look === 'lighter') flags.threads_light_card = true
    const { t, stand = [] } = CASES[name]!()
    let show: (t: Row) => void = () => {}
    const host = await draw(before(t), view, (f) => { show = f })
    await act(async () => { show(t) })
    expect(unasked(host, t), 'over an answer he has not read stand the words it answers').toEqual([])
    // What stood as the card was opened stays for its minute, so there may be more.
    expect(inSight(host, t).filter((x) => stand.includes(x)), 'what stands').toEqual(stand)
    await openAll(host)
    if (view === 'List') expect(lostOrTwice(host, t), 'each message of his once').toEqual([])
  })
  // One text read for both names its copies no more, and the second sentence went from over it while he looked.
  it.each(Object.keys(CASES).filter((name) => CASES[name]!().stand).flatMap((name) => (['today', 'lighter'] as const).map((look) => [name, look] as const)))('%s (%s look): read in front of him, each sentence stays with its answer', async (name, look) => {
    if (look === 'lighter') flags.threads_light_card = true
    const { t, stand } = CASES[name]!(), read = structuredClone(t)
    for (const m of read.messages as Row[]) for (const r of (m.replies as Row[] | undefined) ?? []) r.acted ??= { how: 'ack', at: at(0) }
    let show: (t: Row) => void = () => {}
    const host = await draw(t, 'List', (f) => { show = f })
    await act(async () => { show({ ...read, status5: status5Of(read as never, NOW) }) })
    expect(inSight(host, t)).toEqual(stand)
  })
  // Where a card is no stack of Requests (the one box above a chat, a page with Requests off), a message says no kind of itself either.
  it.each(Object.keys(CASES).flatMap((name) => ['above a chat', 'Requests off', 'the reply card'].map((where) => [name, where] as const)))('%s: no heading over a message, %s', async (name, where) => {
    if (where !== 'above a chat') flags.threads_request_response = false
    if (where === 'the reply card') flags.threads_card_boxes = false
    const host = await draw(CASES[name]!().t, where === 'above a chat' ? where : 'List')
    for (const more of [...host.querySelectorAll('[data-testid="org-thread-history"]')]) await click(more)
    expect(host.textContent, 'it is drawn').toContain('Beds by the wall')
    expect([...host.querySelectorAll('h4, button, .org-request-name, [data-testid="org-thread-entry-head"]')].map((x) => x.textContent!.trim()).filter((x) => /^(Earlier update|Update|Message)\b/.test(x))).toEqual([])
  })
})

/**
 * A question in his first Request that he answered (`how`), and what came after. `opens`: his answer is the first message of a Request of its own.
 * `after`: nothing, two answers he has read, or those and a question that waits, all stored under his answer.
 */
const HOW = {
  'an option picked': { text: 'By hose', chose: true, act: { how: 'choice', pick: { label: 'By hose' } } },
  'an option picked with words': { text: 'By hose\n\nbut not the north side', chose: true, act: { how: 'choice', pick: { label: 'By hose' } } },
  'typed in its field': { answers: { ask_id: 'ask-way' } },
  'typed in its field, options beside it': { chose: true },
  'typed beside it': { beside: true, onQuestion: undefined, took: undefined, act: { how: 'reply', at: at(200) } },
  'merged in from another card': { mergedFrom: 'th-0a1b2c3d7f02', mergedAt: at(150) },
} as const satisfies Record<string, Row>
const AFTER = ['nothing', 'two answers he has read', 'those and a question that waits'] as const
function answeredBy(how: keyof typeof HOW, opens: boolean, after: (typeof AFTER)[number]): Row {
  const WAY = 'Which way is the hedge watered?', WAYS = ['By hose', 'By can'], TAP = 'May the main tap be shut for an hour?', YES = ['Yes', 'No'], { act, ...said } = { act: { how: 'reply' }, ...HOW[how] } as Row
  const replies = after === 'nothing' ? [] : [reply(5, 240, 'The soil is dry on both sides.', { name: 'B1', ...READ }), reply(6, 230, 'So it waits for the rain.', { name: 'B2', ...READ }),
    ...(after === 'two answers he has read' ? [] : [reply(7, 100, TAP, { name: 'B3', kind: 'ask', from: 'ask', ask: TAP, askId: 'ask-tap', options: YES })])], newest = replies.at(-1)
  return row([
    first([reply(1, 290, 'The first bed is dug.', READ), reply(2, 260, WAY, { kind: 'ask', from: 'ask', ask: WAY, askId: 'ask-way', options: WAYS, acted: { at: at(250), ended: true, ...(act as Row) } })]),
    his(NEXT, 250, 'Is it dry on both sides, or only on the south one?', { via: 'follow-up', notLive: true, req: 3, round: 'B', onQuestion: { under: FIRST, askId: 'ask-way' }, took: { ask: WAY, askId: 'ask-way', options: WAYS }, ...(opens ? { asks: 'Water the hedge' } : {}), ...(newest ? { answer: { text: newest.text, at: newest.at } } : {}), replies, ...said }),
  ], after === AFTER[2] ? { state: 'needs', ask: TAP, askId: 'ask-tap', needsAt: at(100), options: YES.map((label, i) => ({ id: `o${i}`, label })), reply: TAP, replyAt: at(100), replyIs: 'reply' } : { state: 'answered' })
}
describe('no sentence of his is left out of every place of a card, however he answered a question with it', () => {
  const ALL = (Object.keys(HOW) as Array<keyof typeof HOW>).flatMap((how) => [false, true].flatMap((opens) => AFTER.flatMap((after) => (['today', 'lighter'] as const).flatMap((look) => (['List', 'By conversation'] as const).map((view) => [how, opens ? 'the first of a Request' : 'in the same Request', after, look, view] as const)))))
  it.each(ALL)('%s, %s, then %s (%s look, %s)', async (how, where, after, look, view) => {
    if (look === 'lighter') flags.threads_light_card = true
    const opens = where === 'the first of a Request', t = answeredBy(how, opens, after), host = await draw(t, view)
    await openAll(host)
    expect(lostOrTwice(host, t), host.textContent!).toEqual([])
    // What opens a Request stands in it, whatever older question it answers too.
    const own = opens ? hisPlaces(host, (t.messages as Row[])[1]!).own.map((x) => x.closest('li[data-request]')?.getAttribute('data-request')) : []
    if (opens && !/^an option/.test(how)) expect(own, host.textContent!).toEqual([NEXT])
  })
  // The question he answers in that Request stays as it was pressed for a while: that is no place of the sentence that opened the Request.
  it.each((Object.keys(HOW) as Array<keyof typeof HOW>).flatMap((how) => (['today', 'lighter'] as const).flatMap((look) => (['List', 'By conversation'] as const).map((view) => [how, look, view] as const))))('%s, the first of a Request (%s look, %s): it stays while a question comes, as he answers that, and after', async (how, look, view) => {
    if (look === 'lighter') flags.threads_light_card = true
    let show: (t: Row) => void = () => {}
    const t = answeredBy(how, true, AFTER[2]), host = await draw(answeredBy(how, true, AFTER[1]), view, (f) => { show = f }), held = async (when: string) => { await openAll(host); expect(lostOrTwice(host, t), `${when}: ${host.textContent}`).toEqual([]) }
    await held('before the question')
    await act(async () => { show(t) })
    await held('the question is there')
    await click([...host.querySelectorAll('[data-testid="org-answer-option"]')].find((x) => x.textContent!.endsWith('Yes'))!)
    await held('he picked an option')
    const done = structuredClone(t), asked = (done.messages as Row[])[1]!
    Object.assign((asked.replies as Row[])[2]!, { acted: { how: 'choice', at: at(0), ended: true, pick: { label: 'Yes' } } })
    for (const k of ['ask', 'askId', 'options', 'needsAt']) delete done[k]
    const pick = his('tm-0a1b2c3d7f15', 0, 'Yes', { via: 'follow-up', notLive: true, chose: true, picked: true, req: 4, round: 'C', onQuestion: { under: NEXT, askId: 'ask-tap' }, answers: { ask_id: 'ask-tap' } }), now = { ...done, state: 'working', messages: [...(done.messages as Row[]), pick] }
    await act(async () => { show({ ...now, status5: status5Of(now as never, NOW) }) })
    await held('his answer is filed')
  })
})

// An agent can open a Request with a message of its own, or say which one a reply is in: that is the reply's home before what it is stored under, and before any time.
it('a reply named by a Request stands there, wherever it is stored', () => {
  const t = row([first([reply(1, 290, 'The first bed is dug.', READ), reply(2, 280, 'A frost is coming: cover the beds?')]), his(LOOSE, 100, FROST, { req: 9, round: 'C' })])
  const heads = new Map([[FIRST, { id: FIRST, n: 1, title: 'Plant the beds', times: 1 }], [id(2), { id: id(2), n: 2, title: 'Cover the beds', times: 1 }]])
  const box = (key: string, r: Row, messages: Row[] = []) => ({ key, ackId: key, kind: messages.length ? 'answer' : 'update', messages, text: r.text, at: r.at, ack: null })
  const [, opens] = (t.messages as Row[])[0]!.replies as Row[], homes = (...open: unknown[]) => withHomes({ open, earlier: [] } as never, t as never, heads as never).open.map((b) => [b.text ?? b.messages[0]?.text, b.card])
  expect(homes(box(id(2), opens!))).toEqual([[opens!.text, id(2)]])
  // In the place his message has for an answer too: his own words stay in theirs.
  expect(homes(box(FIRST, opens!, [(t.messages as Row[])[0]!]))).toContainEqual([opens!.text, id(2)])
  // It is going on from its own time: words of his that came after it are in it.
  expect(homes({ key: LOOSE, ackId: LOOSE, kind: 'waiting', messages: [(t.messages as Row[])[1]!], at: at(100), ack: null })).toEqual([[FROST, id(2)]])
})

// The title comes a moment later, while he reads: the words are a Request of their own from then on, as on a page loaded anew.
it.each(['today', 'lighter'])('words an agent titles while he looks are their own Request at once (%s look)', async (look) => {
  if (look === 'lighter') flags.threads_light_card = true
  const held = first([reply(1, 290, 'The first bed is dug.')]), said = (more: Row) => row([held, loose(100, [reply(9, 90, 'The fleece is on.')], more)])
  let show: (t: Row) => void = () => {}
  const host = await draw(said({}), 'List', (f) => { show = f }), inOf = (h: Element) => saying(h, FROST)[0]!.closest('li[data-request]')!.getAttribute('data-request')
  const names = () => boxes(host).map(requestOf).filter(Boolean)
  expect([inOf(host), names()]).toEqual([FIRST, ['Request 1']])
  await act(async () => { show(said({ asks: 'The frost' })) })
  expect([inOf(host), names()]).toEqual([LOOSE, ['Request 1', 'Request 2']])
  expect(saying(host, 'The fleece is on.')).toHaveLength(1)
  for (const end of ends.splice(0)) await end()
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
  expect(inOf(await draw(said({ asks: 'The frost' }), 'List'))).toBe(LOOSE)
})
