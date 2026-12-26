/**
 * The title once on every closed card kind (2026-12-19, QA on his data copy: 2 closed cards drew their
 * title twice; the user's rule of 2026-12-18: the title once). Each kind drawn with real React through
 * the card every list draws (OrgThreads.tsx ThreadItem): acknowledged, dropped, closed as finished,
 * archived, a merge's record, a move's pointer, read (Done), and the closed shapes whose words repeat
 * the title (a latest, an opener's first block, his message, a reason, a place of the same name), with
 * every card head naming its thread and with the reply-card switches too, open and foldable.
 *
 * Fails when any of them draws an element whose words are the title other than the title itself, or
 * a line that says the title inside it ("Moved to <title>", "Closed by Walnut: <title>"). And, review
 * r1 of 2026-12-19, when a title-once rule hides words that are more than the title: a close reason
 * that rewords a question title (the answer in it), his message on an open card, a box left with no
 * words, or a stand-in footnote left with nothing to name.
 *
 * The kinds that drew it twice and their fix, each by the rules that already hold (bodyWithoutTitle,
 * sameWords): his message that is only the title, on a closed card (thread-card-text.tsx bubblesOf), Walnut's
 * stand-in summary made one line before its title block was out (OrgThreads.tsx summaryShown), the
 * closed reason's place and why (closed-reason.ts). Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { experimentalEnabled } from '../../src/core/experimental'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
// Every read goes through the product's one rule (experimentalEnabled), as a page reads its config:
// a part of Threads with no saved choice reads the one set (THREADS_PART_VALUES) while Threads are on.
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
const plain = (text: string) => String(text ?? '').split(/\n\s*\n/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { sameWords } = await import('../../web/src/components/org/thread-tldr')
const { Bubble } = await import('../../web/src/components/org/thread-bubble')
const { setThreadsRequests } = await import('../../src/core/org/thread-requests-switch')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const at = (h: number) => new Date(NOW - h * 3600_000).toISOString()
const TITLE = 'Mulch the rose beds'
const base = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: TITLE, titled: true, state: 'answered', createdAt: at(30), updatedAt: at(20),
  messages: [{ id: 'tm-00000000a001', at: at(30), text: 'Mulch the rose beds?', via: 'chat', answer: { text: 'Mulch the rose beds.\n\nBark mulch, five centimetres deep, after the rain.', at: at(29) } }],
  reply: 'Mulch the rose beds\n\nBark mulch went down on both beds.', replyAt: at(28),
  ...extra,
})
const KINDS: Record<string, unknown> = {
  acked: base('th-0000000000a1', { closed: { how: 'acked', at: at(20), by: 'human' } }),
  dropped: base('th-0000000000a2', { closed: { how: 'dropped', at: at(20), by: 'human' } }),
  finished: base('th-0000000000a3', { closed: { how: 'acked', at: at(20), by: 'agent', why: 'Mulch the rose beds' } }),
  archived: base('th-0000000000a4', { closed: { how: 'acked', at: at(24 * 9), by: 'human' }, updatedAt: at(24 * 9) }),
  merged: { id: 'th-0000000000a5', title: TITLE, state: 'answered', createdAt: at(30), updatedAt: at(20), messages: [], closed: { how: 'acked', at: at(20), by: 'human' }, mergedInto: { id: 'th-0000000000b5', title: 'Mulch the rose beds.', at: at(20), by: 'human' }, went: { reply: 'Mulch the rose beds', description: 'Mulch the rose beds.' } },
  moved: { id: 'th-0000000000a6', title: TITLE, state: 'answered', createdAt: at(30), updatedAt: at(20), messages: [], closed: { how: 'dropped', at: at(20), by: 'agent' }, movedTo: { task: 'task-roses', title: 'Mulch the rose beds', at: at(20), by: 'agent' }, went: { reply: 'Mulch the rose beds' } },
  read: base('th-0000000000a7', { reactedAt: at(19), known: { through: 'tm-00000000a001', by: 'human', at: at(19) } }),
  latestIsTitle: base('th-0000000000a8', { latest: 'Mulch the rose beds', latest_at: at(27), closed: { how: 'acked', at: at(20), by: 'human' } }),
  openerTitle: { id: 'th-0000000000a9', title: TITLE, state: 'answered', createdAt: at(30), updatedAt: at(20), messages: [], opener: { text: 'Mulch the rose beds\n\nThe beds dry out by noon.', at: at(30), from: 'chat', by: 'agent' }, closed: { how: 'acked', at: at(20), by: 'human' } },
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  ;(g.Element as { prototype: Record<string, unknown> }).prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 })
  Object.defineProperty(dom.window, 'innerHeight', { value: 900, configurable: true })
  Object.defineProperty(dom.window, 'innerWidth', { value: 1440, configurable: true })
  g.IntersectionObserver = class { observe() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
afterAll(() => {})
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})
const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
async function draw(t: never, on: Record<string, boolean>, foldable: boolean) {
  Object.assign(flags, on)
  const card = createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state: stateOf(t), onFollowUp: null, name: 'Garden lead', now: NOW, snoozed: false, owner: { id: 'task-garden-lead', title: 'Garden lead' } as never, foldable })
  await act(async () => { root!.render(createElement(MemoryRouter, null, card)) })
}
const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
function leaves(): string[] {
  const out: string[] = []
  for (const el of Array.from(host.querySelectorAll('*'))) {
    const w = words(el)
    if (!w) continue
    if (Array.from(el.children).some((c) => words(c) === w)) continue
    if (Array.from(el.children).length && Array.from(el.children).every((c) => !words(c))) { out.push(w); continue }
    if (!el.children.length) out.push(w)
  }
  return out
}
const ON = { threads_conversation_status: true, threads_reply_is_card: true, threads_card_boxes: true, ...Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])) }
/** The reply card without the boxes (a saved threads_card_boxes: false): its entries and its "You asked" line draw his messages. */
const BOXES_OFF = { threads_conversation_status: true, threads_card_boxes: false }

