/**
 * The bar of the Threads sweep (web/src/components/org/ThreadSweepBar.tsx with useThreadSweep.ts,
 * experiment threads_sweep, drawn in the list's bar row: ThreadListBar.tsx; the row's own tests are
 * tests/web/thread-list-bar.test.ts), rendered with real React on a DOM: every row of the head's words table
 * (src/core/org/thread-sweep.ts sweepWords) as the bar draws it, the line of the cards from before the
 * switch, and the switch off, where the list's root gets nothing and the bar draws nothing.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, type ViewMessage } from '../../src/core/org/thread-view'
import { THREAD_GROUPS, type ThreadGroup } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'

const flags: Record<string, boolean> = {}
const moments: Record<string, string> = {}
const started = vi.fn(async () => null as string | null)
const olderCount = vi.fn(async (): Promise<unknown> => ({ since: null, node: 0, all: 0 }))
const ackOlder = vi.fn(async (): Promise<unknown> => ({ batch: 'sb-1', cards: 0, answers: 0 }))
const undoOlder = vi.fn(async (): Promise<unknown> => ({ cards: 0, answers: 0 }))
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => moments[k],
}))
vi.mock('../../web/src/api/org-threads-sweep', () => ({ startThreadSweep: () => started(), fetchSweepOlder: (...a: unknown[]) => olderCount(...a as []), ackSweepOlder: (...a: unknown[]) => ackOlder(...a as []), undoSweepOlder: () => undoOlder() }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
// Where the choice is placed and how it closes are the browser's (tests/e2e/browser/thread-sweep.spec.ts): this DOM has no layout.
vi.mock('../../web/src/hooks/useMenuPlacement', () => ({ useMenuPlacement: () => null, menuPlacementStyle: () => ({}) }))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))

const { ThreadSweepBar } = await import('../../web/src/components/org/ThreadSweepBar')
const { ThreadListBar } = await import('../../web/src/components/org/ThreadListBar')
const { useThreadSweep } = await import('../../web/src/components/org/useThreadSweep')
const { LIST_BAR, listBarOf } = await import('../../web/src/components/org/thread-focus')
const { SWEEP_KEYS, SWEEP_RUN_KEY, lineLeftTarget, markSweepFrame, saySweepKeys, sweepRunKeyOf, unmarkSweepFrame } = await import('../../web/src/components/org/thread-sweep-frame')
const { ApiError } = await import('../../web/src/api/api-error')
const { NEEDS_UPDATE_WORDS, NOT_COUNTED_WORDS, OLDER_SCOPE_NOTE } = await import('../../web/src/components/org/thread-sweep-page-model')

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const SINCE = '2026-12-14T08:00:00.000Z'
const OLD_Q = '2026-12-10T09:00:00.000Z'
const OLD_A = '2026-12-10T09:05:00.000Z'
const NEW_Q = '2026-12-14T09:00:00.000Z'
const NEW_A = '2026-12-14T09:05:00.000Z'

type Msg = ViewMessage
const ask = (id: string, at: string, text: string, answer?: { text: string; at: string }, more: Partial<Msg> = {}): Msg => ({ id, at, text, via: 'chat', readsNothing: true, ...(answer ? { answer: { ...answer, part: true } } : {}), ...more })
const thread = (id: string, state: string, messages: Msg[], more: Record<string, unknown> = {}): OrgThread => ({ id, title: `Thread ${id}`, state, messages, createdAt: OLD_Q, updatedAt: NEW_A, ...more } as unknown as OrgThread)
const fresh = (id: string) => thread(id, 'answered', [ask(`tm-${id}`, NEW_Q, 'Did the seeds arrive?', { text: 'Yes, three packets of beans.', at: NEW_A })])
const old = (id: string) => thread(id, 'answered', [ask(`tm-${id}`, OLD_Q, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', at: OLD_A })])
const decision = (id: string) => thread(id, 'needs', [ask(`tm-${id}`, OLD_Q, 'Plan the greenhouse heater for winter')], { reply: 'Gas or electric for the greenhouse heater?', replyAt: OLD_A, replyIs: 'reply', needsAt: OLD_A })
const groupsOf = (g: Partial<Record<ThreadGroup, OrgThread[]>>): Record<ThreadGroup, OrgThread[]> =>
  Object.fromEntries(THREAD_GROUPS.map((k) => [k, g[k] ?? []])) as Record<ThreadGroup, OrgThread[]>

const NONE: ReadonlySet<string> = new Set()
const NO_STAYS = new Map()

/** The list's root with the sweep's props on it and its bar row inside, as OrgThreads draws them (no list that greys around it: no Clear all). */
function List({ groups, node = 'task-garden' }: { groups: Record<ThreadGroup, OrgThread[]> | null; node?: string | undefined }) {
  const root = useRef<HTMLDivElement>(null)
  const rows = groups ? Object.values(groups).flat() : []
  const sweep = useThreadSweep({ node, root, rows, groups, stays: NO_STAYS, listed: new Set(rows.map((t) => t.id)), triage: NONE, shared: NONE, now: NOW, reveal: () => {} })
  return createElement('div', { ref: root, 'data-testid': 'list', ...sweep.rootProps }, createElement(ThreadListBar, { sweep }))
}

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-11-01T00:00:00.000Z') })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

