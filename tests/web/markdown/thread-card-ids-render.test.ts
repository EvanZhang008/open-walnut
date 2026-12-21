/**
 * A thread card's face with its words rendered as markdown for real (this tier aliases marked into
 * web/node_modules; tests/web/markdown/dom-setup.ts), through the card every list draws (OrgThreads.tsx
 * ThreadItem). Review r1 of QA round 2 (2026-12-20), finding 7, with 3 to 6 and 10 on the drawn card:
 *
 *  - ids seeded in the title, the description, the line, his own message, the node's answer (in words,
 *    in a code span, in a link, in a fenced block) and the card's own id;
 *  - drawn: no thread id as text but in his own words (kept as he wrote them) and in code (kept whole);
 *    a link keeps its target; "another thread" never doubled; the card's own id reads "this thread";
 *  - a line that only points at a thread draws the head's empty slot, never an empty line;
 *  - the one-card switch off (threads_one_card): every word as written.
 *
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { createElement, act } from '../../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const g = globalThis as unknown as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.Element = (g.window as { Element: unknown }).Element
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(g.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../../web/src/components/org/ack-stay-store')
const { NO_STAYS } = await import('../../../web/src/components/org/ack-stay')
const { NOW, ID: OWN, at, owner } = await import('../helpers/reply-place-walk')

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

const OTHER = 'th-5e6f7a8b9c0d'
const RAW = new RegExp(`th-[0-9a-f]{12}`)
const HIS = `Is ${OTHER} the bark one?`
const CODE = `walnut thread ${OTHER} --dry-run`
const FENCED = `echo ${OTHER}`
const ANSWER = [
  `Yes. Run \`${CODE}\` first, then see [the card](thread:${OTHER}).`,
  `It waits on thread \`${OTHER}\`, kept on ${OWN} for now.`,
  '',
  '```',
  FENCED,
  '```',
].join('\n')

const thread = () => ({
  id: OWN, title: `Bark order (${OTHER})`, titled: true, createdAt: at(90), updatedAt: at(5), state: 'answered',
  description: `The bark waits on the thread ${OTHER}.`, latest: `Thread: ${OTHER}`, latestAt: at(4),
  messages: [{ id: 'tm-0c1d2e3f4e01', at: at(30), text: HIS, via: 'follow-up', answer: { text: ANSWER, at: at(27) } }],
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
async function draw(t: Record<string, unknown>): Promise<Element> {
  const task = owner(false)
  const card = createElement(ThreadItem, { t: t as never, all: [t as never], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, inList: true })
  const tree = createElement(AckStaysStoreContext.Provider, { value: { get: () => NO_STAYS as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: NO_STAYS as never }, card))
  await act(async () => { root!.render(createElement(MemoryRouter, null, tree)) })
  return host
}

/** Every text leaf with the part it sits in, and whether it is inside code or his own words. */
function leaves(el: Element) {
  const out: Array<{ text: string; part: string; code: boolean; his: boolean }> = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const text = n.textContent ?? ''
      const p = n.parentElement
      if (text.trim()) out.push({ text, part: p?.closest('[data-testid]')?.getAttribute('data-testid') ?? '', code: !!p?.closest('code, pre'), his: !!p?.closest('[data-testid="org-thread-words"]') })
      return
    }
    for (const c of Array.from(n.childNodes)) walk(c)
  }
  walk(el)
  return out
}

const SWITCHES = ['threads_reply_is_card', 'threads_one_card', 'threads_card_boxes', 'threads_conversation_status', 'threads_box_input']

describe('a card face drawn with real markdown names no thread by id but in his words and in code', () => {
  it('with the one-card switch on', async () => {
    for (const k of SWITCHES) flags[k] = true
    const el = await draw(thread())
    const all = leaves(el)
    // No id as text but in his words and in code.
    expect(all.filter((l) => RAW.test(l.text) && !l.code && !l.his).map((l) => `[${l.part}] ${l.text.trim()}`)).toEqual([])
    // His words as he wrote them.
    expect(all.filter((l) => l.his).map((l) => l.text).join(' ')).toContain(HIS)
    // Code kept whole: the span and the fenced block.
    const code = Array.from(el.querySelectorAll('pre, code')).map((c) => c.textContent ?? '').join('\n')
    expect(code).toContain(CODE)
    expect(code).toContain(FENCED)
    const text = el.textContent ?? ''
    // The title says its words without the id; the description and the answer name it in words, once.
    expect(el.querySelector('[data-testid="org-thread-title"]')?.textContent ?? text.slice(0, 200)).not.toMatch(RAW)
    expect(text).toContain('It waits on another thread, kept on this thread for now.')
    expect(text).not.toMatch(/thread another thread|another thread another/)
    // A link keeps its words and its target: no markdown brackets left as text.
    expect(text).toContain('the card')
    expect(text).not.toContain('[the card]')
    expect(el.innerHTML).toContain(OTHER)
    // The line only pointed at a thread: the head's empty slot, no empty line.
    expect(el.querySelector('[data-testid="org-thread-tldr-slot"]'), 'the empty slot').not.toBeNull()
    for (const s of Array.from(el.querySelectorAll('[data-testid="org-thread-tldr"], [data-testid="org-thread-latest"]'))) expect((s.textContent ?? '').trim(), 'no empty line').not.toBe('')
  })

  it('with the one-card switch off: every word as written', async () => {
    for (const k of SWITCHES) if (k !== 'threads_one_card') flags[k] = true
    const el = await draw(thread())
    const text = el.textContent ?? ''
    expect(text).toContain(`It waits on thread ${OTHER}`)
    expect(text).not.toContain('another thread')
  })
})
