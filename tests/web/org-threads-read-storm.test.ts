/**
 * A node's Threads are read at most once at a time, whatever asks for it and however many
 * surfaces show the node (2026-11-21, live: one Mac app window on /org read a VP's Threads 2 to 4
 * at a time about every 1.5 s, 1604 reads in an hour; each task listed on a thread that changed
 * started one read per surface, in parallel. The page's connection pool filled, every other
 * request waited 20 to 60 s and was rejected: "GET unknown request rejected in the page").
 *
 * The class: every way a read of a node's threads starts. They are enumerated from the hook's
 * source (each `load('<why>')` and each event it listens to), and every one is driven here while
 * a read is on its way; a new way that calls the fetch past the scheduler fails the source check.
 *
 * And the live card's queue list (org-threads:queued, core/org/turn-queued.ts): the event alone
 * changes which of his messages the card's words answer, with no read; a read already on its way
 * does not put its older list back (review 1206 livebox r2, M1').
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const api = vi.hoisted(() => ({
  inFlight: 0, maxInFlight: 0, calls: 0,
  pending: [] as Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }>,
  auto: null as null | (() => unknown),
}))
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: () => {
    api.calls++
    api.inFlight++
    api.maxInFlight = Math.max(api.maxInFlight, api.inFlight)
    const done = <T,>(p: Promise<T>) => p.finally(() => { api.inFlight-- })
    if (api.auto) return done(Promise.resolve(api.auto()))
    return done(new Promise((resolve, reject) => { api.pending.push({ resolve, reject }) }))
  },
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
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useOrgThreads, resetOrgThreadsForTest, OWNER_READ_GAP_MS, ownerReadWait } = await import('../../web/src/components/org/useOrgThreads')
const { hearQueued, onQueue, queuedOf } = await import('../../web/src/components/org/queued-now')
const { liveAnswers } = await import('../../web/src/components/org/card-live-thread')

const NODE = 'vp-node-1'
const thread = (title: string): OrgThread => ({
  id: 'th-a1b2c3', title, state: 'working', messages: [], tasks: ['team-task-1'],
  createdAt: '2026-11-21T00:00:00.000Z', updatedAt: '2026-11-21T00:00:00.000Z',
} as unknown as OrgThread)

let root: ReturnType<typeof createRoot> | undefined
let surfaces: Array<ReturnType<typeof useOrgThreads>> = []
/** A surface as it stands now: its rows with the queue's list on them, as the words being written read a row (queued-now.ts onQueue). That each surface is told of a move is held where words are drawn (thread-pane-one-card-draws.test.ts). */
function Surface({ i }: { i: number }) {
  const state = useOrgThreads(NODE, true)
  surfaces[i] = { ...state, get threads() { return state.threads?.map((t) => onQueue(t, queuedOf(t.id))) ?? null } }
  return null
}
/** The Org page's node, its chat's Threads pane and its top thread: three surfaces of one node. */
async function mount(n = 3) {
  await act(async () => { root!.render(createElement('div', null, ...Array.from({ length: n }, (_, i) => createElement(Surface, { key: i, i })))) })
}
const emit = async (name: string, data: unknown) => { await act(async () => { for (const h of bus.get(name) ?? []) h(data) }) }
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const answer = async (list: OrgThread[]) => { await act(async () => { api.pending.shift()!.resolve(list); await vi.advanceTimersByTimeAsync(0) }) }

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(api, { inFlight: 0, maxInFlight: 0, calls: 0, pending: [], auto: null })
  bus.clear()
  resetOrgThreadsForTest()
  surfaces = []
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  vi.useRealTimers()
})

