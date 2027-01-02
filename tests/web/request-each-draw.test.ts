/**
 * Each Response of a Request has its own status and its own Acknowledge, in one line of time with his words
 * (EachResponse.tsx, RequestCard.tsx, request-each.ts), drawn with real React on a DOM. Invented garden data.
 * REQUEST_HTML=<file> also writes the drawn cards there, for a look at them with the real styles.
 */
import { writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class {
    cb: (e: unknown[]) => void
    constructor(cb: (e: unknown[]) => void) { this.cb = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { failureOfPatch } = await import('../../web/src/components/org/thread-write-failure')
const { eachOf, eachWord } = await import('../../web/src/components/org/request-each')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { endedOf, lineWord } = await import('../../web/src/components/org/decision-ended')
const { boxStatusOf, conversationsOf } = await import('../../web/src/components/org/conversation-status')
const { cardReplyOf } = await import('../../web/src/components/sessions/chat-card-stored-reply')
const { drawsOther } = await import('../../web/src/components/org/drawn-open')
const { foldAll } = await import('../../web/src/components/org/ack-stay-release')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')

type Row = Record<string, unknown>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
let serial = 0
const reply = (min: number, text: string, more: Row = {}) => ({ name: 'A1', id: `rp-0b1c2d3e5a${(serial += 1).toString(16).padStart(2, '0')}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
const asked = (n: number, min: number, text: string, more: Row = {}) => ({ id: `tm-0b1c2d3e5b${n.toString(16).padStart(2, '0')}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', ...more })
const ROW: Row = { id: 'th-0b1c2d3e5d01', title: 'The greenhouse heater stops at night', titled: true, state: 'answered', createdAt: at(400), updatedAt: at(5), latest: 'Cause found, the pump now starts ten minutes later' }
const acted = { acted: { how: 'ack', at: at(20) } }
const told = { kind: 'update', told: true, acted: { how: 'told', at: at(100) } }
const SAID: Array<[string, number, string, Row?]> = [
  ['E1', 290, 'The heater and the pump start together at 2 AM and draw more than the switch allows.', acted],
  ['E2', 270, 'The pump now starts ten minutes later. Tonight shows whether that is enough.'],
  ['E3', 250, 'The timer is set for tonight.', acted],
  ['E4', 230, 'The first night went well: **both ran**, and the switch stayed on.\n\nThe lowest it got was 14 degrees.'],
  ['E5', 210, 'Looking at the log now.', told],
  ['E6', 190, 'The log says the pump ran for 40 minutes and not 20.'],
  ['E7', 170, 'A filter was full. It is cleaned, and the pump is back to 20 minutes.'],
  ['E8', 150, 'The filter is on the monthly list now.', acted],
  ['E9', 90, 'A bigger switch is ordered as you said.', acted],
  ['E10', 60, 'It comes on Tuesday.'],
  ['E11', 30, 'The shop has one today, so it goes in this afternoon.'],
]
const kind = (n: string) => (n === 'E11' ? 'answer' : 'update')
const replies = SAID.map(([name, min, text, more]) => reply(min, text, { name, kind: kind(name), ...more }))
const his = asked(17, 300, 'that heater went off again in the middle of the night, what is going on', { asks: 'Why does the heater stop at night?', answer: { text: SAID[10]![2], at: at(30), part: true }, replies })
const yes = asked(18, 120, 'yes, order the bigger switch', { req: 17 })
const ELEVEN: Row = { ...ROW, messages: [his, yes] }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const pages: string[] = []
const OUT = process.env.REQUEST_HTML
const clear = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
}
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => { setReadsNothingRead(() => false); if (OUT) writeFileSync(OUT, pages.join('\n')) })
beforeEach(() => {
  localStorage.clear()
  Object.assign(flags, { threads: true }, {
    threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true, threads_ack_stays: true, threads_keys_below: true, threads_request_response: true,
  })
})
afterEach(async () => {
  await clear()
  failure = null
  for (const k of Object.keys(flags)) delete flags[k]
})
/** What the card's last write was refused with. */
let failure: unknown = null
/** The box the last write named. */
let eachBox: string | undefined
async function draw(row: Row, again = false) {
  if (!again) {
    await clear()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  const t = { ...row, status5: { ...status5Of(row as never, NOW), ...(row.served as Row | undefined) } } as never
  const state = { threads: [t], error: null, update: async (_id: string, p: Row, o?: { box?: string }) => { patches.push(p); eachBox = o?.box; return true }, split: async () => true, heard: () => {}, subscribeLeft: () => () => {}, failureOf: () => failure } as never
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement('ul', { className: `org-threads${flags.threads_keys_below ? ' is-keys-below-list' : ''}` }, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [LEAD], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false, inList: true })))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const press = async (el: Element) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()

const patches: Row[] = []
const texts = () => Array.from(host.querySelectorAll('[data-request] :is([data-testid="org-request-response"], [data-testid="org-request-read"], .org-request-said)')).map(words)

describe('each Response of a Request', () => {
  it('one line of time: what he has not read stands with its status and its own Acknowledge, what he has is behind one row, and his words stand over what he has not read under them', async () => {
    await draw(ELEVEN)
    if (OUT) pages.push(`<h2>first</h2>${host.innerHTML}`)
    const all = texts()
    // The rows of what only told him how the work went count updates: he pressed nothing on them.
    expect(all.map((x) => (/^(Acknowledged|\d+ update)/.test(x) ? 'read' : x.slice(0, 12)))).toEqual(['that heater ', 'read', 'The pump now', 'The first ni', 'The log says', 'A filter was', 'It comes on ', 'The shop has'])
    const live = Array.from(host.querySelectorAll('[data-testid="org-request-response"]'))
    expect(live).toHaveLength(6)
    for (const el of live) { expect(words(el)).toMatch(/Needs you/); expect(el.querySelector('[data-testid="org-response-ack"]')).not.toBeNull() }
    expect(words(host.querySelector('[data-testid="org-thread-entry-ack"]')!)).toBe('Acknowledge all 6')
    await press(host.querySelector('[data-testid="org-request-read"]')!)
    expect(host.textContent).toContain('draw more than the switch allows')
    if (OUT) pages.push(`<h2>one opened</h2>${host.innerHTML}`)
  })

  it('its key names that reply alone; the Request\'s names every one still unread', async () => {
    await draw(ELEVEN)
    await press(host.querySelectorAll('[data-testid="org-response-ack"]')[1]!)
    expect(patches.pop()!.ack_answers).toEqual([{ id: '#17 E4', at: at(230), words: replies.find((r) => r.name === 'E4')!.text }])
    await press(host.querySelector('[data-testid="org-thread-entry-ack"]')!)
    expect((patches.pop()!.ack_answers as Array<{ id: string }>).map((x) => x.id)).toEqual(['#17 E2', '#17 E4', '#17 E6', '#17 E7', '#17 E10', '#17 E11', his.id])
  })

  it('one left: its key is the Request\'s, in its own row', async () => {
    await draw({ ...ELEVEN, messages: [{ ...his, replies: replies.map((r) => (r.name === 'E2' || r.acted ? r : { ...r, ...acted })) }, yes] })
    if (OUT) pages.push(`<h2>one left</h2>${host.innerHTML}`)
    expect(host.querySelectorAll('[data-testid="org-response-ack"]')).toHaveLength(0)
    const key = host.querySelector('[data-testid="org-thread-entry-ack"]')!
    expect(words(key.closest('[data-testid="org-request-response"]')!)).toContain('The pump now starts')
    expect(words(key)).toBe('Acknowledge')
  })

  // A short "ok, thanks" is kept as `reaction`: it said Replied till the page was opened anew, then Acknowledged (2026-12-26).
  it('one he wrote back on says "Replied", one he acknowledged "Acknowledged", one a later message says again neither', () => {
    const how = (act: string, over: object = {}) => {
      const row = { ...ELEVEN, messages: [{ ...his, replies: replies.map((r) => (r.name === 'E10' ? { ...r, acted: { how: act, at: at(20), ...over } } : r)) }, yes] }
      const t = { ...row, status5: status5Of(row as never, NOW) } as never
      const e = eachOf(t, { messages: [his] as never }, { text: SAID[9]![2], at: at(60) } as never)
      return eachWord(e.status!, e.ended, e.replied, e.later)
    }
    // He pressed nothing on it (2026-12-27: his older replies said Acknowledged).
    expect(how('done', { in: at(30) })).toBe('See newer message')
    expect([how('reply'), how('reaction'), how('ack')]).toEqual(['Replied', 'Replied', 'Acknowledged'])
  })

  it('one he acknowledged, however long ago, is unread again from its own menu, by its own name', async () => {
    await draw(ELEVEN)
    await press(host.querySelector('[data-testid="org-request-read"]')!)
    const read = Array.from(host.querySelectorAll('[data-each="acknowledged"]'))
    const menuOf = (el: Element) => el.querySelector('[data-testid="org-thread-box-more"]')
    expect(menuOf(read[0]!)).not.toBeNull()
    // One not read has its Acknowledge there, and words that only told how the work goes were never his to read.
    for (const el of Array.from(host.querySelectorAll('[data-each="read"]'))) expect(menuOf(el)).toBeNull()
    const rows = Array.from(host.querySelectorAll('[data-testid="org-request-read"]'))
    for (const row of rows) if (row.getAttribute('aria-expanded') !== 'true') await press(row)
    const log = Array.from(host.querySelectorAll('[data-testid="org-request-response"]')).find((el) => words(el).startsWith('Looking at the log'))
    expect(menuOf(log!)).toBeNull()
    await press(menuOf(read[0]!)!)
    await press(Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => words(el) === 'Mark unread')!)
    expect(patches.pop()).toEqual({ unack: { boxes: ['#17 E1'] } })
  })

  it('one marked unread in a line he opened stays where it is, and stands by itself as he shuts the line', async () => {
    // Its own thread: the test before opened every line of ELEVEN, and drawn again before that is let go its line starts open.
    const read = (...names: string[]) => ({ ...ELEVEN, id: 'th-0b1c2d3e5d17', messages: [{ ...his, replies: replies.map((r) => (names.includes(r.name) ? { ...r, ...acted } : r)) }, yes] })
    await draw(read('E6', 'E7'))
    const line = () => Array.from(host.querySelectorAll('[data-testid="org-request-read"]')).find((el) => Number(el.parentElement!.getAttribute('data-holds')) > 4)!
    expect([words(line()), line().parentElement!.getAttribute('data-holds')]).toEqual(['Acknowledged', '8'])
    await press(line())
    const before = texts(), log = () => Array.from(host.querySelectorAll('[data-testid="org-request-response"]')).find((el) => words(el).startsWith('The log says'))!
    await draw(read('E7'), true)
    expect(log().getAttribute('data-each')).toBe('read')
    expect(log().querySelector('[data-testid="org-response-ack"]')).not.toBeNull()
    // Every part stands where it stood, the line over it too, which counts it no more.
    expect(texts().map((x) => x.slice(0, 12))).toEqual(before.map((x) => x.slice(0, 12)))
    expect(words(line())).toMatch(/^Acknowledged/)
    expect(words(host.querySelector('[data-testid="org-thread-entry-ack"]')!)).toBe('Acknowledge all 5')
    await press(line())
    expect(log(), 'never in a folded line').toBeTruthy()
    expect(texts().some((x) => x.startsWith('A filter was'))).toBe(false)
  })

  it('a Request of one message has it in the Request\'s menu, once', async () => {
    // Its own thread: whether a line starts open is remembered by the thread he saw a moment ago.
    await draw({ ...ROW, id: 'th-0b1c2d3e5d19', messages: [asked(19, 200, 'did the flowers freeze', { asks: 'Did the flowers freeze?', readAt: at(90), answer: { text: 'No, 9 degrees was the lowest.', at: at(190), part: true }, replies: [reply(190, 'No, 9 degrees was the lowest.', acted)] })] })
    await press(host.querySelector('[data-testid="org-thread-box-line"]')!)
    const menus = host.querySelectorAll('[data-request] [data-testid="org-thread-box-more"]')
    expect(menus).toHaveLength(1)
    await press(menus[0]!)
    await press(Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => words(el) === 'Mark unread')!)
    expect(patches.pop()).toEqual({ unack: { boxes: ['#19 A1'] } })
  })

  it('Mark unread that was refused says so where he pressed it, in its own words, with the Requests off too', async () => {
    const one: Row = { ...ROW, id: 'th-0b1c2d3e5d20', messages: [asked(20, 200, 'did the roses freeze', { asks: 'Did the roses freeze?', readAt: at(90), answer: { text: 'No, 7 degrees was the lowest.', at: at(190), part: true }, replies: [reply(190, 'No, 7 degrees was the lowest.', acted)] })] }
    for (const on of [true, false]) {
      flags.threads_request_response = on
      await draw(one)
      for (const shut of ['org-thread-history', 'org-thread-box-line']) for (const line of Array.from(host.querySelectorAll(`[data-testid="${shut}"]`))) if (line.getAttribute('aria-expanded') !== 'true') await press(line)
      await press(host.querySelector('[data-testid="org-thread-entry"] [data-testid="org-thread-box-more"]')!)
      await press(Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => words(el) === 'Mark unread')!)
      const { unack } = patches.pop() as { unack: object }
      failure = failureOfPatch({ unack } as never, 'Too late to undo.', eachBox)
      await draw(one, true)
      expect(Array.from(host.querySelectorAll('[data-testid="org-thread-write-failed"]')).map(words), `Requests ${on}`).toEqual(['Not marked unread. Try again.'])
      failure = null
    }
  })
  it('a picture he sent with a pick he changed stays on the card', async () => {
    const q = { ...reply(190, 'Gravel drains, bark is soft.', { kind: 'ask', ask: 'What do we lay?', askId: 'ask-path', options: ['Gravel', 'Bark'], acted: { how: 'choice', at: at(120), pick: { label: 'Bark' } } }) }
    const pick = (n: number, min: number, text: string, more: Row = {}) => asked(n, min, text, { req: 21, via: 'follow-up', answers: { ask_id: 'ask-path' }, chose: { at: at(190) }, ...more })
    await draw({ ...ROW, id: 'th-0b1c2d3e5d21', state: 'working', by: 'human', updatedAt: at(120), messages: [asked(21, 200, 'what do we lay on the path', { replies: [q] }), pick(22, 150, 'Gravel', { images: ['/tmp/garden/path.png'] }), pick(23, 120, 'Bark', { repick: { was: 'Gravel', options: ['Gravel', 'Bark'], askId: 'ask-path' } })] })
    // Its picture is drawn from the path in his words (stubbed to text here).
    expect(Array.from(host.querySelectorAll('[data-testid="org-thread-words"]')).map(words)).toContain('Gravel /tmp/garden/path.png')
  })
})

