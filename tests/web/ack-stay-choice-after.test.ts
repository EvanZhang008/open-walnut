/**
 * His choice on a decision holds the card as it stood at his choice for the whole stay
 * (web/src/components/org/ack-stay.ts stayChose; experiment threads_ack_stays), also when he presses
 * another box of it before or after the choice, and when the choice is refused (review r1 of
 * 2026-12-09, M1 to M3): his Acknowledge of the card's last other box after the choice, the server's
 * answer landed, keeps the card drawn as at his choice and saying what he chose; a choice after an
 * earlier box press holds the card as at the choice; a refused choice puts the stay back as it was
 * before it. The card's state word says what the stay says (ThreadState): the group's word while a
 * box on it still waits for him, "Chose" once none does, and the group's word again after an Undo of
 * one (headWordOf). Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext, useEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays' || id === 'threads_answer_before_ask', experimentalOn: () => false }))

const { AckStayDrawnContext, AckStayDrawnOfContext, useAckStay } = await import('../../web/src/components/org/useAckStay')
// A card's parts read the list's store of its greyed set (ack-stay-store.tsx), here one fixed set.
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { ThreadState } = await import('../../web/src/components/org/ThreadState')
const { DECISION_BOX, NO_STAYS, boxGreyed, boxPressAnswered, cardGreyed, choseWordOf, headWordOf, pressFiled, refuseChoice, stayBoxes, stayChose, stayLastBox, undoStay } = await import('../../web/src/components/org/ack-stay')
const { drawStays, settleStays } = await import('../../web/src/components/org/ack-stay-draw')
const { choseWord, stateWordOf } = await import('../../web/src/components/org/stay-words')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type AckStays = import('../../web/src/components/org/ack-stay').AckStays
type Thread = import('../../web/src/api/org-threads').OrgThread
const fixedStore = (m: AckStays) => ({ get: () => m, subscribe: () => () => {} })

const T0 = Date.parse('2026-12-09T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = 'Plant the basil now'
const WORD = choseWord(NOW)

/** A card waiting on his decision, its first answer read, a second answer he has not read (its own box). */
function decision(id: string, owner?: string): Thread {
  return {
    id, ...(owner ? { owner } : {}), title: 'When to plant the basil', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10),
    ask: 'Plant the basil now, or wait for warmer nights?', options: [{ id: 'o-now', label: NOW, recommended: true }, { id: 'o-wait', label: 'Wait two weeks' }],
    messages: [
      { id: `tm-${id.slice(3, 9)}a1`, at: iso(-40), text: 'Are the seedlings hardened off?', via: 'chat', readAt: iso(-20), answer: { text: 'A week on the porch.', at: iso(-30) } },
      { id: `tm-${id.slice(3, 9)}a2`, at: iso(-15), text: 'Which bed gets them?', via: 'chat', answer: { text: 'The sunny one by the wall.', at: iso(-12) } },
    ],
  } as unknown as Thread
}
const boxOf = (t: Thread) => ({ id: t.messages[1]!.id, at: iso(-12) })
/** `t` as the server files his choice: his words added, the answers before them read, the thread at work. */
function filedRead(t: Thread, words: string, min = 1): Thread {
  const { options: _o, ...rest } = t as Thread & { options?: unknown }
  return { ...rest, state: 'working', needsAt: undefined, updatedAt: iso(min), messages: [...t.messages.map((m) => (m.answer && !m.readAt ? { ...m, readAt: iso(min) } : m)), { id: `tm-his${min}0000000`, at: iso(min), text: words, via: 'chat' }] } as unknown as Thread
}
/** The node posted on `t` meanwhile: a new answered message, news for him then. */
const posted = (t: Thread, min = 2): Thread => ({ ...t, updatedAt: iso(min), messages: [...t.messages, { id: `tm-node${min}000000`, at: iso(min), text: 'Shall I water them too?', via: 'chat', answer: { text: 'Watered twice.', at: iso(min) } }] } as unknown as Thread)
const listed = (t: Thread) => new Set([t.id])

