/**
 * The bar row of a Threads list (web/src/components/org/ThreadListBar.tsx, thread-list-bar-model.ts):
 * the sweep's count at its left (experiment threads_sweep), the list's keys at its right, "Clear all
 * (n)" first of them (experiment threads_ack_clear), rendered with real React on a DOM:
 *  - nothing in it draws no row at all; a key alone draws the row with only the key; the sweep and
 *    the key share one row;
 *  - the key's count is the list's own Clear all's (`clear.n`), its name the stay's own, and a press
 *    calls that same `run` once, from the first greyed card of the bar's own list;
 *  - a row that does not stay at the top is not marked as the list's bar;
 *  - in a list that greys, the key is the one its cards read (AckClearContext).
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: () => true, experimentalOn: () => true, experimentOnAt: () => undefined }))
vi.mock('../../web/src/api/org-threads-sweep', () => ({ startThreadSweep: async () => null, fetchSweepOlder: async () => ({ since: null, node: 0, all: 0 }), ackSweepOlder: async () => ({ batch: 'sb-1', cards: 0, answers: 0 }), undoSweepOlder: async () => ({ cards: 0, answers: 0 }) }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useMenuPlacement', () => ({ useMenuPlacement: () => null, menuPlacementStyle: () => ({}) }))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))

const { ThreadListBar, StayListBar } = await import('../../web/src/components/org/ThreadListBar')
const { barDrawn, clearFrom, clearKeyWords, BAR_ROW } = await import('../../web/src/components/org/thread-list-bar-model')
const { AckClearContext } = await import('../../web/src/components/org/useAckStay')
const { LIST_BAR, listBarOf } = await import('../../web/src/components/org/thread-focus')
const { CLEAR_ALL_WORD, clearAllName } = await import('../../web/src/components/org/stay-words')

type Clear = { n: number; run: (from?: HTMLElement) => void }

/** The sweep as its hook hands it to the bar: the count's key, nothing under it. */
const sweepOf = (more: Record<string, unknown> = {}) => ({ on: true, node: 'task-garden', words: { key: '3 to acknowledge', said: null, aside: null }, older: 0, day: 'Dec 14', note: null, refused: null, back: () => {}, dismissRefused: () => {}, next: () => {}, rootProps: {}, ...more })

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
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
const click = async (el: Element | null) => { await act(async () => { el!.dispatchEvent(new dom.window.Event('click', { bubbles: true })) }) }
const card = (id: string, greyed: boolean) => createElement('div', { key: id, className: 'org-thread', 'data-thread-id': id, ...(greyed ? { 'data-ack-stay': '' } : {}) }, `Card ${id}`)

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
    expect(row.children.length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-list-bar-keys'))
    expect(q(list, 'thread-sweep')).toBeNull()
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (2)')
  })

  it('only the sweep: the row holds the count and no slot of keys', async () => {
    const list = await draw({ sweep: sweepOf() })
    const row = q(list, 'thread-list-bar')!
    expect(row.children.length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-sweep'))
    expect(q(list, 'thread-list-bar-keys')).toBeNull()
    expect(q(list, 'thread-list-clear')).toBeNull()
  })

  it('the sweep and the key: one row, the count first and the keys after it', async () => {
    const list = await draw({ sweep: sweepOf(), clear: { n: 1, run: () => {} } })
    expect(list.querySelectorAll('[data-testid="thread-list-bar"]').length).toBe(1)
    const row = q(list, 'thread-list-bar')!
    expect(Array.from(row.children).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-sweep', 'thread-list-bar-keys'])
    expect(q(list, 'thread-sweep-key')!.textContent).toBe('3 to acknowledge')
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (1)')
  })

  it('the key goes with the last greyed card, and the row with it when it held nothing else', async () => {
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

  it('a press calls clear.run once, from the first greyed card of the bar\'s own list', async () => {
    const run = vi.fn()
    const list = await draw({ clear: { n: 2, run } }, [card('th-live', false), card('th-grey-1', true), card('th-grey-2', true)])
    await click(q(list, 'thread-list-clear'))
    expect(run).toHaveBeenCalledTimes(1)
    expect((run.mock.calls[0]![0] as HTMLElement).dataset.threadId).toBe('th-grey-1')
  })

  it('a greyed box of a card that stays is where it starts from too', async () => {
    const run = vi.fn()
    const boxed = createElement('div', { key: 'c', className: 'org-thread', 'data-thread-id': 'th-box' }, createElement('div', { 'data-ack-id': 'tm-1', 'data-ack-stay-box': '' }, 'A box'))
    const list = await draw({ clear: { n: 1, run } }, [boxed])
    await click(q(list, 'thread-list-clear'))
    expect((run.mock.calls[0]![0] as HTMLElement).getAttribute('data-ack-id')).toBe('tm-1')
  })

  it('with no greyed card drawn in its list the press is given the key itself', async () => {
    const run = vi.fn()
    const list = await draw({ clear: { n: 1, run } }, [card('th-live', false)])
    const key = q(list, 'thread-list-clear')!
    await click(key)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]![0]).toBe(key)
  })

  it('a greyed card of another list is never where it starts from', () => {
    const d = parseHTML(`<!doctype html><html><body>
      <div id="other"><div class="org-thread" data-ack-stay id="other-card"></div></div>
      <div id="list"><div class="${BAR_ROW}"><div><button id="key"></button></div></div><div class="org-thread" data-ack-stay id="own-card"></div></div>
      <div id="bare"><div class="${BAR_ROW}"><button id="bare-key"></button></div></div>
    </body></html>`).document
    const el = (id: string) => d.getElementById(id) as unknown as HTMLElement
    expect(clearFrom(el('key')).id).toBe('own-card')
    expect(clearFrom(el('bare-key')).id).toBe('bare-key')
  })
})