beforeEach(() => {
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  host = dom.document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
  for (const k of Object.keys(flags)) delete flags[k]
  for (const k of Object.keys(moments)) delete moments[k]
  flags.threads_sweep = true
  moments.threads_sweep = SINCE
  started.mockClear()
  olderCount.mockClear(); ackOlder.mockClear(); undoOlder.mockClear()
})
afterEach(async () => { await act(async () => { root.unmount() }) })

async function draw(groups: Parameters<typeof groupsOf>[0] | null, node?: string): Promise<HTMLElement> {
  await act(async () => { root.render(createElement(List, { groups: groups ? groupsOf(groups) : null, ...(node === undefined ? {} : { node }) })) })
  return host.querySelector('[data-testid="list"]') as HTMLElement
}
const bar = (list: HTMLElement) => list.querySelector('[data-testid="thread-sweep"]')
/** The list's bar row, which the sweep's bar is drawn in. */
const row = (list: HTMLElement) => list.querySelector('[data-testid="thread-list-bar"]')
const text = (list: HTMLElement, id: string) => list.querySelector(`[data-testid="${id}"]`)?.textContent ?? null

describe('the head of the sweep, row by row of its words', () => {
  it('one number of the cards that need him, to read or to decide alike, as one key', async () => {
    const list = await draw({ needs: [decision('n1')], read: [fresh('r1')], working: [fresh('w1'), fresh('w2')] })
    const key = list.querySelector('[data-testid="thread-sweep-key"]')!
    expect(key.tagName).toBe('BUTTON')
    expect(key.textContent).toBe('4 need you')
    expect(key.getAttribute('aria-label')).toBe('4 need you: go to the next card')
    // It is the line's only key: no second number for the decisions.
    expect(list.querySelectorAll('.thread-sweep-top button')).toHaveLength(1)
    expect(sweepRunKeyOf(list)).toBe(key)
    expect(text(list, 'thread-sweep-said')).toBeNull()
    expect(text(list, 'thread-sweep-older')).toBeNull()
  })

  it('one card reads in the singular, a card that arrives after "All seen" in the same words', async () => {
    expect(text(await draw({ working: [] }), 'thread-sweep-said')).toBe('All seen')
    expect(text(await draw({ working: [fresh('w1')] }), 'thread-sweep-key')).toBe('1 needs you')
  })

  it('nothing unseen at all: plain words with a small check, no key', async () => {
    const list = await draw({ working: [] })
    expect(list.querySelector('[data-testid="thread-sweep-key"]')).toBeNull()
    const said = list.querySelector('[data-testid="thread-sweep-said"]')!
    expect(said.textContent).toBe('All seen')
    expect(said.querySelector('svg')).not.toBeNull()
    expect(list.querySelector('button')).toBeNull()
  })

  // 2026-12-24: such a page said "1 decision open" and "All seen" over a card with an answer he had not read.
  it('"All seen" is never said while a card waits on him: a decision alone, a decision with an unread answer, a card from before the switch', async () => {
    const asks = [ask('tm-n1', NEW_Q, 'Can the trailer reach the back gate?', { text: 'Yes, the lane is wide enough.', at: NEW_A })]
    const both = thread('n1', 'needs', asks, { reply: 'Gas or electric for the greenhouse heater?', replyAt: OLD_A, replyIs: 'reply', needsAt: OLD_A })
    for (const g of [{ needs: [decision('n1')] }, { needs: [both] }, { working: [old('w1')] }]) {
      const list = await draw(g)
      expect(text(list, 'thread-sweep-key')).toBe('1 needs you')
      expect(text(list, 'thread-sweep-said')).toBeNull()
    }
  })

  it('cards from before the switch are in the number, and the line under it offers to read them all', async () => {
    const list = await draw({ needs: [decision('n1')], working: [fresh('w0'), old('w1'), old('w2')] })
    expect(text(list, 'thread-sweep-key')).toBe('4 need you')
    expect(text(list, 'thread-sweep-older-words')).toBe('2 older cards not marked')
    const ack = list.querySelector('[data-testid="thread-sweep-older-ack"]')!
    expect(ack.tagName).toBe('BUTTON')
    expect(ack.textContent).toMatch(/^Acknowledge all before Dec 1[34]$/)
    expect(ack.getAttribute('aria-haspopup')).toBe('dialog')
    expect(ack.getAttribute('aria-expanded')).toBe('false')
    // The choice of which cards is not drawn until he asks for it.
    expect(dom.document.querySelector('[data-testid="thread-sweep-scope"]')).toBeNull()
  })

  it('the row the bar is drawn in marks itself for the jump, which lands a card below it', async () => {
    const list = await draw({ working: [fresh('w1')] })
    expect(row(list)!.hasAttribute('data-thread-list-bar')).toBe(true)
    expect(bar(list)!.parentElement).toBe(row(list))
    expect(bar(list)!.hasAttribute('data-thread-list-bar')).toBe(false)
    expect(list.hasAttribute('data-sweep-list')).toBe(true)
    // What it says about the focused card has its place from the start, empty.
    const note = list.querySelector('[data-testid="thread-sweep-note"]')!
    expect(note.getAttribute('role')).toBe('status')
    expect(note.textContent).toBe('')
  })
})