describe('the stay model after his choice', () => {
  it('his words filed after his choice stay left out while only holding words are under them, and are drawn once a real answer is', () => {
    const t = decision('th-basil0000102')
    const m = stayChose(NO_STAYS, t, T0, WORD, false)
    const filed = filedRead(t, NOW)
    const his = filed.messages[filed.messages.length - 1]!
    const held = { ...filed, messages: [...filed.messages.slice(0, -1), { ...his, answer: { text: 'On it.', at: iso(2), interim: true, part: true } }] } as unknown as Thread
    expect(drawStays([held], m)![0]!.messages.map((x) => x.id), 'holding words are no answer').toEqual(t.messages.map((x) => x.id))
    const answered = { ...filed, messages: [...filed.messages.slice(0, -1), { ...his, answer: { text: 'Planted by the wall.', at: iso(3) } }] } as unknown as Thread
    expect(drawStays([answered], m)![0]!.messages.map((x) => x.id), 'a real answer is drawn').toEqual([...t.messages.map((x) => x.id), his.id])
  })

  // 2026-12-24, thread-decision-card.spec.ts: a decision its task holds is drawn with no time of its ask, and the write of
  // his answer stores that time. Newer than all he had read, it read as news and his reply's grey went at once.
  it('the time of the ask he answered, stored with his answer, is no news; the same ask put to him again, or another one, is', () => {
    const drawn = { ...decision('th-basil0000103'), askId: 'ask-basil1', needsAt: undefined } as unknown as Thread
    const filed = { ...filedRead(drawn, NOW), askId: 'ask-basil1', needsAt: iso(-1) } as unknown as Thread
    for (const needs of [null, () => true]) for (const owed of [false, true]) {
      const m = stayChose(NO_STAYS, drawn, T0, 'Replied', owed, NOW)
      const after = settleStays(m, [filed], listed(filed), true, new Set(), needs)
      expect(after.stays.get(drawn.id), `whole: ${!owed}`).toMatchObject({ word: 'Replied', said: true, whole: !owed })
      for (const again of [{ state: 'needs', needsAt: iso(3) }, { askId: 'ask-basil2', needsAt: iso(3) }]) {
        const now = { ...filed, ...again } as unknown as Thread
        expect(settleStays(m, [now], listed(now), true, new Set(), needs).stays.get(drawn.id), JSON.stringify(again)).not.toMatchObject({ said: true })
      }
    }
  })

  // 2026-12-24: the letter ended with his words and its line said them again, as news, and the options went.
  it('a letter he wrote back on stays as at his press: the line of how it ended is no news and is not drawn', () => {
    const options = [{ id: 'a', label: 'The sunny bed' }, { id: 'b', label: 'The shady bed' }]
    const t = { ...decision('th-basil0000109'), options: undefined, letter: { id: 'lt-basil-1', task: 'task-basil', options }, reply: 'Both beds are dug.', replyAt: iso(-10) } as unknown as Thread
    const asks = 'Which bed is warmer?'
    const m = stayChose(NO_STAYS, t, T0, 'Replied', false, asks)
    const filed = filedRead(t, asks)
    const ended = { ...filed, letter: { ...t.letter!, done: true }, reply: `You wrote back: \u201c${asks}\u201d`, replyAt: iso(1), reply_by: 'human' } as unknown as Thread
    const said = { ...ended, reply: undefined, replyAt: undefined, reply_by: undefined } as unknown as Thread
    for (const [name, live] of [['its line on the card', ended], ['his message says it instead', said]] as const) {
      const now = settleStays(m, [live], listed(live), true)
      expect(cardGreyed(now, t.id), name).toBe(true)
      const drawn = drawStays([live], now)![0]!
      expect([drawn.reply, drawn.letter?.done, drawn.messages.length], name).toEqual([t.reply, undefined, t.messages.length])
    }
    const answered = { ...ended, reply: 'The sunny one, by two degrees.', replyAt: iso(3), reply_by: 'task:task-basil' } as unknown as Thread
    expect(cardGreyed(settleStays(m, [answered], listed(answered), true), t.id), 'the answer is news').toBe(false)
  })

  // 2026-12-24: read between the two writes the card was closed, then open again, and the options went (65 px).
  it.each([['greyed whole', false], ['its decision box alone', true]] as const)('a letter that closes with his words, then opens again as they are filed, moves nothing (%s)', (_name, owed) => {
    const t = { ...decision('th-basil0000110'), options: undefined, letter: { id: 'lt-basil-2', task: 'task-basil' } } as unknown as Thread
    const asks = 'Which bed is warmer?'
    let m = stayChose(NO_STAYS, t, T0, 'Replied', owed, asks)
    const ended = { ...t, state: 'answered', letter: { ...t.letter!, done: true }, reply: `You wrote back: \u201c${asks}\u201d`, replyAt: iso(1), reply_by: 'human', closed: { how: 'acked', at: iso(1), by: 'human' }, updatedAt: iso(1) } as unknown as Thread
    const { closed: _c, reply: _r, replyAt: _a, reply_by: _b, ...open } = { ...filedRead(t, asks), letter: ended.letter } as Thread & Record<string, unknown>
    const needs = (row: Thread) => row.state === 'needs' && !row.closed
    for (const live of [ended, open as unknown as Thread]) {
      m = settleStays(m, [live], live.closed ? new Set() : listed(live), true, new Set(), needs as never)
      const drawn = drawStays([live], m)![0]!
      expect([drawn.state, drawn.letter?.done, drawn.messages.length], live.closed ? 'closed' : 'open again').toEqual(['needs', undefined, t.messages.length])
    }
    const answered = { ...open, state: 'answered', reply: 'The sunny one.', replyAt: iso(3), reply_by: 'task:task-basil' } as unknown as Thread
    expect(m.stays.get(t.id)?.said, 'his words hold it').toBeTruthy()
    expect(settleStays(m, [answered], listed(answered), true, new Set(), (() => true) as never).stays.get(t.id)?.said, 'the answer is news').toBeUndefined()
  })

  it('the decision box greyed alone keeps the card as at his answer while words are written on it; greyed whole, they are drawn', () => {
    const t = decision('th-basil0000108')
    // The node's update being written on the card meanwhile: its summary, newer than his answer.
    const writing = { ...t, reply: 'A hard frost is likely on Friday night,', replyAt: iso(2), updatedAt: iso(2) } as unknown as Thread
    const owed = stayChose(NO_STAYS, t, T0, WORD, true)
    expect(drawStays([writing], owed)![0], 'another box waits: drawn as at his answer, nothing above the decision grows').toEqual(t)
    const whole = stayChose(NO_STAYS, t, T0, WORD, false)
    expect((drawStays([writing], whole)![0] as Thread & { reply?: string }).reply, 'greyed whole: drawn from what it holds now').toBe('A hard frost is likely on Friday night,')
  })

  it('M1: his Acknowledge of the card\'s last other box, the server\'s answer landed, keeps the card drawn as at his choice, saying what he chose', () => {
    const t = decision('th-basil0000101')
    // His choice files his words (`NOW`, filedRead below): the hook hands them to the stay (useAckStay hold).
    let m = stayChose(NO_STAYS, t, T0, WORD, true, NOW)
    expect(boxGreyed(m, t.id, DECISION_BOX)).toBe(true)
    // He presses the other box's Acknowledge on the card as drawn (its picture), and the server reads it.
    const pictured = drawStays([t], m)![0]!
    m = stayLastBox(m, pictured, boxOf(t).id, T0 + 1_000, { [boxOf(t).id]: boxOf(t).at })
    m = boxPressAnswered(m, t.id, true, T0 + 2_000)
    // The list now holds his filed words, the answers before them read, the thread at work.
    const live = filedRead(t, NOW)
    m = settleStays(m, [live], listed(live))
    expect(m.stays.has(t.id), 'the stay goes on').toBe(true)
    // That box greys on its own (its Undo takes back that box only), never the card whole.
    expect(cardGreyed(m, t.id)).toBe(false)
    expect(boxGreyed(m, t.id, boxOf(t).id)).toBe(true)
    expect(choseWordOf(m, t.id, DECISION_BOX), 'the decision keeps its word').toBe(WORD)
    expect(drawStays([live], m)![0], 'drawn as at his choice').toEqual(t)
  })

  it('M2: a choice after an earlier box press holds the card as at the choice, and news older than the choice ends nothing', () => {
    const t = decision('th-basil0000102')
    let m = stayBoxes(NO_STAYS, t, [boxOf(t).id], T0, false, { [boxOf(t).id]: boxOf(t).at })
    // The node posts on the card; it is drawn live, his greyed box in it.
    const later = posted(t)
    m = settleStays(m, [later], listed(later))
    const drawn = drawStays([later], m)![0]!
    expect(drawn.messages).toHaveLength(3)
    // His choice on the card as drawn, with an answer still unread on it (owed).
    m = stayChose(m, drawn, T0 + 3 * 60_000, WORD, true, NOW)
    expect(drawStays([later], m)![0], 'drawn as at his choice, not at his box press').toEqual(drawn)
    m = settleStays(m, [later], listed(later))
    expect(m.stays.has(t.id), 'what he read before his choice is no news').toBe(true)
    const live = filedRead(later, NOW, 4)
    m = settleStays(m, [live], listed(live))
    expect(boxGreyed(m, t.id, DECISION_BOX)).toBe(true)
    expect(boxGreyed(m, t.id, boxOf(t).id, boxOf(t).at), 'the box he greyed first stays greyed').toBe(true)
    expect(drawStays([live], m)![0]).toEqual(drawn)
  })

  it('M3: a refused choice on a card with a box greyed before it puts the stay back as it was', () => {
    for (const owed of [true, false]) {
      const t = decision(owed ? 'th-basil0000103' : 'th-basil0000104')
      const m0 = stayBoxes(NO_STAYS, t, [boxOf(t).id], T0, false, { [boxOf(t).id]: boxOf(t).at })
      const was = m0.stays.get(t.id)
      const m1 = stayChose(m0, drawStays([t], m0)![0]!, T0 + 1_000, WORD, owed)
      const m2 = refuseChoice(m1, t.id, was, owed)
      expect(m2.stays.get(t.id), `${owed}: the stay as before`).toEqual(was)
      expect(boxGreyed(m2, t.id, boxOf(t).id, boxOf(t).at), `${owed}: the earlier box still greyed`).toBe(true)
      expect(choseWordOf(m2, t.id) ?? choseWordOf(m2, t.id, DECISION_BOX), `${owed}: no "Chose" left`).toBeUndefined()
      expect(m2.deadline, `${owed}: the choice's time taken back`).toBe(m0.deadline)
    }
  })

  it('the header word: the group\'s while a box on the card waits, the stay\'s once none does, the group\'s again after an Undo of one', () => {
    for (const owner of [undefined, 'task-below-1']) {
      const t = decision(owner ? 'th-basil0000106' : 'th-basil0000105', owner)
      const label = owner ?? 'own'
      // The card draws two boxes with their own Acknowledge: the unread answer and a node update.
      const acks = [boxOf(t), { id: 'description', at: iso(-11) }]
      let m = stayChose(NO_STAYS, t, T0, WORD, true)
      expect(headWordOf(m, t.id, acks), `${label}: two boxes wait`).toBeUndefined()
      const pictured = drawStays([t], m)![0]!
      m = stayBoxes(m, pictured, [boxOf(t).id], T0 + 1_000, false, { [boxOf(t).id]: boxOf(t).at })
      expect(headWordOf(m, t.id, acks), `${label}: one box still waits`).toBeUndefined()
      // His press on the last box: the word changes at the press, and stays once the server read it.
      m = stayLastBox(m, pictured, 'description', T0 + 2_000, { description: acks[1]!.at })
      expect(headWordOf(m, t.id, acks), `${label}: none waits, from the press`).toBe(WORD)
      m = boxPressAnswered(m, t.id, true, T0 + 3_000)
      expect(cardGreyed(m, t.id), `${label}: never the card whole`).toBe(false)
      expect(headWordOf(m, t.id, acks), `${label}: none waits, the server answered`).toBe(WORD)
      // His Undo of the last box: it waits again, and the word goes back.
      const press = { at: iso(1), boxes: ['description'] }
      m = undoStay(pressFiled(m, t.id, press), t.id, press)
      expect(boxGreyed(m, t.id, 'description'), `${label}: the box live again`).toBe(false)
      expect(headWordOf(m, t.id, acks), `${label}: one box waits again`).toBeUndefined()
      expect(choseWordOf(m, t.id, DECISION_BOX), `${label}: the decision keeps its word`).toBe(WORD)
    }
  })

  it('the header word: the stay\'s at once on a card with no other box waiting, the group\'s on a card that draws no boxes', () => {
    const t = decision('th-basil0000107')
    expect(headWordOf(stayChose(NO_STAYS, t, T0, WORD, false), t.id, undefined), 'greyed whole').toBe(WORD)
    const m = stayChose(NO_STAYS, t, T0, WORD, true)
    expect(headWordOf(m, t.id, undefined), 'no boxes told: the group\'s word').toBeUndefined()
    expect(headWordOf(m, t.id, []), 'boxes told, none with an Acknowledge').toBe(WORD)
    expect(headWordOf(NO_STAYS, t.id, []), 'no stay').toBeUndefined()
  })
})

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: { state: State; greyed: AckStays } | null = null
function Harness({ given }: { given: State }) {
  const list = useAckStay(given, 'node-garden')
  out = list
  return null
}
/** `saved`: the thread as the server answers a write with it. */
async function draw(threads: Thread[], saved?: Thread): Promise<void> {
  const update = async (_id: string, _p: unknown, _c: unknown, o?: { saved?: (t: Thread | undefined) => void }) => { o?.saved?.(saved); return true }
  const given = { threads, error: null, update, split: async () => true, heard: vi.fn() } as unknown as State
  await act(async () => { root!.render(createElement(Harness, { given })) })
}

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
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
})

