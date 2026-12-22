/**
 * The bar row of a Threads list (web/src/components/org/ThreadListBar.tsx, thread-list-bar-model.ts):
 * the sweep's count at its left (experiment threads_sweep), the list's keys at its right, "Clear all
 * (n)" first of them (experiment threads_ack_clear), rendered with real React on a DOM:
 *  - nothing in it and no key that may come draws no row at all; a key alone draws the row with only
 *    the key; the sweep and the key share one row;
 *  - where a key may come the row keeps its room while nothing is in it: the same element, empty and
 *    unmarked, then the list's bar once the key is there, so nothing below it is ever drawn anew or moved;
 *  - the key's count is the list's own Clear all's (`clear.n`), its name the stay's own, and a press
 *    calls that same `run` once, given the key (no card: the list's own rule moves no focus);
 *  - after the press the key, still drawn, has the focus; the key gone, the first card that stays takes
 *    it, never a card the press let go that stays drawn folded to its line;
 *  - in a list that greys, the key is the one its cards read (AckClearContext), and the row's room is
 *    kept only while the list has a card.
 * The model's rules (the row's state, the sum of several lists' Clear all, the focus after a press)
 * are tests/web/thread-list-bar-model.test.ts. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
const flags = { clear: true }
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => (id === 'threads_ack_clear' ? flags.clear : true), experimentalOn: () => true, experimentOnAt: () => undefined }))
vi.mock('../../web/src/api/org-threads-sweep', () => ({ startThreadSweep: async () => null, fetchSweepOlder: async () => ({ since: null, node: 0, all: 0 }), ackSweepOlder: async () => ({ batch: 'sb-1', cards: 0, answers: 0 }), undoSweepOlder: async () => ({ cards: 0, answers: 0 }) }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useMenuPlacement', () => ({ useMenuPlacement: () => null, menuPlacementStyle: () => ({}) }))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))
// His view, for the focus after a press: the cards below are drawn in it (each element's box: `boxes` below).
vi.mock('../../web/src/utils/clip-ancestors', async (orig) => ({ ...(await orig<Record<string, unknown>>()), viewOf: () => ({ left: 0, top: 0, right: 400, bottom: 700 }) }))

const { ThreadListBar, StayListBar } = await import('../../web/src/components/org/ThreadListBar')
const { BAR_ROW } = await import('../../web/src/components/org/thread-list-bar-model')
const { AckClearContext, AckStayDrawnContext } = await import('../../web/src/components/org/useAckStay')
const { LIST_BAR, listBarOf } = await import('../../web/src/components/org/thread-focus')
const { CLEAR_ALL_WORD, clearAllName } = await import('../../web/src/components/org/stay-words')

type Clear = { n: number; run: (from?: HTMLElement) => void }

/** The sweep as its hook hands it to the bar: the count's key, nothing under it. */
const sweepOf = (more: Record<string, unknown> = {}) => ({ on: true, node: 'task-garden', words: { key: '3 to acknowledge', said: null, open: null }, older: 0, day: 'Dec 14', note: null, refused: null, back: () => {}, dismissRefused: () => {}, next: () => {}, nextDecision: () => {}, rootProps: {}, ...more })

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  flags.clear = true
  host = dom.document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }) })

/** A list with the bar row first and `cards` after it, as a Threads list draws them. */
async function draw(bar: Record<string, unknown>, cards: ReactNode[] = [], keys: ReactNode[] = []): Promise<HTMLElement> {
  await act(async () => { root.render(createElement('div', { 'data-testid': 'list' }, createElement(ThreadListBar, { clear: null, ...bar } as never, ...keys), ...cards)) })
  return host.querySelector('[data-testid="list"]') as HTMLElement
}
const q = (list: HTMLElement, id: string) => list.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
/** The row itself, the list's bar or only its room (the same element: named `thread-list-bar` only while it is the bar). */
const rowOf = (list: HTMLElement) => list.querySelector(`.${BAR_ROW}`) as HTMLElement | null
/** What the row holds for him: its children but its two size marks, which draw nothing (ThreadListBar.tsx). */
const parts = (row: Element): Element[] => Array.from(row.children).filter((c) => !c.matches('.thread-list-bar-wide, .thread-list-bar-tall'))
const click = async (el: Element | null) => { await act(async () => { el!.dispatchEvent(new dom.window.Event('click', { bubbles: true })) }) }
const card = (id: string, greyed: boolean) => createElement('div', { key: id, className: 'org-thread', 'data-testid': 'org-thread', 'data-thread-id': id, ...(greyed ? { 'data-ack-stay': '' } : {}) }, `Card ${id}`)