// 2026-12-29: a Request asked again on its third question, in one word, was two boxes of one name, the second with that word alone.
describe.each([['one look', false], ['the lighter card', true]] as const)('a Request with several decisions, asked again on one of them, in %s', (_look, light) => {
  beforeEach(() => { flags.threads_light_card = light })
  const ID = light ? 'th-0b1c2d3e5d31' : 'th-0b1c2d3e5d30', FIRST = 'tm-0b1c2d3e5b61', AGAIN = 'tm-0b1c2d3e5b64'
  const BEDS = ['Tulips', 'Leeks'], ends = (min: number) => ({ acted: { how: 'reply', at: at(min), ended: true } }), read = (min: number) => ({ acted: { how: 'reply', at: at(min) } })
  const ask = (name: string, min: number, words: string, askId: string, more: Row = {}) => ({ ...reply(min, words, { name, kind: 'ask', ask: words, askId, options: BEDS, placed: true, ...more }) })
  const third = (more: Row = {}) => ask('G7', 100, 'What goes in the third bed?', 'ask-bed-3', { id: 'rp-0b1c2d3e5af3', ...more })
  const G = [reply(290, 'The first bed is dug.', { name: 'G1', ...read(210) }), reply(280, 'The compost is in.', { name: 'G2', ...read(210) }), ask('G3', 270, 'What goes in the first bed?', 'ask-bed-1', ends(210)), reply(200, 'The first bed is planted.', { name: 'G4', ...read(150) }), ask('G5', 190, 'What goes in the second bed?', 'ask-bed-2', ends(150)), reply(140, 'The second bed is planted.', { name: 'G6', ...read(90) })]
  const first = (last: Row) => asked(820, 300, 'plant the three beds by the wall', { id: FIRST, round: 'G', asks: 'Plant the three beds', replies: [...G, last] })
  const onAsk = (id: string, min: number, text: string, name: string, askId: string) => ({ id, at: at(min), text, via: 'follow-up', readsNothing: true, inBox: true, ownAnswer: true, pressedReply: true, re: FIRST, reReplies: [name], replyTo: { thread: ID, id: 'rp-0b1c2d3e5aff' }, took: { ask: 'What goes in it?', askId, options: BEDS.map((label, i) => ({ id: `o${i}`, label })) }, onQuestion: { askId }, reactsTo: { req: 820 } })
  const two = onAsk('tm-0b1c2d3e5b62', 210, 'red ones along the edge please', 'G3', 'ask-bed-1'), three = onAsk('tm-0b1c2d3e5b63', 150, 'ask the neighbour what she grows', 'G5', 'ask-bed-2')
  const again = (replies: Row[]) => ({ id: AGAIN, at: at(90), text: 'same', via: 'follow-up', readsNothing: true, ownAnswer: true, req: 857, round: 'L', sameAs: FIRST, onQuestion: { askId: 'ask-bed-3', named: true }, ...(replies.length ? { replies } : {}) })
  const L1 = reply(80, 'The neighbour grows leeks there.', { name: 'L1', kind: 'update', for: [820] }), l2 = (more: Row = {}) => ask('L2', 70, 'Leeks in the third bed too?', 'ask-bed-4', more)
  const more = { id: 'tm-0b1c2d3e5b65', at: at(60), text: 'yes, and water them', via: 'follow-up', readsNothing: true, ownAnswer: true, inBox: true, req: 858, round: 'M', re: AGAIN, sameAs: AGAIN }
  const row = (min: number, messages: unknown[], over: Row = {}): Row => ({ id: ID, title: 'Three beds by the wall', titled: true, state: 'working', by: 'human', createdAt: at(400), updatedAt: at(min), messages, ...over })
  const needs = (min: number, words: string, askId: string) => ({ state: 'needs', by: undefined, needsAt: at(min), ask: words, askId, options: BEDS.map((label, i) => ({ id: `o${i}`, label })), reply: words, replyAt: at(min), replyIs: 'reply' })
  const STEPS: Array<[string, Row, string[]]> = [
    ['the third decision waits', row(100, [first(third()), two, three], needs(100, 'What goes in the third bed?', 'ask-bed-3')), []],
    ['he asked it again there', row(90, [first(third(ends(90))), two, three, again([])]), ['same']],
    ['its own decision waits', row(70, [first(third(ends(90))), two, three, again([L1, l2()])], needs(70, 'Leeks in the third bed too?', 'ask-bed-4')), ['same', 'Leeks in the third bed too?']],
    ['he wrote on', row(60, [first(third(ends(90))), two, three, again([{ ...L1, ...read(60) }, l2(ends(60))]), more]), ['yes, and water them']],
  ]
  const one = (when: string, said: string[]) => {
    const boxes = Array.from(host.querySelectorAll('[data-testid="org-thread-entry"]')).filter((x) => !x.parentElement!.closest('[data-testid="org-thread-entry"]'))
    expect(boxes.map(words), when).toHaveLength(1)
    expect(words(host).split('Plant the three beds').length - 1, `${when}: its name once`).toBe(1)
    for (const w of said) expect(words(boxes[0]!), when).toContain(w)
  }
  // The page forgets how a card was drawn one turn after it left.
  const load = async (t: Row) => { await clear(); await new Promise((r) => { setTimeout(r, 5) }); await draw(t) }
  it.each(STEPS)('is one box, loaded as %s', async (when, t, said) => { await load(t); one(when, when === 'its own decision waits' ? said.slice(1) : said) })
  it('is one box all the while he looks', async () => { await load(STEPS[0]![1]); for (const [i, [when, t, said]] of STEPS.entries()) { await draw(t, i > 0); one(when, said) } })
  // A decision answered in words folds into the read line at once: drawn whole with grey options until a reply comes, it would cover content that is already read.
  const options = () => host.querySelectorAll('[data-testid="org-thread-decided-options"]').length, times = (text: string) => words(host).split(text).length - 1
  it('a decision he answered in words is in the line with the rest though they wait; they stand by themselves, once and plain, and the Request says WIP', async () => {
    await load(STEPS[1]![1])
    expect([options(), times('What goes in the third bed?')], words(host)).toEqual([0, 0])
    expect(Array.from(host.querySelectorAll('.org-request-said')).map(words).filter((x) => x.includes('same')), words(host)).toHaveLength(1)
    expect([times('no reply yet'), times('No reply yet'), words(host.querySelector('[data-request] [data-testid="org-request-state"]')!)], words(host)).toEqual([0, 0, 'WIP'])
    await press(host.querySelector('[data-testid="org-request-read"]')!)
    expect([times('What goes in the third bed?'), Array.from(host.querySelectorAll('.org-request-said')).map(words).filter((x) => x.includes('same')).length], 'opened: the question, and his words still once').toEqual([1, 1])
  })
  // An answer sent while a decision waits is drawn below that decision: it must not run on from the answer before, or the order of time is lost.
  it('a decision that waits stands between the answer before it and the one after', async () => {
    const waits = asked(820, 300, 'plant the three beds by the wall', { id: FIRST, round: 'G', asks: 'Plant the three beds', replies: [reply(290, 'The first bed is dug.', { name: 'G1' }), ask('G3', 270, 'What goes in the first bed?', 'ask-bed-1'), reply(200, 'The compost is in.', { name: 'G4' })] })
    await load(row(200, [waits], { ...needs(270, 'What goes in the first bed?', 'ask-bed-1'), reply: 'The compost is in.', replyAt: at(200) }))
    const said = ['The first bed is dug.', 'What goes in the first bed?', 'The compost is in.']
    expect(said.map(times), words(host)).toEqual([1, 1, 1])
    expect([...said].sort((a, b) => words(host).indexOf(a) - words(host).indexOf(b)), words(host)).toEqual(said)
  })
  // A waiting decision between two read answers must not split them: they share one line, so read content takes the least space.
  it('what he has read before a decision that waits and after it is one line, and the decision stands', async () => {
    const waits = asked(820, 300, 'plant the three beds by the wall', { id: FIRST, round: 'G', asks: 'Plant the three beds', replies: [reply(290, 'The first bed is dug.', { name: 'G1', ...read(280) }), ask('G3', 270, 'What goes in the first bed?', 'ask-bed-1'), reply(200, 'The compost is in.', { name: 'G4', ...read(150) })] })
    await load(row(200, [waits], { ...needs(270, 'What goes in the first bed?', 'ask-bed-1'), reply: 'The compost is in.', replyAt: at(200) }))
    const lines = () => host.querySelectorAll('[data-testid="org-request-read"]')
    expect([lines().length, times('What goes in the first bed?'), times('The first bed is dug.'), times('The compost is in.')], words(host)).toEqual([1, 1, 0, 0])
    await press(lines()[0]!)
    expect([lines().length, times('What goes in the first bed?'), times('The first bed is dug.'), times('The compost is in.')], 'opened').toEqual([1, 1, 1, 1])
  })
  it('all he is done with, a decision he picked in it too, is one line as the card is drawn', async () => {
    const done = asked(820, 300, 'plant the three beds by the wall', { id: FIRST, round: 'G', asks: 'Plant the three beds', replies: [reply(290, 'The first bed is dug.', { name: 'G1', ...read(280) }), ask('G3', 270, 'What goes in the first bed?', 'ask-bed-1', { acted: { how: 'choice', at: at(210), ended: true, pick: { label: 'Leeks' } } }), reply(200, 'The first bed is planted.', { name: 'G4', ...read(150) })] })
    const picked = { asked: 'What goes in the first bed?', askId: 'ask-bed-1', label: 'Leeks', at: at(210), options: BEDS.map((label, i) => ({ id: `o${i}`, label })) }
    await load(row(150, [done], { decided: [picked], picks: [picked] }))
    expect([options(), times('The first bed is dug.'), times('The first bed is planted.')], words(host)).toEqual([0, 0, 0])
    if (!light) return
    await act(async () => { host.querySelector<HTMLElement>('[data-testid="org-thread-handled"]')!.click() })
    expect(host.querySelector('[data-testid="org-thread-handled-list"]')?.querySelectorAll('[data-request]').length, 'whole, in that line').toBe(1)
  })
  it('it folds as the card is next drawn, never under his eyes; his words stay while what is right after them is not handled', async () => {
    const mine = () => Array.from(host.querySelectorAll('.org-request-said')).map(words).filter((x) => x.includes('same')).length
    await load(STEPS[0]![1])
    await draw(STEPS[1]![1], true)
    expect([options(), mine()], 'as he looks').toEqual([1, 1])
    expect(drawsOther(ID), 'Hide all has it to fold').toBe(true)
    await act(async () => { foldAll() })
    expect([options(), mine()], 'after Hide all').toEqual([0, 1])
    await draw(STEPS[2]![1], true)
    expect([options(), mine()], 'replied to as he looks').toEqual([0, 1])
    expect(drawsOther(ID), 'nothing more to fold').toBe(false)
    await act(async () => { foldAll() })
    expect([options(), mine()], 'and Hide all pressed').toEqual([0, 1])
    expect(words(host), 'what waits for him never is').toContain('Leeks in the third bed too?')
  })
})

