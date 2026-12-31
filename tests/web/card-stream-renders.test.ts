/**
 * A delta redraws the live entry only (web/src/components/org/card-stream.ts LiveStore; 2026-12-05
 * review, S4): a thread card reads whether its thread is live (useLiveFor), the live entry its words
 * (useLiveWords), the list which threads are (the ids). While one thread's words stream, a sibling
 * card draws zero times, the streaming card itself zero times, and only its words' reader redraws.
 * A card folded to its one line (threads_fold_by_state) keeps it, with the quiet "Writing" mark.
 * Counted with real React on a DOM. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState, useSyncExternalStore } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

vi.mock('../../web/src/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {}, subscribeAll: () => () => {} } }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: () => false, experimentalOn: () => false }))

const { CardStreamContext, LiveStore, useLiftedLive, useLiveFor, useLiveForKey, useLiveSwapped, useLiveWords, useLiveWriting } = await import('../../web/src/components/org/card-stream')
const { useLiveRowsThread } = await import('../../web/src/components/org/card-live-thread')
const { useLiveShown } = await import('../../web/src/components/org/card-live-hold')
const { hearQueued, resetQueuedForTest } = await import('../../web/src/components/org/queued-now')
const { hearCardsRead, noteCardsRead, resetCardsReadForTest } = await import('../../web/src/components/org/cards-read')
const { NO_STAYS, stayAcked, stayLastBox } = await import('../../web/src/components/org/ack-stay')
const { undoAtOnce } = await import('../../web/src/components/org/ack-stay-place')
const { drawStays, dropStay } = await import('../../web/src/components/org/ack-stay-draw')
const { AckStaysStoreContext, staysModel } = await import('../../web/src/components/org/ack-stay-store')
const { ThreadFoldedItem } = await import('../../web/src/components/org/thread-fold')

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const thread = (id: string) => ({ id, title: 'Garden bed', state: 'working', createdAt: '2026-12-04T09:00:00.000Z', updatedAt: '2026-12-04T09:01:00.000Z', messages: [] }) as unknown as Parameters<typeof useLiveFor>[0]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const renders = { cardA: 0, cardB: 0, wordsA: 0, markA: 0 }
/** The turn began between his question (09:01) and its answer (09:02), on the server's clock. */
const TURN = Date.parse('2026-12-04T09:01:30.000Z')

