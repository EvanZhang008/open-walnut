/**
 * A press whose write waits for its frame is never lost when the page goes before that frame
 * (web/src/utils/write-after-paint.ts): one message, a whole card, Acknowledge all and Undo are each sent
 * at `pagehide`, and when the tab is hidden, though no frame ever comes. 2026-12-25 review: Acknowledge,
 * then leave the page in the frame after it: 0 of 4 presses reached the server. The list's own hooks
 * (useAckStay over useOrgThreads) with real React on a DOM, frames held by the test; invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread, OrgThreadPatch } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-06T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const server = vi.hoisted(() => ({ rows: [] as unknown[], sent: [] as Array<{ id: string; patch: Record<string, unknown> }> }))
vi.mock('@/api/org-threads', async (real) => ({
  ...(await real<typeof import('../../web/src/api/org-threads')>()),
  fetchOrgThreads: async () => server.rows,
  patchOrgThread: async (_task: string, id: string, patch: OrgThreadPatch) => {
    server.sent.push({ id, patch: patch as Record<string, unknown> })
    const t = (server.rows as OrgThread[]).find((r) => r.id === id)!
    const boxes = patch.ack_answers?.map((a) => a.id) ?? []
    const thread = { ...t, ...(patch.unack ? { closed: undefined, ackUndo: undefined } : { ackUndo: [{ at: iso(1), boxes }] }), ...(patch.close ? { closed: { how: 'acked', at: iso(1), by: 'human' } } : {}) }
    server.rows = (server.rows as OrgThread[]).map((r) => (r.id === id ? thread : r))
    return { thread }
  },
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
const FLAGS = new Set(['threads_leave_at_once', 'threads_ack_stays', 'threads_ack_clear', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_card_boxes'])
vi.mock('@/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => FLAGS.has(id), experimentalOn: (id: string) => FLAGS.has(id), experimentOnAt: () => undefined }))

// The page's own window and document are there before the modules that listen on them are read.
const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
Object.assign(g, { window: dom.window, document: dom.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { AckUndoContext, useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useLeaveCard } = await import('../../web/src/components/org/useLeaveCard')
const { writeAfterPaint } = await import('../../web/src/utils/write-after-paint')
const { useContext } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState

const NODE = 'node-garden'
const message = (n: number) => ({ id: `tm-beans000000${n}`, at: iso(-20 + n), text: `Is bed ${n} dug?`, via: 'chat', answer: { text: `Bed ${n} is dug.`, at: iso(-10 + n) } })
const BEANS = { id: 'th-beans0000001', title: 'bean poles', titled: true, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5), messages: [message(1), message(2)] } as unknown as OrgThread
const seen = (...n: number[]) => n.map((k) => ({ id: `tm-beans000000${k}`, at: iso(-10 + k) }))

/** Frames asked for and never drawn, unless a test draws them. */
const frames: Array<() => void> = []
let root: { render: (n: unknown) => void; unmount: () => void }
let list: State
let greyed: () => string[]
let undo: ((id: string, box?: string) => void) | null
let words: ReturnType<typeof useLeaveCard>['words']
function Reads() { undo = useContext(AckUndoContext); words = useLeaveCard(list, BEANS.id).words; return null }
function List({ keep }: { keep?: string }) {
  const out = useAckStay(useOrgThreads(NODE, true), NODE, { every: true, ...(keep ? { keep } : {}) })
  list = out.state
  greyed = () => [...out.greyed.stays.keys()]
  return out.provide(createElement(Reads)) as never
}
const paint = () => act(async () => { for (let n = 0; n < 6; n++) { for (const f of frames.splice(0)) f(); await vi.advanceTimersByTimeAsync(0) } })
const visible = (v: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true })
const tell = (on: EventTarget, name: string) => on.dispatchEvent(new (dom.window as unknown as { Event: typeof Event }).Event(name))
/** No timer is run: what is sent, is sent by the page's going itself. */
const GOES = {
  'the page is left': () => act(async () => { tell(window, 'pagehide') }),
  'the tab is hidden': () => act(async () => { visible('hidden'); tell(document, 'visibilitychange') }),
}

