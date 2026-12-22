/**
 * What a thread card's face says, walked with real React on a DOM through the card every list draws
 * (OrgThreads.tsx ThreadItem: the node's own card, compact above a chat, the card of a task below, a
 * merged record), every card shape of the shared walk (helpers/reply-place-walk.ts SHAPES), with the
 * card switches on and off. QA round 2 of 2026-12-20 (shapes and counts on his data copy; the user's
 * rules: he never reads an internal id, nothing is read twice):
 *
 *  1. No leaf of a card's face is a thread id as text (/\bth-[0-9a-f]{6,}\b/): the words a node or
 *     Walnut wrote name other threads by id ("Asked now in "X" (th-...)", thread-ended.ts replacedLine),
 *     and the head's line, the latest line, the folded row, the decision's question and the opener's
 *     source drew them as plain text. The developer switch's id mark (ThreadIdMark) is off here, and
 *     with thread_id_links on an id in rich words is a link he asked for (utils/id-links.ts): neither
 *     is walked here.
 *  2. A card says where it came from once, in its head: no box of it names the card's own task again
 *     (thread-box-head.ts); a first post from elsewhere (a mail) says that source on its box.
 *  5. A thread opened from his chat message that took in older messages by a merge draws its own first
 *     message first, read or not, acknowledged or not, formal or not; unless its words are whole on the
 *     card already (its title; on a formal thread its Description).
 *
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Drafts wait in localStorage: a store of its own here (this DOM gives none).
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
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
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
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS } = await import('../../web/src/components/org/ack-stay')
const { NOW, SHAPES, BELOW, at, baseThread, owner } = await import('./helpers/reply-place-walk')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
const underStays = (tree: ReturnType<typeof createElement>) =>
  createElement(AckStaysStoreContext.Provider, { value: { get: () => NO_STAYS as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: NO_STAYS as never }, tree))

/** Each way a list draws a card: in a Threads list, compact above a chat, the card of a task below, folded to its row. */
const WAYS = ['list', 'compact', 'below', 'folded'] as const
type Way = (typeof WAYS)[number]

/** Draw thread `t` as `way` draws it; the card's root. */
async function draw(t: Record<string, unknown>, way: Way, name = 'Garden', asks = false): Promise<Element> {
  const task = owner(asks)
  const row = way === 'below' ? { ...t, owner: { task_id: BELOW, title: 'Bed two' } } : t
  const card = createElement(ThreadItem, {
    t: row as never, all: [row as never], shared: new Set(), tasks: [task], state: stateOf(row), onFollowUp: async () => true, name, now: NOW, snoozed: false, owner: task,
    foldable: way === 'folded', inList: way !== 'compact', ...(way === 'compact' ? { compact: { onShowAll: () => {} } } : {}),
  })
  await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(card))) })
  // Folded: the row as a list starts it (his x), drawn by the card's own close key.
  const close = way === 'folded' ? host.querySelector('[data-testid="org-thread-close"]') : null
  if (close) await act(async () => { close.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  return host
}

/** Every text leaf drawn under `el` (attributes aside), with the testid of the part it sits in. */
function leaves(el: Element): Array<{ text: string; part: string }> {
  const out: Array<{ text: string; part: string }> = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const text = n.textContent ?? ''
      if (text.trim()) out.push({ text, part: (n.parentElement?.closest('[data-testid]')?.getAttribute('data-testid')) ?? '' })
      return
    }
    for (const c of Array.from(n.childNodes)) walk(c)
  }
  walk(el)
  return out
}

const SWITCHES = ['threads_card_boxes', 'threads_conversation_status', 'threads_box_input'] as const
const COMBOS = Array.from({ length: 1 << SWITCHES.length }, (_, n) => Object.fromEntries(SWITCHES.map((k, i) => [k, !!(n & (1 << i))])) as Record<(typeof SWITCHES)[number], boolean>)
/** What every card of the walk has on besides the combination. */
const BASE = ['threads_reply_is_card', 'threads_one_card', 'threads_ack_stays', 'threads_holding_ack', 'threads_fold_by_state']