describe('a node is never read twice at once', () => {
  it('three surfaces opening the node read it once', async () => {
    await mount()
    expect(api.calls).toBe(1)
    await answer([thread('one')])
    expect(surfaces.every((s) => s.threads?.[0]?.title === 'one')).toBe(true)
  })

  it('every ask while a read is out, from every surface and reason, becomes one read after it', async () => {
    await mount()
    await answer([thread('one')])
    api.calls = 0
    // A read on its way (a thread changed), then every other way a read starts, several times.
    await emit('org-threads:changed', { taskId: NODE })
    for (let i = 0; i < 4; i++) {
      await emit('org-threads:changed', { taskId: NODE })
      await emit('_ws:reconnected', {})
      await emit('task:updated', { task: { id: 'team-task-1', title: `step ${i}` } })
      await tick(OWNER_READ_GAP_MS)
    }
    await act(async () => { surfaces[0].heard('th-a1b2c3', undefined, 'go on') })
    await act(async () => { await surfaces[1].update('th-a1b2c3', { watch: true }) })
    expect(api.maxInFlight).toBe(1)
    expect(api.calls).toBe(1)
    await answer([thread('old')])
    // The read after them all, and nothing after that.
    expect(api.calls).toBe(2)
    await answer([thread('two')])
    await tick(OWNER_READ_GAP_MS * 2)
    expect(api.calls).toBe(2)
    expect(api.maxInFlight).toBe(1)
    expect(surfaces[2].threads?.[0]?.title).toBe('two')
  })

  it('an answer that left before his write is not drawn over it', async () => {
    await mount()
    await answer([thread('one')])
    await emit('org-threads:changed', { taskId: NODE })
    await act(async () => { await surfaces[0].update('th-a1b2c3', { title: 'renamed' } as never) })
    await answer([thread('before the write')])
    expect(surfaces[0].threads?.[0]?.title).not.toBe('before the write')
    await answer([thread('after the write')])
    expect(surfaces[0].threads?.[0]?.title).toBe('after the write')
  })

  it('a read that fails still lets the read asked meanwhile go', async () => {
    await mount()
    await answer([thread('one')])
    await emit('org-threads:changed', { taskId: NODE })
    await emit('org-threads:changed', { taskId: NODE })
    await act(async () => { api.pending.shift()!.reject(new Error('offline')); await vi.advanceTimersByTimeAsync(0) })
    expect(api.calls).toBe(3)
    await answer([thread('back')])
    expect(surfaces[0].threads?.[0]?.title).toBe('back')
    expect(api.maxInFlight).toBe(1)
  })

  it('a failed read shows on every surface until any later read succeeds, a listed task\'s change included', async () => {
    await mount()
    await answer([thread('one')])
    await emit('org-threads:changed', { taskId: NODE })
    await act(async () => { api.pending.shift()!.reject(new Error('timed out')); await vi.advanceTimersByTimeAsync(0) })
    expect(surfaces.map((x) => !!x.error)).toEqual([true, true, true])
    await emit('task:updated', { task: { id: 'team-task-1' } })
    await tick(OWNER_READ_GAP_MS)
    await answer([thread('fresh')])
    expect(surfaces.map((x) => x.error)).toEqual([null, null, null])
    expect(surfaces[0].threads?.[0]?.title).toBe('fresh')
  })

  it('a node nobody shows any more is not read for a listed task\'s change', async () => {
    await mount()
    await answer([thread('one')])
    await emit('task:updated', { task: { id: 'team-task-1' } })
    await act(async () => { root!.render(createElement('div')) })
    await tick(OWNER_READ_GAP_MS * 2)
    expect(api.calls).toBe(1)
  })

  it('a busy team (a listed task changing every 100 ms for a minute) reads the node once per gap, for all surfaces', async () => {
    api.auto = () => [thread('busy')]
    await mount()
    await tick(0)
    api.calls = 0
    for (let t = 0; t < 60_000; t += 100) {
      await emit('task:updated', { task: { id: 'team-task-1', updated_at: new Date(Date.UTC(2026, 11, 14) + t).toISOString() } })
      await tick(100)
    }
    expect(api.calls).toBeLessThanOrEqual(60_000 / OWNER_READ_GAP_MS + 1)
    expect(api.calls).toBeGreaterThanOrEqual(60_000 / OWNER_READ_GAP_MS - 1)
    // A task no thread lists starts no read (the busy stream's last read has gone first).
    await tick(OWNER_READ_GAP_MS * 2)
    api.calls = 0
    for (let i = 0; i < 20; i++) await emit('task:updated', { task: { id: 'someone-else', title: `step ${i}` } })
    await tick(OWNER_READ_GAP_MS * 2)
    expect(api.calls).toBe(0)
  })

  it('the same listed task again (an event repeated, a write that changed nothing) starts no read; a change does', async () => {
    api.auto = () => [thread('one')]
    await mount()
    await tick(0)
    api.calls = 0
    const same = { task: { id: 'team-task-1', title: 'Ship it', updated_at: '2026-12-14T01:00:00.000Z' } }
    await emit('task:updated', same)
    await tick(OWNER_READ_GAP_MS)
    expect(api.calls).toBe(1)
    for (let i = 0; i < 10; i++) { await emit('task:updated', { task: { ...same.task } }); await tick(OWNER_READ_GAP_MS) }
    expect(api.calls).toBe(1)
    await emit('task:updated', { task: { ...same.task, title: 'Ship it today' } })
    await tick(OWNER_READ_GAP_MS)
    expect(api.calls).toBe(2)
    // A completion is never skipped for looking the same.
    await emit('task:completed', { task: { ...same.task, title: 'Ship it today' } })
    await tick(OWNER_READ_GAP_MS)
    expect(api.calls).toBe(3)
  })

  it('a slow server is read less often: the next read waits twice as long as the last took, from its end', async () => {
    await mount()
    await answer([thread('one')])
    api.calls = 0
    let n = 0
    const change = () => emit('task:updated', { task: { id: 'team-task-1', title: `step ${n++}` } })
    await change()
    await tick(150)
    expect(api.calls).toBe(1)
    // That read takes 4 s: the next read for a change waits 8 s from its end, not 5 s from its start.
    await tick(4_000)
    await answer([thread('slow')])
    await change()
    await tick(7_900)
    expect(api.calls).toBe(1)
    await tick(200)
    expect(api.calls).toBe(2)
    expect(api.maxInFlight).toBe(1)
  })

  it('a change heard while a read is on its way is read once after it, its wait from that read\'s end; a read started since covers it', async () => {
    await mount()
    await answer([thread('one')])
    api.calls = 0
    await emit('org-threads:changed', { taskId: NODE })
    expect(api.calls).toBe(1)
    await emit('task:updated', { task: { id: 'team-task-1', title: 'changed while out' } })
    await tick(1_000)
    // Never two at once: the read for the change waits for the one out (1 s), then twice that from its end.
    expect(api.calls).toBe(1)
    await answer([thread('old')])
    await tick(1_999)
    expect(api.calls).toBe(1)
    await tick(2)
    expect(api.calls).toBe(2)
    await answer([thread('new')])
    await tick(OWNER_READ_GAP_MS * 2)
    expect(api.calls).toBe(2)
    // A change, then a read for another reason before its timer: that read shows it, no second one.
    await emit('task:updated', { task: { id: 'team-task-1', title: 'changed again' } })
    await emit('org-threads:changed', { taskId: NODE })
    expect(api.calls).toBe(3)
    await answer([thread('newer')])
    await tick(OWNER_READ_GAP_MS * 3)
    expect(api.calls).toBe(3)
    expect(api.maxInFlight).toBe(1)
  })
})