describe('what the bar says beside the count', () => {
  const sweepOf = (more: Record<string, unknown>) => ({ on: true, node: 'task-garden', words: { key: '2 need you', said: null }, older: 0, day: 'Dec 14', note: null, refused: null, back: () => {}, dismissRefused: () => {}, next: () => {}, rootProps: {}, ...more })
  const drawBar = async (more: Record<string, unknown>) => {
    await act(async () => { root.render(createElement('div', { 'data-testid': 'list' }, createElement(ThreadSweepBar, { sweep: sweepOf(more) as never }))) })
    return host.querySelector('[data-testid="list"]') as HTMLElement
  }

  it('an Acknowledge the server refused on a card the sweep left: which card, as an alert, with a key back to it', async () => {
    const back = vi.fn()
    const list = await drawBar({ refused: { id: 'th-1', title: 'Greenhouse heater' }, back })
    const line = list.querySelector('[data-testid="thread-sweep-refused"]')!
    expect(line.getAttribute('role')).toBe('alert')
    expect(line.querySelector('[data-testid="thread-sweep-refused-words"]')!.textContent).toBe('Could not acknowledge: Greenhouse heater')
    const key = line.querySelector('[data-testid="thread-sweep-refused-back"]')!
    expect(key.tagName).toBe('BUTTON')
    expect(key.textContent).toBe('Back to that card')
    await act(async () => { key.dispatchEvent(new dom.window.Event('click', { bubbles: true })) })
    expect(back).toHaveBeenCalledTimes(1)
    // Its × takes the bar's line away (the card keeps its own).
    const dismissRefused = vi.fn()
    const again = await drawBar({ refused: { id: 'th-1', title: 'Greenhouse heater' }, dismissRefused })
    await act(async () => { again.querySelector('[data-testid="thread-sweep-refused-close"]')!.dispatchEvent(new dom.window.Event('click', { bubbles: true })) })
    expect(dismissRefused).toHaveBeenCalledTimes(1)
  })

  it('a decision\'s answer that was not sent from a card the sweep left: the same line and key, in its own words', async () => {
    const back = vi.fn()
    const list = await drawBar({ refused: { id: 'th-2', title: 'Compost delivery', press: 'option' }, back })
    const line = list.querySelector('[data-testid="thread-sweep-refused"]')!
    expect(line.getAttribute('role')).toBe('alert')
    expect(line.querySelector('[data-testid="thread-sweep-refused-words"]')!.textContent).toBe('Could not answer: Compost delivery')
    const key = line.querySelector('[data-testid="thread-sweep-refused-back"]')!
    expect(key.textContent).toBe('Back to that card')
    await act(async () => { key.dispatchEvent(new dom.window.Event('click', { bubbles: true })) })
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('nothing refused: no such line', async () => {
    const list = await drawBar({})
    expect(list.querySelector('[data-testid="thread-sweep-refused"]')).toBeNull()
  })

  it('the count key is marked as the place Escape on a card hands the focus to', async () => {
    // In the list itself: the lookup goes through the list's own bar row.
    const list = await draw({ read: [fresh('r1')] })
    expect(list.querySelector('[data-testid="thread-sweep-key"]')!.hasAttribute(SWEEP_RUN_KEY)).toBe(true)
    expect(sweepRunKeyOf(list)).toBe(list.querySelector('[data-testid="thread-sweep-key"]'))
  })

  it('writes the year of the day the switch came on when that is not this year', async () => {
    moments.threads_sweep = '2025-06-14T12:00:00.000Z'
    const list = await draw({ working: [thread('w9', 'answered', [ask('tm-w9', '2025-06-01T09:00:00.000Z', 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', at: '2025-06-01T09:05:00.000Z' })])] })
    expect(text(list, 'thread-sweep-older-ack')).toMatch(/^Acknowledge all before Jun 14, 2025$/)
  })
})

describe('the moment the switch came on', () => {
  it('known from the config: the server is not asked', async () => {
    await draw({ working: [fresh('w1')] })
    expect(started).not.toHaveBeenCalled()
  })

  it('not known yet: every unseen card is recent, and the server is asked once', async () => {
    delete moments.threads_sweep
    const list = await draw({ working: [fresh('w1'), old('w2')] })
    expect(text(list, 'thread-sweep-key')).toBe('2 need you')
    expect(text(list, 'thread-sweep-older')).toBeNull()
    expect(started).toHaveBeenCalledTimes(1)
  })

  it('the switch turned off and on again in one page: the moment it was told is forgotten, and the server is asked again', async () => {
    delete moments.threads_sweep
    const first = '2026-12-14T08:00:00.000Z'
    const second = '2026-12-01T08:00:00.000Z'
    started.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    // On, by the first moment: the card answered on Dec 10 is from before it.
    let list = await draw({ working: [fresh('w1'), old('w2')] })
    expect(started).toHaveBeenCalledTimes(1)
    expect(text(list, 'thread-sweep-key')).toBe('2 need you')
    expect(text(list, 'thread-sweep-older-words')).toBe('1 older card not marked')
    // A second draw with the switch still on asks nothing more.
    list = await draw({ working: [fresh('w1'), old('w2')] })
    expect(started).toHaveBeenCalledTimes(1)
    // Off: nothing drawn. On again: the server records a new moment, and the page asks for it.
    flags.threads_sweep = false
    list = await draw({ working: [fresh('w1'), old('w2')] })
    expect(list.innerHTML).toBe('')
    flags.threads_sweep = true
    list = await draw({ working: [fresh('w1'), old('w2')] })
    expect(started).toHaveBeenCalledTimes(2)
    // Counted by the new moment (Dec 1): the Dec 10 card is no longer from before the switch.
    expect(text(list, 'thread-sweep-key')).toBe('2 need you')
    expect(text(list, 'thread-sweep-older')).toBeNull()
    // Off at the end: the page-wide call is forgotten for the tests after this one.
    flags.threads_sweep = false
    await draw({ working: [fresh('w1')] })
  })
})

describe('the one lookup of a list\'s bar', () => {
  it('finds the bar among the list\'s own children, never the bar of a list drawn inside one of its cards', async () => {
    const d = parseHTML(`<!doctype html><html><body>
      <div id="outer"><div class="card"><div id="inner"><div class="thread-list-bar" data-testid="thread-list-bar" ${LIST_BAR} id="inner-bar"><button data-sweep-run-key="" id="inner-key"></button></div></div></div><div class="thread-list-bar" data-testid="thread-list-bar" data-scrolls-away id="outer-bar"><button data-sweep-run-key="" id="outer-key"></button></div></div>
      <div id="bare"><div class="card"><div id="nested"><div class="thread-list-bar" data-testid="thread-list-bar" ${LIST_BAR} id="nested-bar"><button data-sweep-run-key=""></button></div></div></div></div>
    </body></html>`).document
    const el = (id: string) => d.getElementById(id) as unknown as HTMLElement
    // The inner list is drawn first in the outer one: a lookup at any depth would answer the inner bar.
    expect(el('outer').querySelector(`[${LIST_BAR}]`)!.id).toBe('inner-bar')
    // The outer row is not kept at the top (a short pane, data-scrolls-away): it covers no list top, and its key is still the list's own.
    expect(listBarOf(el('outer'))).toBeNull()
    expect(sweepRunKeyOf(el('outer'))!.id).toBe('outer-key')
    expect(listBarOf(el('inner'))!.id).toBe('inner-bar')
    expect(sweepRunKeyOf(el('inner'))!.id).toBe('inner-key')
    // A list with no bar of its own has none, whatever a card of it holds.
    expect(listBarOf(el('bare'))).toBeNull()
    expect(sweepRunKeyOf(el('bare'))).toBeNull()
    expect(listBarOf(el('nested'))!.id).toBe('nested-bar')
  })

  it('the bar the list draws is the one its own root finds', async () => {
    const list = await draw({ working: [fresh('w1')] })
    expect(listBarOf(list)).toBe(row(list))
    expect(listBarOf(list)!.contains(bar(list))).toBe(true)
    expect(sweepRunKeyOf(list)).toBe(list.querySelector('[data-testid="thread-sweep-key"]'))
  })
})

describe('the line of the older cards: its choice, and its Undo', () => {
  const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new dom.window.Event('click', { bubbles: true })) }) }
  const inPage = (id: string) => dom.document.querySelector(`[data-testid="${id}"]`)

  it('the choice says what the act does and does not do; an Undo that reopened cards says so', async () => {
    olderCount.mockResolvedValue({ since: SINCE, node: 3, all: 3 })
    ackOlder.mockResolvedValue({ batch: 'sb-1', cards: 3, answers: 4 })
    undoOlder.mockResolvedValue({ cards: 3, answers: 4, gone: 0, reopened: 1 })
    const list = await draw({ working: [old('w1'), old('w2'), old('w3')] })
    await click(list.querySelector('[data-testid="thread-sweep-older-ack"]'))
    const scope = inPage('thread-sweep-scope')!
    expect(scope.querySelector('.thread-sweep-scope-said')!.textContent).toBe(OLDER_SCOPE_NOTE)
    expect(scope.textContent).not.toContain('Nothing is closed')
    await click(scope.querySelector('[data-scope="node"]'))
    expect(ackOlder).toHaveBeenCalledTimes(1)
    expect(text(list, 'thread-sweep-older-done')).toContain('3 older cards')
    await click(list.querySelector('[data-testid="thread-sweep-undo"]'))
    expect(undoOlder).toHaveBeenCalledTimes(1)
    expect(text(list, 'thread-sweep-undone-words')).toBe('Brought back 3 cards, 1 reopened')
    expect(list.querySelector('[data-testid="thread-sweep-undone"]')!.getAttribute('role')).toBe('status')
  })

  // 2026-12-23: one scope drawn as a single menu row read as a description, and Cancel was the only
  // thing in the choice that looked like a key.
  it('with one scope the choice is a confirm: what it reads in words, and the act as the family\'s primary key beside a quiet Cancel; with two it keeps the rows', async () => {
    olderCount.mockResolvedValue({ since: SINCE, node: 3, all: 3 })
    ackOlder.mockResolvedValue({ batch: 'sb-3', cards: 3, answers: 3 })
    const list = await draw({ working: [old('w1'), old('w2'), old('w3')] })
    await click(list.querySelector('[data-testid="thread-sweep-older-ack"]'))
    const scope = inPage('thread-sweep-scope')!
    expect(scope.querySelector('[role="menu"], [role="menuitem"], [data-testid="thread-sweep-scope-row"]'), 'no row of options for one option').toBeNull()
    expect(scope.querySelector('[data-testid="thread-sweep-scope-one"]')!.textContent).toBe('The 3 older cards in this viewMarks them seen. Decisions stay yours to decide.')
    const keys = [...scope.querySelectorAll('.thread-sweep-scope-acts > button')]
    expect(keys.map((k) => [k.getAttribute('data-testid'), k.textContent, k.className])).toEqual([
      ['thread-sweep-scope-cancel', 'Cancel', 'btn btn-sm btn-ghost'],
      ['thread-sweep-scope-confirm', 'Acknowledge 3', 'btn btn-sm btn-primary'],
    ])
    await click(keys[1])
    expect(ackOlder).toHaveBeenCalledTimes(1)
    expect(text(list, 'thread-sweep-older-done')).toContain('3 older cards')
    await click(list.querySelector('[data-testid="thread-sweep-undo"]'))
    // Cards in other views too: a real choice, drawn as the rows of a menu, and Cancel alone under them.
    olderCount.mockResolvedValue({ since: SINCE, node: 3, all: 7 })
    await click(list.querySelector('[data-testid="thread-sweep-older-ack"]'))
    const two = inPage('thread-sweep-scope')!
    expect([...two.querySelectorAll('[role="menu"] > [role="menuitem"]')].map((r) => r.getAttribute('data-scope'))).toEqual(['node', 'all'])
    expect(two.querySelector('[data-testid="thread-sweep-scope-one"]')).toBeNull()
    expect([...two.querySelectorAll('.thread-sweep-scope-acts > button')].map((k) => [k.textContent, k.className])).toEqual([['Cancel', 'btn btn-sm']])
  })

  it('an Undo that reopened none and brought every card back says nothing more; one that could not bring a card back keeps its words', async () => {
    olderCount.mockResolvedValue({ since: SINCE, node: 2, all: 2 })
    ackOlder.mockResolvedValue({ batch: 'sb-2', cards: 2, answers: 2 })
    undoOlder.mockResolvedValueOnce({ cards: 2, answers: 2, gone: 0, reopened: 0 }).mockResolvedValueOnce({ cards: 1, answers: 1, gone: 1, reopened: 1 })
    const list = await draw({ working: [old('w1'), old('w2')] })
    for (const want of [null, 'Brought back 1 card, 1 reopened \u00b7 1 had been closed since and stays closed']) {
      await click(list.querySelector('[data-testid="thread-sweep-older-ack"]'))
      await click(inPage('thread-sweep-scope')!.querySelector('[data-scope="node"]'))
      await click(list.querySelector('[data-testid="thread-sweep-undo"]'))
      expect(text(list, 'thread-sweep-undone-words')).toBe(want)
    }
  })
})

// A page can be newer than its server. Such a server takes no list of what stands whole, so a press would mark long, unopened answers as read.
describe('the older cards over lighter cards: no press before the server counted what stands whole here', () => {
  const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new dom.window.Event('click', { bubbles: true })) }) }
  const inPage = (id: string) => dom.document.querySelector(`[data-testid="${id}"]`)
  const LIGHT = ['threads_light_card', 'threads_request_response', 'threads_keys_below'] as const
  // The keys of the lighter bar look for the box that scrolls: none here.
  beforeEach(() => { vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'visible' })) })
  afterEach(() => { vi.unstubAllGlobals() })
  const openIt = async (light: boolean) => {
    if (light) for (const f of LIGHT) flags[f] = true
    const list = await draw({ working: [old('w1'), old('w2'), old('w3')] })
    await click(list.querySelector('[data-testid="thread-sweep-older-ack"]'))
    return inPage('thread-sweep-scope')!
  }
  const acts = (scope: Element) => [...scope.querySelectorAll('[data-scope]')]
  const pressAll = async (scope: Element) => { for (const k of acts(scope)) await click(k) }

  it('until it answers no number is said and no press goes; then its own number, and the press', async () => {
    let answer: (v: unknown) => void = () => {}
    olderCount.mockReturnValueOnce(new Promise((r) => { answer = r }))
    ackOlder.mockResolvedValue({ batch: 'sb-1', cards: 2, answers: 2 })
    const scope = await openIt(true)
    expect(olderCount.mock.calls[0]).toEqual(['task-garden', {}])
    expect(acts(scope).map((k) => k.textContent).join(' ')).not.toMatch(/\d/)
    expect(acts(scope).every((k) => k.getAttribute('aria-disabled') === 'true')).toBe(true)
    await pressAll(scope)
    expect(ackOlder).not.toHaveBeenCalled()
    await act(async () => { answer({ since: SINCE, node: 2, all: 2 }) })
    const go = inPage('thread-sweep-scope-confirm')!
    expect([go.textContent, go.getAttribute('aria-disabled')]).toEqual(['Acknowledge 2', null])
    await click(go)
    expect(ackOlder.mock.calls).toEqual([['node', 'task-garden', {}]])
  })
  it('a server that has no such count: it says it needs the update, and reads nothing; one that did not answer, that it was not counted', async () => {
    for (const [err, words] of [[new ApiError(404, 'Not found'), NEEDS_UPDATE_WORDS], [new ApiError(503, 'away'), NOT_COUNTED_WORDS]] as const) {
      olderCount.mockRejectedValueOnce(err)
      const scope = await openIt(true)
      expect(inPage('thread-sweep-scope-failure')!.textContent).toBe(words)
      for (const k of acts(scope)) expect([k.getAttribute('aria-disabled'), k.getAttribute('title')]).toEqual(['true', words])
      await pressAll(scope)
      expect(ackOlder).not.toHaveBeenCalled()
      await click(inPage('thread-sweep-scope-cancel'))
    }
  })
  it('with the switch off the choice is as before: its number at once, a press that waits for no count, and none left said the same way', async () => {
    olderCount.mockRejectedValueOnce(new ApiError(404, 'Not found'))
    ackOlder.mockResolvedValue({ batch: 'sb-1', cards: 3, answers: 3 })
    let scope = await openIt(false)
    expect(olderCount.mock.calls[0]).toEqual(['task-garden', undefined])
    expect(scope.textContent).toContain('The 3 older cards in this view')
    expect(inPage('thread-sweep-scope-failure')).toBeNull()
    await click(scope.querySelector('[data-scope="node"]'))
    expect(ackOlder.mock.calls).toEqual([['node', 'task-garden', undefined]])
    await act(async () => { root.unmount() })
    root = createRoot(host)
    olderCount.mockResolvedValueOnce({ since: SINCE, node: 0, all: 0 })
    scope = await openIt(false)
    expect(scope.textContent).toContain('The 0 older cards in this view')
    const go = inPage('thread-sweep-scope-confirm')!
    expect([go.textContent, go.getAttribute('aria-disabled'), go.getAttribute('title')]).toEqual(['Acknowledge 0', null, null])
    await click(go)
    expect(ackOlder).toHaveBeenCalledTimes(2)
  })
})

