/**
 * His answer above a chat (web/src/components/org/top-onward.tsx over the real useAckStay).
 *
 * With his Clear all key (threads_ack_clear) the answered card stays on show, greyed, and nothing is
 * said over another card: only his own move pages on (2026-12-23, the user: what he pressed greys where
 * it stands, and nothing he looks at is replaced by itself). His Acknowledge of a card whose decision he
 * answered before keeps it too, and an answer the server refused is said on the card he still looks at.
 *
 * Without that key (a greyed card could only wait out the list's timer) the next thread that waits comes
 * up at once when his answer greys the card whole; an answer the server refused brings its card back and
 * says so, also after he acknowledged a box of that card first and after its record changed meanwhile;
 * what is not sent stays said over a later answer until he goes to it.
 *
 * His press greys only the part he pressed (2026-12-24): with another answer on the card he has not read
 * his choice greys the decision's box alone and the card stays on show, with or without the key, until he
 * has read that answer too. A choice the server refused there puts the card back as it was and is told.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** The switches on in a test: cards that stay, and (set per group below) his Clear all key. */
const flagsOn = new Set<string>(['threads_ack_stays'])
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => flagsOn.has(id), experimentalOn: () => true }))
const writing = new Set<string>()
vi.mock('../../web/src/components/org/stay-writing', async (own) => ({ ...(await own<object>()), cardsWriting: (ids: Iterable<string>) => new Set([...ids].filter((id) => writing.has(id))) }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { NOT_SENT_NOTE, useOnwardOnceAnswered } = await import('../../web/src/components/org/top-onward')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-23T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A thread that waits on his decision, with another answer of its own he has not read. */
const unread = (id: string, more: object = {}): Thread => ({
  id, title: id, state: 'needs', ask: `Shall we mend ${id}?`, askId: `ak-${id}`, needsAt: iso(-5), createdAt: iso(-60), updatedAt: iso(-5),
  options: [{ id: 'o-0', label: 'Yes' }, { id: 'o-1', label: 'No' }],
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: 'How is it?', via: 'chat', answer: { text: 'It leaks.', at: iso(-9) } }], ...more,
}) as unknown as Thread
/** A thread that waits on his decision alone: the answer on it he has read (the mark is the message's, as the record keeps it). */
const row = (id: string, more: object = {}): Thread => unread(id, { messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: 'How is it?', via: 'chat', readAt: iso(-8), answer: { text: 'It leaks.', at: iso(-9) } }], ...more })
const [A, B, C] = ['th-000000000a01', 'th-000000000b01', 'th-000000000c01']

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let now: { state: State; at: string | undefined; note: { id: string; word: string } | null; stays: ReadonlyMap<string, unknown>; refused: readonly string[]; go: (to: number) => void }
function Top({ threads }: { threads: Thread[] }) {
  const { state, provide, greyed, refused } = useAckStay({ threads, error: null, update: async () => true, split: async () => true, heard: () => {} } as unknown as State, 'top:garden')
  const list = state.threads ?? []
  const [at, setAt] = useState<string>(A)
  const i = list.findIndex((t) => t.id === at)
  const { note, clear } = useOnwardOnceAnswered(list, { i, t: list[i], step: (to: number) => setAt(list[to]!.id), show: setAt } as never, greyed, refused)
  now = { state, at: list[i]?.id, note, stays: greyed.stays, refused, go: (to) => { clear(); setAt(list[to]!.id) } }
  return provide(createElement('div', null)) as never
}
const draw = (threads: Thread[]) => act(async () => { root!.render(createElement(Top, { threads })) })
/** His choice on `id`: answers how the server's answer is told. */
async function choose(id: string, label = 'Yes'): Promise<(ok: boolean) => Promise<void>> {
  let settle: ((ok?: boolean) => void) | undefined
  await act(async () => { settle = now.state.hold!(id, 'choice', label) })
  return (ok) => act(async () => { settle!(ok) })
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis as object, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  writing.clear()
  flagsOn.delete('threads_ack_clear')
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root!.unmount() })
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('his answer above a chat, with his Clear all key (threads_ack_clear)', () => {
  beforeEach(() => { flagsOn.add('threads_ack_clear') })

  it('keeps the answered card on show, greyed, and says nothing over another card; only his own paging moves on', async () => {
    await draw([row(A), row(B), row(C)])
    await (await choose(A))(true)
    expect(now.at).toBe(A)
    expect((now.stays.get(A) as { whole?: boolean } | undefined)?.whole, 'the answered card is held greyed whole').toBe(true)
    expect(now.note).toBeNull()
    await act(async () => { now.go(1) })
    expect(now.at).toBe(B)
    await (await choose(B))(true)
    expect(now.at).toBe(B)
    expect(now.note).toBeNull()
  })

  it('his Acknowledge of a card whose decision he answered before keeps it on show too', async () => {
    await draw([unread(A), row(B)])
    // An answer to the ask the card holds, with another answer on it unread: then the card's own Acknowledge.
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = now.state.hold!(A, 'answer', 'Yes') })
    await act(async () => { settle!(true) })
    await act(async () => { await now.state.update(A, { close: 'acked' }) })
    expect((now.stays.get(A) as { whole?: boolean } | undefined)?.whole, 'his Acknowledge greys the card whole').toBe(true)
    expect(now.at).toBe(A)
    expect(now.note).toBeNull()
  })

  it('with another answer on the card unread his choice greys the decision alone, and the card stays on show', async () => {
    await draw([unread(A), row(B)])
    await (await choose(A))(true)
    expect(now.at).toBe(A)
    expect(now.stays.get(A), 'the decision he answered is held greyed').toMatchObject({ whole: false })
    expect(now.note).toBeNull()
  })

  it('refused: he is still on that card, which says so itself; nothing moves and the bar adds no note', async () => {
    await draw([row(A), row(B)])
    const told = await choose(A)
    expect(now.at).toBe(A)
    await told(false)
    expect(now.at).toBe(A)
    expect(now.note).toBeNull()
  })
})

