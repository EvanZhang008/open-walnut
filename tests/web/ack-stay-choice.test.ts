/**
 * His choice on a decision ends the way his Acknowledge does (web/src/components/org/useAckStay.tsx
 * `leave` and `hold`, ack-stay.ts stayChose; experiment threads_ack_stays), with real React on a DOM
 * and the timer on fake clocks: the card is never taken away in the frame of his choice (no card is
 * passed to the store's leave), it greys in place saying what he chose, his own words the server
 * files meanwhile are no news on it, only something newer for him ends the stay early, and it leaves
 * at the list's one timer. His choice or reply on the thread's own decision greys the whole card; his
 * answer to a letter, a Board choice or a held ask (`answer`) greys only the decision box while another
 * box still waits for him (review M1). A typed decision says "Replied"; the card of a task below stays
 * drawn when its row leaves the lead's list. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { pageFrames, pressed } from './page-frames'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { AckStayDrawnContext, useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, DECISION_BOX, NO_STAYS, answerStood, boxGreyed, cardGreyed, choseWordOf, stayChose } = await import('../../web/src/components/org/ack-stay')
const { ACK_WORD, REPLIED_WORD, choseWord } = await import('../../web/src/components/org/stay-words')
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

/** A card drawn as boxes: it tells its list the boxes it draws with their own Acknowledge (thread-card-boxes.tsx). */
type Acks = Record<string, Array<{ id: string; at: string }>>
function Boxes({ acks }: { acks: Acks }) {
  const note = useContext(AckStayDrawnContext)
  useLayoutEffect(() => { for (const [id, a] of Object.entries(acks)) note?.(id, a) }, [note, acks])
  return null
}
function Harness({ given, acks }: { given: State; acks: Acks }) {
  const list = useAckStay(given, 'node-garden')
  out = list
  return list.provide(createElement('div', null, createElement(Boxes, { acks }))) as never
}
async function draw(threads: Thread[], withLeave = true, acks: Acks = {}): Promise<void> {
  const given = { threads, error: null, update: async () => true, split: async () => true, heard: vi.fn(), ...(withLeave ? { leave } : {}) } as unknown as State
  await act(async () => { root!.render(createElement(Harness, { given, acks })) })
}
/** `t` as the server files his choice: his words added, the answers before them read, the thread at work, its options gone. */
const filedRead = (t: Thread, words: string, min = 1): Thread => {
  const f = filed(t, words, min)
  const { options: _o, ...rest } = f as Thread & { options?: unknown }
  return { ...rest, messages: f.messages.map((m) => (m.answer && !m.readAt ? { ...m, readAt: iso(min) } : m)) } as unknown as Thread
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
  pageFrames(g)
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
    await pressed(() => { done = out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(leave).toHaveBeenCalledWith(t.id, 'choice', NOW, undefined, undefined, undefined)
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id)).toBe(choseWord(NOW))
    expect(out!.greyed.deadline).toBe(T0 + ACK_STAY_MS)
    // The server files his words: the thread at work, his message on it. No news: the card drawn as at his click.
    await pressed(() => { done!(true) })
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
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    await draw([filed(t, NOW)])
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await draw([answered(filed(t, NOW))])
    expect(cardGreyed(out!.greyed, t.id)).toBe(false)
  })

  it('greys the decision box alone when another answer on the card is still unread: the whole card greys only when nothing else on it is unread (2026-12-24)', async () => {
    const t = decision('th-basil0000003', true)
    await draw([t])
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1')(true, undefined) })
    expect(leave, 'his choice names no other box: the server reads the decision alone').toHaveBeenCalledWith(t.id, 'choice', NOW, undefined, undefined, undefined)
    expect(cardGreyed(out!.greyed, t.id), 'never the whole card').toBe(false)
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id, DECISION_BOX)).toBe(choseWord(NOW))
    // Filed at work: the card keeps its group and its decision as he saw it until the timer.
    await draw([filed(t, NOW)])
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(cardGreyed(out!.greyed, t.id)).toBe(false)
    expect(drawn(t.id)!.state).toBe('needs')
    expect(drawn(t.id)!.options).toEqual(t.options)
    await advance(ACK_STAY_MS)
    expect(out!.greyed.stays.size).toBe(0)
  })

  it('his answer to a letter with another box still unread greys only the decision box: the other box keeps its Acknowledge (review M1)', async () => {
    const t = decision('th-basil0000015', true)
    const box = { id: t.messages[1]!.id, at: iso(-12) }
    await draw([t], false, { [t.id]: [box] })
    let done: ((ok?: boolean) => void) | undefined
    await pressed(() => { done = out!.state.hold!(t.id, 'answer', 'Wait two weeks') })
    expect(cardGreyed(out!.greyed, t.id), 'never the whole card').toBe(false)
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX), 'the letter box greyed').toBe(true)
    expect(choseWordOf(out!.greyed, t.id, DECISION_BOX)).toBe(choseWord('Wait two weeks'))
    expect(boxGreyed(out!.greyed, t.id, box.id), 'the unread box still his, its Acknowledge live').toBe(false)
    await pressed(() => { done!(true) })
    // His Acknowledge on that box, during the stay, greys it too: the card is his to read.
    await pressed(() => out!.state.update(t.id, { ack_answers: [box] }, 'card-1', { box: box.id }))
    expect(boxGreyed(out!.greyed, t.id, box.id)).toBe(true)
    await advance(ACK_STAY_MS)
    // Nothing else waiting: his answer greys the whole card, as before.
    const u = decision('th-basil0000016')
    await draw([u], false, { [u.id]: [] })
    await pressed(() => { out!.state.hold!(u.id, 'answer', 'Wait two weeks') })
    expect(cardGreyed(out!.greyed, u.id)).toBe(true)
    // A typed reply on the thread's own decision of a card with an unread box follows the same rule (2026-12-24).
    await advance(ACK_STAY_MS)
    const v = decision('th-basil0000017', true)
    await draw([v], false, { [v.id]: [{ id: v.messages[1]!.id, at: iso(-12) }] })
    await pressed(() => { out!.state.hold!(v.id, 'reply', 'Plant half now') })
    expect(cardGreyed(out!.greyed, v.id)).toBe(false)
    expect(boxGreyed(out!.greyed, v.id, DECISION_BOX)).toBe(true)
    expect(boxGreyed(out!.greyed, v.id, v.messages[1]!.id), 'the unread box still his').toBe(false)
  })

  it('a refused choice brings the card back live', async () => {
    const t = decision('th-basil0000004')
    await draw([t])
    let done: ((ok: boolean) => void) | undefined
    await pressed(() => { done = out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    await pressed(() => { done!(false) })
    expect(out!.greyed.stays.size).toBe(0)
    expect(settle).toHaveBeenCalledWith(false, undefined, undefined)
  })

  it('what the card goes on saying once he writes on it again is his answer to its decision, and nothing where he only acknowledged it', () => {
    const t = decision('th-basil0000015')
    for (const [word, stands] of [[choseWord(NOW), choseWord(NOW)], [REPLIED_WORD, REPLIED_WORD], [ACK_WORD, undefined]] as const) for (const owed of [false, true]) {
      expect(answerStood(stayChose(NO_STAYS, t, T0, word, owed, NOW).stays.get(t.id))).toBe(stands)
    }
    expect(answerStood(undefined)).toBeUndefined()
  })

  it('a decision typed in its field greys the card saying "Replied", also with threads_leave_at_once off (hold)', async () => {
    const t = decision('th-basil0000005')
    await draw([t], false)
    expect(out!.state.leave).toBeUndefined()
    let undo: (() => void) | undefined
    await pressed(() => { undo = out!.state.hold!(t.id, 'reply', 'Plant half now, half in two weeks') })
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(choseWordOf(out!.greyed, t.id)).toBe(REPLIED_WORD)
    await draw([filed(t, 'Plant half now, half in two weeks')], false)
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await pressed(() => { undo!() })
    expect(out!.greyed.stays.size).toBe(0)
  })

  it('the card of a task below stays drawn, greyed, when its row leaves the lead\'s list', async () => {
    const t = decision('th-basil0000006', false, 'task-below-1')
    await draw([t])
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1')(true, undefined) })
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    await draw([])
    expect(drawn(t.id)?.state).toBe('needs')
    await advance(ACK_STAY_MS)
    expect(drawn(t.id)).toBeUndefined()
  })

  it('a card of a task below with an answer still unread greys its decision box and stays drawn as at his press when its row leaves the lead\'s list', async () => {
    const t = decision('th-basil0000008', true, 'task-below-1')
    await draw([t])
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1')(true, undefined) })
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(cardGreyed(out!.greyed, t.id), 'the answer is still his to read').toBe(false)
    // His words filed on the task below: the lead's list holds the thread no more.
    await draw([])
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX), 'the box still greyed').toBe(true)
    expect(drawn(t.id), 'its card still drawn as at his press').toEqual(t)
    await advance(ACK_STAY_MS)
    expect(drawn(t.id)).toBeUndefined()
  })

  it('a card held by his choice is drawn from its live row as at his press: his words left out, the answers his words read unread, its state and options kept', async () => {
    for (const owner of [undefined, 'task-below-1']) {
      const t = decision(owner ? 'th-basil0000009' : 'th-basil0000010', true, owner)
      await draw([t])
      await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
      await draw([filedRead(t, NOW)])
      expect(boxGreyed(out!.greyed, t.id, DECISION_BOX), `${owner ?? 'own'}: the decision box greyed`).toBe(true)
      expect(drawn(t.id), `${owner ?? 'own'}: drawn as at his press`).toEqual(t)
      // His row with another id, and the old one gone (a thread of a task below filed anew): the old card stays as at his press.
      await draw([{ ...filedRead(t, NOW), id: `${t.id.slice(0, 12)}new` } as Thread])
      expect(drawn(t.id), `${owner ?? 'own'}: still drawn when its id changed`).toEqual(t)
      await advance(ACK_STAY_MS)
    }
  })

  it('greys the decision box alone while a drawn Acknowledge or the status list says something is left, and the whole card when neither does', async () => {
    // Its answers all read on the row, but a node update box on the card still carries its Acknowledge: it stays his to read.
    const t = decision('th-basil0000011')
    await draw([t], true, { [t.id]: [{ id: 'description', at: iso(-11) }] })
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(cardGreyed(out!.greyed, t.id), 'not the whole card: a live Acknowledge is left in it').toBe(false)
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    await advance(ACK_STAY_MS)
    // The status list says an answer is unread, though the card noted no key of it: never greyed over (2026-12-25, a whole card greyed with an update unread on it).
    const u = decision('th-basil0000012', true)
    await draw([u], true, { [u.id]: [] })
    await pressed(() => { out!.state.leave!(u.id, 'choice', NOW, 'card-1') })
    expect(cardGreyed(out!.greyed, u.id)).toBe(false)
    expect(boxGreyed(out!.greyed, u.id, DECISION_BOX)).toBe(true)
    await advance(ACK_STAY_MS)
    const w = decision('th-basil0000018')
    await draw([w], true, { [w.id]: [] })
    await pressed(() => { out!.state.leave!(w.id, 'choice', NOW, 'card-1') })
    expect(cardGreyed(out!.greyed, w.id)).toBe(true)
    expect(choseWordOf(out!.greyed, w.id)).toBe(choseWord(NOW))
  })

  it('a card greyed whole by his choice stays so when the list holds it out of his view and then lists it again, nothing newer for him on it', async () => {
    const t = decision('th-basil0000014', false, 'task-below-1')
    await draw([t])
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    await draw([filed(t, NOW)])
    await draw([{ ...filed(t, NOW), state: 'answered' } as Thread])
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
    expect(drawn(t.id)).toEqual(t)
  })

  it('a box he greyed before his choice counts as no box waiting for him', async () => {
    const t = decision('th-basil0000013', true)
    const box = { id: t.messages[1]!.id, at: iso(-12) }
    await draw([t], true, { [t.id]: [box] })
    await pressed(() => out!.state.update(t.id, { ack_answers: [box] }, 'card-1', { box: box.id }))
    expect(boxGreyed(out!.greyed, t.id, box.id)).toBe(true)
    await pressed(() => { out!.state.leave!(t.id, 'choice', NOW, 'card-1') })
    expect(cardGreyed(out!.greyed, t.id)).toBe(true)
  })

  it('a Follow up or a Snooze through leave is no choice: the card is passed on as before', async () => {
    const t = decision('th-basil0000007')
    await draw([t])
    await pressed(() => { out!.state.leave!(t.id, 'follow-up', 'More mulch?', 'card-1') })
    expect(leave).toHaveBeenCalledWith(t.id, 'follow-up', 'More mulch?', 'card-1', undefined, undefined)
    expect(out!.greyed.stays.size).toBe(0)
  })
})