describe('what a line that leaves hands the focus to, and what a focused card says its keys do', () => {
  const page = (html: string) => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document
  const bar = (older: boolean, count: boolean, cards: string) => page(`<div data-sweep-list id="list"><div ${LIST_BAR}><div id="bar">
      ${count ? '<button data-sweep-run-key="" id="count"></button>' : ''}
      ${older ? '<p><button data-sweep-older-key id="older"></button></p>' : ''}</div></div>${cards}</div>`)
  const CARDS = '<li data-sweep-frame data-copy id="copy"><button data-testid="org-thread-head" id="copy-head"></button></li><li data-sweep-frame><button data-testid="org-thread-head" id="first-head"></button></li><li data-sweep-frame><button data-testid="org-thread-head" id="second-head"></button></li>'
  const to = (d: Document, wait = false) => lineLeftTarget(d.getElementById('bar') as unknown as Element, wait)?.id ?? null

  it('the older line\'s key, else the count key, else the head of the list\'s first card (never a copy of one)', () => {
    expect(to(bar(true, true, CARDS))).toBe('older')
    expect(to(bar(false, true, CARDS))).toBe('count')
    expect(to(bar(false, false, CARDS))).toBe('first-head')
    expect(to(bar(false, false, ''))).toBeNull()
    // While his Undo's cards are on their way back, nothing takes it but their line.
    expect(to(bar(false, true, CARDS), true)).toBeNull()
    expect(to(bar(true, true, CARDS), true)).toBe('older')
  })

  const frame = (inner: string) => {
    const d = page(`<li data-sweep-frame id="f">${inner}<p data-keys="pick"><kbd>1</kbd><span data-sweep-pick-to>to <kbd data-sweep-pick-last></kbd></span> Choose</p></li>`)
    const f = d.getElementById('f') as unknown as HTMLElement
    markSweepFrame(f)
    return { at: f.getAttribute('data-sweep-at'), last: f.querySelector('[data-sweep-pick-last]')!.textContent, to: !f.querySelector('[data-sweep-pick-to]')!.hasAttribute('hidden') }
  }
  const OPTIONS = (n: number, off = '') => `<div class="org-answer-options">${Array.from({ length: n }, () => `<button class="btn" ${off}></button>`).join('')}</div>`
  const ACK = '<button data-testid="org-thread-ack"></button>'

  it('a card with an Acknowledge says Enter; one with options and none says which numbers choose', () => {
    expect(frame(ACK)).toEqual({ at: 'ack', last: '', to: false })
    // A counted card that also has options keeps the one line it had.
    expect(frame(ACK + OPTIONS(2))).toEqual({ at: 'ack', last: '', to: false })
    expect(frame(OPTIONS(3))).toEqual({ at: 'pick', last: '3', to: true })
    expect(frame(OPTIONS(2))).toEqual({ at: 'pick', last: '2', to: true })
    // One option: "1 Choose", no "to".
    expect(frame(OPTIONS(1))).toEqual({ at: 'pick', last: '', to: false })
    // Options that are off (his answer went, or the card is greyed) are no keys of his.
    expect(frame(OPTIONS(2, 'disabled'))).toEqual({ at: '', last: '', to: false })
    expect(frame(OPTIONS(2, 'aria-disabled="true"'))).toEqual({ at: '', last: '', to: false })
    expect(frame('')).toEqual({ at: '', last: '', to: false })
  })

  it('the focused card says whether its keys act yet, apart from what they do; both marks go when the focus leaves', () => {
    const d = page(`<li data-sweep-frame id="f">${ACK}</li>`)
    const f = d.getElementById('f') as unknown as HTMLElement
    markSweepFrame(f)
    saySweepKeys(f, 'arming')
    expect([f.getAttribute('data-sweep-at'), f.getAttribute(SWEEP_KEYS)]).toEqual(['ack', 'arming'])
    // What the card draws changed while it has the focus: what its keys do is read again, when they act stands.
    f.innerHTML = ''
    markSweepFrame(f)
    expect([f.getAttribute('data-sweep-at'), f.getAttribute(SWEEP_KEYS)]).toEqual(['', 'arming'])
    saySweepKeys(f, 'armed')
    expect(f.getAttribute(SWEEP_KEYS)).toBe('armed')
    unmarkSweepFrame(f)
    expect([f.hasAttribute('data-sweep-at'), f.hasAttribute(SWEEP_KEYS)]).toEqual([false, false])
  })
})

describe('where there is no sweep', () => {
  it('the switch off: no bar, no mark and no key handler on the list', async () => {
    flags.threads_sweep = false
    const list = await draw({ working: [fresh('w1')] })
    expect(list.innerHTML).toBe('')
    expect(list.hasAttribute('data-sweep-list')).toBe(false)
    expect(list.getAttributeNames().sort()).toEqual(['data-testid'])
    expect(started).not.toHaveBeenCalled()
  })

  it('a list not drawn in groups, or with no node: no bar', async () => {
    expect((await draw(null)).innerHTML).toBe('')
    expect((await draw({ working: [fresh('w1')] }, '')).innerHTML).toBe('')
  })
})