describe('his answer above a chat, with no Clear all key', () => {
  it('his Acknowledge of a card whose decision he answered before moves on, as his answer does', async () => {
    await draw([unread(A), row(B)])
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = now.state.hold!(A, 'answer', 'Yes') })
    await act(async () => { settle!(true) })
    await act(async () => { await now.state.update(A, { close: 'acked' }) })
    expect(now.at).toBe(B)
  })

  it('brings the next card at once and says what he chose', async () => {
    await draw([row(A), row(B), row(C)])
    await (await choose(A))(true)
    expect(now.at).toBe(B)
    expect(now.note).toMatchObject({ id: A, word: 'Chose Yes' })
    await act(async () => { now.go(2) })
    expect(now.note).toBeNull()
  })

  it('with another answer on the card unread he stays on it, its decision greyed alone, and a refused choice puts it back and is told', async () => {
    await draw([unread(A), row(B)])
    const told = await choose(A)
    expect(now.at, 'something on the card is still his to read').toBe(A)
    expect(now.stays.get(A), 'the decision he answered is held greyed').toMatchObject({ whole: false })
    expect(now.note).toBeNull()
    await told(false)
    expect(now.at).toBe(A)
    expect(now.stays.has(A), 'the card is back as it was before his choice').toBe(false)
    expect(now.refused, 'the refusal is told to the card he still looks at').toEqual([A])
  })

  it('refused after he acknowledged another box of the card: the card comes back', async () => {
    await draw([unread(A), row(B)])
    await act(async () => { await now.state.update(A, { ack_answers: [{ id: `tm-${A.slice(3)}`, at: iso(-9) }] }, undefined, { box: `tm-${A.slice(3)}` }) })
    expect(now.stays.has(A), 'the box he acknowledged is held greyed').toBe(true)
    expect(now.at).toBe(A)
    const told = await choose(A)
    expect(now.at).toBe(B)
    await told(false)
    expect(now.at).toBe(A)
    expect(now.note).toMatchObject({ id: A, word: NOT_SENT_NOTE })
  })

  it('refused after its record changed meanwhile: the card comes back', async () => {
    await draw([row(A), row(B)])
    const told = await choose(A)
    await draw([row(A, { title: 'A new name', updatedAt: iso(1) }), row(B)])
    await told(false)
    expect(now.at).toBe(A)
    expect(now.note?.word).toBe(NOT_SENT_NOTE)
  })

  it('while he writes on the card on show he stays, and it stays said over his next answer until he goes there', async () => {
    await draw([row(A), row(B), row(C)])
    const told = await choose(A)
    writing.add(B)
    await told(false)
    expect(now.at).toBe(B)
    expect(now.note).toMatchObject({ id: A, word: NOT_SENT_NOTE })
    await (await choose(B))(true)
    expect(now.at).toBe(C)
    expect(now.note).toMatchObject({ id: A, word: NOT_SENT_NOTE })
    await act(async () => { now.go(0) })
    expect(now.note?.id).toBe(A)
    await (await choose(A))(true)
    expect(now.note).toMatchObject({ id: A, word: 'Chose Yes' })
  })

  it('two refused at once: both can be answered again', async () => {
    await draw([row(A), row(B), row(C)])
    const first = await choose(A), second = await choose(B)
    expect(now.at).toBe(C)
    await act(async () => { await Promise.all([first(false), second(false)]) })
    expect([A, B]).toContain(now.at)
    const again = now.at!
    await (await choose(again))(true)
    expect(now.at).not.toBe(again)
  })
})
