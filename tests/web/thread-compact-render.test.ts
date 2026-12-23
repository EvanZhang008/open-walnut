/**
 * The combined box as the card draws it (experiment threads_compact; web/src/components/org/
 * ThreadCompactBox.tsx, thread-card-boxes.tsx), rendered with real React on a DOM through the card
 * every list draws (OrgThreads.tsx ThreadItem):
 *
 *   - closed: one box where three stood, the record's words, "3 replies combined" folded, and ONE key,
 *     the card's own "Acknowledge 3 replies"; no key of the box's own beside it;
 *   - open: the three replies whole, newest first, each with who wrote it and when, the newest marked,
 *     and nothing inside the fold to press;
 *   - a later reply beside it: its own box after the combined one with its own Acknowledge, the card's
 *     key counts all four and the combined box draws its own for its three;
 *   - greyed (its replies acknowledged while the card stays): the box greyed, saying what a greyed box
 *     says, no key left on it, and the fold still opens (it stays live on a greyed card);
 *   - the switch off, or the boxes off: the card exactly as without a record;
 *   - the switch off: no card listens to the compact store, and none is kept in it;
 *   - the fold names what it opens (aria-controls) only while that is drawn;
 *   - greyed by his Acknowledge, each reply inside the fold says "Acknowledged" after its head line;
 *   - a card that waits on his decision and has no decision box: the combined box draws its own key
 *     (the card says `decides` itself; the boxes never work it out);
 *   - the latch as the hook keeps it (useThreadCompact.ts): a record Walnut wrote by itself for a card
 *     in front of him is not drawn until the card left his view; one he asked for is drawn at once.
 *
 * Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
// The socket is never reached: every method of it a no-op (one that subscribes hands back its own undo).
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ThreadCardBoxes } = await import('../../web/src/components/org/thread-card-boxes')
const { compactListenersForTests } = await import('../../web/src/components/org/useThreadCompact')
const { boxesOfCard } = await import('../../web/src/components/org/thread-card-boxes-model')
const { cardView } = await import('../../src/core/org/thread-view')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS, stayAcked, stayBoxes } = await import('../../web/src/components/org/ack-stay')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
const { setReplyTag } = await import('../../src/core/org/reply-card-switch')
const { setOneMatter } = await import('../../src/core/org/one-matter-switch')

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const at = (hhmm: string) => `2026-12-14T${hhmm}:00.000Z`
const TH = 'th-00000000e0a1'
const Q = ['tm-0000000e0a01', 'tm-0000000e0a02', 'tm-0000000e0a03', 'tm-0000000e0a04']
const ASKED = ['Why does the heater trip at night?', 'Is it the thermostat?', 'Is it fixed now?', 'Where is the spare fuse?']
const SAID = [
  'It trips at about 3 am. I think the old thermostat is at fault.',
  'Correction: the thermostat is fine. The breaker trips when the heater and the pump start together.',
  'Fixed: the pump now starts 10 minutes after the heater. No trip last night.',
  'The spare fuse is in the shed drawer.',
]
const COMBINED = 'Fixed. The breaker tripped when the heater and the pump started together, not the thermostat.'
const ref = (i: number) => ({ id: Q[i]!, at: at(`0${3 + i}:05`) })
const msg = (i: number, handedTo?: string[], said?: string) => ({ id: Q[i]!, at: at(`0${3 + i}:00`), text: ASKED[i]!, via: 'chat', readsNothing: true, answer: { text: said ?? SAID[i]!, at: at(`0${3 + i}:05`), part: true, ...(handedTo ? { handedTo } : {}) } })
/** The greenhouse heater thread: his first `n` questions answered, none read, the first three combined (`'auto'`: by Walnut itself; `model` false or 'absent' (an older record without the field): the newest reply's own words stand in). */
const heater = (n: number, compact: boolean | 'auto' = true, model: boolean | 'absent' = true, handed: Record<number, string[]> = {}, said: Record<number, string> = {}) => ({
  id: TH, title: 'Greenhouse heater trips at night', titled: true, state: 'answered', createdAt: at('03:00'), updatedAt: at('07:45'),
  messages: Array.from({ length: n }, (_, i) => msg(i, handed[i], said[i])),
  ...(compact ? { compact: { text: model === true ? COMBINED : SAID[2]!, parts: [ref(0), ref(1), ref(2)], at: at('08:00'), ...(model === 'absent' ? {} : { model }), ...(compact === 'auto' ? { by: 'agent', auto: true } : { by: 'human' }) } } : {}),
}) as never

