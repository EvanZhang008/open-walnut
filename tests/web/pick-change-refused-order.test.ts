/**
 * Two quick changes of his pick, neither taken by the server: the pick that stands is on the card again, greyed as it was, whichever
 * refusal comes first (web/src/components/org/useAckStay.tsx hold, choices-out.ts). 2026-12-30: his second press waits for a paint
 * before it goes out, so the first one's refusal could come before it. It put back the stay from before both over the second's; the
 * page's own copy of the first, still on the thread, then read as a new act of his, and the second refusal took the stay away: the card
 * went to another group, drawn anew, and nothing said "Not sent". The list's own hook, real React. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays' || id === 'threads_answer_before_ask', experimentalOn: () => false }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { cardGreyed, choseWordOf } = await import('../../web/src/components/org/ack-stay')
const { choseWord } = await import('../../web/src/components/org/stay-words')
type List = ReturnType<typeof useAckStay>
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-30T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-path00000001'
const ASKS = {
  id: ID, title: 'The path to the shed', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), askId: 'ask-path01', ask: 'What goes on the path?',
  options: ['Lay gravel', 'Lay bark', 'Lay slate'].map((label, i) => ({ id: `o-${i}`, label })),
  messages: [{ id: 'tm-path00000001', at: iso(-20), text: 'What do we put on the path?', via: 'chat', readAt: iso(-5), answer: { text: 'Three things would do.', at: iso(-10) } }],
} as unknown as Thread
/** `t` with his words on it, as the server files a pick or as the page draws its own copy of one still out. */
const says = (t: Thread, id: string, text: string, min: number): Thread => ({ ...t, state: 'working', needsAt: undefined, updatedAt: iso(min), messages: [...t.messages, { id, at: iso(min), text, via: 'chat' }] }) as unknown as Thread
const PICKED = says(ASKS, 'tm-path00000002', 'Lay gravel', 1)

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let list: List
function Harness({ given }: { given: State }) {
  list = useAckStay(given, 'node-garden', { every: true, placeTillInput: true })
  return list.provide(createElement('div', null)) as never
}
const draw = (t: Thread) => act(async () => { root!.render(createElement(Harness, { given: { threads: [t], error: null, update: async () => true, heard: () => {} } as unknown as State })) })
const press = async (how: 'choice' | 'follow-up', words: string) => {
  let settle: ((ok?: boolean) => void) | undefined
  await act(async () => { settle = list.state.hold!(ID, how, words) })
  return (ok: boolean) => act(async () => { settle!(ok) })
}
const greyedAs = () => (cardGreyed(list.greyed, ID) ? choseWordOf(list.greyed, ID) : 'live')

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.useFakeTimers({ now: T0 })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await draw(ASKS)
  const gravel = await press('choice', 'Lay gravel')
  await draw(PICKED)
  await gravel(true)
})
afterEach(async () => { await act(async () => { root!.unmount() }); root = null; vi.useRealTimers() })

describe('two changes of his pick', () => {
  const GRAVEL = choseWord('Lay gravel'), SLATE = choseWord('Lay slate')
  /** Both pressed, the page's own copy of the first drawn, the second's not yet. */
  const both = async () => {
    const bark = await press('choice', 'Lay bark')
    await draw(says(PICKED, `local-${iso(2)}`, 'Lay bark', 2))
    return { bark, slate: await press('choice', 'Lay slate') }
  }

  it('both refused, the first one first: his last pick stays on the card till its own refusal, then the one that stands', async () => {
    const { bark, slate } = await both()
    await bark(false)
    expect(greyedAs()).toBe(SLATE)
    await draw(PICKED)
    await slate(false)
    expect(greyedAs()).toBe(GRAVEL)
  })
  it('both refused, the last one first', async () => {
    const { bark, slate } = await both()
    await draw(PICKED)
    await slate(false)
    await bark(false)
    expect(greyedAs()).toBe(GRAVEL)
  })
  it('the first refused, the last taken: the last one stands', async () => {
    const { bark, slate } = await both()
    await bark(false)
    await draw(says(PICKED, 'tm-path00000003', 'Lay slate', 3))
    await slate(true)
    expect(greyedAs()).toBe(SLATE)
  })
  it('the first taken, the last refused: the first one stands', async () => {
    const { bark, slate } = await both()
    await draw(says(PICKED, 'tm-path00000003', 'Lay bark', 2))
    await bark(true)
    await slate(false)
    expect(greyedAs()).toBe(choseWord('Lay bark'))
  })
})

it('a pick refused after he wrote more on the card: the decision asks him again, his words hide it no more', async () => {
  await draw({ ...ASKS, id: ID, askId: 'ask-path02', ask: 'And beside the path?', needsAt: iso(5), updatedAt: iso(5) } as unknown as Thread)
  const bark = await press('choice', 'Lay bark')
  await press('follow-up', 'and who brings it?')
  await bark(false)
  expect(greyedAs()).toBe('live')
})
