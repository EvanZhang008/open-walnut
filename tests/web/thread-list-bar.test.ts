/**
 * The bar row of a Threads list (web/src/components/org/ThreadListBar.tsx, thread-list-bar-model.ts):
 * the sweep's count at its left (experiment threads_sweep), the list's keys at its right, rendered
 * with real React on a DOM:
 *  - nothing in it draws no row at all; a key alone draws the row with only the keys; the sweep and
 *    the keys share one row, the count first;
 *  - the row holds no Clear all, whatever is greyed in the list and whatever threads_ack_clear says
 *    (Clear all is the greyed card's own key: stay-label.tsx), and keeps no room for one;
 *  - with something in it the row is the list's bar, the one its root finds.
 * The model's rules are tests/web/thread-list-bar-model.test.ts. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
/** Every switch is on but the lighter card's, on in the tests of its own bar. */
const light = vi.hoisted(() => ({ on: false }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id !== 'threads_light_card' || light.on, experimentalOn: () => true, experimentOnAt: () => undefined }))
vi.mock('../../web/src/api/org-threads-sweep', () => ({ startThreadSweep: async () => null, fetchSweepOlder: async () => ({ since: null, node: 0, all: 0 }), ackSweepOlder: async () => ({ batch: 'sb-1', cards: 0, answers: 0 }), undoSweepOlder: async () => ({ cards: 0, answers: 0 }) }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useMenuPlacement', () => ({ useMenuPlacement: () => null, menuPlacementStyle: () => ({}) }))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))

const { ThreadListBar } = await import('../../web/src/components/org/ThreadListBar')
const { BAR_ROW } = await import('../../web/src/components/org/thread-list-bar-model')
const { LIST_BAR, listBarOf } = await import('../../web/src/components/org/thread-focus')

/** The sweep as its hook hands it to the bar: the count's key, nothing under it. */
const sweepOf = (more: Record<string, unknown> = {}) => ({ on: true, node: 'task-garden', words: { key: '3 need you', said: null }, older: 0, day: 'Dec 14', note: null, refused: null, back: () => {}, dismissRefused: () => {}, next: () => {}, rootProps: {}, ...more })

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

/** A list with the bar row first and `cards` after it, as a Threads list draws them; `keys`: the list's keys, the row's children. */
async function draw(bar: Record<string, unknown>, cards: ReactNode[] = [], keys: ReactNode[] = []): Promise<HTMLElement> {
  await act(async () => { root.render(createElement('div', { 'data-testid': 'list' }, createElement(ThreadListBar, bar as never, ...keys), ...cards)) })
  return host.querySelector('[data-testid="list"]') as HTMLElement
}
const q = (list: HTMLElement, id: string) => list.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const card = (id: string, greyed: boolean) => createElement('div', { key: id, className: 'org-thread', 'data-testid': 'org-thread', 'data-thread-id': id, ...(greyed ? { 'data-ack-stay': '' } : {}) })
const key = (id: string) => createElement('button', { key: id, type: 'button', 'data-testid': id }, id)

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

  it('only a key: the row holds the keys and nothing of the sweep', async () => {
    const list = await draw({}, [], [key('a-key')])
    const row = q(list, 'thread-list-bar')!
    expect(row.className).toBe(BAR_ROW)
    expect(row.children.length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-list-bar-keys'))
    expect(q(list, 'thread-sweep')).toBeNull()
  })

  it('only the sweep: the row holds the count and no line of keys', async () => {
    const list = await draw({ sweep: sweepOf() })
    const row = q(list, 'thread-list-bar')!
    expect(row.children.length).toBe(1)
    expect(row.firstElementChild).toBe(q(list, 'thread-sweep'))
    expect(q(list, 'thread-list-bar-keys')).toBeNull()
  })

  it('the sweep and the keys: one row, the count first and the keys after it, in the order they are given', async () => {
    const list = await draw({ sweep: sweepOf() }, [], [key('first-key'), null, key('second-key')])
    expect(list.querySelectorAll('[data-testid="thread-list-bar"]').length).toBe(1)
    const row = q(list, 'thread-list-bar')!
    expect(Array.from(row.children).map((c) => c.getAttribute('data-testid'))).toEqual(['thread-sweep', 'thread-list-bar-keys'])
    expect(q(list, 'thread-sweep-key')!.textContent).toBe('3 need you')
    expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['first-key', 'second-key'])
  })

  it('over lighter cards the count is two keys, with the key of the narrow row in its place among the keys', async () => {
    light.on = true
    try {
      const t = (id: string, state: string, more: Record<string, unknown>) => ({ id, title: id, state, createdAt: '2026-12-14T09:00:00.000Z', updatedAt: '2026-12-14T09:05:00.000Z', messages: [], ...more })
      const answer = (id: string) => ({ id, at: '2026-12-14T09:00:00.000Z', text: `Is ${id} sown?`, via: 'chat', readsNothing: true, answer: { text: `Yes, ${id} is sown.`, at: '2026-12-14T09:05:00.000Z', part: true } })
      const rows = [t('th-beds', 'answered', { messages: [answer('one'), answer('two')] }), t('th-heater', 'needs', { messages: [{ id: 'plan', at: '2026-12-14T09:00:00.000Z', text: 'Plan the heater.', via: 'chat', readsNothing: true }], ask: 'Gas or electric?', askId: 'ask-heater', reply: 'Gas or electric?', replyAt: '2026-12-14T09:05:00.000Z', replyIs: 'reply', needsAt: '2026-12-14T09:05:00.000Z' })]
      const count = { needs: ['th-beds', 'th-heater'], decisions: ['th-heater'], recent: ['th-beds'], older: [] }
      const sweep = sweepOf({ light: { sweep: { count }, rows, stays: new Map(), now: Date.parse('2026-12-14T12:00:00.000Z'), root: { current: null }, go: () => {} } })
      const list = await draw({ sweep, line: 'the way', lineKey: key('way-key') }, [], [key('first-key'), key('second-key')])
      expect(q(list, 'thread-sweep-key')).toBeNull()
      expect([q(list, 'thread-sweep-decide')!, q(list, 'thread-sweep-ack')!].map((k) => k.getAttribute('aria-label')!.split(':')[0])).toEqual(['1 to decide', '2 to acknowledge'])
      expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['first-key', 'way-key', 'second-key'])
      // Its room is there from the start, with nothing to clear nothing is drawn in it.
      const none = await draw({ sweep: sweepOf({ light: { sweep: { count: { needs: [], decisions: [], recent: [], older: [] } }, rows, stays: new Map(), now: 0, root: { current: null }, go: () => {} } }) }, [], [])
      expect(q(none, 'thread-sweep-said')!.textContent).toBe('Nothing needs you')
      expect(q(none, 'thread-sweep-ack')!.hasAttribute('data-seat'), 'a key that had some keeps its seat while he looks').toBe(true)
    } finally { light.on = false }
  })

  it('only keys that are not there (null, false): no row', async () => {
    expect((await draw({}, [], [null, false])).innerHTML).toBe('')
  })
})