const ON = { threads_reply_is_card: true, threads_card_boxes: true, threads_compact: true, ...Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])) }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
/** What the page asks of the window for the latch: whether the card is in front of him, and who watches it leave. */
let inSight = false
const watchers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  // The page's own click handlers ask what a click landed on (hover-tip.ts, stay-label.tsx).
  g.Element = (dom as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  // What a browser has and this DOM does not: an element's size and style read empty.
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  // The latch measures the card and watches it leave his view: both answered by the test.
  ;(g.Element as { prototype: Record<string, unknown> }).prototype.getBoundingClientRect = () => (inSight ? { top: 100, bottom: 400, left: 0, right: 600, width: 600, height: 300 } : { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 })
  Object.defineProperty(dom.window, 'innerHeight', { value: 900, configurable: true })
  Object.defineProperty(dom.window, 'innerWidth', { value: 1440, configurable: true })
  g.IntersectionObserver = class { constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {} observe() { watchers.push(this.cb) } disconnect() { const i = watchers.indexOf(this.cb); if (i >= 0) watchers.splice(i, 1) } }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
})
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  inSight = false
  watchers.length = 0
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never

/** `tree` under the greyed set `stays`, handed both ways the list hands it (useAckStay.tsx provide): the set itself, and the store a card reads its own part from (ack-stay-store.tsx). */
const underStays = (stays: unknown, tree: ReturnType<typeof createElement>) =>
  createElement(AckStaysStoreContext.Provider, { value: { get: () => stays as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: stays as never }, tree))

