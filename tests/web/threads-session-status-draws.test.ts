/**
 * What a session's status draws of a node's Threads (org rail), counted by card. Every card of the
 * list reads whether the node's own session runs (thread-fold.tsx useThreadFold), but its answer
 * matters to the cards a message of his waits on and to no other: one send started a turn, and all
 * 42 cards of the list drew for it, and once more at its end (2026-12-30).
 *
 *   another session's status changes      no card, and not the list
 *   the node's session starts or ends     the cards a message of his waits on, and no other; one he
 *                                         wrote on while it ran is among them at the end
 *   the room of a card in the turn        opens with the write that starts the turn, and closes with the
 *                                         one that ends it, or, with live words on the card, once they go
 *
 * The room is what keeps a card from moving as its answer comes (thread-fold.tsx useKeptRoom): it opens
 * and closes at the same writes whether or not other cards draw. This DOM has no layout, so an open room
 * is read from what the card does for it: it follows its own height (useKeptHeight).
 *
 * Real React on a DOM (linkedom), the real status store, every experiment on, invented garden data.
 * Counted from the tree React commits (helpers/commit-read.ts).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { SessionStatusSnapshot } from '../../web/src/stores/session-status-store'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../src/core/experimental'
import { installPanelDom } from './helpers/panel-dom'
import { countBodyRuns } from './helpers/commit-read'

const flags: Record<string, boolean> = Object.fromEntries(EXPERIMENTAL_FEATURES.map((f) => [f.id, true]))
const api = vi.hoisted(() => ({ list: [] as unknown[] }))
const fresh = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: async () => fresh(api.list),
  forgetHeldThreads: () => undefined,
  fetchOrgThread: async () => null,
  patchOrgThread: async () => ({ thread: null }),
  replyOnOrgThread: async () => ({ thread: null }),
  splitOrgThread: async () => undefined,
  fetchWatchedBelow: async () => [],
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  return {
    useEvent: (name: string, fn: (d: unknown) => void) => {
      const ref = useRef(fn)
      ref.current = fn
      useEffect(() => {
        const heard = (d: unknown) => ref.current(d)
        if (!bus.has(name)) bus.set(name, new Set())
        bus.get(name)!.add(heard)
        return () => { bus.get(name)!.delete(heard) }
      }, [name])
    },
    useWebSocket: () => ({}),
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const AT = Date.parse('2026-11-06T09:30:05.000Z')
installPanelDom()
/** The elements whose size the page follows now, by who follows them. */
const followed = new Map<object, Set<Element>>()
;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
  observe(el: Element) { if (!followed.has(this)) followed.set(this, new Set()); followed.get(this)!.add(el) }
  unobserve(el: Element) { followed.get(this)?.delete(el) }
  disconnect() { followed.delete(this) }
}
vi.useFakeTimers({ now: AT, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
;(globalThis as unknown as Record<string, unknown>).fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
/** A card's instance: its thread. Every component under a card is counted in it. */
const bodies = countBodyRuns((name, props) => (name === 'ThreadItem' ? (props.t as { id?: string } | undefined)?.id : undefined))

const { act, createElement: h } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')
type LiveCards = import('../../web/src/components/org/card-stream').LiveCards
const { sessionStatusStore } = await import('../../web/src/stores/session-status-store')

const NODE = 'task-garden-node', SID = 'sess-garden-1', OTHER = 'sess-shed-1'
const OWNER = { id: NODE, title: 'Garden', status: 'todo', phase: 'IN_PROGRESS', session_id: SID }
const ago = (min: number) => new Date(AT - min * 60_000).toISOString()
const tid = (k: number) => `th-c${k.toString(16).padStart(3, '0')}`.padEnd(15, '0')
/** A card with one answer; `waits`: he wrote on it after, and no answer has come. */
const card = (k: number, waits = false): OrgThread => ({
  id: tid(k), title: `Bed ${k}`, titled: true, state: waits ? 'working' : 'answered', createdAt: ago(90 + k), updatedAt: ago(20 + k),
  messages: [
    { id: `tm-c${k}a`.padEnd(15, '0'), at: ago(60 + k), text: 'How does the bean row look?', via: 'chat', readsNothing: true, answer: { text: 'It is staked and watered.', at: ago(20 + k), part: true } },
    ...(waits ? [{ id: `tm-c${k}b`.padEnd(15, '0'), at: ago(1), text: 'Net it as well.', via: 'chat' }] : []),
  ],
} as unknown as OrgThread)
const QUIET = Array.from({ length: 12 }, (_, i) => i + 1)
const WAITS = [13, 14]
/** A card of a task below: another component draws it (PoppedThreadCard), and the node's turn is nothing to it. */
const BELOW = { ...card(15), owner: { task_id: 'task-shed', title: 'Shed' } } as unknown as OrgThread

let revision = 0
const status = (sessionId: string, process_status: SessionStatusSnapshot['process_status'], more: Partial<SessionStatusSnapshot> = {}): SessionStatusSnapshot => ({
  sessionId, taskId: sessionId === SID ? NODE : 'task-shed', process_status, activity: null, mode: 'bypass', planCompleted: false, archived: false, errorMessage: null,
  provider: 'cli', engine: 'claude', pendingPermissionTool: null, statusRevision: ++revision, statusUpdatedAt: new Date(AT + revision * 1000).toISOString(), ...more,
})
const settle = async () => { for (let i = 0; i < 5; i++) { await vi.advanceTimersByTimeAsync(400); await new Promise<void>((done) => setImmediate(done)) } }

const followUp = async () => true
const STREAM = { sid: SID, store: new LiveStore() }
function Rail() {
  const state = useOrgThreads(NODE, true)
  return h(CardStreamContext.Provider, { value: STREAM }, h(OrgThreads, { name: 'Garden', owner: OWNER as never, state, onFollowUp: followUp, place: 'org-rail' }))
}
let root: ReturnType<typeof createRoot>
let host: HTMLElement
/** The cards whose room is open: each follows its own height. */
const rooms = (): string[] => [...new Set([...followed.values()].flatMap((els) => [...els]).filter((el) => el.isConnected && el.matches('li[data-testid="org-thread"]')).map((el) => el.getAttribute('data-thread-id')!))].sort()
/** The cards the write drew, by thread, every body outside the cards, and the open rooms: `atOnce` in the write's own commit, no timer run, and `rooms` once the page is at rest. */
async function drawnBy(write: () => void): Promise<{ cards: string[]; page: string[]; atOnce: string[]; rooms: string[] }> {
  bodies.take()
  await act(async () => { write() })
  const atOnce = rooms()
  await act(async () => { await settle() })
  const runs = bodies.take()
  return { cards: Object.keys(runs.within).sort(), page: Object.keys(runs.apart).sort(), atOnce, rooms: rooms() }
}
/** The node's rows as the server has them now, read again. */
const rowsArrive = (rows: OrgThread[]) => { api.list = rows; for (const heard of [...(bus.get('org-threads:changed') ?? [])]) heard({ taskId: NODE }) }
const goes = (process_status: 'running' | 'idle') => () => { sessionStatusStore.applyVersioned(status(SID, process_status), 'ws') }
/** The words the session writes on a card now, by thread. */
const live = (...cards: Array<{ k: number; writing: boolean }>) => () => STREAM.store.put(new Map(cards.map(({ k, writing }) => [tid(k), { thread: tid(k), words: 'The bean row is netted.', writing }])) as LiveCards)

beforeEach(async () => {
  resetOrgThreadsForTest()
  api.list = [...WAITS, ...QUIET].map((k) => card(k)).concat(BELOW)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  sessionStatusStore.applyVersioned(status(SID, 'idle'), 'ws')
  sessionStatusStore.applyVersioned(status(OTHER, 'idle'), 'ws')
  await act(async () => { root.render(h(MemoryRouter, null, h(Rail))); await settle() })
  await act(async () => { await settle() })
  expect(host.querySelectorAll('[data-testid="org-thread"]').length, 'every card is drawn').toBe(QUIET.length + WAITS.length + 1)
  // He writes on two open cards while the session rests.
  await act(async () => { rowsArrive([...WAITS.map((k) => card(k, true)), ...QUIET.map((k) => card(k)), BELOW]); await settle() })
  await act(async () => { await settle() })
  expect(rooms(), 'no turn runs yet').toEqual([])
})
afterEach(async () => { await act(async () => { live()(); root.unmount(); await settle() }); followed.clear(); host.remove(); vi.setSystemTime(AT) })
afterAll(() => { bodies.stop(); vi.useRealTimers() })

describe('a session status and the cards of a node\'s Threads', () => {
  it('another session starts, works and ends: no card is drawn, and not the list', async () => {
    const drawn = await drawnBy(() => {
      for (const s of ['running', 'running', 'idle', 'stopped'] as const) sessionStatusStore.applyVersioned(status(OTHER, s, { activity: `step ${revision}` }), 'ws')
    })
    expect(drawn).toEqual({ cards: [], page: [], atOnce: [], rooms: [] })
  })

  it('the node\'s own session starts and ends a turn: the cards his message waits on, and no other, their room open from the one write to the other', async () => {
    const waits = WAITS.map(tid).sort()
    const starts = await drawnBy(goes('running'))
    const ends = await drawnBy(goes('idle'))
    expect({ atOnce: starts.atOnce, rooms: starts.rooms }, 'the rooms once the session runs').toEqual({ atOnce: waits, rooms: waits })
    expect({ atOnce: ends.atOnce, rooms: ends.rooms }, 'the rooms once it ended').toEqual({ atOnce: [], rooms: [] })
    expect(starts.cards, 'the cards drawn when the session went running').toEqual(waits)
    expect(ends.cards, 'the cards drawn when the session went idle').toEqual(waits)
  })

  it('a card with live words as the turn ends: its room stays, undrawn by the end, until the words go', async () => {
    const waits = WAITS.map(tid).sort(), written = tid(5)
    STREAM.store.begin(AT)
    await drawnBy(goes('running'))
    const writes = await drawnBy(live({ k: 5, writing: true }))
    expect(writes.atOnce, 'the rooms while its words are written').toEqual([written, ...waits])
    const ends = await drawnBy(goes('idle'))
    expect({ atOnce: ends.atOnce, rooms: ends.rooms }, 'the rooms once the session ended').toEqual({ atOnce: [written], rooms: [written] })
    const done = await drawnBy(live({ k: 5, writing: false }))
    expect({ atOnce: done.atOnce, rooms: done.rooms }, 'the rooms while its last words wait for the stored answer').toEqual({ atOnce: [written], rooms: [written] })
    const gone = await drawnBy(live())
    expect({ atOnce: gone.atOnce, rooms: gone.rooms }, 'the rooms once its words went').toEqual({ atOnce: [], rooms: [] })
    expect(ends.cards, 'the cards drawn when the session went idle').toEqual(waits)
  })

  it('he writes on a card while the session runs: the end of the turn draws it too', async () => {
    const turn = [3, ...WAITS].map(tid).sort()
    await drawnBy(goes('running'))
    const wrote = await drawnBy(() => rowsArrive((api.list as OrgThread[]).map((t) => (t.id === tid(3) ? { ...card(3, true), updatedAt: ago(0) } : t))))
    expect(wrote.cards).toContain(tid(3))
    expect(wrote.rooms).toEqual(turn)
    const ends = await drawnBy(goes('idle'))
    expect({ atOnce: ends.atOnce, rooms: ends.rooms }).toEqual({ atOnce: [], rooms: [] })
    expect(ends.cards).toEqual(turn)
  })

  it('the node\'s own session writes its status again with the same process status: no card', async () => {
    await drawnBy(goes('running'))
    const { cards } = await drawnBy(() => { sessionStatusStore.applyVersioned(status(SID, 'running', { activity: 'Reading the bed plan' }), 'ws') })
    expect(cards).toEqual([])
  })
})
