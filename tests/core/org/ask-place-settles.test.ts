/**
 * A task's ask placed on its threads settles after one write. The placement runs on every status
 * derive, and a write of it derives the status again: a rule that answers "changed" about its own
 * result loops for as long as the server runs. 2026-12-23: one thread held the place of a decision
 * under the mark of another (a merge moved the place there), the decision's own thread beside it;
 * each look took the place from one and gave it back to the other with a new time, and the node
 * (183 threads, 7 MB) was parsed and stored without a pause for three hours.
 *
 * Every pair of thread shapes is tried, so a new rule that does not settle fails here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-place-settles'))

import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { askThreadsPlaced } from '../../../src/core/org/threads-store.js'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { carriedDecision } from '../../../src/core/org/thread-merge-way.js'
import type { TaskAsk } from '../../../src/core/org/thread-report-ask.js'
import { placeWithin, PLACE_WINDOW_MS, PLACE_WRITES_MAX, _resetPlaceBrakeForTesting } from '../../../src/core/org/ask-place-brake.js'

const NODE = 'task-g'
const T = (min: number) => new Date(Date.parse('2026-12-01T08:00:00Z') + min * 60_000).toISOString()
const ASK: TaskAsk = { id: 'ask-garden01', ask: 'Plant the tomatoes this week or next?' }
const OLDER = 'ask-garden02'
const OTHER_WORDS = 'Which mulch for the beds?'
const stored = (f: ThreadsFile): ThreadsFile => normalizeThreads(JSON.parse(JSON.stringify(f)), NODE)
const file = (...threads: OrgThread[]): ThreadsFile => stored({ version: 1, taskId: NODE, threads })
const place = (f: ThreadsFile, ask: TaskAsk | null, markedOnly: boolean, at: string) => askThreadsPlaced(NODE, f, ask, at, undefined, { markedOnly })
const holders = (f: ThreadsFile) => f.threads.filter((t) => t.reportAsk?.id === ASK.id).map((t) => t.id)

/** The place on a card opened for another decision that waits on him for something: no read shows the ask there. */
const hidden = (f: ThreadsFile) => f.threads.some((t) => t.reportAsk?.id === ASK.id && t.askThread && t.askThread.id !== ASK.id && t.state === 'needs' && !t.closed)

const MARKS = { unmarked: {}, own: { askThread: { id: ASK.id, at: T(1) } }, older: { askThread: { id: OLDER, at: T(1) } } }
const PLACES = {
  none: {}, held: { reportAsk: { id: ASK.id, at: T(1), ask: ASK.ask } },
  'held, other words': { reportAsk: { id: ASK.id, at: T(1), ask: OTHER_WORDS } }, 'another held': { reportAsk: { id: OLDER, at: T(1), ask: OTHER_WORDS } },
}
const STATES = {
  pending: { state: 'pending' }, 'needs it': { state: 'needs', ask: ASK.ask, askId: ASK.id, needsAt: T(1) }, 'needs another': { state: 'needs', ask: OTHER_WORDS, askId: 'ak-0000000001', needsAt: T(1) },
}
const ENDS = {
  open: {}, 'closed by the task': { closed: { how: 'dropped', at: T(2), by: 'agent', told: true } }, 'closed by him': { closed: { how: 'done', at: T(2), by: 'human' } }, moved: { movedTo: { task: 'task-h', id: 'th-bbbb0001', at: T(2) } },
}
type Shape = { name: string; over: Partial<OrgThread> }
const SHAPES: Shape[] = Object.entries(MARKS).flatMap(([m, a]) => Object.entries(PLACES).flatMap(([p, b]) => Object.entries(STATES).flatMap(([s, c]) => Object.entries(ENDS).map(([e, d]) => ({ name: `${m}, ${p}, ${s}, ${e}`, over: { ...a, ...b, ...c, ...d } as Partial<OrgThread> })))))
const thread = (id: string, over: Partial<OrgThread>): OrgThread => ({ id, title: `Subject ${id}`, state: 'pending', createdAt: T(0), updatedAt: T(1), messages: [], opener: { text: `Post of ${id}`, at: T(0), from: 'task', by: `task:${NODE}` }, ...over } as OrgThread)

beforeEach(() => { setAskThreads(true); _resetPlaceBrakeForTesting() })
afterEach(() => { setAskThreads(false) })

