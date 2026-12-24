/**
 * His Clear all (threads_ack_clear) lets go everything that stands greyed in the list when he presses it:
 * his own presses, and a card another's write took out of the list while he looked at it (gone-stay.ts,
 * "Moved to Done by ..."). Such a card is greyed once, by the read that took it: after his Clear all it is
 * not greyed again by a later look at the same read, nor by the read after it that says the same of it
 * (2026-12-24: a card the node had closed stood greyed with its own Clear all key after his Clear all).
 * Through the real useAckStay. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimentalFlags: () => ({}),
  useExperimental: (id: string) => id === 'threads_ack_stays' || id === 'threads_ack_clear',
  experimentalOn: () => false,
}))

const { NO_STAYS, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { useAckStay, useStayClear } = await import('../../web/src/components/org/useAckStay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type Clear = import('../../web/src/components/org/ack-stay-release').StayClear
type Stays = import('../../web/src/components/org/ack-stay').AckStays

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const row = (id: string, title: string, more: object = {}): Thread => ({
  id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }], ...more,
}) as unknown as Thread
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
/** The node closed it as done while he looked at the list. */
const SHED_DONE = row('th-shed00000001', 'shed roof', { updatedAt: iso(1), by: 'agent', closed: { at: iso(1), by: 'agent', reason: 'done' } })

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let given: State
let list: { state: State; greyed: Stays; clear: Clear | null } = { state: undefined as never, greyed: NO_STAYS, clear: null }
const update = vi.fn(async () => true)
const read = (threads: Thread[]): State => ({ threads, error: null, update, split: async () => true, heard: vi.fn() }) as unknown as State
function Probe() { list.clear = useStayClear(); return null }
function One() {
  const l = useAckStay(given, 'node-beds')
  list = { state: l.state, greyed: l.greyed, clear: null }
  return l.provide(createElement(Probe)) as never
}
const draw = (threads: Thread[]) => act(async () => { given = read(threads); root!.render(createElement(One)) })

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis as object, { window: dom.window, document: dom.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root!.unmount() })
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('his Clear all and a card another\'s write took', () => {
  it('lets the card go with his own greyed card, and neither is greyed again', async () => {
    await draw([BEANS, SHED])
    await draw([BEANS, SHED_DONE])
    expect(cardGreyed(list.greyed, SHED.id), 'the card the node closed stays greyed in its place').toBe(true)
    await act(async () => { await list.state.update(BEANS.id, { close: 'acked' }, 'card-1') })
    expect(cardGreyed(list.greyed, BEANS.id)).toBe(true)
    expect(list.clear?.n, 'Clear all names both').toBe(2)
    await act(async () => { list.clear!.run() })
    expect([...list.greyed.stays.keys()], 'nothing is held after his Clear all').toEqual([])
    expect(list.clear, 'and no Clear all key is left').toBeNull()
    // The same read drawn again, and the next read that says the same of the card: it is not greyed anew.
    await act(async () => { root!.render(createElement(One)) })
    await draw([BEANS, { ...SHED_DONE }])
    expect([...list.greyed.stays.keys()], 'a later read of the same close greys nothing').toEqual([])
  })
})
