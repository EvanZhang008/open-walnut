/**
 * A surface's live store lives as long as the surface does (web/src/components/org/card-stream-provider.tsx;
 * 2026-12-10 review, finding 1). A provider mounted again starts a turn watch that never saw the turn,
 * so words of a turn that already ended would not come back: the stored card's old answer would show,
 * then jump to the new one when it lands. So the store must outlive the surface's own folds:
 *  - TopThread folded to its one line by its x, then shown again;
 *  - ThreadsOnlyView in a narrow column, Show chat (its list behind the chat), then back to Threads.
 * Real React on a DOM, the real provider and store; the card itself and the surfaces' other
 * readers are stand-ins that record which store they were given. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** Each store a stand-in card or list was drawn with, in order. */
const stores: unknown[] = []

vi.mock('../../web/src/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {} } }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: () => false, experimentalOn: () => false }))
vi.mock('../../web/src/components/org/card-stream-model', async (orig) => ({ ...(await orig<object>()), cardStreamIn: () => true }))
vi.mock('../../web/src/hooks/useSessionSend', () => ({ useSessionSend: () => ({ send: () => {} }) }))
vi.mock('../../web/src/utils/view-memory', async (real) => ({ ...(await real<object>()), isBoolean: () => true, usePageView: (_p: string, _n: string, init: unknown) => useState(init), usePageViewOf: (_p: string, _n: string, _id: string, init: unknown) => [...useState(init), () => {}] }))
vi.mock('../../web/src/components/org/useNamedTasks', () => ({ useNamedTasks: () => [] }))
vi.mock('../../web/src/components/org/useLeaveMotion', () => ({ useLeaveMotion: () => {} }))
vi.mock('../../web/src/components/org/thread-focus', () => ({ askThreadFocus: () => {}, setTopThreads: () => {}, useFocusedThread: () => undefined, useThreadAsked: () => null }))
vi.mock('../../web/src/components/org/open-thread', () => ({ useOpenThread: () => () => {} }))
vi.mock('../../web/src/components/org/at-work-hooks', () => ({ useWorkingTasks: () => [] }))
vi.mock('../../web/src/components/org/thread-card-text', async () => ({ CardTextFolds: (await import('../../web/node_modules/react/index.js')).createContext(false) }))
vi.mock('../../web/src/components/sessions/reply-thread-line', async () => ({ ReplyThreadContext: (await import('../../web/node_modules/react/index.js')).createContext(null) }))
vi.mock('../../web/src/contexts/TasksContext', () => ({ useTasksContext: () => ({ tasks: [] }) }))
vi.mock('../../web/src/hooks/scroll-jump', () => ({ jumpTo: () => {} }))
vi.mock('../../web/src/utils/minute-clock', () => ({ useMinuteNow: () => 0 }))
vi.mock('../../web/src/components/org/thread-group-folds', () => ({ useFoldMemory: () => undefined }))
vi.mock('../../web/src/components/org/ThreadState', () => ({ ThreadState: () => null }))
vi.mock('../../web/src/components/org/useOrgThreads', () => ({ useOrgThreads: () => ({ threads: [] }), subscribeOrgThreads: () => () => {}, threadsReadKey: () => null, readThreadsAfter: () => {} }))
vi.mock('../../web/src/components/org/useThreadsViewSearch', () => ({ useThreadsViewSearch: () => ({}) }))
vi.mock('../../web/src/components/org/ThreadsViewSearch', () => ({ ThreadsSearchHost: ({ children }: { children: unknown }) => children, ThreadsSearchKey: () => null, ThreadsSearchRow: () => null }))
vi.mock('../../web/src/components/sessions/threads-only-sends', () => ({ useOnlySends: () => [], dropOnlySend: () => {}, filedUnder: () => undefined, leftAsChat: () => false, placeOnlySend: () => {} }))
vi.mock('../../web/src/components/sessions/threads-only-motion', () => ({ flyInto: async () => {}, flyMerged: () => {}, markLanded: () => {}, sentBubble: () => null }))
vi.mock('../../web/src/components/org/OrgThreads', async () => {
  const { CardStreamContext } = await import('../../web/src/components/org/card-stream')
  const Recorder = () => { stores.push(useContext(CardStreamContext).store); return createElement('div', { 'data-testid': 'stand-in-card' }) }
  return { ThreadItem: Recorder, OrgThreads: Recorder }
})

const { TopThread } = await import('../../web/src/components/org/TopThread')
const { ThreadsOnlyView } = await import('../../web/src/components/sessions/ThreadsOnlyView')

const SID = 'session-garden-bed'
const thread = { id: 'th-aaaaaaaaaaaa', title: 'Raised bed soil', state: 'answered', createdAt: '2026-12-10T09:00:00.000Z', updatedAt: '2026-12-10T09:01:00.000Z', messages: [] }
const task = { id: 'task-garden', title: 'Garden beds', phase: 'IN_PROGRESS' }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const click = async (testId: string) => {
  const el = host.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null
  expect(el, testId).not.toBeNull()
  // The element's own window's event (linkedom's window has no MouseEvent; React reads the type).
  await act(async () => { el!.dispatchEvent(new (el!.ownerDocument.defaultView as unknown as typeof globalThis).Event('click', { bubbles: true })) })
}
const distinct = () => new Set(stores).size

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  // ThreadsOnlyView measures its column to know it is narrow.
  g.getComputedStyle = () => ({ display: 'block' })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class { constructor(private cb: () => void) {} observe() { this.cb() } disconnect() {} }
})
beforeEach(() => {
  stores.length = 0
  host = document.createElement('div')
  Object.defineProperty(host, 'clientWidth', { value: 400 })
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

describe('a surface keeps its live store across its own folds', () => {
  it('TopThread folded to its one line and shown again draws its card with the same store', async () => {
    const cursor = { i: 0, t: thread, step: () => {}, show: () => {} }
    await act(async () => { root!.render(createElement(TopThread as never, { task, sessionId: SID, threads: { threads: [thread] }, list: [thread], at: 0, cursor })) })
    expect(stores.length).toBeGreaterThan(0)
    expect(stores[0], 'the stream is on').toBeTruthy()
    await click('top-thread-hide')
    expect(host.querySelector('[data-testid="stand-in-card"]'), 'folded: no card').toBeNull()
    const before = stores.length
    await click('top-thread-show')
    expect(stores.length, 'shown again: the card is drawn').toBeGreaterThan(before)
    expect(distinct(), 'one store across the fold').toBe(1)
  })

  it('ThreadsOnlyView narrow, Show chat, then back to Threads draws its list with the same store', async () => {
    const draw = (chatShown: boolean) => root!.render(createElement(ThreadsOnlyView as never, { task, sessionId: SID, chatShown, onShowChat: () => {}, onNarrow: () => {} }))
    await act(async () => { draw(false) })
    expect(host.querySelector('.threads-only-view.is-narrow'), 'the column reads narrow').not.toBeNull()
    expect(stores[0], 'the stream is on').toBeTruthy()
    await act(async () => { draw(true) })
    expect(host.querySelector('.threads-only-view.is-bar-only'), 'Show chat: the way back').not.toBeNull()
    expect(host.querySelector('.threads-only-view.is-narrow'), 'the list waits behind the chat').not.toBeNull()
    const before = stores.length
    await act(async () => { draw(false) })
    expect(stores.length, 'back to Threads: the list is drawn').toBeGreaterThan(before)
    expect(distinct(), 'one store across the look at the chat').toBe(1)
  })
})