/** Elements whose words are the title, the deepest of each (an element and its only child are one). */
const titleEls = () => Array.from(host.querySelectorAll('*')).filter((el) => sameWords(words(el), TITLE) && !Array.from(el.children).some((c) => sameWords(words(c), TITLE)))
/** Lines that say the title inside more words: an element's own text holding the title's words in a row. */
const saidInside = () => Array.from(host.querySelectorAll('*'))
  .filter((el) => !el.children.length || Array.from(el.childNodes).some((c) => c.nodeType === 3 && /\w/.test(c.textContent ?? '')))
  .map((el) => words(el)).filter((w) => !sameWords(w, TITLE) && w.toLowerCase().replace(/[^a-z ]/g, '').includes(TITLE.toLowerCase()))

describe('every closed card kind draws its title once', () => {
  for (const [kind, t] of Object.entries(KINDS)) {
    for (const [fl, on] of [['every switch', ON], ['boxes off', BOXES_OFF]] as const) {
      for (const foldable of [false, true]) {
        it(`${kind}, ${fl}, ${foldable ? 'foldable' : 'open'}`, async () => {
          await draw(t as never, on as never, foldable)
          const els = titleEls()
          expect(els.length, `the title is drawn ${els.length} times: ${JSON.stringify(leaves())}`).toBe(1)
          expect(els[0]!.getAttribute('data-testid')).toBe('org-thread-title')
          expect(saidInside(), 'a line says the title again inside it').toEqual([])
        })
      }
    }
  }
  it('a bubble outside a card\'s boxes keeps his words, the title they made or not (his words sent under a chat card)', async () => {
    const m = { id: 'tm-00000000d001', at: at(1), text: 'Mulch the rose beds', via: 'chat' }
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Bubble, { m: m as never, t: { ...base('th-0000000000d1'), messages: [m] } as never, onShow: null }))) })
    expect(host.querySelectorAll('[data-testid="org-thread-bubble"]').length).toBe(1)
  })
  it('his message with more than the title, or a picture, keeps its bubble', async () => {
    const t = base('th-0000000000c1', { messages: [{ id: 'tm-00000000c001', at: at(30), text: 'Mulch the rose beds? The soil is dry.', via: 'chat', answer: { text: 'Bark mulch, five centimetres deep.', at: at(29) } }], closed: { how: 'acked', at: at(20), by: 'agent', why: 'Bark mulch is down.' } })
    await draw(t as never, ON as never, false)
    expect(host.querySelectorAll('[data-testid="org-thread-bubble"]').length).toBe(1)
    expect(leaves().some((x) => x.startsWith('Closed by Walnut: Bark mulch is down.'))).toBe(true)
  })
})

// 2026-12-26: a card an agent or Walnut closed opens again on news (core/org/news-opens-card.ts), and its head says why it is back.
it('a card news opened again says it is new since it was closed, and who closed it, until he has read it', async () => {
  const opened = (acted: boolean) => ({
    ...base('th-0000000000e1', { reply: 'The mulch settled; one more bag is needed.', replyAt: at(1), updatedAt: at(1), openedAgain: { at: at(1), was: { how: 'acked', at: at(20), by: 'task:task-garden-lead', why: 'Bark mulch is down.' } } }),
    messages: [{ id: 'tm-00000000e001', at: at(30), text: 'Mulch the rose beds?', via: 'chat', req: 1, round: 'A',
      replies: [{ name: 'A1', id: 'rp-00000000e001', at: at(1), filedAt: at(1), kind: 'answer', text: 'The mulch settled; one more bag is needed.', from: 'summary', placed: true, ...(acted ? { acted: { at: at(0.5), how: 'ack', by: 'human' } } : {}) }] }],
  })
  setThreadsRequests(true)
  try {
    await draw(opened(false) as never, ON as never, false)
    const back = host.querySelector('[data-testid="org-thread-back"]')
    expect(words(back)).toContain('New since it was closed')
    expect(back!.getAttribute('title')).toBe('Closed by Garden lead: Bark mulch is down. It opened again with something new for you.')
    await draw(opened(true) as never, ON as never, false)
    expect(host.querySelector('[data-testid="org-thread-back"]')).toBeNull()
  } finally { setThreadsRequests(false) }
})