describe('the row is drawn when anything is in it', () => {
  it('no sweep and no key: no row, nothing at all', async () => {
    const list = await draw({})
    expect(list.innerHTML).toBe('')
    expect(listBarOf(list)).toBeNull()
  })

  it('a sweep that draws nothing (the switch off, or no node) and no key: no row', async () => {
    expect((await draw({ sweep: sweepOf({ on: false }) })).innerHTML).toBe('')
    expect((await draw({ sweep: sweepOf({ node: undefined }) })).innerHTML).toBe('')
  })

  it('only the key: the row holds the keys and nothing of the sweep', async () => {
    const list = await draw({ clear: { n: 2, run: () => {} } })
    const row = q(list, 'thread-list-bar')!
    expect(row.className).toBe(BAR_ROW)
    expect(parts(row).length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-list-bar-keys'))
    expect(q(list, 'thread-sweep')).toBeNull()
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (2)')
  })

  it('only the sweep: the row holds the count and no slot of keys', async () => {
    const list = await draw({ sweep: sweepOf() })
    const row = q(list, 'thread-list-bar')!
    expect(parts(row).length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-sweep'))
    expect(q(list, 'thread-list-bar-keys')).toBeNull()
    expect(q(list, 'thread-list-clear')).toBeNull()
  })

  it('the sweep and the key: one row, the count first and the keys after it', async () => {
    const list = await draw({ sweep: sweepOf(), clear: { n: 1, run: () => {} } })
    expect(list.querySelectorAll('[data-testid="thread-list-bar"]').length).toBe(1)
    const row = q(list, 'thread-list-bar')!
    expect(parts(row).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-sweep', 'thread-list-bar-keys'])
    expect(q(list, 'thread-sweep-key')!.textContent).toBe('3 to acknowledge')
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (1)')
  })

  it('the key goes with the last greyed card, and the row with it when it held nothing else and no key may come', async () => {
    let list = await draw({ clear: { n: 1, run: () => {} } })
    expect(q(list, 'thread-list-bar')).not.toBeNull()
    list = await draw({ clear: null })
    expect(list.innerHTML).toBe('')
    // With the sweep on the row stays, without the slot of keys.
    list = await draw({ sweep: sweepOf(), clear: null })
    expect(q(list, 'thread-list-bar')).not.toBeNull()
    expect(q(list, 'thread-list-bar-keys')).toBeNull()
  })
})

describe('the key at the top is the list\'s own Clear all', () => {
  it('its count follows clear.n, its name is the stay\'s own', async () => {
    for (const n of [1, 2, 7]) {
      const list = await draw({ clear: { n, run: () => {} } })
      const key = q(list, 'thread-list-clear')!
      expect(key.tagName).toBe('BUTTON')
      expect(key.textContent).toBe(`${CLEAR_ALL_WORD} (${n})`)
      expect(key.getAttribute('aria-label')).toBe(clearAllName(n))
      // The words he sees start the name a screen reader says.
      expect(key.getAttribute('aria-label')!.startsWith(CLEAR_ALL_WORD)).toBe(true)
    }
  })

  it('a press calls clear.run once, given the key itself: it is in no card, so the list\'s own rule for a card\'s key moves no focus', async () => {
    const run = vi.fn()
    const list = await draw({ clear: { n: 2, run } }, [card('th-live', false), card('th-grey-1', true), card('th-grey-2', true)])
    const key = q(list, 'thread-list-clear')!
    await click(key)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]![0]).toBe(key)
    expect((run.mock.calls[0]![0] as HTMLElement).closest('.org-thread')).toBeNull()
  })

  it('the key still drawn after the press (a card whose press is on its way keeps its place) has the focus', async () => {
    const focused: Element[] = []
    const proto = dom.HTMLElement.prototype as unknown as { focus: (this: Element) => void }
    const was = proto.focus
    proto.focus = function focus() { focused.push(this) }
    try {
      const list = await draw({ clear: { n: 2, run: () => {} } }, [card('th-live', false), card('th-grey-1', true)])
      const key = q(list, 'thread-list-clear')!
      await click(key)
      expect(focused).toEqual([key])
    } finally { proto.focus = was }
  })
})

describe('the key gone after the press: the focus on the first card that stays', () => {
  /** A card as a Threads list draws it: whole with its head, greyed whole, or folded to one line with its Show key. */
  const row = (id: string, drawn: 'whole' | 'greyed' | 'folded') => (drawn === 'folded'
    ? createElement('li', { key: id, className: 'org-thread-folded', 'data-testid': 'org-thread', 'data-thread-id': id }, createElement('button', { 'data-testid': 'org-thread-show', id: `${id}-show` }))
    : createElement('li', { key: id, className: 'org-thread', 'data-testid': 'org-thread', 'data-thread-id': id, ...(drawn === 'greyed' ? { 'data-ack-stay': '' } : {}) }, createElement('button', { 'data-testid': 'org-thread-head', id: `${id}-head` })))
  type Drawn = 'whole' | 'greyed' | 'folded'
  type Stage = ReadonlyArray<readonly [string, Drawn]>
  /**
   * A list drawn stage by stage: its Clear all (while a card is greyed) lets its greyed cards go in the
   * commit of the press, the list drawn as the next stage; `at.go` draws a stage of the test's own (his
   * press greying a card). A card his × greyed folds to its line as it is let go (the new Threads screen's
   * old cards, useAckStay `folds`); a card folded before the press is not greyed and stays.
   */
  function Steps({ stages, at }: { stages: readonly Stage[]; at: { go?: (n: number) => void } }) {
    const [n, setN] = useState(0)
    at.go = setN
    const cards = stages[n]!
    const greyed = cards.filter(([, d]) => d === 'greyed').length
    const clear = greyed ? { n: greyed, run: () => setN(n + 1) } : null
    return createElement('div', { 'data-testid': 'list', id: 'the-list' }, createElement(ThreadListBar, { clear }), ...cards.map(([id, d]) => row(id, d)))
  }
  /** Draws `stages`, then runs `walk` (its presses) with every card in his view, one under the other; returns what took the focus, in order. */
  async function focusIn(stages: readonly Stage[], walk: (press: () => Promise<void>, at: { go?: (n: number) => void }) => Promise<void>): Promise<string[]> {
    const focused: string[] = []
    const proto = dom.HTMLElement.prototype as unknown as { focus: (this: Element) => void; getBoundingClientRect: (this: Element) => unknown }
    const was = { focus: proto.focus, rect: proto.getBoundingClientRect }
    proto.focus = function focus() { focused.push(this.id) }
    proto.getBoundingClientRect = function rect() { const i = Array.from(this.closest('li')?.parentElement?.children ?? []).indexOf(this.closest('li')!); const top = 100 + Math.max(0, i) * 40; return { top, bottom: top + 20, height: 20, left: 0, right: 300, width: 300 } }
    const at: { go?: (n: number) => void } = {}
    try {
      await act(async () => { root.render(createElement(Steps, { stages, at })) })
      await walk(async () => {
        await click(host.querySelector('[data-testid="thread-list-clear"]'))
        expect(host.querySelector('[data-testid="thread-list-clear"]'), 'the key went with the press').toBeNull()
      }, at)
      return focused
    } finally { proto.focus = was.focus; proto.getBoundingClientRect = was.rect }
  }
  const pressIn = (old: 'greyed' | 'folded') => focusIn([
    [['th-old', old], ['th-grey', 'greyed'], ['th-live', 'whole']],
    [['th-old', 'folded'], ['th-live', 'whole']],
  ], (press) => press())

  it('the card his × greyed, folded to its line as the press lets it go, is one he cleared: the card that stays under it takes the focus', async () => {
    expect(await pressIn('greyed')).toEqual(['th-live-head'])
  })

  it('a card folded before the press stays: its Show key takes the focus', async () => {
    expect(await pressIn('folded')).toEqual(['th-old-show'])
  })

  it('two presses in a row: a card the first let go never takes the focus on its folded line after the second', async () => {
    expect(await focusIn([
      [['th-a', 'greyed'], ['th-b', 'whole'], ['th-live', 'whole']],
      [['th-a', 'folded'], ['th-b', 'whole'], ['th-live', 'whole']],
      // He greys th-b, then presses Clear all again while the first press's rule is in force.
      [['th-a', 'folded'], ['th-b', 'greyed'], ['th-live', 'whole']],
      [['th-a', 'folded'], ['th-b', 'folded'], ['th-live', 'whole']],
    ], async (press, at) => {
      await press()
      await act(async () => { at.go!(2) })
      await press()
    })).toEqual(['th-b-head', 'th-live-head'])
  })

  it('every card left is one the press let go, and no key is left in the row: the list itself takes the focus, never the page', async () => {
    expect(await focusIn([[['th-old', 'greyed']], [['th-old', 'folded']]], (press) => press())).toEqual(['the-list'])
    expect(host.querySelector('#the-list')!.getAttribute('tabindex')).toBe('-1')
  })
})

describe('the row\'s place', () => {
  it('with something in it the row is marked as the list\'s bar, the one its root finds', async () => {
    const list = await draw({ clear: { n: 1, run: () => {} } })
    const row = q(list, 'thread-list-bar')!
    expect(row.hasAttribute(LIST_BAR)).toBe(true)
    expect(listBarOf(list)).toBe(row)
  })

  it('where a key may come, the row keeps its room with nothing in it: drawn, empty, not the list\'s bar', async () => {
    const list = await draw({ kept: true }, [card('th-live', false)])
    const row = rowOf(list)!
    expect(row.getAttribute('data-testid')).toBe('thread-list-bar-room')
    expect(q(list, 'thread-list-bar')).toBeNull()
    expect(parts(row).length).toBe(0)
    expect(row.hasAttribute(LIST_BAR)).toBe(false)
    expect(listBarOf(list)).toBeNull()
    expect(list.firstElementChild).toBe(row)
  })

  it('the key comes into that same row and goes from it: the row is never drawn anew, only marked and unmarked', async () => {
    let list = await draw({ kept: true }, [card('th-live', false)])
    const row = rowOf(list)!
    const below = list.children[1]
    list = await draw({ kept: true, clear: { n: 1, run: () => {} } }, [card('th-live', false)])
    expect(q(list, 'thread-list-bar')).toBe(row)
    expect(row.hasAttribute(LIST_BAR)).toBe(true)
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (1)')
    expect(list.children[1]).toBe(below)
    list = await draw({ kept: true }, [card('th-live', false)])
    expect(rowOf(list)).toBe(row)
    expect(q(list, 'thread-list-bar')).toBeNull()
    expect(row.hasAttribute(LIST_BAR)).toBe(false)
    expect(parts(row).length).toBe(0)
  })

  it('the sweep\'s count in a row where Clear all may come: the same row, the list\'s bar, with the keys\' line kept, nothing in it', async () => {
    let list = await draw({ kept: true, sweep: sweepOf() })
    const row = q(list, 'thread-list-bar')!
    expect(row.hasAttribute(LIST_BAR)).toBe(true)
    // The keys' line is there before the key: in a narrow row it is a line of its own (thread-list-bar.css), so the key's coming adds no line.
    expect(parts(row).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-sweep', 'thread-list-bar-keys'])
    expect(q(list, 'thread-list-bar-keys')!.children.length).toBe(0)
    // Nothing unseen stands in for the key: no copy of it out of the accessibility tree.
    expect(row.querySelector('[aria-hidden="true"]')).toBeNull()
    list = await draw({ kept: true, sweep: sweepOf(), clear: { n: 3, run: () => {} } })
    expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-list-clear'])
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (3)')
  })

  it('a row with the sweep\'s count and no key that can come draws no keys\' line', async () => {
    const list = await draw({ sweep: sweepOf() })
    expect(Array.from(q(list, 'thread-list-bar')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-sweep'])
  })
})

describe('more keys of the list', () => {
  it('go in the same slot, after Clear all, so a key that is always there keeps the row\'s right end; a key that is not there (null) takes no place', async () => {
    const more = createElement('button', { key: 'k', type: 'button', 'data-testid': 'another-key' }, 'Another')
    let list = await draw({ clear: { n: 1, run: () => {} } }, [], [more, null])
    expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-list-clear', 'another-key'])
    // A key alone draws the row too, with no Clear all.
    list = await draw({}, [], [more])
    expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['another-key'])
    // Only keys that are not there: no row.
    list = await draw({}, [], [null, false])
    expect(list.innerHTML).toBe('')
  })
})

describe('in a list that greys', () => {
  /** A list under its keeper: `holds`, it holds his presses (threads_ack_stays on: useAckStay provides AckStayDrawnContext). */
  const inList = async (clear: Clear | null, o: { sweep?: unknown; cards?: boolean; holds?: boolean } = {}): Promise<HTMLElement> => {
    const bar = createElement('div', { 'data-testid': 'list' }, createElement(StayListBar, { cards: o.cards ?? false, ...(o.sweep ? { sweep: o.sweep } : {}) } as never))
    const held = o.holds === false ? bar : createElement(AckStayDrawnContext.Provider, { value: () => {} }, bar)
    await act(async () => { root.render(createElement(AckClearContext.Provider, { value: clear }, held)) })
    return host.querySelector('[data-testid="list"]') as HTMLElement
  }

  it('the key is the Clear all the list\'s cards read: the same count, the same run', async () => {
    const run = vi.fn()
    const list = await inList({ n: 4, run })
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (4)')
    await click(q(list, 'thread-list-clear'))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('none provided and no card in the list: no key, and no row without the sweep', async () => {
    expect((await inList(null)).innerHTML).toBe('')
    const list = await inList(null, { sweep: sweepOf() })
    expect(q(list, 'thread-sweep')).not.toBeNull()
    expect(q(list, 'thread-list-clear')).toBeNull()
  })

  it('a list with a card keeps the row\'s room while nothing is greyed', async () => {
    const list = await inList(null, { cards: true })
    const row = rowOf(list)!
    expect(parts(row).length).toBe(0)
    expect(row.hasAttribute(LIST_BAR)).toBe(false)
  })

  it('no room is kept where no Clear all can come: threads_ack_clear off, or a list that does not hold his presses', async () => {
    flags.clear = false
    expect((await inList(null, { cards: true })).innerHTML).toBe('')
    flags.clear = true
    expect((await inList(null, { cards: true, holds: false })).innerHTML).toBe('')
  })
})
