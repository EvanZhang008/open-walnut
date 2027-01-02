/**
 * A thread's Requests drawn with real React on a DOM (experiment threads_request_response, RequestCard.tsx,
 * request-folds.tsx): one column, its name, his words, each Response; what he is done with is one line in its place,
 * never behind Load earlier; what he has not read, and a decision, are never in a line; Expand all opens every one.
 * Invented garden data.
 *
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
const { BOX_KINDS } = await import('../../web/src/components/org/thread-card-boxes-model')
const { KEYS_BELOW_CARD } = await import('../../web/src/components/org/keys-below')
const { MESSAGE_STATUSES5, status5Of } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { replyKeyOf } = await import('../../src/core/org/thread-reply-view')

type Row = Record<string, unknown>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const BELOW = { task_id: 'task-roses-1', title: 'Roses' }
let serial = 0
const reply = (min: number, text: string, more: Row = {}) => ({ name: 'A1', id: `rp-0b1c2d3e5a${(serial += 1).toString(16).padStart(2, '0')}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
const asked = (n: number, min: number, text: string, more: Row = {}) => ({ id: `tm-0b1c2d3e5b${n.toString(16).padStart(2, '0')}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', ...more })
const answered = (n: number, min: number, text: string, answer: string, more: Row = {}) => asked(n, min, text, { answer: { text: answer, at: at(min - 5), part: true }, replies: [reply(min - 5, answer)], ...more })
const read = { acted: { how: 'ack', at: at(3) } }
const CARD: Row = { id: 'th-0b1c2d3e5d01', title: 'The greenhouse heater stops at night', titled: true, state: 'answered', createdAt: at(400), updatedAt: at(5), latest: 'Cause found, the pump now starts ten minutes later' }
const ROWS: Record<string, Row> = {
  mixed: { ...CARD, messages: [
    answered(1, 300, 'that heater went off again in the middle of the night, what is going on', 'At 2 AM the pump and the heater start together, draw more than the switch allows, and it cuts out.', { asks: 'Why does the heater stop at night?'}),
    answered(2, 200, 'and can you check the south vents while you are there', 'Both open and close.', { asks: 'Do the south vents work?' }),
    answered(3, 120, 'it was off for so long last night, did the flowers freeze', '**Did the flowers freeze?**\n\nNo. The coldest it got was 9 degrees, and these are hurt only below 5.', { asks: 'Did the flowers freeze?' }),
    answered(4, 60, 'wait so if it gets colder than that, say minus ten for a week, what then', 'Then the second heater has to run as well. It is in the shed and needs a new plug.', { asks: 'What if it freezes for a week?', sameAs: 'tm-0b1c2d3e5b03' }),
    asked(5, 10, 'should we just swap in a bigger switch', { asks: 'Should we fit a bigger switch?' }),
    asked(6, 8, 'ok and what about the hose'),
  ].map((m, i) => (i < 3 ? { ...m, req: i + 1, readAt: at(3), replies: (m.replies as Row[]).map((r) => ({ ...r, ...read })) } : { ...m, req: i + 1 })) },
  decision: { ...CARD, id: 'th-0b1c2d3e5d02', state: 'needs', needsAt: at(10), ask: 'Now, or after the rain?', askId: 'ask-mulch-1', options: [{ id: 'now', label: 'Mulch now', recommended: true, detail: 'The bark is dry today' }, { id: 'rain', label: 'After the rain', detail: 'Two days from now' }], reply: 'The bark is here. It can go down today, or after the rain.', replyAt: at(10),
    messages: [answered(1, 90, 'which mulch do we take', 'Bark: it keeps the damp.', { asks: 'Which mulch?' }), asked(2, 30, 'and when does it go down', { asks: 'When does the mulch go down?' })].map((m, i) => ({ ...m, req: i + 1 })) },
}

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
  for (const k of Object.keys(flags)) delete flags[k]
})
async function draw(row: Row) {
  await clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const t = { ...row, status5: status5Of(row as never, NOW) } as never
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement('ul', { className: `org-threads${flags.threads_keys_below ? ' is-keys-below-list' : ''}` }, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [LEAD], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false, inList: true })))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const request = (n: number) => host.querySelector<HTMLElement>(`[data-request][data-n="${n}"]`)!
const press = async (el: Element) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()

describe('a thread of Requests', () => {
  // Put aside whole till tomorrow, its Requests and its decision each went on saying "Needs you" in red, on both looks of the card.
  it.each([['mixed', false], ['decision', false], ['mixed', true], ['decision', true]] as const)('a card he put aside whole asks him nothing till its time, and hides nothing: %s, lighter card %s', async (name, light) => {
    flags.threads_light_card = light
    const whole = () => ({ red: host.querySelectorAll('[data-testid="org-thread-boxes"] :is([data-needs], [data-needs-him], [data-status="read"], [data-status="decide"])').length, asks: words(host.querySelector('[data-testid="org-thread-boxes"]')!).split('Needs you').length - 1, keys: host.querySelectorAll('[data-testid="org-thread-entry-ack"], [data-testid="org-response-ack"], [data-testid="org-answer-option"]').length, boxes: host.querySelectorAll('[data-testid="org-thread-entry"]').length })
    await draw(ROWS[name]!)
    const before = whole()
    expect(before.red, 'it asks').toBeGreaterThan(0)
    await draw({ ...ROWS[name]!, snoozed: { until: at(-600), at: at(1), by: 'human' } })
    expect(whole(), words(host)).toEqual({ ...before, red: 0, asks: 0 })
    expect(words(host)).toContain('Snoozed')
    // Its time is over: it asks again.
    await draw({ ...ROWS[name]!, snoozed: { until: at(1), at: at(2), by: 'human' } })
    expect(whole()).toEqual(before)
  })
  it('what he is done with is one line in its place, the rest whole, in the order he asked', async () => {
    await draw(ROWS.mixed!)
    if (OUT) pages.push(`<h2>mixed</h2>${host.innerHTML}`)
    expect(host.querySelector('[data-testid="org-thread-history"]')).toBeNull()
    const all = Array.from(host.querySelectorAll<HTMLElement>('[data-request]')).map((el) => `${el.getAttribute('data-n')}${el.hasAttribute('data-folded') ? '' : ' whole'}`)
    // The two he is done with, side by side, are one line; a press shows each as its own.
    // His last words have no title yet: they stand in the Request that was going on then.
    // The last he said in the other two waits, so each stands whole.
    expect(all).toEqual(['3 whole', '4 whole'])
    const run = host.querySelector('[data-testid="org-request-fold"] button')!
    expect(words(run)).toBe('Acknowledged')
    await press(run)
    expect(words(request(1))).toBe('Request 1 Why does the heater stop at night?Acknowledged')
    expect(words(request(4))).toMatch(/^Request 4 Should we fit a bigger switch\?WIP/)
    expect(words(request(4))).toMatch(/WIP.*ok and what about the hose/)
    // What is still to come is said of the Request: no message of his has a word on it.
    expect(words(host)).not.toContain('No reply yet')
  })

  it('a Request he read, with a question in it nobody answered, stands whole and says WIP, never Acknowledged', async () => {
    await draw({ ...CARD, id: 'th-0b1c2d3e5d09', messages: [
      { ...answered(1, 60, 'can I turn the old alarm off now', 'Not yet, wait for one more night.', { asks: 'Can the old alarm go off?', readAt: at(3) }), replies: [reply(55, 'Not yet, wait for one more night.', { ...read, placed: true })] },
      { ...asked(2, 5, 'ok and who hears the bell', { asks: 'Can the old alarm go off?' }), req: 1 },
    ] })
    expect(request(1).hasAttribute('data-folded')).toBe(false)
    expect(words(request(1))).toMatch(/^Request 1 Can the old alarm go off\?WIP.*ok and who hears the bell/)
  })

  it('one write stored under the first post and under what he asked is drawn once, in the Request it answers, with its key there', async () => {
    const T = 'Six trays fit on the south shelf.', W = { write: 'row-1', sid: 's1' }
    await draw({ ...CARD, id: 'th-0b1c2d3e5d19', opener: { id: 'rp-0b1c2d3e5c01', text: T, at: at(100), from: 'node', by: 'agent', req: 1, round: 'A', replies: [reply(100, T, { from: 'opener', ...W, ...read }), reply(50, 'The pots are out in the yard.', { name: 'A2', from: 'summary', kind: 'update', ...read })] },
      messages: [asked(2, 120, 'how many trays fit', { asks: 'How many trays fit?', replies: [reply(99.9, T, { ...W, placed: true }), reply(60, 'The north shelf takes four.', { name: 'A2', placed: true })] })] })
    expect(words(host).split(T)).toHaveLength(2)
    const its = [...host.querySelectorAll('[data-request]')].find((el) => words(el).includes('How many trays fit?'))!
    expect(words(its)).toContain(T)
    expect([...its.querySelectorAll('button')].filter((b) => words(b) === 'Acknowledge').length).toBeGreaterThan(0)
  })

  it('a sentence of his that nothing answered and that waits for nothing has nothing under it: no row, no "Acknowledged"', async () => {
    const his = (n: number, min: number, text: string, more: Row = {}) => asked(n, min, text, { readAt: at(3), ...more })
    const answer = 'Both open and close.', done = { answer: { text: answer, at: at(100), part: true }, replies: [reply(100, answer, read)] }
    const LAST = his(2, 120, 'can you check them while you are there', { asks: 'Do the vents work?', ...done }), FIRST = 'the vents on the south side'
    const CASES: Record<string, Row> = {
      'before the answered one': { messages: [his(1, 200, FIRST), LAST] },
      'in the Request that has the answer': { messages: [his(1, 200, FIRST, { asks: 'Do the vents work?', req: 2 }), LAST] },
      // Its old answer place holds the words of the one before, whose reply they are; nothing on the card has a title, so each is a message of its own.
      'after it, about it': { messages: [{ ...LAST, asks: undefined }, his(1, 80, FIRST, { reactsTo: { req: 2 }, answer: LAST.answer })] },
      'titled, about it': { messages: [LAST, his(1, 80, FIRST, { asks: 'Which vents?', reactsTo: { req: 7 }, answer: LAST.answer })] },
      'before two, answered by the last': { reply: answer, replyAt: at(60), messages: [his(1, 200, FIRST, { asks: 'Which vents?' }), his(2, 120, 'and the beds', { asks: 'Which beds?' }), his(7, 70, 'both please', { replies: [reply(60, answer, { ...read, for: [2] })] })] },
    }
    for (const [name, its] of Object.entries(CASES)) {
      await draw({ ...CARD, id: 'th-0b1c2d3e5d0a', ...its, messages: [...(its.messages as Row[]), asked(3, 5, 'and what about the hose', { asks: name === 'after it, about it' ? undefined : 'Is the hose mended?' })] })
      for (const fold of [...host.querySelectorAll('[data-testid="org-request-fold"] button[aria-expanded="false"]')]) await press(fold)
      for (const line of [...host.querySelectorAll('[data-request][data-folded] .org-request-title button')]) await press(line)
      const all = [...host.querySelectorAll('[data-request]')].map(words), own = all.find((x) => x.includes(FIRST))!
      expect(own, name).not.toMatch(/No reply/)
      if (!own.includes(answer)) expect(own, name).not.toContain('Acknowledged')
    }
  })

  it('inside an open Request the messages he handled are one line, and a press shows them', async () => {
    await draw(ROWS.mixed!)
    const fold = request(3).querySelector('[data-testid="org-request-fold"]')!
    expect(words(fold)).toBe('Acknowledged')
    expect(request(3).textContent).not.toContain('9 degrees')
    await press(fold.querySelector('button')!)
    expect(request(3).textContent).toContain('9 degrees')
    // His question at the top of an answer is said once, where it names the Request.
    expect(request(3).textContent!.split('Did the flowers freeze?').length - 1).toBe(1)
    expect(request(3).textContent).toContain('minus ten for a week')
  })

  it('Expand all opens every line, and shuts them again', async () => {
    await draw(ROWS.mixed!)
    const key = () => host.querySelector<HTMLElement>('[data-testid="org-request-all"]')!
    expect(words(key())).toBe('Expand all')
    await press(key())
    if (OUT) pages.push(`<h2>expanded</h2>${host.innerHTML}`)
    expect(host.querySelectorAll('[data-folded]')).toHaveLength(0)
    expect(host.textContent).toContain('Both open and close.')
    expect(words(key())).toBe('Collapse all')
    await press(key())
    expect(host.querySelectorAll('[data-testid="org-request-fold"][data-open]')).toHaveLength(0)
    expect(host.textContent).not.toContain('Both open and close.')
  })

  it('a decision is never in a line', async () => {
    await draw(ROWS.decision!)
    if (OUT) pages.push(`<h2>decision</h2>${host.innerHTML}`)
    const box = host.querySelector('[data-kind="decision"]')!
    expect(box.closest('[data-folded], [data-testid="org-request-fold"]')).toBeNull()
    expect(box.textContent).toContain('Mulch now')
  })
})
