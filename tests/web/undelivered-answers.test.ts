/**
 * Which of his messages in a chat's queue are answers on a thread that did not reach the agent
 * (web/src/components/org/undelivered-answers.tsx), and the top's list with their threads back in it.
 */
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { parseHTML } from 'linkedom'
import { describe, expect, it, vi } from 'vitest'
import { ChatUndelivered, noteThrown, undeliveredNote, undeliveredOf, useLostMarked, withUndelivered } from '../../web/src/components/org/undelivered-answers'
import { useShowUndelivered } from '../../web/src/components/org/top-onward'
import { noteSentOn } from '../../web/src/utils/sent-on-thread'

const keys = { onRetry: vi.fn(), onDelete: vi.fn() }
const failed = (queueId: string, more: object = {}) => ({ queueId, text: 'Yes', status: 'failed' as const, parked: true, serverUndelivered: true, ...more })

describe('his answers that did not reach the agent', () => {
  it('names the thread by the queue row, else by what this page sent', () => {
    noteSentOn('qm-b', 'th-b')
    const out = undeliveredOf([failed('qm-a', { thread: { id: 'th-a' } }), failed('qm-b'), failed('qm-c')], keys)
    expect(out.map((u) => u.threadId)).toEqual(['th-a', 'th-b'])
  })
  it('leaves out what is on its way, and a send that waits for the connection', () => {
    const on = { thread: { id: 'th-a' } }
    expect(undeliveredOf([failed('qm-a', { ...on, status: 'received' }), failed('qm-b', { ...on, waitsForConnection: true })], keys)).toEqual([])
  })
  it('says one he sent again is on its way, with nothing to press, until it is there or fails again', () => {
    const on = { thread: { id: 'th-a' }, sentAgain: true as const }
    const [going] = undeliveredOf([failed('qm-a', { ...on, status: 'pending' })], keys)
    expect(going).toMatchObject({ threadId: 'th-a', sending: true })
    expect(going!.retry).toBeUndefined()
    noteSentOn('qm-a2', 'th-a')
    expect(undeliveredOf([{ ...failed('qm-a2', { sentAgain: true }), status: 'pending' }], keys)[0], 'its row was gone, so the server gave it a new id').toMatchObject({ threadId: 'th-a', sending: true })
    expect(undeliveredNote([going!], [{ id: 'th-a' }] as never[], 'th-b')).toEqual({ id: 'th-a', word: going!.words })
    expect(undeliveredOf([failed('qm-a', { ...on, waitsForConnection: true })], keys)[0]!.sending, 'offline: it goes once the connection is back').toBe(true)
    expect(undeliveredOf([failed('qm-a', { ...on, status: 'delivered' })], keys)).toEqual([])
    expect(undeliveredOf([failed('qm-a', on)], keys)[0]!.sending).toBeUndefined()
  })
  it('discards the row on the server, parked or its batch failed; one that waits for the agent has no Retry', () => {
    const [parked, batch, waits] = undeliveredOf([failed('qm-a', { thread: { id: 'th-a' } }), failed('qm-b', { thread: { id: 'th-b' }, parked: undefined }), failed('qm-c', { thread: { id: 'th-c' }, waitsFor: 'engine_sign_in' })], keys)
    parked!.discard(); batch!.discard(); parked!.retry!()
    expect(keys.onDelete.mock.calls).toEqual([['qm-a'], ['qm-b']])
    expect(keys.onRetry.mock.calls).toEqual([['qm-a']])
    expect(waits!.retry).toBeUndefined()
  })
  it('puts a thread listed no more first, and leaves a listed one in its place', () => {
    const [a, b] = [{ id: 'th-a' }, { id: 'th-b' }] as never[]
    const one = undeliveredOf([failed('qm-a', { thread: { id: 'th-a' } })], keys)
    expect(withUndelivered([b], [a, b], one)).toEqual([a, b])
    const both = [b, a]
    expect(withUndelivered(both, [a, b], one)).toBe(both)
    expect(undeliveredNote(one, [a, b], 'th-b')).toMatchObject({ id: 'th-a', refused: true })
    expect(undeliveredNote([], [a, b], 'th-b')).toBeNull()
    expect(undeliveredNote(one, [b], 'th-b'), 'its thread is not listed').toBeNull()
  })
})