describe('ownerReadWait: when the next read for a listed task\'s change may start', () => {
  const at = { ownerReadAt: 0, readEndedAt: 0, readTookMs: 0 }
  it('a node never read waits only the burst delay', () => {
    expect(ownerReadWait(at, 1_000_000)).toBe(150)
  })
  it('a fast server: at most one read per gap, from its start (today\'s promise)', () => {
    expect(ownerReadWait({ ownerReadAt: 10_000, readEndedAt: 10_050, readTookMs: 50 }, 11_000)).toBe(OWNER_READ_GAP_MS - 1_000)
    // A fast read for another reason just ended: a change after it is read after the burst delay.
    expect(ownerReadWait({ ownerReadAt: 0, readEndedAt: 11_000, readTookMs: 40 }, 11_000)).toBe(150)
  })
  it('a slow server: twice as long as the last read took, from its end, when that is later than the gap', () => {
    expect(ownerReadWait({ ownerReadAt: 10_000, readEndedAt: 13_000, readTookMs: 3_000 }, 13_000)).toBe(6_000)
    expect(ownerReadWait({ ownerReadAt: 10_000, readEndedAt: 11_000, readTookMs: 1_000 }, 11_000)).toBe(OWNER_READ_GAP_MS - 1_000)
    // The last read was for another reason (a mount, his write): its length counts all the same.
    expect(ownerReadWait({ ownerReadAt: 0, readEndedAt: 13_000, readTookMs: 3_000 }, 13_000)).toBe(6_000)
  })
  it('long after the last read, the burst delay again', () => {
    expect(ownerReadWait({ ownerReadAt: 10_000, readEndedAt: 13_000, readTookMs: 3_000 }, 100_000)).toBe(150)
  })
})