describe('1. no leaf of a card face is a thread id as text', () => {
  const OTHER = 'th-5e6f7a8b9c0d'
  const RAW = /\bth-[0-9a-f]{6,}\b/
  /**
   * The shape with ids where a node's or Walnut's words carry them: the summary opens with Walnut's
   * replaced line, every answer names another thread, the ask names it in brackets, an opener the node
   * wrote for a status line's item names it as its ref (core/org/line-threads.ts).
   */
  const withIds = (shape: string): Record<string, unknown> => {
    const t = baseThread(shape)
    const msgs = (t.messages as Array<Record<string, unknown>>).map((m) => {
      const a = m.answer as Record<string, unknown> | undefined
      return a ? { ...m, answer: { ...a, text: `${String(a.text)} The hedge part waits on ${OTHER}.` } } : m
    })
    const opener = t.opener ? { ...(t.opener as Record<string, unknown>), from: 'node', by: 'agent', ref: OTHER } : undefined
    return {
      ...t, messages: msgs,
      reply: `Asked now in "Bark order" (${OTHER}).${t.reply ? ` ${String(t.reply)}` : ''}`, replyIs: 'reply', replyAt: t.replyAt ?? at(4),
      ...(t.ask ? { ask: `${String(t.ask)} (${OTHER})` } : {}),
      ...(opener ? { opener } : {}),
    }
  }
  for (const combo of COMBOS) {
    const on = Object.entries(combo).filter(([, v]) => v).map(([k]) => k)
    it(`every shape, every way, with ${on.join(', ') || 'none of the card switches'}`, async () => {
      const wrong: string[] = []
      for (const shape of Object.keys(SHAPES)) {
        for (const way of WAYS) {
          for (const k of Object.keys(flags)) delete flags[k]
          for (const k of [...BASE, ...on]) flags[k] = true
          const el = await draw(withIds(shape), way, 'Garden', !!SHAPES[shape]!.asks)
          for (const l of leaves(el)) if (RAW.test(l.text)) wrong.push(`${shape}/${way} [${l.part}]: ${l.text.trim().slice(0, 90)}`)
          await act(async () => { root!.render(null) })
        }
      }
      expect(wrong).toEqual([])
    })
  }
  it('the rule: an id in brackets goes, a line that only points goes, any other names a thread in words; paths keep theirs', async () => {
    const { withoutThreadIds } = await import('../../web/src/components/org/thread-id-words')
    expect(withoutThreadIds(`Asked now in "Bark order" (${OTHER}).`)).toBe('Asked now in "Bark order".')
    expect(withoutThreadIds(`Spread the bark.\n\`${OTHER}\`\nWater it in.`)).toBe('Spread the bark.\nWater it in.')
    expect(withoutThreadIds(`Thread: ${OTHER}`)).toBe('')
    expect(withoutThreadIds(`${OTHER} waits for your pick.`)).toBe('Another thread waits for your pick.')
    expect(withoutThreadIds(`Kept on th-0c1d2e3f4a01 for now.`, 'th-0c1d2e3f4a01')).toBe('Kept on this thread for now.')
    expect(withoutThreadIds(`See /tmp/${OTHER}.json and https://x.test/${OTHER}`)).toBe(`See /tmp/${OTHER}.json and https://x.test/${OTHER}`)
    expect(withoutThreadIds('Three centimetres under the hedge.')).toBe('Three centimetres under the hedge.')
  })
  it('a merged record names the thread it went into by its title, never its id', async () => {
    flags.threads_reply_is_card = true
    flags.threads_conversation_status = true
    const t = { ...baseThread('closed'), closed: { at: at(1), by: 'human', how: 'merged' }, mergedInto: { id: OTHER, title: 'Bark order', at: at(1), by: 'human' } }
    const el = await draw(t, 'list')
    expect(el.querySelector('[data-testid="org-thread-merged-into"]')?.textContent).toBe('Bark order')
    expect(leaves(el).filter((l) => RAW.test(l.text))).toEqual([])
  })
})

