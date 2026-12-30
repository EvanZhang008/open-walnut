/**
 * A card of a task below on a lead's list that leaves it by a write (web/src/components/org/gone-stay.ts through
 * useAckStay.tsx, experiment threads_ack_stays), with real React on a DOM. Such a card has no row on the list once
 * it left, so its own read says why (stay-row-read.ts). It greys once and leaves with the timer for good; his own act
 * on another device greys nothing; the pointer an old move left under the same id is never the reason; and a
 * card folded to its line does not stay. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** What each card's own read answers. */
const reads = new Map<string, unknown>()
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('../../web/src/api/org-threads', () => ({ fetchOrgThread: async (_node: string, id: string) => reads.get(id) ?? null }))

const { AckTakeBackContext, useAckStay, useCardOpen } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { goneWords } = await import('../../web/src/components/org/gone-stay')
const { withHeldRows } = await import('../../web/src/components/org/stay-row-read')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-23T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
const HEDGE = { task_id: 'task-hedge-0001', title: 'Trim the hedge' }
const row = (id: string, title: string, more: object = {}): Thread => ({
  id, title, state: 'answered', createdAt: iso(-60), updatedAt: iso(-5),
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }], ...more,
}) as unknown as Thread
const BELOW = row('th-hedge0000001', 'hedge', { owner: HEDGE, by: `task:${HEDGE.task_id}` })
const PEAS = row('th-peas00000001', 'pea bed')
const closedBy = (by: string): Thread => ({ ...BELOW, closed: { how: 'acked', at: iso(1), by }, by }) as unknown as Thread

