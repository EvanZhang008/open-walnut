/**
 * His choice on a decision ends the way his Acknowledge does (web/src/components/org/useAckStay.tsx
 * `leave` and `hold`, ack-stay.ts stayChose; experiment threads_ack_stays), with real React on a DOM
 * and the timer on fake clocks: the card is never taken away in the frame of his choice (no card is
 * passed to the store's leave), it greys in place saying what he chose, his own words the server
 * files meanwhile are no news on it, only something newer for him ends the stay early, and it leaves
 * at the list's one timer. With an answer still unread on the card only its decision box greys and
 * the card keeps its place. A typed decision says "Replied"; the card of a task below stays drawn
 * when its row leaves the lead's list. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, DECISION_BOX, boxGreyed, cardGreyed, choseWordOf } = await import('../../web/src/components/org/ack-stay')
const { REPLIED_WORD, choseWord } = await import('../../web/src/components/org/stay-words')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type AckStays = import('../../web/src/components/org/ack-stay').AckStays
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-09T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = 'Plant the basil now'

/** A card waiting on his decision, its earlier question answered and read; `unread`: one more answer he has not read. */
function decision(id: string, unread = false, owner?: string): Thread {
  return {
    id, title: 'When to plant the basil', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10),
    ask: 'Plant the basil now, or wait for warmer nights?', options: [{ id: 'o-now', label: NOW, recommended: true }, { id: 'o-wait', label: 'Wait two weeks' }],
    ...(owner ? { owner } : {}),
    messages: [
      { id: `tm-${id.slice(3, 9)}a1`, at: iso(-40), text: 'Are the seedlings hardened off?', via: 'chat', readAt: iso(-20), answer: { text: 'A week on the porch.', at: iso(-30) } },
      ...(unread ? [{ id: `tm-${id.slice(3, 9)}a2`, at: iso(-15), text: 'Which bed gets them?', via: 'chat', answer: { text: 'The sunny one by the wall.', at: iso(-12) } }] : []),
    ],
  } as unknown as Thread
}
/** `t` as the server files his words: his message added, the thread at work. */
const filed = (t: Thread, words: string, min = 1): Thread => ({ ...t, state: 'working', needsAt: undefined, updatedAt: iso(min), messages: [...t.messages, { id: `tm-his${min}0000000`, at: iso(min), text: words, via: 'chat' }] } as unknown as Thread)
/** The node answered his words: news for him. */
const answered = (t: Thread, min = 3): Thread => ({ ...t, updatedAt: iso(min), messages: t.messages.map((m, i) => (i === t.messages.length - 1 ? { ...m, answer: { text: 'Planted them this morning.', at: iso(min) } } : m)) } as unknown as Thread)

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: { state: State; greyed: AckStays } | null = null
const settle = vi.fn()
const leave = vi.fn(() => settle)

function Harness({ given }: { given: State }) {
  const list = useAckStay(given, 'node-garden')
  out = list
  return list.provide(createElement('div', null)) as never
}
async function draw(threads: Thread[], withLeave = true): Promise<void> {
  const given = { threads, error: null, update: async () => true, split: async () => true, heard: vi.fn(), ...(withLeave ? { leave } : {}) } as unknown as State
  await act(async () => { root!.render(createElement(Harness, { given })) })
}
const drawn = (id: string) => out!.state.threads!.find((t) => t.id === id)
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms) }) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  settle.mockClear()
  leave.mockClear()
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
})

describe('his choice on a decision', () => {
  it('greys the card whole in place when it was the card\'s last waiting thing, says what he chose, and is never taken away in his frame', async () => {
    const t = decision('th-basil0000001')
    await draw([t])
    let done: ((ok: boolean) => void) | undefined
    await act(async () => { done = out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(leave).toHaveBeenCalledWith(t.id, 'choice', NOW, undefined)
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id)).toBe(choseWord(NOW))
    expect(out!.greyed.deadline).toBe(T0 + ACK_STAY_MS)
    // The server files his words: the thread at work, his message on it. No news: the card drawn as at his click.
    await act(async () => { done!(true) })
    await draw([filed(t, NOW)])
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(drawn(t.id)!.state).toBe('needs')
    expect(drawn(t.id)!.messages).toHaveLength(t.messages.length)
    // At the stay's end it leaves, as an acknowledged card does.
    await advance(ACK_STAY_MS)
    expect(out!.greyed.stays.size).toBe(0)
    expect(drawn(t.id)!.state).toBe('working')
  })

  it('ends the stay early only for something newer for him', async () => {
    const t = decision('th-basil0000002')
    await draw([t])
    await act(async () => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    await draw([filed(t, NOW)])
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await draw([answered(filed(t, NOW))])
    expect(cardGreyed(out!.greyed, t.id)).toBe(false)
  })

  it('greys only the decision box, the card kept in place, when another answer on the card is still unread', async () => {
    const t = decision('th-basil0000003', true)
    await draw([t])
    await act(async () => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(leave).toHaveBeenCalledWith(t.id, 'choice', NOW, undefined)
    expect(cardGreyed(out!.greyed, t.id)).toBe(false)
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id, DECISION_BOX)).toBe(choseWord(NOW))
    // Filed at work: the card keeps its group and its decision as he saw it until the timer.
    await draw([filed(t, NOW)])
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(drawn(t.id)!.state).toBe('needs')
    expect(drawn(t.id)!.options).toEqual(t.options)
    await advance(ACK_STAY_MS)
    expect(out!.greyed.stays.size).toBe(0)
  })

  it('a refused choice brings the card back live', async () => {
    const t = decision('th-basil0000004')
    await draw([t])
    let done: ((ok: boolean) => void) | undefined
    await act(async () => { done = out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    await act(async () => { done!(false) })
    expect(out!.greyed.stays.size).toBe(0)
    expect(settle).toHaveBeenCalledWith(false, undefined, undefined)
  })

  it('a decision typed in its field greys the card saying "Replied", also with threads_leave_at_once off (hold)', async () => {
    const t = decision('th-basil0000005')
    await draw([t], false)
    expect(out!.state.leave).toBeUndefined()
    let undo: (() => void) | undefined
    await act(async () => { undo = out!.state.hold!(t.id, 'reply', 'Plant half now, half in two weeks') })
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id)).toBe(REPLIED_WORD)
    await draw([filed(t, 'Plant half now, half in two weeks')], false)
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await act(async () => { undo!() })
    expect(out!.greyed.stays.size).toBe(0)
  })

  it('the card of a task below stays drawn, greyed, when its row leaves the lead\'s list', async () => {
    const t = decision('th-basil0000006', false, 'task-below-1')
    await draw([t])
    await act(async () => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await draw([])
    expect(drawn(t.id)?.state).toBe('needs')
    await advance(ACK_STAY_MS)
    expect(drawn(t.id)).toBeUndefined()
  })

  it('a Follow up or a Snooze through leave is no choice: the card is passed on as before', async () => {
    const t = decision('th-basil0000007')
    await draw([t])
    await act(async () => { out!.state.leave!(t.id, 'follow-up', 'More mulch?', 'card-1') })
    expect(leave).toHaveBeenCalledWith(t.id, 'follow-up', 'More mulch?', 'card-1')
    expect(out!.greyed.stays.size).toBe(0)
  })
})