describe('2. a card says where it came from once; a box only when its source is another', () => {
  /** How often `name` is said on the card, and inside its boxes. */
  const said = (el: Element, name: string) => {
    // Where his words go (thread-card-answer.tsx GoesTo) says no source.
    const all = leaves(el).filter((l) => l.text.includes(name) && l.part !== 'org-thread-goes-to')
    const inBoxes = Array.from(el.querySelectorAll('[data-testid="org-thread-entry"], [data-testid="org-thread-compact-part"]')).flatMap((b) => leaves(b).filter((l) => l.text.includes(name)))
    return { all: all.map((l) => `[${l.part}] ${l.text.trim()}`), boxes: inBoxes.map((l) => `[${l.part}] ${l.text.trim()}`) }
  }
  /**
   * Three boxes, every one from the task that keeps the thread: the node's first post (opened by its
   * agent, or by the task's own question: `from: 'task'` naming that task), his question answered, and
   * the node's update written after it.
   */
  const three = (from: 'node' | 'task', own = 'task-mulch-1') => ({
    ...baseThread('opener'), state: 'answered',
    opener: { text: 'The roses need mulch before the frost.', at: at(60), from, by: from === 'task' ? `task:${own}` : 'agent', ...(from === 'task' ? { ref: own } : {}) },
    messages: [{ id: 'tm-0c1d2e3f4b01', at: at(40), text: 'How thick a layer?', via: 'follow-up', answer: { text: 'Five centimetres, clear of the stems.', at: at(35) } }],
    reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5),
  })
  for (const from of ['node', 'task'] as const) {
    for (const status of [false, true]) {
      for (const way of ['list', 'compact', 'below'] as const) {
        it(`opened by ${from === 'node' ? 'its agent' : 'its own task'}, ${way}${status ? ', conversation status on' : ''}: the source once, no box says it again`, async () => {
          for (const k of [...BASE, 'threads_card_boxes', ...(status ? ['threads_conversation_status'] : [])]) flags[k] = true
          // The task the card is of: the one below for a popped card.
          const el = await draw(three(from, way === 'below' ? BELOW : 'task-mulch-1'), way, 'Garden')
          const card = el.querySelector('[data-testid="org-thread"]')!
          // What he read is behind Earlier (Load earlier on a formal thread): opened, its boxes say their heads too.
          const fold = card.querySelector('[data-testid="org-thread-history"]')
          if (fold) await act(async () => { fold.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
          // The walk drew the three boxes (compact: the newest, the others counted).
          // A task below's card leaves its first post to its head (PoppedThreadCard.tsx): its two boxes.
          const kinds = Array.from(card.querySelectorAll('[data-testid="org-thread-entry"]')).map((x) => x.getAttribute('data-kind'))
          if (way !== 'compact') expect(kinds.length, `its boxes: ${kinds.join(', ')}; ${card.textContent?.slice(0, 300)}`).toBeGreaterThanOrEqual(way === 'below' ? 2 : 3)
          const name = way === 'below' ? 'Bed two' : 'Garden'
          const s = said(card, name)
          expect(s.boxes, `no box names ${name}`).toEqual([])
          expect(s.all.length, `${name} said at most once: ${s.all.join(' | ')}`).toBeLessThanOrEqual(1)
          // No box of the card's own task says it came from a task (its own, or "a task below").
          expect(leaves(card).filter((l) => /From a task below|Its own finding/.test(l.text)).map((l) => l.text)).toEqual([])
        })
      }
    }
  }
  it('a first post from somewhere else (a mail) says that source on its box', async () => {
    for (const k of [...BASE, 'threads_card_boxes']) flags[k] = true
    const t = { ...three('node'), opener: { text: 'The soil test is back.', at: at(60), from: 'mail', ref: 'Soil test results', by: 'agent' } }
    const el = await draw(t, 'list', 'Garden')
    const fold = el.querySelector('[data-testid="org-thread-history"]')
    if (fold) await act(async () => { fold.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    const head = el.querySelector('[data-kind="opener"] [data-testid="org-thread-entry-head"]')
    expect(head?.textContent ?? `none: ${el.textContent?.slice(0, 300)}`).toContain('Mail: Soil test results')
    expect(head?.textContent).not.toContain('Garden')
  })
})

describe('5. a merged card with no first post of the node draws its own first message, first', () => {
  const TITLE = 'Compost for the beds'
  const DESCRIPTION = 'Two barrows of compost for the raised beds before the planting.'
  const OWN = 'tm-0c1d2e3f4c03'
  /** A thread opened from his chat message (no opener), that took in two older messages by a merge. */
  const merged = (own: string, read: 'none' | 'merged' | 'all', more: Record<string, unknown> = {}) => {
    const r = (minAgo: number) => ({ readAt: at(minAgo) })
    return {
      // Opened from his chat message: made at its time (the model's own first post is the earliest one filed by then).
      id: 'th-0c1d2e3f4c00', title: TITLE, titled: true, createdAt: at(60), updatedAt: at(5), state: 'answered', description: DESCRIPTION,
      messages: [
        { id: 'tm-0c1d2e3f4c01', at: at(200), text: 'Is the compost heap warm yet?', via: 'chat', mergedFrom: 'th-0c1d2e3f4d00', answer: { text: 'Warm in the middle, cold at the edges.', at: at(195), part: true }, ...(read !== 'none' ? r(190) : {}) },
        { id: 'tm-0c1d2e3f4c02', at: at(150), text: 'Should I turn it this week?', via: 'chat', mergedFrom: 'th-0c1d2e3f4d00', answer: { text: 'Turn it on Saturday.', at: at(145), part: true }, ...(read !== 'none' ? r(140) : {}) },
        { id: OWN, at: at(60), text: own, via: 'chat', answer: { text: 'Two barrows will do, one per bed.', at: at(55), part: true }, ...(read === 'all' ? r(50) : {}) },
      ],
      ...more,
    }
  }
  const OWN_WORDS = { short: 'Compost?', title: TITLE, description: DESCRIPTION, long: 'How much compost do the beds need before the planting?' } as const
  /**
   * Every place the card draws his own first message's words: first among his bubbles, whole in its
   * title, whole in its Description. Read once means one place (nothing is read twice: review r1 of
   * round 2, finding 8: drawn first and also whole in the title read it twice), never none.
   */
  const whereDrawn = (el: Element, words: string): string => {
    const places: string[] = []
    const bubbles = Array.from(el.querySelectorAll('[data-testid="org-thread-bubble"]'))
    const first = bubbles[0]?.getAttribute('data-message-id')
    if (first === OWN) places.push('first')
    else if (bubbles.some((b) => b.getAttribute('data-message-id') === OWN)) places.push(`drawn, not first (first: ${first})`)
    if (el.querySelector('[data-testid="org-thread-title"]')?.textContent?.trim() === words) places.push('title')
    if ((el.querySelector('[data-testid="org-thread-description"]')?.textContent ?? '').includes(words)) places.push('description')
    return places.join('+') || 'nowhere'
  }
  for (const formal of [false, true]) {
    for (const read of ['none', 'merged', 'all'] as const) {
      for (const [kind, words] of Object.entries(OWN_WORDS)) {
        for (const old of [false, true]) {
          it(`own first ${kind}, read ${read}${old ? ', acknowledged' : ''}${formal ? ', formal' : ''}`, async () => {
            for (const k of [...BASE, 'threads_card_boxes', ...(formal ? ['threads_conversation_status'] : [])]) flags[k] = true
            const el = await draw(merged(words, read, old ? { ackedAt: at(4), known: { through: at(5), by: 'human', at: at(4) } } : {}), 'list', 'Garden')
            // A read card starts folded to its line by its word (threads_fold_by_state): he opens it, then reads it.
            const show = el.querySelector('[data-testid="org-thread-show"]')
            if (show) await act(async () => { show.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
            const where = whereDrawn(el, words)
            // Drawn first; or, when its words are whole elsewhere on the card, there alone (the title, the Description).
            const elsewhere = kind === 'title' ? ['first', 'title'] : kind === 'description' && formal ? ['first', 'description'] : ['first']
            const card = el.querySelector('[data-testid="org-thread"]')
            const shape = `${card?.getAttribute('data-state')} folded=${card?.getAttribute('data-folded')} kinds=${Array.from(el.querySelectorAll('[data-testid="org-thread-entry"]')).map((x) => x.getAttribute('data-kind')).join(',')} ids=${Array.from(new Set(Array.from(el.querySelectorAll('[data-testid]')).map((x) => x.getAttribute('data-testid')))).join(',')}`
            expect(elsewhere, `drawn: ${where}; ${shape}`).toContain(where)
          })
        }
      }
    }
  }
})