describe('a placed ask settles', () => {
  it('every pair of threads: the second look at the stored result changes nothing, one thread holds it, never a card that hides it', () => {
    const bad: string[] = []
    // Each shape as stored, once per place in the file: the placement never changes what it is given.
    const at = (id: string) => SHAPES.map((s) => ({ name: s.name, t: file(thread(id, s.over)).threads[0]! }))
    const second = at('th-aaaa0002')
    for (const a of at('th-aaaa0001')) for (const b of second) for (const markedOnly of [false, true]) for (const ask of [ASK, null]) {
      const read: ThreadsFile = { version: 1, taskId: NODE, threads: [a.t, b.t] }
      const wrote = place(read, ask, markedOnly, T(10))
      const once = wrote === read ? read : stored(wrote)
      if (place(once, ask, markedOnly, T(20)) !== once || (ask && holders(once).length > 1) || (ask && hidden(once))) bad.push(`[${a.name}] + [${b.name}] markedOnly=${markedOnly} ask=${!!ask}`)
    }
    expect(bad.slice(0, 10), `${bad.length} pairs never settle`).toEqual([])
  }, 60_000)

  it('the pair of 2026-12-23: the merged card waits on him for something else, so the ask stays on its own thread, open', () => {
    const merged = thread('th-aaaa0001', { ...MARKS.older, ...PLACES.held, ...STATES['needs another'] } as Partial<OrgThread>)
    const after = place(file(merged, thread('th-aaaa0002', { ...MARKS.own, ...PLACES.held })), ASK, false, T(10))
    expect(holders(after)).toEqual(['th-aaaa0002'])
    expect(after.threads[1].closed).toBeUndefined()
    expect(place(stored(after), ASK, false, T(20))).toEqual(stored(after))
  })

  it('two cards of one decision that wait on nothing: the first keeps the place, and the second closes', () => {
    const merged = thread('th-aaaa0001', { ...MARKS.own, ...PLACES.held })
    const second = thread('th-aaaa0002', { ...MARKS.own, ...PLACES.held })
    const after = place(file(merged, second), ASK, false, T(10))
    expect(holders(after)).toEqual(['th-aaaa0001'])
    expect(after.threads[1]).toMatchObject({ closed: { how: 'dropped', by: 'agent' } })
  })

  it('a card still marked with another decision holds the ask in its very words: by its id the ask is on its own card, which stays open', () => {
    const merged = thread('th-aaaa0001', { ...MARKS.older, ...PLACES.held })
    const after = place(file(merged, thread('th-aaaa0002', { ...MARKS.own, ...PLACES.held })), ASK, false, T(10))
    expect(holders(after)).toEqual(['th-aaaa0002'])
    expect(after.threads[1].closed).toBeUndefined()
    expect(place(stored(after), ASK, false, T(20))).toEqual(stored(after))
  })

  it('a merge that moves the place moves the mark with it, so the ask reworded finds the card and opens no second one', () => {
    const into = thread('th-aaaa0001', { ...MARKS.older, state: 'answered', reply: 'The beds are ready.', replyAt: T(1) } as Partial<OrgThread>)
    const from = thread('th-aaaa0002', { ...MARKS.own, ...PLACES.held })
    const kept = carriedDecision(into, from, { certain: false, stated: false })
    expect(kept).toMatchObject({ reportAsk: { id: ASK.id }, askThread: { id: ASK.id } })
    const again = place(file(kept), { ...ASK, ask: 'The seedlings are tall: do they go in the ground now?' }, false, T(10))
    expect(again.threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.id)).toEqual(['th-aaaa0001'])
  })
})

describe('the brake', () => {
  const place = (task: string, report: string, now: number, changes = true) => placeWithin(task, report, async () => changes, now)
  it('stops the placements of one report after a few writes in a window, never another report, task or window', async () => {
    for (let i = 0; i < PLACE_WRITES_MAX; i++) expect(await place('task-a', 'r1', i)).toBe(true)
    expect(await place('task-a', 'r1', 10)).toBe(false)
    expect(await place('task-b', 'r1', 10)).toBe(true)
    expect(await place('task-a', 'r2', 11)).toBe(true)
    for (let i = 1; i < PLACE_WRITES_MAX; i++) await place('task-a', 'r2', 11)
    expect(await place('task-a', 'r2', 12)).toBe(false)
    expect(await place('task-a', 'r2', 11 + PLACE_WINDOW_MS)).toBe(true)
  })

  it('counts what changed a thread: looks made at once that each ask for one placement are one', async () => {
    let on = ''
    const look = (to: string) => placeWithin('task-a', 'r1', async () => { await Promise.resolve(); const changes = on !== to; on = to; return changes }, 5)
    for (const to of ['card', '', 'card']) expect((await Promise.all([1, 2, 3, 4].map(() => look(to)))).filter(Boolean)).toHaveLength(1)
    expect([await look(''), on]).toEqual([true, ''])
  })

  it('a placement that never settles, looked at again each time the brake lets go, writes less and less', async () => {
    vi.useFakeTimers()
    try {
      const at: number[] = [], from = Date.now()
      const look = async () => { for (let i = 0; i < 20; i++) if (await placeWithin('task-c', 'r1', async () => true, Date.now(), () => void look())) at.push(Math.round((Date.now() - from) / PLACE_WINDOW_MS)) }
      await look()
      await vi.advanceTimersByTimeAsync(60 * PLACE_WINDOW_MS)
      expect([...new Set(at)]).toEqual([0, 1, 3, 7, 15, 31])
      expect(at).toHaveLength(6 * PLACE_WRITES_MAX)
    } finally { vi.useRealTimers() }
  })
})
