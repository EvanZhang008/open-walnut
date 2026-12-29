/**
 * A reconnect reads every node's Threads again; a node whose answer brought nothing new keeps its
 * drawn list, so none of its surfaces draws again (useOrgThreads startRead, sameJson).
 *
 * 2026-12-11, his data on a dev copy: one dropped socket read 23 nodes' Threads, each answer
 * replaced the node's list unconditionally, and every thread card, ask card and chat strip of
 * those nodes drew again (CardBoxRow, ThreadCard and TodoPanel took about 300 ms more in the 15 s
 * after the drop). A changed answer, or one after a failed read, still draws.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const api = vi.hoisted(() => ({ pending: [] as Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> }))
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: () => new Promise((resolve, reject) => { api.pending.push({ resolve, reject }) }),
  patchOrgThread: async () => null,
  splitOrgThread: async () => undefined,
  forgetHeldThreads: () => undefined,
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (d: unknown) => void) => {
    const ref = useRef(fn)
    ref.current = fn
    useEffect(() => {
      const h = (d: unknown) => ref.current(d)
      if (!bus.has(name)) bus.set(name, new Set())
      bus.get(name)!.add(h)
      return () => { bus.get(name)!.delete(h) }
    }, [name])
  },
}))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: () => false, experimentalOn: () => false }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useOrgThreads, useOrgThreadsShown, useOrgThreadsTitle, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')

const NODE = 'vp-node-1'
const thread = (title: string): OrgThread => ({
  id: 'th-a1b2c3', title, state: 'working', messages: [], tasks: ['team-task-1'],
  createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
} as unknown as OrgThread)

let root: ReturnType<typeof createRoot> | undefined
let draws = 0
let shown: ReturnType<typeof useOrgThreads> | undefined
function Surface() { draws++; shown = useOrgThreads(NODE, true); return null }
const emit = async (name: string) => { await act(async () => { for (const h of bus.get(name) ?? []) h(undefined) }) }
const answer = async (list: OrgThread[]) => { await act(async () => { api.pending.shift()!.resolve(list); await vi.advanceTimersByTimeAsync(0) }) }
const fail = async () => { await act(async () => { api.pending.shift()!.reject(new Error('offline')); await vi.advanceTimersByTimeAsync(0) }) }
/** Every read the hook started is answered with copies of `list` (a fresh object, as the network gives). */
const answerAll = async (list: OrgThread[]) => { while (api.pending.length) await answer(JSON.parse(JSON.stringify(list)) as OrgThread[]) }

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.useFakeTimers()
  api.pending = []
  bus.clear()
  resetOrgThreadsForTest()
  draws = 0
  shown = undefined
  root = createRoot(document.createElement('div'))
  await act(async () => { root!.render(createElement(Surface)) })
  await answerAll([thread('Ship the fix')])
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.useRealTimers()
})

