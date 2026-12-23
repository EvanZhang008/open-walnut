/**
 * His answer above a chat (web/src/components/org/top-onward.tsx over the real useAckStay): the next
 * thread that waits comes up at once, whatever else on the answered card he had not read; an answer the
 * server refused brings its card back and says so, also after he acknowledged a box of that card first and
 * after its record changed meanwhile; what is not sent stays said over a later answer until he goes to it.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => true }))
const writing = new Set<string>()
vi.mock('../../web/src/components/org/stay-writing', async (own) => ({ ...(await own<object>()), cardsWriting: (ids: Iterable<string>) => new Set([...ids].filter((id) => writing.has(id))) }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { NOT_SENT_NOTE, useOnwardOnceAnswered } = await import('../../web/src/components/org/top-onward')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-23T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A thread that waits on his decision, with another answer of its own he has not read. */
const row = (id: string, more: object = {}): Thread => ({
  id, title: id, state: 'needs', ask: `Shall we mend ${id}?`, askId: `ak-${id}`, needsAt: iso(-5), createdAt: iso(-60), updatedAt: iso(-5),
  options: [{ id: 'o-0', label: 'Yes' }, { id: 'o-1', label: 'No' }],
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: 'How is it?', via: 'chat', answer: { text: 'It leaks.', at: iso(-9) } }], ...more,
}) as unknown as Thread
const [A, B, C] = ['th-000000000a01', 'th-000000000b01', 'th-000000000c01']

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let now: { state: State; at: string | undefined; note: { id: string; word: string } | null; stays: ReadonlyMap<string, unknown>; go: (to: number) => void }
function Top({ threads }: { threads: Thread[] }) {
  const { state, provide, greyed, refused } = useAckStay({ threads, error: null, update: async () => true, split: async () => true, heard: () => {} } as unknown as State, 'top:garden')
  const list = state.threads ?? []
  const [at, setAt] = useState<string>(A)
  const i = list.findIndex((t) => t.id === at)
  const { note, clear } = useOnwardOnceAnswered(list, { i, t: list[i], step: (to: number) => setAt(list[to]!.id), show: setAt } as never, greyed, refused)
  now = { state, at: list[i]?.id, note, stays: greyed.stays, go: (to) => { clear(); setAt(list[to]!.id) } }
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
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root!.unmount() })
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('his answer above a chat', () => {
  it('brings the next card at once and says what he chose, with another answer on the card unread', async () => {
    await draw([row(A), row(B), row(C)])
    await (await choose(A))(true)
    expect(now.at).toBe(B)
    expect(now.note).toMatchObject({ id: A, word: 'Chose Yes' })
    await act(async () => { now.go(2) })
    expect(now.note).toBeNull()
  })

  it('refused after he acknowledged another box of the card: the card comes back', async () => {
    await draw([row(A), row(B)])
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