// A card an older release had deleted comes back with answers he may never have read: he pressed nothing on them, so none says "Acknowledged".
describe('an answer Walnut put back', () => {
  const old = { acted: { how: 'legacy', at: at(20) } }, HOSE = 'The hose is mended.', TAP = 'The tap drips no more.'
  const hose = reply(190, HOSE, { ...old, write: 'row-hose' }), tap = reply(180, TAP, { name: 'A2', ...acted })
  const mended = asked(31, 200, 'mend the hose and the tap', { asks: 'Mend the hose', replies: [hose, tap] })
  const CARD: Row = { ...ROW, id: 'th-0b1c2d3e5d41', messages: [mended], served: { putBack: { [hose.id]: true } } }
  const served = (row: Row, putBack: Record<string, true> | undefined) => ({ ...row, status5: { ...status5Of(row as never, NOW), ...(putBack ? { putBack } : {}) } }) as never
  const each = (t: never, text: string, min: number, under: unknown = mended) => { const e = eachOf(t, { messages: under ? [under] : [] } as never, { text, at: at(min) } as never); return [eachWord(e.status!, e.ended, e.replied, e.later), e.acks.length] }

  it('says "Put back", asks nothing, and the one he acknowledged beside it still says so; not served, nothing changes', () => {
    const t = served(CARD, { [hose.id]: true }), before = served(CARD, undefined)
    expect([each(t, HOSE, 190), each(t, TAP, 180)]).toEqual([['Put back', 0], ['Acknowledged', 0]])
    expect(each(before, HOSE, 190)).toEqual(['Acknowledged', 0])
    expect(endedOf(t, hose.id, hose as never)).toEqual({ how: 'putBack' })
    expect(endedOf(before, hose.id, hose as never)).toBeUndefined()
  })
  it('one unread again is his to read, whatever was put back', () => {
    const { acted: _acted, ...news } = hose
    expect(each(served({ ...CARD, messages: [{ ...mended, replies: [news, tap] }] }, { [hose.id]: true }), HOSE, 190)).toEqual(['Needs you', 1])
  })
  it('a question keeps the word of how it ended, as a reply and as the first post', () => {
    const q = reply(190, 'Which hose do we buy?', { kind: 'ask', ask: 'Which hose do we buy?', askId: 'ask-hose', ...old })
    const t = served({ ...ROW, messages: [{ ...mended, replies: [q] }] }, { [q.id]: true })
    expect(each(t, q.text, 190)[0]).toBe('No longer asked')
    const post = { id: 'rp-0b1c2d3e5aee', at: at(300), by: 'agent', text: q.text, req: 1, round: 'A', replies: [{ ...q, id: 'rp-0b1c2d3e5aee', from: 'opener', acted: { how: 'ack', at: at(20) } }] }
    const opened = served({ ...ROW, opener: post, messages: [] }, { [post.id]: true, opener: true })
    expect([endedOf(opened, post.id), endedOf(opened, 'opener')]).toEqual([undefined, undefined])
  })
  it('words kept with no reply of their own say it by the place they are kept in, as the box does', () => {
    const bare = asked(32, 200, 'is the hose mended', { readAt: at(150), answer: { text: HOSE, at: at(190), part: true } })
    const t = served({ ...ROW, messages: [bare] }, { [bare.id]: true })
    expect(each(t, HOSE, 190, bare)[0]).toBe('Put back')
    expect(each(served({ ...ROW, messages: [bare] }, undefined), HOSE, 190, bare)[0]).toBe('Acknowledged')
  })
  it('its box and its card in the chat say the same', () => {
    const t = served({ ...CARD, messages: [{ ...mended, replies: [hose] }] }, { [hose.id]: true })
    const b = { key: mended.id, kind: 'answer', messages: [mended], text: HOSE, at: at(190) }
    expect(boxStatusOf(conversationsOf(t)!, b as never)).toEqual({ status: 'acknowledged', ended: { how: 'putBack' } })
    expect(cardReplyOf(t, { at: at(190), streaming: false, id: 'row-hose' })!.end).toEqual({ how: 'read', word: 'Put back' })
  })
  it('the line over several says "Acknowledged" only where he pressed, picked or answered each of them', () => {
    const his = [{}, { ended: { how: 'replied', pick: 'Oak' } }, { ended: { how: 'replied' } }, { ended: { how: 'replied', acked: true } }] as const
    expect([lineWord([]), lineWord(his)]).toEqual(['Acknowledged', 'Acknowledged'])
    for (const ended of [{ how: 'putBack' }, { how: 'history' }] as const) expect(lineWord([...his, { ended }]), ended.how).toBe('Earlier')
    // Another question took its place, and that one says what he did.
    for (const more of ['newer', 'again', 'same'] as const) expect(lineWord([{ ended: { how: 'history', [more]: true } }]), more).toBe('Acknowledged')
  })
  it.each([['today\'s look', false], ['the lighter card', true]] as const)('on %s its line says "Earlier", a question put back unanswered says so under it, and a card all his says "Acknowledged"', async (_look, light) => {
    flags.threads_light_card = light
    const lines = () => ['org-thread-handled', 'org-thread-box-line', 'org-request-read'].flatMap((line) => Array.from(host.querySelectorAll<HTMLElement>(`[data-testid="${line}"]`)))
    const wordOf = () => lines().map(words).join(' ').match(/Acknowledged|Earlier/g)
    const q = reply(190, 'Which hose do we buy?', { kind: 'ask', ask: 'Which hose do we buy?', askId: 'ask-hose', ...old })
    const row = (n: number, replies: Row[], putBack?: Row): Row => ({ ...CARD, id: `th-0b1c2d3e5e${light ? 1 : 0}${n}`, state: 'answered', closed: { how: 'acked', at: at(15), by: 'human' }, messages: [{ ...mended, replies }], served: putBack ? { putBack } : undefined })
    await draw(row(1, [tap]))
    expect(new Set(wordOf()), words(host)).toEqual(new Set(['Acknowledged']))
    await draw(row(2, [hose, tap], { [hose.id]: true }))
    expect(new Set(wordOf()), words(host)).toEqual(new Set(['Earlier']))
    await draw(row(3, [q]))
    expect(new Set(wordOf()), words(host)).toEqual(new Set(['Earlier']))
    for (let i = 0; i < 3; i++) for (const el of lines()) if (el.getAttribute('aria-expanded') !== 'true') await act(async () => { el.click() })
    expect(words(host)).toContain('No longer asked')
    expect(words(host)).not.toContain('Acknowledged')
  })
  it.each([['today\'s look', false], ['the lighter card', true]] as const)('drawn on %s: no red dot, no key, no Undo, and its own word once its line is open', async (_look, light) => {
    flags.threads_light_card = light
    await draw({ ...CARD, id: light ? 'th-0b1c2d3e5d42' : 'th-0b1c2d3e5d41' })
    for (const line of ['org-thread-handled', 'org-thread-box-line', 'org-request-read']) for (const el of Array.from(host.querySelectorAll<HTMLElement>(`[data-testid="${line}"]`))) if (el.getAttribute('aria-expanded') !== 'true') await act(async () => { el.click() })
    const row = Array.from(host.querySelectorAll('[data-testid="org-request-response"]')).find((el) => words(el).includes(HOSE))!
    expect(words(row), words(host)).toContain('Put back')
    expect(words(row)).not.toContain('Acknowledged')
    expect([row.hasAttribute('data-needs-him'), row.hasAttribute('data-read')]).toEqual([false, true])
    expect(Array.from(host.querySelectorAll('button')).map(words).filter((x) => /^(Acknowledge( all.*)?|Undo)$/.test(x))).toEqual([])
    if (OUT) pages.push(`<h2>put back, ${light}</h2>${host.innerHTML}`)
  })
})
