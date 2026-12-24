/**
 * A press on one part of a card greys that part alone while anything else on the card is his to read or to decide
 * (web/src/components/org/ack-stay.ts elseWaits, the one question every press asks, answered by the status list:
 * thread-pressed.ts leftOnPress). Played with real React through the list's own hook (useAckStay.tsx heard, hold), with
 * the boxes a card tells its list and without them, as the Time view by conversation draws them. Invented orchard data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => ['threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_reply_is_card', 'threads_card_boxes'].includes(id), experimentalOn: () => false }))

const { useAckStay, AckStayDrawnContext } = await import('../../web/src/components/org/useAckStay')
const { DECISION_BOX, NO_STAYS, boxGreyed, cardGreyed, stayBoxes, stayChose, stayFollowed } = await import('../../web/src/components/org/ack-stay')
const { settleStays } = await import('../../web/src/components/org/ack-stay-draw')
const { leftOnPress } = await import('../../web/src/components/org/thread-pressed')
const { greyedIn } = await import('../../web/src/components/org/ThreadTimeList')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type AckStayList = import('../../web/src/components/org/useAckStay').AckStayList
type DrawnAck = import('../../web/src/components/org/useAckStay').DrawnAck
type Conversation = import('../../web/src/components/org/thread-time-model').Conversation

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PRUNED = 'tm-0b0000000001', WATERED = 'tm-0b0000000002', ID = 'th-0b0000000000'
const answer = (id: string, min: number, text: string, read = false) => ({
  id, at: iso(min - 1), text: 'How is the row?', via: 'chat', req: Number(id.slice(-1)), round: 'A', readsNothing: true,
  replies: [{ id: id.replace('tm-', 'rp-'), name: 'A1', at: iso(min), filedAt: iso(min), kind: 'answer', text, from: 'answer', ...(read ? { acted: { at: iso(-2), how: 'ack' } } : {}) }], ...(read ? { readAt: iso(-2) } : {}), answer: { text, at: iso(min), ...(read ? { readAt: iso(-2) } : {}) },
})
const DECISION = { state: 'needs', needsAt: iso(-10), askId: 'ask-0b1', ask: 'Net the row now?', options: [{ id: 'o-1', label: 'Net it' }, { id: 'o-2', label: 'Leave it' }] }
const row = (messages: unknown[], more: object = {}): Thread => ({ id: ID, title: 'Orchard row', state: 'answered', createdAt: iso(-60), updatedAt: iso(-10), messages, ...more }) as unknown as Thread

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let list: AckStayList | null = null
let told: ((id: string, acks: readonly DrawnAck[] | null) => void) | null = null
function Told() { told = useContext(AckStayDrawnContext); return null }
function Harness({ given }: { given: State }) {
  list = useAckStay(given, 'node-orchard', { every: true })
  return list.provide(createElement(Told, null)) as never
}
const draw = (t: Thread) => act(async () => { root!.render(createElement(Harness, { given: { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as unknown as State })) })
/** The boxes the card draws with an Acknowledge of their own (none told: the Time view). */
const boxes = (...acks: DrawnAck[]) => act(async () => { told!(ID, acks) })
const stays = () => list!.greyed

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.Node = dom.window.Node; g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('his Reply on a message he has read, with something else on the card', () => {
  const reply = () => act(async () => { list!.state.heard(ID, undefined, 'And the next row?', { re: PRUNED, seen: null, key: PRUNED }) })
  it('a decision that stands: the card is not greyed, the decision is his', async () => {
    for (const drawn of [true, false]) {
      await draw(row([answer(PRUNED, -30, 'Pruned.', true)], DECISION))
      if (drawn) await boxes()
      await reply()
      expect(cardGreyed(stays(), ID), `the boxes told: ${drawn}`).toBe(false)
      expect(boxGreyed(stays(), ID, DECISION_BOX)).toBe(false)
    }
  })
  it('nothing else his: the card greys whole, as before', async () => {
    await draw(row([answer(PRUNED, -30, 'Pruned.', true)]))
    await boxes()
    await reply()
    expect(cardGreyed(stays(), ID)).toBe(true)
  })
})

describe('his choice where no boxes are told (the Time view by conversation)', () => {
  const choose = () => act(async () => { list!.state.hold!(ID, 'choice', 'Net it') })
  it('the first post is unread: the decision greys alone', async () => {
    await draw(row([], { ...DECISION, opener: { id: 'op-0b1', text: 'The row was hit by frost, two trees split.', at: iso(-40) } }))
    await choose()
    expect(cardGreyed(stays(), ID)).toBe(false)
    expect(boxGreyed(stays(), ID, DECISION_BOX)).toBe(true)
  })
  it('an answer is unread: the decision greys alone', async () => {
    await draw(row([answer(PRUNED, -30, 'Pruned.')], DECISION))
    await choose()
    expect(cardGreyed(stays(), ID)).toBe(false)
    expect(boxGreyed(stays(), ID, DECISION_BOX)).toBe(true)
  })
  it('only the words the decision was asked in are unread: they are what he answered, and the card greys whole', async () => {
    const asked = { ...answer(PRUNED, -10, 'Pruned. Net the row now?'), req: 1, replies: [{ id: 'rp-0b0000000001', name: 'A1', at: iso(-10), filedAt: iso(-10), kind: 'ask', text: 'Net the row now?', from: 'answer', askId: 'ask-0b1', options: ['Net it', 'Leave it'] }] }
    await draw(row([asked], DECISION))
    await choose()
    expect(cardGreyed(stays(), ID)).toBe(true)
  })
  it('the decision he answered alone is greyed as its own item, the unread one beside it is not', async () => {
    const t = row([answer(PRUNED, -30, 'Pruned.')], DECISION)
    const m = stayChose(NO_STAYS, t, T0, 'Chose Net it', true, 'Net it')
    const item = (kind: string, ack?: DrawnAck) => ({ id: kind, t, b: { kind, ...(ack ? { ack } : {}) } }) as unknown as Conversation
    expect(greyedIn(m, item('decision'))).toBe(true)
    expect(greyedIn(m, item('decision', { id: 'other', at: iso(-1) }))).toBe(true)
    expect(greyedIn(m, item('answer', { id: PRUNED, at: iso(-30) }))).toBe(false)
  })
})

describe('an answer the node wrote anew since he pressed its box is his again', () => {
  const now = row([answer(PRUNED, 5, 'Pruned, and one limb more.'), answer(WATERED, -20, 'Watered.', true), { id: 'tm-0b0000000009', at: iso(6), text: 'And the hedge?', via: 'chat', readsNothing: true }], { updatedAt: iso(6) })
  const was = row([answer(PRUNED, -30, 'Pruned.'), answer(WATERED, -20, 'Watered.', true)])
  it('the status list: a press on the old words reads none of the new ones', () => {
    expect(leftOnPress(now, [{ id: PRUNED, at: iso(-30) }], T0)).toEqual({ status: 'read', his: true })
    expect(leftOnPress(now, [{ id: PRUNED, at: iso(5) }], T0)?.his).toBe(false)
  })
  it('his words from elsewhere then: the card does not grey whole, by his Acknowledge or by his Reply on it', () => {
    for (const m of [stayBoxes(NO_STAYS, was, [PRUNED], T0, false, { [PRUNED]: iso(-30) }), stayFollowed(NO_STAYS, was, PRUNED, T0, true, 'Then mulch it')]) {
      const after = settleStays(m, [now], new Set([ID]), true, new Set(), () => true)
      expect(cardGreyed(after, ID)).toBe(false)
    }
  })
})