function Card({ id, t }: { id: string; t?: Parameters<typeof useLiveFor>[0] }) {
  const live = useLiveFor(t ?? thread(id))
  if (id === A) renders.cardA++; else renders.cardB++
  return createElement('div', { 'data-live': live ? (live.writing ? 'writing' : 'done') : 'none' }, id === A ? [createElement(Words, { key: 'w', id }), createElement(Mark, { key: 'm', id })] : null)
}
/** The "Writing" mark's reader (card-live-words.tsx LiveWriting): whether the words are written, never the words. */
function Mark({ id }: { id: string }) {
  const writing = useLiveWriting({ id })
  renders.markA++
  return createElement('span', null, writing ? 'Writing' : '')
}
function Words({ id }: { id: string }) {
  const live = useLiveWords({ id })
  renders.wordsA++
  return createElement('p', null, live?.words ?? '')
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  renders.cardA = 0; renders.cardB = 0; renders.wordsA = 0; renders.markA = 0
  resetCardsReadForTest()
  resetQueuedForTest()
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

/** The node's store takes a list with the count it came with (cards-read.ts); no row of it is new. */
function listed(counts: Record<string, number>): void {
  const list: never[] = []
  noteCardsRead(list, counts)
  hearCardsRead('task-garden', list)
}

describe('a stream redraws only the words being written', () => {
  it('ten deltas of one thread: its words redraw ten times, its card and the sibling card never', async () => {
    const store = new LiveStore()
    store.begin(TURN)
    store.put(new Map([[A, { thread: A, words: 'Forty', writing: true }]]))
    const tree = createElement(CardStreamContext.Provider, { value: { sid: 'sid-garden', store } }, createElement(Card, { id: A }), createElement(Card, { id: B }))
    await act(async () => { root!.render(tree) })
    const before = { ...renders }
    for (let n = 1; n <= 10; n++) await act(async () => { store.put(new Map([[A, { thread: A, words: `Forty${' cm'.repeat(n)}`, writing: true }]])) })
    expect(renders.cardB - before.cardB, 'the sibling card').toBe(0)
    expect(renders.cardA - before.cardA, 'the streaming card itself').toBe(0)
    expect(renders.wordsA - before.wordsA, 'its words').toBe(10)
    expect(renders.markA - before.markA, 'its "Writing" mark (2026-12-10 review, m3)').toBe(0)
    expect(host.textContent).toContain(`Forty${' cm'.repeat(10)}`)
    // The same words again: nothing redraws.
    const same = { ...renders }
    await act(async () => { store.put(new Map([[A, { thread: A, words: `Forty${' cm'.repeat(10)}`, writing: true }]])) })
    expect(renders).toEqual(same)
    // Its end line came: the card draws once, for its own state; the sibling still never.
    await act(async () => { store.put(new Map([[A, { thread: A, words: `Forty${' cm'.repeat(10)}`, writing: false }]])) })
    expect(renders.cardA - same.cardA).toBe(1)
    expect(renders.cardB - before.cardB).toBe(0)
    expect(host.querySelector('[data-live]')?.getAttribute('data-live')).toBe('done')
  })

  it('the stored card\'s write takes the words\' place, even in a card drawn anew as the write moved it', async () => {
    const store = new LiveStore()
    store.begin(TURN)
    store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: false }]]))
    const asked = { ...thread(A), messages: [{ id: 'tm-1', at: '2026-12-04T09:01:00.000Z', text: 'How deep?', via: 'chat' }] } as unknown as Parameters<typeof useLiveFor>[0]
    const answered = { ...asked, messages: [{ ...asked.messages[0], answer: { text: 'Forty cm', at: '2026-12-04T09:02:00.000Z', part: true } }] } as unknown as Parameters<typeof useLiveFor>[0]
    const draw = (key: string, t: Parameters<typeof useLiveFor>[0]) => createElement(CardStreamContext.Provider, { value: { sid: 'sid-garden', store } }, createElement(Card, { key, id: A, t }))
    await act(async () => { root!.render(draw('in-triage', asked)) })
    expect(host.querySelector('[data-live]')?.getAttribute('data-live')).toBe('done')
    // The write moved the thread to another list: a new card, first drawn with the answer already in.
    await act(async () => { root!.render(draw('in-its-list', answered)) })
    expect(host.querySelector('[data-live]')?.getAttribute('data-live')).toBe('none')
    // A later turn: the answer the thread held before it began is not its write, so the words stay until its own.
    const next = new LiveStore()
    next.begin(Date.parse('2026-12-04T09:03:00.000Z'))
    next.put(new Map([[A, { thread: A, words: 'Fifty cm', writing: false }]]))
    await act(async () => { root!.render(createElement(CardStreamContext.Provider, { value: { sid: 'sid-garden', store: next } }, createElement(Card, { key: 'fresh', id: A, t: answered }))) })
    expect(host.querySelector('[data-live]')?.getAttribute('data-live')).toBe('done')
  })

  it('a card first drawn after the write (a fold not opened while written, a new thread that came with its answer): the stored card, never the words (2026-12-10 review, M4)', async () => {
    const store = new LiveStore()
    store.begin(TURN)
    const asked = { ...thread(A), messages: [{ id: 'tm-1', at: '2026-12-04T09:01:00.000Z', text: 'How deep?', via: 'chat' }] } as unknown as Parameters<typeof useLiveFor>[0]
    const answered = { ...asked, messages: [{ ...asked.messages[0], answer: { text: 'Forty cm', at: '2026-12-04T09:02:00.000Z', part: true } }] } as unknown as Parameters<typeof useLiveFor>[0]
    // The list draws no card of it (its fold is closed, he reads the list so nothing is lifted).
    function List({ all, card }: { all: Parameters<typeof useLiveFor>[0][]; card: boolean }) {
      useLiftedLive(() => true, true)
      return card ? createElement(Card, { id: A, t: all[0] }) : null
    }
    const draw = (t: Parameters<typeof useLiveFor>[0], card: boolean) => createElement(CardStreamContext.Provider, { value: { sid: 'sid-garden', store } }, createElement(List, { all: [t], card }))
    await act(async () => { root!.render(draw(asked, false)) })
    await act(async () => { store.put(new Map([[A, { thread: A, words: 'Forty', writing: true }]])) })
    await act(async () => { store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: false }]])) })
    // The write lands and the thread comes back for him: its card, first drawn now, is the stored one.
    await act(async () => { root!.render(draw(answered, true)) })
    expect(host.querySelector('[data-live]')?.getAttribute('data-live')).toBe('none')
  })

  it('the server says the turn\'s lines are written and gave this thread nothing: the stored card, in the same render (review round 2, L2)', async () => {
    const store = new LiveStore()
    store.begin(TURN)
    store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: true }]]))
    const states = () => [...host.querySelectorAll('[data-live]')].map((e) => e.getAttribute('data-live'))
    listed({ 'sid-garden': 4, 'sid-other': 7 })
    const own = thread(A)
    await act(async () => { root!.render(createElement(CardStreamContext.Provider, { value: { sid: 'sid-garden', store } }, createElement(Card, { id: A, t: own }), createElement(Card, { id: B }))) })
    await act(async () => { store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: false }]])) })
    expect(states()).toEqual(['done', 'none'])
    const before = { ...renders }
    // Another session's count moved: still the words, and nothing draws.
    await act(async () => { listed({ 'sid-garden': 4, 'sid-other': 8 }) })
    expect(states()).toEqual(['done', 'none'])
    expect(renders).toEqual(before)
    // Its own session's count moved, its answers did not, and no row is new: the stored card stands, in that very
    // render, and the card with no words does not draw.
    await act(async () => { listed({ 'sid-garden': 5, 'sid-other': 8 }) })
    expect(states()).toEqual(['none', 'none'])
    expect(renders.cardA - before.cardA).toBe(1)
    expect(renders.cardB).toBe(before.cardB)
  })

  it('a turn\'s answer and its count come in one list: the words go in the render that brings the stored answer, never one before it', async () => {
    const store = new LiveStore()
    store.begin(TURN)
    store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: true }]]))
    const row = (answer?: string) => ({ ...thread(A), messages: [{ id: 'tm-1', at: '2026-12-04T09:01:00.000Z', text: 'How deep?', via: 'chat', ...(answer ? { answer: { text: answer, at: '2026-12-04T09:02:00.000Z', part: true } } : {}) }] }) as unknown as Parameters<typeof useLiveFor>[0]
    // Each render's picture: whether the words stand, and the stored answer drawn beside them.
    const seen: string[] = []
    function Seen({ t }: { t: Parameters<typeof useLiveFor>[0] }) {
      const live = useLiveFor(t)
      seen.push(`${live ? 'words' : 'stored'}: ${t.messages[0]!.answer?.text ?? 'no answer'}`)
      return null
    }
    const stream = { sid: 'sid-garden', store }
    let take: (t: Parameters<typeof useLiveFor>[0]) => void = () => {}
    function Node() {
      const [t, setT] = useState(row())
      take = setT
      return createElement(CardStreamContext.Provider, { value: stream }, createElement(Seen, { t }))
    }
    listed({ 'sid-garden': 4 })
    await act(async () => { root!.render(createElement(Node)) })
    await act(async () => { store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: false }]])) })
    expect(seen.at(-1)).toBe('words: no answer')
    // As useOrgThreads.ts takes a list: the count, then the rows, in one step.
    await act(async () => { listed({ 'sid-garden': 5 }); take(row('Forty cm')) })
    expect(seen).not.toContain('stored: no answer')
    expect(seen.at(-1)).toBe('stored: Forty cm')
  })

  // The list that ends the turn comes before the server answers his press: the card is still drawn as at the press
  // (ack-stay-draw.ts drawStays), so its words wait for the row with the answer (2026-12-29 review, S1).
  for (const [what, press] of [
    ['his Acknowledge on its last box', (row: OrgThread) => stayLastBox(NO_STAYS, row, 'opener', TURN)],
    ['his Undo', (row: OrgThread) => { const was = stayAcked(NO_STAYS, row, TURN); return undoAtOnce(was, dropStay(was, row.id), row.id) }],
  ] as const) {
    it(`${what} still out as the turn's list comes: the words stay till the stored answer is drawn, never neither`, async () => {
      const store = new LiveStore()
      store.begin(TURN)
      store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: true }]]))
      const row = (answer?: string) => ({ ...thread(A), messages: [{ id: 'tm-1', at: '2026-12-04T09:01:00.000Z', text: 'How deep?', via: 'chat', ...(answer ? { answer: { text: answer, at: '2026-12-04T09:02:00.000Z', part: true } } : {}) }] }) as unknown as OrgThread
      const seen: string[] = []
      /** What the card shows: the live words, the stored answer, both or neither; and whether the fold is told they changed places. */
      function Seen({ t }: { t: OrgThread }) {
        const live = useLiveFor(t), swapped = useLiveSwapped(t)
        seen.push(`${[live && 'words', t.messages[0]!.answer && 'answer'].filter(Boolean).join(' and ') || 'neither'}${swapped ? ', swapped' : ''}`)
        return null
      }
      const stays = staysModel({ key: 'garden', m: NO_STAYS })
      let take: (t: OrgThread) => void = () => {}
      const stream = { sid: 'sid-garden', store }
      function List() {
        const [t, setT] = useState(row())
        take = setT
        const { m } = useSyncExternalStore(stays.held.subscribe, stays.held.get)
        return createElement(CardStreamContext.Provider, { value: stream }, createElement(AckStaysStoreContext.Provider, { value: stays.cards }, createElement(Seen, { t: drawStays([t], m)![0]! })))
      }
      listed({ 'sid-garden': 4 })
      await act(async () => { root!.render(createElement(List)) })
      await act(async () => { store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: false }]])) })
      expect(seen.at(-1)).toBe('words')
      await act(async () => { stays.set((h) => ({ ...h, m: press(row()) })) })
      seen.length = 0
      await act(async () => { listed({ 'sid-garden': 5 }); take(row('Forty cm')) })
      expect(seen.filter((x) => x !== 'words'), 'the press is still out').toEqual([])
      // The server answers the press: the card takes its live row, and the words go in that render.
      await act(async () => { stays.set((h) => ({ ...h, m: NO_STAYS })) })
      expect(seen.filter((x) => x.startsWith('neither'))).toEqual([])
      expect(seen.at(-1)).toBe('answer, swapped')
    })
  }

  // The queue's list is kept beside the rows too (queued-now.ts), so it is held at the press with the row: live, the words
  // being written went from the message they answer to the next one, and back once the press was answered.
  for (const [what, press] of [
    ['his Acknowledge on its last box', (row: OrgThread) => stayLastBox(NO_STAYS, row, 'description', TURN)],
    ['his Undo', (row: OrgThread) => { const was = stayAcked(NO_STAYS, row, TURN); return undoAtOnce(was, dropStay(was, row.id), row.id) }],
  ] as const) {
    it(`${what} still out as the queue empties and the first answer is stored: the words stay with the message they answer`, async () => {
      const store = new LiveStore(), SID = 'sid-garden'
      store.begin(TURN)
      store.put(new Map([[A, { thread: A, words: 'Forty cm', writing: true }]]))
      const ask = (id: string, minute: number, answer?: string) => ({ id, at: `2026-12-04T09:0${minute}:00.000Z`, text: 'How deep?', via: 'chat', ...(answer ? { answer: { text: answer, at: '2026-12-04T09:02:00.000Z', part: true } } : {}) })
      const row = (answer?: string) => ({ ...thread(A), reply: 'The bed is dug.', replyAt: '2026-12-04T08:59:00.000Z', messages: [ask('tm-1', 0, answer), ask('tm-2', 1)] }) as unknown as OrgThread
      const seen: string[] = [], keys: string[] = []
      /** The messages the card's words are filed under, each time it draws. */
      function Seen({ t }: { t: OrgThread }) {
        const live = useLiveShown(t, useLiveFor(t), SID, undefined), rows = useLiveRowsThread(t, live, SID)
        useLiveSwapped(t)
        seen.push(rows ? rows.t.messages.filter((m, i) => m !== t.messages[i]).map((m) => m.id).join(' ') || 'none' : 'no words')
        return null
      }
      const stays = staysModel({ key: 'garden', m: NO_STAYS })
      let take: (t: OrgThread) => void = () => {}
      const stream = { sid: SID, store }
      function Cards({ drawn, m }: { drawn: OrgThread[]; m: typeof NO_STAYS }) {
        keys.push(useLiveForKey(drawn, m))
        return createElement(AckStaysStoreContext.Provider, { value: stays.cards }, createElement(Seen, { t: drawn[0]! }))
      }
      function List() {
        const [t, setT] = useState(row())
        take = setT
        const { m } = useSyncExternalStore(stays.held.subscribe, stays.held.get)
        return createElement(CardStreamContext.Provider, { value: stream }, createElement(Cards, { drawn: drawStays([t], m)!, m }))
      }
      hearQueued('task-garden', { [A]: { [SID]: ['tm-2'] } })
      await act(async () => { root!.render(createElement(List)) })
      expect(seen.at(-1)).toBe('tm-1')
      await act(async () => { stays.set((h) => ({ ...h, m: press(row()) })) })
      seen.length = 0
      await act(async () => { hearQueued('task-garden', {}) })
      await act(async () => { take(row('Forty cm')) })
      expect(seen.filter((x) => x !== 'tm-1'), 'the press is still out').toEqual([])
      expect(new Set(keys), 'the list goes on counting it as written').toEqual(new Set([A]))
      // The server answers the press: the row and the list are the ones now, and the turn writes for the second.
      await act(async () => { stays.set((h) => ({ ...h, m: NO_STAYS })) })
      expect(seen.at(-1)).toBe('tm-2')
    })
  }

  it('a card folded to its line keeps its one line while its words are written: the quiet "Writing" mark, and no Show of its own', async () => {
    const shows: string[] = []
    const line = (writing: boolean) => createElement('ul', null, createElement(ThreadFoldedItem, { t: thread(A), badge: { group: 'working', label: 'Working', dot: '' }, onShow: () => shows.push(A), latest: 'Forty cm of soil', writing }))
    await act(async () => { root!.render(line(true)) })
    expect(host.querySelector('[data-testid="org-thread-folded-writing"]')?.textContent).toBe('Writing')
    expect(host.querySelector('[data-testid="org-thread"]')?.getAttribute('data-writing')).toBe('true')
    // Still one line: no words, no live entry, and it did not open itself.
    expect(host.querySelector('[data-testid="org-thread-live"]')).toBeNull()
    expect(host.querySelectorAll('li')).toHaveLength(1)
    expect(shows).toEqual([])
    // Its end line came: the mark goes, the line stays.
    await act(async () => { root!.render(line(false)) })
    expect(host.querySelector('[data-testid="org-thread-folded-writing"]')).toBeNull()
    expect(host.querySelector('[data-testid="org-thread-folded"]')).not.toBeNull()
  })
})