beforeEach(async () => {
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  frames.length = 0; server.sent = []; server.rows = [BEANS]
  visible('visible')
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = () => {}
  resetOrgThreadsForTest()
  root = createRoot(document.body.appendChild(document.createElement('div'))) as never
  await act(async () => { root.render(createElement(List)); await vi.advanceTimersByTimeAsync(0) })
})
afterEach(async () => {
  await act(async () => root.unmount())
  tell(window, 'pageshow')
  vi.useRealTimers()
})

const PRESSES: Record<string, { press: () => void; before?: () => Promise<unknown>; sends: Record<string, unknown> }> = {
  'one message': { press: () => { void list.update(BEANS.id, { ack_answers: seen(1) }, undefined, { box: 'tm-beans0000001' }) }, sends: { ack_answers: [{ id: 'tm-beans0000001' }] } },
  'the whole card': { press: () => { void list.update(BEANS.id, { close: 'acked' }) }, sends: { close: 'acked' } },
  'Acknowledge all': { press: () => { void list.update(BEANS.id, { ack_answers: seen(1, 2) }) }, sends: { ack_answers: [{ id: 'tm-beans0000001' }, { id: 'tm-beans0000002' }] } },
  'Undo': {
    before: async () => { await act(async () => { void list.update(BEANS.id, { close: 'acked' }) }); await paint(); server.sent = [] },
    press: () => undo!(BEANS.id), sends: { unack: { at: iso(1) } },
  },
}

describe.each(Object.entries(PRESSES))('%s', (_name, { press, before, sends }) => {
  it.each(Object.entries(GOES))('%s before the frame of his press: it is sent then, once', async (_how, goes) => {
    await before?.()
    await act(async () => { press() })
    expect(server.sent, 'it waits for the frame').toEqual([])
    await goes()
    expect(server.sent).toMatchObject([{ id: BEANS.id, patch: sends }])
    await paint()
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(server.sent, 'the frame and the timer send nothing again').toHaveLength(1)
  })

  it('in a tab hidden already it is sent at his press', async () => {
    await before?.()
    visible('hidden')
    await act(async () => { press() })
    expect(server.sent).toMatchObject([{ id: BEANS.id, patch: sends }])
  })

  it('in a tab whose frames stop it is sent by the timer', async () => {
    await before?.()
    await act(async () => { press() })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(server.sent).toHaveLength(1)
  })
})

it('his words on a card, too: the page is left before the frame that shows the card gone', async () => {
  const send = vi.fn(async () => true)
  await act(async () => { void words('reply', 'Tie them at the top.', send) })
  expect(send).not.toHaveBeenCalled()
  await GOES['the page is left']()
  expect(send).toHaveBeenCalledTimes(1)
})

it('a card in a chat drawn anew in the frame after his press comes back greyed (AckStayOpts.keep)', async () => {
  const draw = (key: string) => act(async () => { root.render(createElement(List, { key, keep: 'a-turn' })) })
  await draw('as his turn runs')
  await act(async () => { void list.update(BEANS.id, { close: 'acked' }) })
  await draw('as his turn ends')
  expect(greyed()).toEqual([BEANS.id])
})

it('a list named anew keeps a press under its new name, never the one it started with', async () => {
  const draw = (key: string, keep: string) => act(async () => { root.render(createElement(List, { key, keep })) })
  await draw('one', 'first words')
  await draw('one', 'all the words')
  await act(async () => { void list.update(BEANS.id, { close: 'acked' }) })
  await draw('two', 'first words')
  expect(greyed(), 'the old name').toEqual([])
  await draw('three', 'all the words')
  expect(greyed()).toEqual([BEANS.id])
})

describe('the one place (writeAfterPaint)', () => {
  it('sends what waits in the order asked for, with what one of them leaves waiting', async () => {
    const got: string[] = []
    writeAfterPaint(() => { got.push('first'); writeAfterPaint(() => got.push('from the first')) })
    writeAfterPaint(() => got.push('second'))
    await GOES['the tab is hidden']()
    expect(got).toEqual(['first', 'second', 'from the first'])
  })
  it('a frame drawn first sends it, and the page going later sends nothing more', async () => {
    const send = vi.fn()
    writeAfterPaint(send)
    await paint()
    expect(send).toHaveBeenCalledTimes(1)
    await GOES['the page is left']()
    expect(send).toHaveBeenCalledTimes(1)
  })
})