describe('the list after his choice', () => {
  it('M1 (amended 2026-12-24): his choice on a card with another box unread greys the decision box alone, and the live row is drawn as at his choice: his filed words left out, the reads undone', async () => {
    const t = decision('th-basil0000111')
    await draw([t])
    await act(async () => { out!.state.hold!(t.id, 'choice', NOW) })
    // His choice reads the decision alone: the other box keeps its Acknowledge beside the greyed decision.
    expect(cardGreyed(out!.greyed, t.id), 'never the whole card').toBe(false)
    expect(boxGreyed(out!.greyed, t.id, DECISION_BOX)).toBe(true)
    expect(boxGreyed(out!.greyed, t.id, boxOf(t).id), 'the unread box still his').toBe(false)
    await draw([filedRead(t, NOW)])
    const s = out!.state.threads!.find((x) => x.id === t.id)
    expect(out!.greyed.stays.has(t.id), 'the stay goes on').toBe(true)
    expect(choseWordOf(out!.greyed, t.id, DECISION_BOX), 'the box keeps his word').toBe(WORD)
    expect(s, 'drawn as at his choice, from the live row').toEqual(t)
  })

  // 2026-12-24: the letter's own words counted as a box left for him, so the choices alone greyed and the head went on asking.
  it.each([['only the letter\'s own words', false], ['an answer beside them', true]] as const)('his words to a letter grey its whole card unless something else on it waits: %s', async (_name, other) => {
    const base = decision('th-basil0000115')
    const sent = iso(-60)
    const t = { ...base, options: undefined, needsAt: undefined, letter: { id: 'lt-basil-3', task: 'task-basil', options: [] }, opener: { text: 'Both beds are dug.', at: sent, from: 'letter' }, reply: 'Both beds are dug.', replyAt: sent, messages: other ? base.messages : [] } as unknown as Thread
    const acks = [{ id: 'opener', at: sent }, { id: 'description', at: sent }, ...(other ? [boxOf(t)] : [])]
    const Card = () => { const note = useContext(AckStayDrawnContext); useEffect(() => { note?.(t.id, acks) }, [note]); return null }
    const List = ({ given }: { given: State }) => { const list = useAckStay(given, 'node-garden'); out = list; return (list as unknown as { provide: (n: unknown) => never }).provide(createElement(Card)) }
    const given = { threads: [t], error: null, update: async () => true, split: async () => true, heard: vi.fn() } as unknown as State
    await act(async () => { root!.render(createElement(List, { given })) })
    await act(async () => { out!.state.hold!(t.id, 'answer', 'Which bed is warmer?') })
    expect([cardGreyed(out!.greyed, t.id), boxGreyed(out!.greyed, t.id, DECISION_BOX)]).toEqual([!other, other])
  })

  it('M3: a refused choice after a box press leaves that box greyed and nothing saying "Chose"', async () => {
    const t = decision('th-basil0000112')
    await draw([t])
    await act(async () => { await out!.state.update(t.id, { ack_answers: [boxOf(t)] }, 'card-1', { box: boxOf(t).id }) })
    const was = out!.greyed.stays.get(t.id)
    expect(boxGreyed(out!.greyed, t.id, boxOf(t).id)).toBe(true)
    let undo: (() => void) | undefined
    await act(async () => { undo = out!.state.hold!(t.id, 'choice', NOW) })
    expect(out!.greyed.stays.get(t.id)?.said).toBe(true)
    await act(async () => { undo!() })
    expect(out!.greyed.stays.get(t.id)).toEqual(was)
  })

  it('Small 2: the state word of a card greyed by his choice says what the stay says, never "Needs you"', async () => {
    const t = decision('th-basil0000113')
    const m = stayChose(NO_STAYS, t, T0, WORD, false)
    const host = document.createElement('div')
    const r = createRoot(host)
    const badge = { group: 'needs', label: 'Needs you', dot: 'green' } as const
    await act(async () => { r.render(createElement(AckStaysStoreContext.Provider, { value: fixedStore(m) }, createElement(ThreadState, { badge, threadId: t.id }), createElement(ThreadState, { badge, threadId: 'th-other000001' }))) })
    const words = Array.from(host.querySelectorAll('[data-testid="org-thread-state"]')).map((e) => e.textContent)
    // In the box the group's word had, so nothing beside it wraps anew (thread-ack-stay.css): that word sizes it unseen.
    const box = host.querySelector('.org-thread-state-stay')
    const sized = [box?.getAttribute('data-was'), box?.getAttribute('title'), host.querySelectorAll('.org-thread-state-stay').length]
    await act(async () => { r.unmount() })
    expect(words).toEqual([stateWordOf(WORD), 'Needs you'])
    // A card's word stands in that box from the start, so his press swaps no box for another (2026-12-23: 1 px on a phone).
    expect(sized).toEqual(['Needs you', WORD, 2])
  })
  it('the state word of a card whose decision box alone is greyed reads the group\'s while a box waits, "Chose" once none does, in the same box', async () => {
    const t = decision('th-basil0000114')
    const acks = [boxOf(t)]
    const host = document.createElement('div')
    const r = createRoot(host)
    const badge = { group: 'needs', label: 'Needs you', dot: 'green' } as const
    const shown = async (m: AckStays) => {
      await act(async () => { r.render(createElement(AckStaysStoreContext.Provider, { value: fixedStore(m) }, createElement(AckStayDrawnOfContext.Provider, { value: (id: string) => (id === t.id ? acks : undefined) }, createElement(ThreadState, { badge, threadId: t.id })))) })
      const box = host.querySelector('.org-thread-state-stay')
      return [host.querySelector('[data-testid="org-thread-state"]')?.textContent, box?.getAttribute('data-was') ?? null]
    }
    const chose = stayChose(NO_STAYS, t, T0, WORD, true)
    const waits = await shown(chose)
    const read = await shown(stayBoxes(chose, t, [boxOf(t).id], T0 + 1_000, false, { [boxOf(t).id]: boxOf(t).at }))
    await act(async () => { r.unmount() })
    expect(waits, 'the same box before his press is said').toEqual(['Needs you', 'Needs you'])
    expect(read).toEqual([stateWordOf(WORD), 'Needs you'])
  })
})