/** The card as a list draws it; `stays`: what the list holds greyed for him (useAckStay.tsx). */
async function draw(t: never, on: Record<string, boolean>, stays: unknown = NO_STAYS) {
  Object.assign(flags, on)
  const card = createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state: stateOf(t), onFollowUp: null, name: 'Garden lead', now: NOW, snoozed: false, owner: { id: 'task-garden-lead', title: 'Garden lead' } as never, foldable: false })
  await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(stays, card))) })
}
const all = (sel: string) => Array.from(host.querySelectorAll(sel))
const one = (sel: string) => host.querySelector(sel)
const boxes = () => all('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()

describe('the combined box on a thread card', () => {
  it('closed: one box where three stood, its fold closed, and the card\'s own key the one key', async () => {
    await draw(heater(3), ON)
    expect(boxes().length).toBe(1)
    const box = boxes()[0]!
    expect(box.getAttribute('data-combined')).toBe('3')
    expect(box.getAttribute('data-entry')).toBe(Q[2])
    expect(box.getAttribute('data-ack-id')).toBe(Q[2])
    expect(words(box.querySelector('[data-testid="org-thread-compact-words"]'))).toBe(COMBINED)
    // His oldest question once, above the combined words.
    expect(all('[data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id'))).toEqual([Q[0]])
    const fold = one('[data-testid="org-thread-compact-fold"]')!
    expect(words(fold)).toBe('3 replies combined')
    expect(fold.hasAttribute('data-stand-in')).toBe(false)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(one('[data-testid="org-thread-compact-parts"]')).toBeNull()
    // Closed, it names nothing: what it opens is not drawn.
    expect(fold.hasAttribute('aria-controls')).toBe(false)
    // ONE key: the card's own, with the test id every rule that looks for the card's Acknowledge reads.
    const key = all('[data-testid="org-thread-ack-all"]')
    expect(key.map(words)).toEqual(['Acknowledge 3 replies'])
    expect(one('[data-testid="org-thread-compact-ack"]')).toBeNull()
    expect(all('[data-testid="org-thread-entry-ack"]')).toEqual([])
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge 3 replies'])
  })

  it('open: the three replies whole, newest first, each with who wrote it and when, nothing to press inside', async () => {
    await draw(heater(3), ON)
    await click(one('[data-testid="org-thread-compact-fold"]')!)
    expect(one('[data-testid="org-thread-compact-fold"]')!.getAttribute('aria-expanded')).toBe('true')
    // Open, it names the list of replies it opened, which is drawn.
    const names = one('[data-testid="org-thread-compact-fold"]')!.getAttribute('aria-controls')
    expect(names).toBeTruthy()
    expect(one('[data-testid="org-thread-compact-parts"]')!.getAttribute('id')).toBe(names)
    // Nothing acknowledged: no reply says so.
    expect(all('[data-testid="org-thread-compact-part-acked"]')).toEqual([])
    const parts = all('[data-testid="org-thread-compact-part"]')
    expect(parts.map((p) => p.getAttribute('data-part'))).toEqual([Q[2], Q[1], Q[0]])
    const heads = parts.map((p) => words(p.querySelector('[data-testid="org-thread-compact-part-head"]')))
    expect(heads[0]).toMatch(/^(?!Garden lead).+ · newest$/)
    expect(heads[1]).not.toMatch(/Garden lead|newest/)
    expect(heads.slice(1).some((h) => h.includes('newest'))).toBe(false)
    for (const [i, p] of parts.entries()) expect(words(p)).toContain(SAID[2 - i])
    // A later part's own question is drawn with it; the question above the words is not drawn again.
    expect(all('[data-testid="org-thread-compact-part"] [data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id'))).toEqual([Q[2], Q[1]])
    expect(all('[data-testid="org-thread-bubble"]').filter((b) => b.getAttribute('data-message-id') === Q[0]).length).toBe(1)
    // No key of a box inside the fold: no Acknowledge, no field, no menu.
    const inside = one('[data-testid="org-thread-compact-parts"]')!
    expect(Array.from(inside.querySelectorAll('button, textarea, input, [contenteditable]'))).toEqual([])
    // Opening it closes again, and the count of keys on the card never changed.
    await click(one('[data-testid="org-thread-compact-fold"]')!)
    expect(one('[data-testid="org-thread-compact-parts"]')).toBeNull()
    expect(one('[data-testid="org-thread-compact-fold"]')!.hasAttribute('aria-controls')).toBe(false)
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge 3 replies'])
  })

  // 2026-12-18: a card whose words were the newest reply's own (the model's were not taken) said
  // "6 replies combined" under that one reply, and its fold showed it again. Guard: a record whose
  // words are no model's never says "combined", and each reply is drawn once.
  it.each([false, 'absent'] as const)('the newest reply standing in (model %s): "2 earlier replies", the fold without it, the key still reads three', async (model) => {
    // The newest reply handed the work on: the box is that reply, so its task is drawn with it.
    await draw(heater(3, true, model, { 2: ['task-pump-timer'] }), ON)
    expect(boxes().length).toBe(1)
    const box = boxes()[0]!
    expect(box.getAttribute('data-combined')).toBe('3')
    expect(words(box.querySelector('[data-testid="org-thread-compact-words"]'))).toBe(SAID[2])
    const fold = one('[data-testid="org-thread-compact-fold"]')!
    expect(words(fold)).toBe('2 earlier replies')
    expect(box.querySelector('[data-testid="org-thread-entry-handed"]')?.getAttribute('data-task-ids')).toBe('task-pump-timer')
    // Above the reply the box shows: only the question it answers.
    expect(all('[data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id'))).toEqual([Q[2]])
    expect(fold.hasAttribute('data-stand-in')).toBe(true)
    expect(fold.getAttribute('data-n')).toBe('2')
    expect(words(box)).not.toMatch(/combined/i)
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge 3 replies'])
    await click(fold)
    const parts = all('[data-testid="org-thread-compact-part"]')
    expect(parts.map((p) => p.getAttribute('data-part'))).toEqual([Q[1], Q[0]])
    // No "newest" inside: the newest is the reply the box shows.
    expect(parts.map((p) => words(p.querySelector('[data-testid="org-thread-compact-part-head"]'))).some((h) => h.includes('newest'))).toBe(false)
    // Each earlier reply with its own question; each reply's words and each question once on the card.
    expect(all('[data-testid="org-thread-compact-part"] [data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id'))).toEqual([Q[1], Q[0]])
    for (const said of SAID.slice(0, 3)) expect(words(box).split(said).length - 1).toBe(1)
    expect(all('[data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id')).sort()).toEqual([Q[0], Q[1], Q[2]].sort())
    expect(all('[data-testid="org-thread-entry-handed"]').length).toBe(1)
  })

  // 2026-12-18, the replay on his data: a fallback card whose fold's first reply held the shown reply,
  // then an older one (one reply filed whole under one message and in part under another).
  it('the newest reply standing in, an older reply holding it too: the shown words once on the card', async () => {
    await draw(heater(3, true, false, {}, { 1: `${SAID[2]}\n\n${SAID[1]}` }), ON)
    const box = boxes()[0]!
    expect(words(box.querySelector('[data-testid="org-thread-compact-words"]'))).toBe(SAID[2])
    const fold = one('[data-testid="org-thread-compact-fold"]')!
    expect(words(fold)).toBe('2 earlier replies')
    await click(fold)
    const parts = all('[data-testid="org-thread-compact-part"]')
    expect(parts.map((p) => p.getAttribute('data-part'))).toEqual([Q[1], Q[0]])
    expect(words(parts[0]!)).toContain(SAID[1])
    expect(words(box).split(SAID[2]).length - 1).toBe(1)
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge 3 replies'])
  })
  it('the newest reply standing in, every older reply only its words: no fold, every question above them', async () => {
    // The older one handed the work on: its task is drawn with the words the box shows.
    await draw(heater(3, true, false, { 1: ['task-fuse-box'] }, { 0: SAID[2]!, 1: SAID[2]! }), ON)
    const box = boxes()[0]!
    expect(one('[data-testid="org-thread-compact-fold"]')).toBeNull()
    expect(Array.from(box.querySelectorAll('[data-testid="org-thread-entry-handed"]')).map((e) => e.getAttribute('data-task-ids'))).toEqual(['task-fuse-box'])
    expect(words(box).split(SAID[2]).length - 1).toBe(1)
    expect(all('[data-testid="org-thread-bubble"]').map((b) => b.getAttribute('data-message-id'))).toEqual([Q[0], Q[1], Q[2]])
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge 3 replies'])
  })

  it('a later reply beside it: its own box after the combined one, the card\'s key counts four, the box its three', async () => {
    await draw(heater(4), ON)
    expect(boxes().map((b) => b.getAttribute('data-entry'))).toEqual([Q[2], Q[3]])
    expect(boxes()[0]!.getAttribute('data-combined')).toBe('3')
    expect(boxes()[1]!.getAttribute('data-combined')).toBeNull()
    expect(words(boxes()[1]!.querySelector('[data-testid="org-thread-entry-ack"]'))).toBe('Acknowledge')
    expect(words(one('[data-testid="org-thread-ack-all"]'))).toBe('Acknowledge 4 replies')
    expect(words(boxes()[0]!.querySelector('[data-testid="org-thread-compact-ack"]'))).toBe('Acknowledge 3 replies')
    // Never two keys with the same words.
    const keys = all('button').map(words).filter((w) => w.startsWith('Acknowledge'))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('a message he acknowledged is one line only with the keys at the bottom: without them it greys whole, in place', async () => {
    const t = heater(4), last = ref(3)
    const stays = stayBoxes(NO_STAYS, t, [last.id], NOW, false, { [last.id]: last.at })
    await draw(t, { ...ON, threads_keys_below: false }, stays)
    expect([all('[data-testid="org-thread-box-line"]').length, all('[data-ack-stay-box]').length, one('[data-ack-stay-box] .org-thread-entry-meta') !== null]).toEqual([0, 1, true])
    await draw(t, { ...ON, threads_keys_below: true }, stays)
    expect([all('[data-testid="org-thread-box-line"]').length, all('[data-ack-stay-box]').length]).toEqual([1, 1])
  })

  it('with the keys at the bottom one key counts: the card\'s, and the combined box\'s is a message\'s own; alone on the card, it counts', async () => {
    await draw(heater(4), { ...ON, threads_keys_below: true })
    expect(all('button').map(words).filter((w) => w.startsWith('Acknowledge'))).toEqual(['Acknowledge', 'Acknowledge', 'Acknowledge 4 replies'])
    await draw(heater(3), { ...ON, threads_keys_below: true })
    expect(words(one('[data-testid="org-thread-compact-ack"]'))).toMatch(/^Acknowledge/)
    expect(all('button').map(words).filter((w) => /^Acknowledge \d/.test(w))).toEqual(['Acknowledge 3 replies'])
  })

  it('greyed after his Acknowledge of its replies: the box greyed, no key on it, the fold still opens', async () => {
    const t = heater(4)
    const parts = [ref(0), ref(1), ref(2)]
    const stays = stayBoxes(NO_STAYS, t, parts.map((p) => p.id), NOW, false, Object.fromEntries(parts.map((p) => [p.id, p.at])))
    await draw(t, ON, stays)
    const box = boxes()[0]!
    expect(box.getAttribute('data-combined')).toBe('3')
    expect(box.hasAttribute('data-ack-stay-box')).toBe(true)
    expect(words(box.querySelector('.thread-ack-stay-label'))).toContain('Acknowledged')
    expect(box.querySelector('[data-testid="org-thread-compact-ack"]')).toBeNull()
    // The other reply is still his to read, with its own key.
    expect(boxes()[1]!.hasAttribute('data-ack-stay-box')).toBe(false)
    expect(words(boxes()[1]!.querySelector('[data-testid="org-thread-entry-ack"]'))).toBe('Acknowledge')
    const fold = one('[data-testid="org-thread-compact-fold"]')!
    // Live on a greyed card or box (utils/stay-live.ts): it only shows words.
    expect(fold.hasAttribute('data-stay-live')).toBe(true)
    await click(fold)
    expect(all('[data-testid="org-thread-compact-part"]').map((p) => p.getAttribute('data-part'))).toEqual([Q[2], Q[1], Q[0]])
    // Each reply his Acknowledge read says so after its head line, in the head's own quiet words.
    const heads = all('[data-testid="org-thread-compact-part-head"]').map(words)
    expect(heads.length).toBe(3)
    expect(heads[0]).toMatch(/^(?!Garden lead).+ · newest · Acknowledged$/)
    for (const h of heads.slice(1)) expect(h).toMatch(/^(?!Garden lead).+ · Acknowledged$/)
    expect(all('[data-testid="org-thread-compact-part-acked"]').length).toBe(3)
    // Still nothing to press inside the fold.
    expect(Array.from(one('[data-testid="org-thread-compact-parts"]')!.querySelectorAll('button, textarea, input, [contenteditable]'))).toEqual([])
  })

  it('the card greyed whole after the card\'s own key: the combined box is still the one box, its fold live', async () => {
    const t = heater(3)
    await draw(t, ON, stayAcked(NO_STAYS, t, NOW))
    expect(one('[data-testid="org-thread"]')!.hasAttribute('data-ack-stay')).toBe(true)
    expect(boxes().length).toBe(1)
    expect(boxes()[0]!.getAttribute('data-combined')).toBe('3')
    await click(one('[data-testid="org-thread-compact-fold"]')!)
    expect(all('[data-testid="org-thread-compact-part"]').length).toBe(3)
    expect(all('[data-testid="org-thread-compact-part-acked"]').map(words)).toEqual(['· Acknowledged', '· Acknowledged', '· Acknowledged'])
  })

  it('a card waiting on his decision with no decision box: the combined box draws its own key; told it does not wait, it draws none', async () => {
    Object.assign(flags, ON)
    const t = heater(3)
    const NONE: ReadonlySet<string> = new Set()
    // The card's boxes with no decision among them, as a held or behind decision may leave them.
    const drawnBoxes = { ...boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW), decision: null }
    const leave = { patch: async () => true, failure: null, boxWords: async () => true } as never
    const boxesAs = async (decides: boolean) => {
      const el = createElement(ThreadCardBoxes, { t, boxes: drawnBoxes, decides, now: NOW, state: stateOf(t), leave })
      await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(NO_STAYS, el))) })
    }
    await boxesAs(true)
    expect(boxes().length).toBe(1)
    expect(boxes()[0]!.getAttribute('data-combined')).toBe('3')
    // The card draws no "Acknowledge n replies" while it waits on his decision: the box's own key reads the three.
    expect(words(one('[data-testid="org-thread-compact-ack"]'))).toBe('Acknowledge 3 replies')
    await boxesAs(false)
    // The card's own key reads exactly these three then (CardAckAll.tsx, drawn by the card): no second key with the same words.
    expect(one('[data-testid="org-thread-compact-ack"]')).toBeNull()
  })

  it('the switch off: three boxes, each with its own Acknowledge, the record ignored', async () => {
    await draw(heater(3), { ...ON, threads_compact: false })
    expect(boxes().map((b) => b.getAttribute('data-entry'))).toEqual([Q[0], Q[1], Q[2]])
    expect(all('[data-combined]')).toEqual([])
    expect(one('[data-testid="org-thread-compact-fold"]')).toBeNull()
    expect(all('[data-testid="org-thread-entry-ack"]').length).toBe(3)
    expect(words(one('[data-testid="org-thread-ack-all"]'))).toBe('Acknowledge 3 replies')
    expect(host.textContent).not.toContain(COMBINED)
  })

  it('the switch off: the card neither listens to the compact store nor is kept in it; on, it does both', async () => {
    await draw(heater(3), { ...ON, threads_compact: false })
    expect(compactListenersForTests()).toEqual({ listeners: 0, cards: 0 })
    // On: the boxes, the menu and the failure line of the one card listen, and the card is kept.
    await draw(heater(3), ON)
    expect(compactListenersForTests().cards).toBe(1)
    expect(compactListenersForTests().listeners).toBeGreaterThan(0)
    // Switched off while the card is drawn: its entry goes and nobody listens any more.
    await draw(heater(3), { ...ON, threads_compact: false })
    expect(compactListenersForTests()).toEqual({ listeners: 0, cards: 0 })
  })

  it('the switch on and no record: the same three boxes', async () => {
    await draw(heater(3, false), ON)
    expect(boxes().map((b) => b.getAttribute('data-entry'))).toEqual([Q[0], Q[1], Q[2]])
    expect(all('[data-combined]')).toEqual([])
  })

  it('a record Walnut wrote by itself for a card in front of him is held: three boxes until the card left his view', async () => {
    inSight = true
    await draw(heater(3, false), ON)
    expect(boxes().length).toBe(3)
    // The record arrives with the node's next read, the card in front of him.
    await draw(heater(3, 'auto'), ON)
    expect(boxes().map((b) => b.getAttribute('data-entry'))).toEqual([Q[0], Q[1], Q[2]])
    expect(all('[data-combined]')).toEqual([])
    // Read again while he still looks: still held, and one watcher.
    await draw(heater(3, 'auto'), ON)
    expect(boxes().length).toBe(3)
    expect(watchers.length).toBe(1)
    // The card leaves his view: the record is taken.
    await act(async () => { for (const tell of [...watchers]) tell([{ isIntersecting: false }]) })
    expect(boxes().length).toBe(1)
    expect(boxes()[0]!.getAttribute('data-combined')).toBe('3')
    expect(watchers.length).toBe(0)
  })

  it('the same record for a card out of his view, and one he asked for in view, are drawn at once', async () => {
    inSight = false
    await draw(heater(3, false), ON)
    await draw(heater(3, 'auto'), ON)
    expect(boxes().length).toBe(1)
    expect(boxes()[0]!.getAttribute('data-combined')).toBe('3')
    // Taken off again (Undo): three boxes at once.
    await draw(heater(3, false), ON)
    expect(boxes().length).toBe(3)
    // His own ask, the card in front of him: drawn at once.
    inSight = true
    await draw(heater(3), ON)
    expect(boxes().length).toBe(1)
    expect(watchers.length).toBe(0)
  })

  it('the boxes off: no combined box and no word of the record, whatever the compact switch says', async () => {
    await draw(heater(3), { ...ON, threads_card_boxes: false })
    expect(all('[data-combined]')).toEqual([])
    expect(one('[data-testid="org-thread-compact-fold"]')).toBeNull()
    expect(host.textContent).not.toContain(COMBINED)
  })
})