describe('a reconnect read of a node', () => {
  it('draws nothing when its answer equals the drawn list', async () => {
    const before = draws
    const list = shown!.threads
    await emit('_ws:reconnected')
    expect(api.pending.length, 'a reconnect reads the node again').toBeGreaterThan(0)
    await answerAll([thread('Ship the fix')])
    expect(draws - before, 'surface draws for an unchanged answer').toBe(0)
    expect(shown!.threads).toBe(list)
  })

  it('draws a changed answer', async () => {
    const before = draws
    await emit('_ws:reconnected')
    await answerAll([thread('Ship the fix today')])
    expect(draws).toBeGreaterThan(before)
    expect(shown!.threads?.[0]?.title).toBe('Ship the fix today')
  })

  it('still draws a snooze\'s end with an equal answer, so the next snooze is read at its time', async () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString()
    const snoozed = [
      { ...thread('Working, back at 1 s'), id: 'th-aaaaa1', snoozed: { until: at(1_000) } },
      { ...thread('Needs him, back at 3 s'), id: 'th-bbbbb2', snoozed: { until: at(3_000) } },
    ] as unknown as OrgThread[]
    await emit('_ws:reconnected')
    await answerAll(snoozed)
    // The first snooze ends; the server's answer is the same list (its group does not move).
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300) })
    expect(api.pending.length, 'the first snooze\'s read').toBeGreaterThan(0)
    await answerAll(snoozed)
    // The second one is still read at its own end.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(api.pending.length, 'the second snooze\'s read').toBeGreaterThan(0)
  })

  it('a snooze\'s end answered with the very array held (an unchanged poll) still draws, and the next snooze is read', async () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString()
    const snoozed = [
      { ...thread('Working, back at 1 s'), id: 'th-aaaaa1', snoozed: { until: at(1_000) } },
      { ...thread('Needs him, back at 3 s'), id: 'th-bbbbb2', snoozed: { until: at(3_000) } },
    ] as unknown as OrgThread[]
    await emit('_ws:reconnected')
    while (api.pending.length) await answer(snoozed)
    const drawnBefore = shown!.threads
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300) })
    expect(api.pending.length, 'the first snooze\'s read').toBeGreaterThan(0)
    // api/org-threads.ts hands back the same array on `unchanged`.
    while (api.pending.length) await answer(snoozed)
    expect(shown!.threads, 'a new list object, so the lists regroup by the clock').not.toBe(drawnBefore)
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(api.pending.length, 'the second snooze\'s read').toBeGreaterThan(0)
  })

  it('the very answer judged equal before is not compared again, and nothing draws', async () => {
    const same = [thread('Ship the fix')]
    // An equal answer as a new object: compared once, kept.
    await emit('_ws:reconnected')
    while (api.pending.length) await answer(same)
    const list = shown!.threads
    const before = draws
    const spy = vi.spyOn(JSON, 'stringify')
    try {
      await emit('_ws:reconnected')
      expect(api.pending.length).toBeGreaterThan(0)
      // The same array again (an unchanged poll): no stringify of the lists at all.
      while (api.pending.length) await answer(same)
      expect(spy.mock.calls.filter(([v]) => v === same || v === list)).toHaveLength(0)
    } finally { spy.mockRestore() }
    expect(draws - before).toBe(0)
    expect(shown!.threads).toBe(list)
  })

  it('draws an equal answer after a failed read, so the failure clears', async () => {
    await emit('_ws:reconnected')
    await fail()
    expect(shown!.error).toBeTruthy()
    await emit('_ws:reconnected')
    await answerAll([thread('Ship the fix')])
    expect(shown!.error).toBeFalsy()
  })
})

/** Rows as a server with the status switches off lists them: no `status5`, so the page's own rules and the clock say what shows. */
describe('the number on the chat, where time alone moves it', () => {
  let said = 0, chipDraws = 0, chip: ReturnType<typeof createRoot> | undefined
  function Chip() { chipDraws++; said = useOrgThreadsShown(NODE); return null }
  const at = (ms: number) => new Date(Date.now() + ms).toISOString()
  const back = (ms: number): OrgThread[] => [{ ...thread('Back soon'), state: 'answered', reply: 'The gate is painted.', replyAt: '2026-12-11T00:00:00.000Z', snoozed: { until: at(ms), at: at(0) } } as unknown as OrgThread]
  beforeEach(async () => { chipDraws = 0; chip = createRoot(document.createElement('div')); await act(async () => { chip!.render(createElement(Chip)) }) })
  afterEach(async () => { await act(async () => { chip?.unmount() }) })

  it('counts a card again at its snooze\'s end, though the read for it was dropped by a reconnect and the next answer is equal', async () => {
    const rows = back(1_000)
    await emit('_ws:reconnected'); await answerAll(rows)
    expect(said).toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_300) })
    expect(api.pending.length, 'the snooze\'s own read').toBe(1)
    const list = shown!.threads
    await emit('_ws:reconnected')
    await answerAll(rows)
    expect(shown!.threads, 'the lists regroup by the clock').not.toBe(list)
    expect(said).toBe(1)
  })

  it('counts it within a minute with no read at all, and draws for no minute that changes nothing', async () => {
    await emit('_ws:reconnected'); await answerAll(back(90_000))
    const list = draws, before = chipDraws
    await act(async () => { await vi.advanceTimersByTimeAsync(60_100) })
    expect(chipDraws, 'a minute with the same count').toBe(before)
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000) })
    expect(said, 'its read is still on its way').toBe(1)
    expect(draws, 'the list draws for none of it').toBe(list)
  })

  it('names the card that came back on top within a minute with no read, for a hover title', async () => {
    let title: string | undefined
    const pill = createRoot(document.createElement('div'))
    await act(async () => { pill.render(createElement(() => { title = useOrgThreadsTitle(NODE); return null })) })
    const older = { ...thread('Older answer'), id: 'th-d4e5f6', state: 'answered', reply: 'The shed is locked.', replyAt: '2026-12-10T00:00:00.000Z', createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z' } as unknown as OrgThread
    await emit('_ws:reconnected'); await answerAll([...back(90_000), older])
    expect(title).toBe('Older answer')
    await act(async () => { await vi.advanceTimersByTimeAsync(150_100) })
    expect(title, 'its read is still on its way').toBe('Back soon')
    await act(async () => { pill.unmount() })
  })
})