let out: ReturnType<typeof useAckStay> | null = null
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
const folded = new Set<string>()
let takeBack: ((id: string) => void) | null = null
function Card({ id }: { id: string }) { useCardOpen(id, !folded.has(id)); takeBack = useContext(AckTakeBackContext); return null }
function List({ given, drawnOnly }: { given: State; drawnOnly: boolean }) {
  out = useAckStay(given, NODE, { every: true, placeTillInput: true, drawnOnly })
  return out.provide(h('div', null, ...(out.state.threads ?? []).map((t, i) => h(Card, { key: `${t.id} ${i}`, id: t.id })))) as never
}
const update = vi.fn(async () => true)
async function serve(threads: Thread[], drawnOnly = false): Promise<void> {
  await act(async () => { root!.render(h(List, { given: { threads, error: null, update, split: async () => true, heard: () => {} } as unknown as State, drawnOnly })) })
}
const greyed = () => cardGreyed(out!.greyed, BELOW.id)
const drawnIds = () => out!.state.threads!.map((t) => t.id)
const pass = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms) }) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 + 60_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  reads.clear(); folded.clear()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('a card of a task below that left the list', () => {
  it('greyed by his Acknowledge, it leaves with the timer and never greys again', async () => {
    await serve([BELOW, PEAS])
    await act(async () => { await out!.state.update(BELOW.id, { close: 'acked' }, 'card-1') })
    // Acknowledged and not closed: its task still works, so the row read on its own is an open one.
    reads.set(BELOW.id, { ...BELOW, state: 'working', ackedAt: iso(1), by: 'human' })
    const after = [PEAS]
    await serve(after)
    expect(greyed()).toBe(true)
    for (let i = 0; i < 3; i++) {
      await pass(ACK_STAY_MS + 1_000)
      await serve(after)
      expect(greyed(), `after ${i + 1} timers`).toBe(false)
      expect(drawnIds()).toEqual([PEAS.id])
    }
  })

  it('set to working by its task, it says it is no longer in this list, once, then leaves for good', async () => {
    await serve([BELOW, PEAS])
    reads.set(BELOW.id, { ...BELOW, state: 'working', updatedAt: iso(1) })
    const after = [PEAS]
    await serve(after)
    expect(greyed()).toBe(true)
    for (let i = 0; i < 3; i++) {
      await pass(ACK_STAY_MS + 1_000)
      await serve(after)
      expect(greyed(), `after ${i + 1} timers`).toBe(false)
      expect(drawnIds()).toEqual([PEAS.id])
    }
  })

  it('closed by its task, it stays once with the reason its own read gives, then leaves for good', async () => {
    await serve([BELOW, PEAS])
    reads.set(BELOW.id, closedBy(`task:${HEDGE.task_id}`))
    const after = [PEAS]
    await serve(after)
    expect(greyed()).toBe(true)
    expect(out!.greyed.stays.get(BELOW.id)!.gone!.closed?.by, 'its own read is in, with the time of the last write unchanged').toBe(`task:${HEDGE.task_id}`)
    for (let i = 0; i < 3; i++) {
      await pass(ACK_STAY_MS + 1_000)
      await serve(after)
      expect(greyed(), `after ${i + 1} timers`).toBe(false)
      expect(drawnIds()).toEqual([PEAS.id])
    }
  })

  it('its question taken back and snoozed by another task, then taken back by his Unsnooze, it is never out of the list: greyed till the list has its row, then live', async () => {
    // A decision: what a lead's list lists a thread of a task below for.
    const ASKS = { ...BELOW, state: 'needs', needsAt: iso(-5), ask: 'Which side do we trim first?' } as unknown as Thread
    await serve([ASKS, PEAS])
    // Asking him still, it would stay in his sight: only his own snooze puts a question of his aside (thread-view.ts snoozedNow).
    reads.set(BELOW.id, { ...BELOW, state: 'pending', snoozed: { until: iso(4000), at: iso(1), by: 'task:seeds-1' } })
    await serve([PEAS])
    expect(greyed()).toBe(true)
    await act(async () => { takeBack!(BELOW.id) })
    expect(update).toHaveBeenLastCalledWith(BELOW.id, { snooze: '' }, undefined, { owner: HEDGE.task_id })
    expect(drawnIds(), 'the write is taken, the list has no row of it yet').toEqual([PEAS.id, BELOW.id])
    await serve([{ ...ASKS, by: 'human' } as unknown as Thread, PEAS])
    expect(greyed()).toBe(false)
    expect(drawnIds()).toEqual([BELOW.id, PEAS.id])
  })

  it('moved to a task of another lead while it asks him: greyed where it stands with where it went, never live again on this list', async () => {
    const ASKS = { ...BELOW, state: 'needs', needsAt: iso(-5), ask: 'Which side do we trim first?', options: [{ label: 'The left' }] } as unknown as Thread
    const ORCHARD = { task_id: 'task-orchard-001', title: 'Orchard' }
    await serve([ASKS, PEAS])
    // Its own read follows it to where it lives, open and asking.
    reads.set(BELOW.id, { ...ASKS, updatedAt: iso(1), owner: ORCHARD, movedFrom: { task: HEDGE.task_id, title: HEDGE.title, at: iso(1), by: 'task:node-garden' } })
    const after = [PEAS]
    await serve(after)
    for (let i = 0; i < 3; i++) await serve([...after])
    expect(greyed()).toBe(true)
    const gone = out!.greyed.stays.get(BELOW.id)!.gone!
    expect(gone.movedTo).toMatchObject({ task: ORCHARD.task_id, title: 'Orchard' })
    expect(goneWords(gone, { node: { id: NODE, name: 'Garden' } } as never, T0, ASKS)).toContain('Moved to Orchard')
    await pass(ACK_STAY_MS + 1_000)
    await serve(after)
    expect(drawnIds()).toEqual([PEAS.id])
  })

  it('moved after his own press, or with an answer of its new task on it: never a row he can answer on the list it left', () => {
    const ASKS = { ...BELOW, state: 'needs', needsAt: iso(-5), ask: 'Which side do we trim first?' } as unknown as Thread
    const ORCHARD = { task_id: 'task-orchard-001', title: 'Orchard' }
    const read = { ...ASKS, updatedAt: iso(3), owner: ORCHARD } as unknown as Thread
    // His own stay on it: nothing says yet that it is gone.
    const m = { stays: new Map([[BELOW.id, { row: ASKS }]]) } as unknown as Parameters<typeof withHeldRows>[2]
    const drawn = withHeldRows([PEAS], new Map([[BELOW.id, read]]), m)!.find((t) => t.id === BELOW.id)!
    expect(drawn.closed).toMatchObject({ how: 'dropped' })
    expect(drawn.movedTo).toMatchObject({ task: ORCHARD.task_id })
    // Where it was all along: its own row, as read.
    const same = { ...ASKS, updatedAt: iso(3) } as unknown as Thread
    expect(withHeldRows([PEAS], new Map([[BELOW.id, same]]), m)!.at(-1)).toBe(same)
  })

  it('acknowledged by him on another device, it is let go once its own read says so', async () => {
    await serve([BELOW, PEAS])
    reads.set(BELOW.id, closedBy('human'))
    await serve([PEAS])
    expect(greyed()).toBe(false)
    expect(drawnIds()).toEqual([PEAS.id])
  })

  it('the pointer an old move left under its id is not why it left', async () => {
    const pointer = row(BELOW.id, 'hedge', { closed: { how: 'acked', at: iso(-1440), by: 'task:node-garden' }, movedTo: { task: HEDGE.task_id, title: HEDGE.title, at: iso(-1440), by: 'task:node-garden' } })
    await serve([pointer, BELOW, PEAS])
    reads.set(BELOW.id, closedBy(`task:${HEDGE.task_id}`))
    await serve([pointer, PEAS])
    expect(greyed()).toBe(true)
    const { gone } = out!.greyed.stays.get(BELOW.id)!
    expect(gone!.movedTo).toBeUndefined()
    expect(goneWords(gone!, { name: 'Garden lead', node: NODE, tasks: [{ id: HEDGE.task_id, title: HEDGE.title }] }, Date.now())).toMatch(/^Closed by Trim the hedge\./)
    expect(out!.state.threads!.filter((t) => !t.closed).map((t) => t.id), 'drawn once, beside the pointer in the closed list').toEqual([PEAS.id, BELOW.id])
  })

  it('folded to its line it does not stay; open, it does', async () => {
    folded.add(BELOW.id)
    await serve([BELOW, PEAS], true)
    await serve([PEAS], true)
    expect(greyed()).toBe(false)
    folded.clear()
    await serve([{ ...BELOW }, PEAS], true)
    await serve([PEAS], true)
    expect(greyed()).toBe(true)
  })
})
