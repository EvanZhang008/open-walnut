/**
 * A press the list holds greyed in place for the stay (web/src/components/org/useAckStay.tsx `hold`,
 * reached by the card's leave.words with threads_leave_at_once on or off) takes the card nowhere, so it
 * is no leave of his (leave-motion-parts.ts heldNoLeave). The old list, 2026-12-10: news moved a card he
 * had followed up to another group within the own-leave window; its leave was read as his, so no greyed
 * copy stayed in the old place (leave-motion-stay.ts staysForMove), only a one-line "Moved to" note, the
 * cards below rising. A press no list holds stays his. Real React on a DOM; invented garden data.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { leftByHimAt, noteOwnLeave } = await import('../../web/src/components/org/leave-motion-parts')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const row = (id: string): Thread => ({
  id, title: 'The bean poles', titled: true, state: 'answered', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:30:00.000Z',
  messages: [{ id: `tm-${id.slice(3, 11)}`, at: '2026-12-10T08:10:00.000Z', text: 'Are the poles in?', via: 'chat', readAt: '2026-12-10T08:40:00.000Z', answer: { text: 'All twelve are in.', at: '2026-12-10T08:30:00.000Z', readAt: '2026-12-10T08:40:00.000Z' } }],
} as unknown as Thread)

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let list: State | null = null

function Harness({ given, every }: { given: State; every: boolean }) {
  const out = useAckStay(given, 'node-garden', { every })
  list = out.state
  return out.provide(null) as never
}

async function draw(t: Thread, every: boolean): Promise<State> {
  const given = { threads: [t], error: null, update: async () => true, split: async () => true, heard: vi.fn() } as unknown as State
  await act(async () => { root!.render(createElement(Harness, { given, every })) })
  return list!
}

beforeAll(() => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

describe('a press the list holds for the stay is no leave of his', () => {
  it('his Follow up held greyed in place on a list that holds every press: a move of the card meanwhile is not his', async () => {
    root = createRoot(document.getElementById('root')!) as never
    const t = row('th-0000bean0001')
    const state = await draw(t, true)
    noteOwnLeave(t.id, true)
    let undo: (() => void) | undefined
    await act(async () => { undo = state.hold!(t.id, 'follow-up', 'Tie them at the top?') })
    expect(undo, 'held').toBeTypeOf('function')
    expect(leftByHimAt([t.id])).toBeNull()
  })

  it('a Follow up no list holds (a list that does not hold every press): its leave stays his', async () => {
    root = createRoot(document.getElementById('root')!) as never
    const t = row('th-0000bean0002')
    const state = await draw(t, false)
    noteOwnLeave(t.id, true)
    let undo: (() => void) | undefined
    await act(async () => { undo = state.hold!(t.id, 'follow-up', 'Tie them at the top?') })
    expect(undo, 'not held').toBeUndefined()
    expect(leftByHimAt([t.id])).not.toBeNull()
  })
})