describe('Clear all is no key of the row', () => {
  it('greyed cards in the list bring no key and no room: with nothing else in it there is no row', async () => {
    const list = await draw({}, [card('th-a', true), card('th-b', false)])
    expect(list.querySelector(`.${BAR_ROW}`)).toBeNull()
    expect(q(list, 'thread-list-clear')).toBeNull()
    expect(q(list, 'thread-list-bar-room')).toBeNull()
  })

  it('with the sweep and a key the row holds them and nothing else, greyed cards or not', async () => {
    const list = await draw({ sweep: sweepOf() }, [card('th-a', true)], [key('a-key')])
    expect(q(list, 'thread-list-clear')).toBeNull()
    expect(Array.from(q(list, 'thread-list-bar-keys')!.children).map((c) => c.getAttribute('data-testid'))).toEqual(['a-key'])
    expect(q(list, 'thread-list-bar')!.textContent).not.toContain('Clear all')
  })

  it('the row takes no prop for it: the component reads the sweep and its keys', async () => {
    const list = await draw({ clear: { n: 2, run: () => {} }, kept: true })
    expect(list.innerHTML).toBe('')
  })
})

describe('the row\'s place', () => {
  it('with something in it the row is marked as the list\'s bar, the one its root finds', async () => {
    const list = await draw({}, [], [key('a-key')])
    const row = q(list, 'thread-list-bar')!
    expect(row.hasAttribute(LIST_BAR)).toBe(true)
    expect(listBarOf(list)).toBe(row)
  })

  it('the row carries no mark for the kind of key it holds: every key keeps its drawing by its family\'s rule', async () => {
    expect(q(await draw({}, [], [key('a-key')]), 'thread-list-bar')!.hasAttribute('data-segmented')).toBe(false)
  })
})