describe('its card comes back above the chat', () => {
  it('once, not at each automatic try that fails again, again after his own Retry, and never from under an open card', async () => {
    const dom = parseHTML('<!DOCTYPE html><html><body><div id="r"></div></body></html>')
    Object.assign(globalThis as object, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
    const show = vi.fn()
    let here: readonly { retry?: () => void }[] = []
    const Top = ({ u, open }: { u: never[]; open: boolean }) => { here = useShowUndelivered(u, { i: 0, t: undefined, step: () => {}, show }, open); return null }
    const root = createRoot(document.getElementById('r')!)
    const draw = (u: object[], open = false) => act(async () => { root.render(createElement(Top as never, { u, open } as never)) })
    const one = undeliveredOf([failed('qm-1', { thread: { id: 'th-a' } })], keys), other = undeliveredOf([failed('qm-2', { thread: { id: 'th-b' } })], keys)
    await draw(one)
    expect(show.mock.calls).toEqual([['th-a']])
    await draw([]); await draw([...one])
    expect(show).toHaveBeenCalledTimes(1)
    here[0]!.retry!()
    await draw([]); await draw([...one])
    expect(show).toHaveBeenCalledTimes(2)
    await draw(other, true)
    expect(show).toHaveBeenCalledTimes(2)
    await act(async () => { root.unmount() })
  })
})

describe('the thread a card draws, while his answer did not reach the agent', () => {
  it('is marked with what is said in its place, through his Discard, until it asks him again', async () => {
    const dom = parseHTML('<!DOCTYPE html><html><body><div id="r"></div></body></html>')
    Object.assign(globalThis as object, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
    const T = '2026-12-26T09:00:00.000Z', ask = 'Which day?'
    const thread = (acted?: object) => ({ id: 'th-a', messages: [{ id: 'm1', at: T, text: 'plant them', replies: [{ kind: 'ask', at: T, ask, text: 'Two days.', ...(acted ? { acted } : {}) }] }, { id: 'm2', key: 'qm-a', at: T, text: 'Yes', took: { ask } }] })
    const chose = thread({ how: 'choice', at: T, pick: { label: 'Yes' } }), waits = thread()
    let drawn: { lost?: { at: string; word: string } } | undefined
    const Card = ({ t }: { t: object }) => { drawn = useLostMarked(t as never) as typeof drawn; return null }
    const root = createRoot(dom.document.getElementById('r') as never)
    const draw = (t: object, lost: readonly unknown[]) => act(async () => { root.render(createElement(ChatUndelivered.Provider, { value: lost as never }, createElement(Card, { t }))) })
    await draw(chose, [])
    expect(drawn, 'it arrived: the very same thread').toBe(chose)
    const parked = undeliveredOf([failed('qm-a', { thread: { id: 'th-a' } })], keys)
    await draw(chose, parked)
    expect(drawn!.lost).toEqual({ at: T, word: 'Not delivered' })
    noteThrown('qm-a')
    await draw(chose, [])
    expect(drawn!.lost, 'thrown away, not asked again yet').toEqual({ at: T, word: 'Not delivered' })
    await draw(waits, [])
    expect(drawn, 'it asks him again').toBe(waits)
    await draw(chose, [])
    expect(drawn, 'and his next choice arrives').toBe(chose)
    // The list marks it and the card's status line marks it again: the same answer, never the one before it.
    const before = '2026-12-26T08:00:00.000Z', twice = { id: 'th-a', messages: [
      { id: 'm0', at: before, text: 'plant them', replies: [{ kind: 'ask', at: before, ask, text: 'Two days.', acted: { how: 'choice', at: before, pick: { label: 'No' } } }] }, ...chose.messages.map((m, i) => ({ ...m, id: `n${i}` }))] }
    const Twice = ({ t }: { t: object }) => { drawn = useLostMarked(useLostMarked(t as never)) as typeof drawn; return null }
    await act(async () => { root.render(createElement(ChatUndelivered.Provider, { value: parked as never }, createElement(Twice, { t: twice }))) })
    expect(drawn!.lost!.at, 'marked twice').toBe(T)
    await act(async () => { root.unmount() })
  })
})