describe('the row\'s place', () => {
  it('the row of a Threads list is marked as the list\'s bar, the one its root finds', async () => {
    const list = await draw({ clear: { n: 1, run: () => {} } })
    const row = q(list, 'thread-list-bar')!
    expect(row.hasAttribute(LIST_BAR)).toBe(true)
    expect(listBarOf(list)).toBe(row)
  })

  it('a row that does not stay at the top (the new Threads screen) is not marked: it covers nothing', async () => {
    const list = await draw({ clear: { n: 1, run: () => {} }, sticky: false })
    const row = q(list, 'thread-list-bar')!
    expect(row.hasAttribute(LIST_BAR)).toBe(false)
    expect(listBarOf(list)).toBeNull()
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (1)')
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
  const inList = async (clear: Clear | null, sweep?: unknown): Promise<HTMLElement> => {
    await act(async () => { root.render(createElement(AckClearContext.Provider, { value: clear }, createElement('div', { 'data-testid': 'list' }, createElement(StayListBar, (sweep ? { sweep } : {}) as never)))) })
    return host.querySelector('[data-testid="list"]') as HTMLElement
  }

  it('the key is the Clear all the list\'s cards read: the same count, the same run', async () => {
    const run = vi.fn()
    const list = await inList({ n: 4, run })
    expect(q(list, 'thread-list-clear')!.textContent).toBe('Clear all (4)')
    await click(q(list, 'thread-list-clear'))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('none provided (the switch off, or nothing greyed): no key, and no row without the sweep', async () => {
    expect((await inList(null)).innerHTML).toBe('')
    const list = await inList(null, sweepOf())
    expect(q(list, 'thread-sweep')).not.toBeNull()
    expect(q(list, 'thread-list-clear')).toBeNull()
  })
})

describe('the row\'s model', () => {
  it('is drawn for the sweep, for a key, for both; never for neither', () => {
    expect(barDrawn(false, 0)).toBe(false)
    expect(barDrawn(true, 0)).toBe(true)
    expect(barDrawn(false, 1)).toBe(true)
    expect(barDrawn(true, 2)).toBe(true)
  })

  it('the key\'s words are the stay\'s word and the number', () => {
    expect(clearKeyWords(1)).toBe('Clear all (1)')
    expect(clearKeyWords(12)).toBe('Clear all (12)')
  })
})