describe('a title-once rule never hides words that are more than the title (review r1 of 2026-12-19)', () => {
  const HEATER = 'Should the greenhouse heater run overnight?'
  it('a close reason that rewords a question title keeps its answer', async () => {
    const t = { ...base('th-0000000000e1'), title: HEATER, closed: { how: 'acked', at: at(20), by: 'agent', why: 'Heater stays off overnight in the greenhouse' } }
    await draw(t as never, ON as never, false)
    expect(leaves().some((x) => x.startsWith('Closed by Walnut: Heater stays off overnight in the greenhouse'))).toBe(true)
  })
  it('a close reason that is the title word for word is left out', async () => {
    const t = { ...base('th-0000000000e2'), title: HEATER, closed: { how: 'acked', at: at(20), by: 'agent', why: 'Should the greenhouse heater run overnight?' } }
    await draw(t as never, ON as never, false)
    expect(leaves().some((x) => x.includes('Closed by Walnut:'))).toBe(false)
  })
  it.each([['every switch', ON], ['boxes off', BOXES_OFF]] as const)('an open card keeps his opening message that is its title (%s)', async (_n, on) => {
    const t = { id: 'th-0000000000e3', title: 'Order compost for the bed', titled: true, state: 'working', createdAt: at(2), updatedAt: at(2), messages: [{ id: 'tm-00000000e003', at: at(2), text: 'Order compost for the bed', via: 'chat' }] }
    await draw(t as never, on as never, false)
    const bubbles = Array.from(host.querySelectorAll('[data-testid="org-thread-bubble"]'))
    // Drawn where the card draws his messages: with the boxes his box holds it, never a box of only its time.
    if ((on as Record<string, boolean>).threads_card_boxes) expect(bubbles.map((b) => words(b))).toEqual(['Order compost for the bed'])
    for (const box of Array.from(host.querySelectorAll('[data-testid="org-thread-entry"]'))) {
      expect(box.querySelector('[data-testid="org-thread-bubble"]'), `a box with no words: ${words(box)}`).not.toBe(null)
    }
  })
  it('an open card keeps his message that is its title though its box says more (an answer under it)', async () => {
    const t = { id: 'th-0000000000e6', title: 'Order compost for the bed', titled: true, state: 'answered', createdAt: at(3), updatedAt: at(2), messages: [{ id: 'tm-00000000e006', at: at(3), text: 'Order compost for the bed', via: 'chat', answer: { text: 'Ordered 240 litres, it comes on Friday.', at: at(2) } }] }
    await draw(t as never, ON as never, false)
    expect(Array.from(host.querySelectorAll('[data-testid="org-thread-bubble"]')).map((b) => words(b))).toEqual(['Order compost for the bed'])
  })
  it('a closed card whose box holds only his title message keeps it: no box is left with no words', async () => {
    const t = { id: 'th-0000000000e4', title: 'Order compost for the bed', titled: true, state: 'answered', createdAt: at(30), updatedAt: at(20), messages: [{ id: 'tm-00000000e004', at: at(30), text: 'Order compost for the bed', via: 'chat' }], closed: { how: 'dropped', at: at(20), by: 'human' } }
    await draw(t as never, ON as never, false)
    for (const box of Array.from(host.querySelectorAll('[data-testid="org-thread-entry"]'))) {
      expect(box.querySelector('[data-testid="org-thread-bubble"]'), `a box with no words: ${words(box)}`).not.toBe(null)
    }
  })
  it('the stand-in footnote shows only with the stand-in words it names', async () => {
    const only = { ...(KINDS.openerTitle as Record<string, unknown>), id: 'th-0000000000e5', opener: { text: 'Mulch the rose beds', at: at(30), from: 'chat', by: 'agent' } }
    await draw(only as never, BOXES_OFF as never, false)
    expect(host.querySelector('[data-testid="org-thread-stand-in"]'), 'a footnote with no words drawn').toBe(null)
    await act(async () => { root!.unmount() }); root = createRoot(host)
    await draw(KINDS.openerTitle as never, BOXES_OFF as never, false)
    expect(host.querySelector('[data-testid="org-thread-stand-in"]'), 'the footnote under words drawn').not.toBe(null)
  })
})