describe('every read of a node goes through the one scheduler', () => {
  const file = path.join(__dirname, '../../web/src/components/org/useOrgThreads.ts')
  const src = fs.readFileSync(file, 'utf8')
  it('the fetch is called in one place, the read that keeps one in flight', () => {
    const webSrc = path.join(__dirname, '../../web/src')
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) {
          const n = (fs.readFileSync(p, 'utf8').match(/\bfetchOrgThreads\(/g) ?? []).length
          for (let i = 0; i < n; i++) callers.push(path.relative(webSrc, p))
        }
      }
    }
    walk(webSrc)
    // The definition in api/org-threads.ts, and the one call in startRead.
    expect(callers.sort()).toEqual(['api/org-threads.ts', 'components/org/useOrgThreads.ts'])
    expect(src).toMatch(/function startRead\([^)]*\)[^{]*\{[\s\S]*?fetchOrgThreads\(taskId\)/)
  })
  it('every reason a surface reads for is one this test drives', () => {
    const reasons = new Set([...src.matchAll(/\bload\('([a-z-]+)'\)/g)].map((m) => m[1]))
    const events = new Set([...src.matchAll(/useEvent\('([^']+)'/g)].map((m) => m[1]))
    // Driven above: open (mount), changed, reconnect, owner-changed (task:updated), write (update, heard).
    // failed goes the way write does (DROPS_IN_FLIGHT); snooze-ended is a timer of its own read.
    expect([...reasons].sort()).toEqual(['changed', 'failed', 'open', 'reconnect', 'snooze-ended', 'write'])
    // org-threads:queued is no read (driven below): its list is kept beside the rows (queued-now.ts).
    expect([...events].sort()).toEqual(['_ws:reconnected', 'org-threads:changed', 'org-threads:queued', 'task:completed', 'task:deleted', 'task:updated'])
    // An owner change never reads by itself: it goes through the node-wide, throttled timer.
    expect(src).not.toMatch(/load\('owner-changed'\)/)
  })
})

describe('the live card\'s queue list (org-threads:queued) stands at once, with no read', () => {
  const SID = 'session-bakery-1'
  /** His two questions on the thread, neither answered yet; `queued` as the server's read gives it. */
  const asked = (queued?: Record<string, string[]>): OrgThread => ({
    ...thread('Loaves'),
    messages: [{ id: 'tm-q1', text: 'How many loaves?', at: '2026-12-06T10:00:00.000Z' }, { id: 'tm-q2', text: 'And rolls?', at: '2026-12-06T10:01:00.000Z' }],
    ...(queued ? { queued } : {}),
  } as unknown as OrgThread)
  const picked = (i = 0) => liveAnswers(surfaces[i].threads![0]!, SID).at(-1)?.id ?? null

  it('the event alone changes which message the words answer, on every surface, and reads nothing', async () => {
    await mount()
    await answer([asked({ [SID]: ['tm-q2'] })])
    expect(surfaces.map((_, i) => picked(i))).toEqual(['tm-q1', 'tm-q1', 'tm-q1'])
    const calls = api.calls
    // The CLI took his second question too: the list empties.
    await emit('org-threads:queued', { taskId: NODE, queued: {} })
    expect(surfaces.map((x) => x.threads?.[0]?.queued)).toEqual([undefined, undefined, undefined])
    expect(surfaces.map((_, i) => picked(i))).toEqual(['tm-q2', 'tm-q2', 'tm-q2'])
    // Both wait again (a new turn not started): none of his is the one.
    await emit('org-threads:queued', { taskId: NODE, queued: { 'th-a1b2c3': { [SID]: ['tm-q1', 'tm-q2'] } } })
    expect(surfaces[0].threads?.[0]?.queued).toEqual({ [SID]: ['tm-q1', 'tm-q2'] })
    expect(picked()).toBeNull()
    expect(api.calls, 'no read for the event').toBe(calls)
  })

  it('a read on its way when the event came does not put its older list back', async () => {
    await mount()
    await answer([asked({ [SID]: ['tm-q2'] })])
    // A thread change starts a read; the server answered it before the CLI took the second question.
    await emit('org-threads:changed', { taskId: NODE })
    await emit('org-threads:queued', { taskId: NODE, queued: {} })
    await answer([asked({ [SID]: ['tm-q2'] })])
    expect(surfaces[0].threads?.[0]?.queued, 'the event\'s list, newer than the read').toBeUndefined()
    expect(picked()).toBe('tm-q2')
    // A read that starts after the event is the server's word again.
    await emit('org-threads:changed', { taskId: NODE })
    await answer([asked({ [SID]: ['tm-q1'] })])
    expect(surfaces[0].threads?.[0]?.queued).toEqual({ [SID]: ['tm-q1'] })
    expect(picked()).toBe('tm-q2')
  })

  it('an event for another node changes nothing here; this node\'s does', async () => {
    await mount()
    await answer([asked()])
    await emit('org-threads:queued', { taskId: 'another-node', queued: { 'th-a1b2c3': { [SID]: ['tm-q2'] } } })
    expect(surfaces[0].threads?.[0]?.queued).toBeUndefined()
    expect(picked()).toBe('tm-q2')
    await emit('org-threads:queued', { taskId: NODE, queued: { 'th-a1b2c3': { [SID]: ['tm-q2'] } } })
    expect(picked()).toBe('tm-q1')
  })

  it('a thread that moved here from another node keeps nothing of the list that node said, from this node\'s first read of it', async () => {
    hearQueued('its-node-before', { 'th-a1b2c3': { [SID]: ['tm-q2'] }, 'th-below': { [SID]: ['tm-b1'] } })
    await mount()
    // Another thread stands here as one of a task below: its own node's list stays.
    await answer([asked(), { ...thread('Ovens'), id: 'th-below', owner: { task_id: 'its-node-before' } } as unknown as OrgThread])
    expect(surfaces[0].threads?.[0]?.queued).toBeUndefined()
    expect(picked()).toBe('tm-q2')
    expect(queuedOf('th-below')).toEqual({ [SID]: ['tm-b1'] })
    // The node before says its list again: it holds the thread no more.
    hearQueued('its-node-before', {})
    await emit('org-threads:queued', { taskId: NODE, queued: { 'th-a1b2c3': { [SID]: ['tm-q2'] } } })
    hearQueued('its-node-before', {})
    expect(picked(), 'this node\'s list is not the other node\'s to end').toBe('tm-q1')
  })

  it('and so when this node\'s own list was told while that first read was on its way', async () => {
    hearQueued('its-node-before', { 'th-a1b2c3': { [SID]: ['tm-q2'] } })
    await mount()
    await emit('org-threads:queued', { taskId: NODE, queued: {} })
    await answer([asked()])
    expect(surfaces[0].threads?.[0]?.queued).toBeUndefined()
    expect(picked()).toBe('tm-q2')
  })

  it('a read of the node a thread moved away from ends nothing of the list its node now told', async () => {
    hearQueued('its-node-now', { 'th-a1b2c3': { [SID]: ['tm-q2'] } })
    await mount()
    // The node it left keeps a closed record of it: the same id, where it went, and no owner.
    await answer([{ ...asked(), movedTo: { task: 'its-node-now', title: 'Kitchen', at: new Date(0).toISOString(), by: 'walnut' } }])
    expect(queuedOf('th-a1b2c3'), 'the list of the node it lives at').toEqual({ [SID]: ['tm-q2'] })
  })

  it('with no list (an older server: no field, no event) the older rule holds: the newest with no answer', async () => {
    await mount()
    await answer([asked()])
    expect(surfaces[0].threads?.[0]?.queued).toBeUndefined()
    expect(picked()).toBe('tm-q2')
    // An event with no list is no list: nothing changes.
    await emit('org-threads:queued', { taskId: NODE })
    expect(picked()).toBe('tm-q2')
    // A newer server's list moves it.
    await emit('org-threads:queued', { taskId: NODE, queued: { 'th-a1b2c3': { [SID]: ['tm-q2'] } } })
    expect(picked()).toBe('tm-q1')
  })
})

describe('a second change heard while the first still waits for its read', () => {
  const row = (held: boolean): OrgThread => ({
    ...thread('The far bed'), tasks: [], state: held ? 'needs' : 'working', reportAsk: { id: 'ask-1', at: '2026-11-21T00:00:00.000Z' },
    ...(held ? { heldAsk: { id: 'ask-1', ask: 'Which lamp?', was: 'working' } } : {}),
  } as unknown as OrgThread)
  const asks = () => !!surfaces[0]!.threads?.[0]?.heldAsk
  const status = (state: string) => emit('task:updated', { task: { id: NODE, user_status: { state } } })

  for (const between of [false, true]) it(`is read too, with ${between ? 'a read for another reason' : 'no read'} between the two: a question that waits comes back without a reload`, async () => {
    let waits = true
    api.auto = () => [row(waits)]
    await mount(1); await tick(10_000)
    expect(asks()).toBe(true)
    // A short turn of the task: while it runs, its status asks nothing.
    waits = false; await status('working')
    if (between) { await emit('org-threads:changed', { taskId: NODE }); await tick(20); expect(asks(), 'read in the turn').toBe(false) }
    waits = true; await status('needs')
    await tick(10_000)
    expect(asks(), 'after the turn').toBe(true)
    const calls = api.calls
    await tick(60_000)
    expect(api.calls, 'and nothing reads on').toBe(calls)
  })
})
