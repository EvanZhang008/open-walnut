/**
 * A task's question is a thread (experiment ask_threads, src/core/org/ask-threads.ts): every
 * question a task puts to the user is held on a thread of that task. Pure rules, in
 * invented words (a garden):
 *
 *   - placement: with the experiment on, an ask no open thread takes gets a thread Walnut opens for
 *     it (pending, marked, holding the place, never stored in needs so it buzzes nothing); off, never;
 *   - a task with Threads off holds only those threads: an old thread of it never takes the ask;
 *   - one decision, one thread: the same decision asked again (reworded, or after his answer and a
 *     report that asked nothing) goes back on its thread; another decision gets its own;
 *   - the close: an ask thread whose place came off closes when nothing else on it is open;
 *   - the read: the held projection under ask_threads alone, threads_one_card alone, both, neither;
 *   - the status: the ask item names the thread holding it, the rest of the status is the same.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-threads'))

import { setOneCard } from '../../../src/core/org/one-card.js'
import { setAskThreads, _resetThreadsForEveryTaskForTesting } from '../../../src/core/org/keeps-threads.js'
import { askPlacesOf, askScopeOf, askThreadsServed, closeEndedAskThreads, standingAskId } from '../../../src/core/org/ask-threads.js'
import { askThreadsPlaced } from '../../../src/core/org/threads-store.js'
import { askThreadFor, closedOnHisWord, placeAsk, withHeldAsk, type TaskAsk } from '../../../src/core/org/thread-report-ask.js'
import fs from 'node:fs'
import path from 'node:path'
import { enteredNeeds, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { withAskThreads } from '../../../src/core/user-status-sync.js'
import type { StatusReport, UserStatus } from '../../../src/core/user-status.js'
import { ownItemOf } from '../../../src/core/action-needed.js'
import type { ThreadClosed } from '../../../src/core/org/threads-model.js'

const T = (min: number) => new Date(Date.parse('2026-12-01T08:00:00Z') + min * 60_000).toISOString()
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'task-g', threads })
function thread(id: string, over: Partial<OrgThread> = {}): OrgThread {
  return { id, title: `Subject ${id}`, state: 'answered', createdAt: T(0), updatedAt: T(1), messages: [{ id: `tm-${id.slice(3)}`, at: T(0), text: 'A request', via: 'chat' }], ...over }
}
const ASK: TaskAsk = { id: 'ask-garden01', ask: 'Plant the tomatoes this week or next?', more: 'The soil is warm enough now. I recommend this week.' }
const plain = { id: 'task-g' }
const off = { id: 'task-g', threads_on: false }
const keeper = { id: 'task-g', threads_on: true }
const place = (f: ThreadsFile, ask: TaskAsk | null, task: object, at = T(10), reportAt?: string) => askThreadsPlaced('task-g', f, ask, at, undefined, askScopeOf(task, reportAt))

beforeEach(() => { setAskThreads(true) })
afterEach(() => { setAskThreads(false); setOneCard(false); _resetThreadsForEveryTaskForTesting() })

describe('placement opens a thread for an ask none takes', () => {
  it('flag on, a task with no threads: one marked thread, the question its title, the detail its first post, pending, holding the place', () => {
    const before = file()
    const after = place(before, ASK, plain)
    expect(after.threads).toHaveLength(1)
    const t = after.threads[0]
    expect(t).toMatchObject({ title: ASK.ask, state: 'pending', askThread: { id: ASK.id }, reportAsk: { id: ASK.id, ask: ASK.ask }, opener: { text: ASK.more, from: 'task', by: 'task:task-g' } })
    expect(t.reply).toBeUndefined()
    // Never stored in needs: no phone buzz of its own.
    expect(enteredNeeds(before, after)).toEqual([])
    expect(after.threads.filter((x) => x.state === 'needs')).toEqual([])
  })

  it('flag off: no scope, nothing opens, the place rule as before', () => {
    setAskThreads(false)
    expect(askScopeOf(plain)).toBeUndefined()
    expect(askScopeOf(keeper)).toBeUndefined()
    const two = file(thread('th-aaaa0001', { messages: [], opener: { text: 'One', at: T(3), from: 'node', by: 'task:task-g' } }), thread('th-aaaa0002', { messages: [], opener: { text: 'Two', at: T(4), from: 'node', by: 'task:task-g' } }))
    expect(place(two, ASK, keeper)).toBe(two)
    expect(place(file(), ASK, plain)).toEqual(file())
  })

  it('an Org node never holds ask threads', () => {
    expect(askScopeOf({ org_role: 'lead' })).toBeUndefined()
    expect(askScopeOf({ org_role: 'main' })).toBeUndefined()
  })

  it('a task with Threads off: its old thread never takes the ask, and stays hidden from it', () => {
    const old = thread('th-aaaa0003')
    const after = place(file(old), ASK, off)
    expect(after.threads).toHaveLength(2)
    expect(after.threads[0]).toBe(old)
    expect(askThreadsServed(off, after.threads).map((t) => t.id)).toEqual([after.threads[1].id])
  })

  it('a task that keeps Threads: the open thread that takes it takes it; with several and none taking it, a new one beside them', () => {
    const only = file(thread('th-aaaa0004'))
    const placed = place(only, ASK, keeper)
    expect(placed.threads).toHaveLength(1)
    expect(placed.threads[0].reportAsk?.id).toBe(ASK.id)
    const two = file(thread('th-aaaa0005', { messages: [], opener: { text: 'One', at: T(3), from: 'node', by: 'task:task-g' } }), thread('th-aaaa0006', { messages: [], opener: { text: 'Two', at: T(4), from: 'node', by: 'task:task-g' } }))
    const opened = place(two, ASK, keeper)
    expect(opened.threads).toHaveLength(3)
    expect(opened.threads[2]).toMatchObject({ askThread: { id: ASK.id }, reportAsk: { id: ASK.id } })
  })
})

describe('one decision, one thread', () => {
  it('a reworded ask of the same decision stays on its thread; nothing changes on a second pass', () => {
    const first = place(file(), ASK, plain)
    const again = place(first, { ...ASK, ask: 'Tomatoes: plant this week, or wait a week?' }, plain, T(20))
    expect(again.threads).toHaveLength(1)
    expect(again.threads[0].id).toBe(first.threads[0].id)
    expect(place(first, ASK, plain, T(30))).toBe(first)
  })

  it('asked again after his answer and a report that asked nothing: the same thread opens again, never a second', () => {
    const first = place(file(), ASK, plain)
    const id = first.threads[0].id
    // His answer on it (filed), then the report after it asks nothing: the place goes and it closes.
    const answered = { ...first, threads: [{ ...first.threads[0], state: 'working' as const, by: 'human' as const, messages: [{ id: 'tm-bbbb0001', at: T(12), text: 'This week', via: 'chat' as const }] }] }
    const ended = place(answered, null, plain, T(15), T(14))
    expect(ended.threads[0]).toMatchObject({ id, closed: { how: 'dropped', by: 'agent' } })
    expect(ended.threads[0].reportAsk).toBeUndefined()
    const back = place(ended, ASK, plain, T(40))
    expect(back.threads).toHaveLength(1)
    expect(back.threads[0]).toMatchObject({ id, reportAsk: { id: ASK.id } })
    expect(back.threads[0].closed).toBeUndefined()
  })

  // 2026-12-01 review: off, the place moved to a thread of the task's own while the thread Walnut
  // opened stayed out of sight holding it; on again both held it and both read as the ask's card.
  it('a place that moved while the experiment was off: on again one thread holds it, the task\'s own, and Walnut\'s closes', () => {
    const first = place(file(), ASK, keeper)
    const walnuts = first.threads[0]
    expect(walnuts).toMatchObject({ reportAsk: { id: ASK.id }, askThread: { id: ASK.id } })
    // Off: the write sees no thread of Walnut's, and the place rule puts the ask on the task's own thread.
    const own = thread('th-aaaa0001', { state: 'working', reportAsk: { id: ASK.id, at: T(20) } })
    const both = file(walnuts, own)
    const again = place(both, ASK, keeper, T(30), T(9))
    expect(again.threads.filter((t) => t.reportAsk?.id === ASK.id).map((t) => t.id)).toEqual(['th-aaaa0001'])
    expect(again.threads.find((t) => t.id === walnuts.id)).toMatchObject({ closed: { how: 'dropped', by: 'agent' } })
    expect([...askPlacesOf(keeper, again.threads)]).toEqual([[ASK.id, 'th-aaaa0001']])
    setOneCard(true)
    expect(withHeldAsk({ ...keeper, user_status: { state: 'needs', source: 'session', ask: ASK.ask, at: T(9), decision: { id: ASK.id } } as never, status_report: { state: 'needs', ask: ASK.ask, ask_id: ASK.id, at: T(9) } as never }, again.threads).filter((t) => t.heldAsk)).toHaveLength(1)
    // Nothing moves on the next pass.
    expect(place(again, ASK, keeper, T(40), T(9))).toBe(again)
  })

  it('another decision gets a thread of its own; the first one loses its place and closes', () => {
    const first = place(file(), ASK, plain)
    const other: TaskAsk = { id: 'ask-garden02', ask: 'Which mulch for the beds?' }
    const next = place(first, other, plain, T(20), T(19))
    expect(next.threads).toHaveLength(2)
    expect(next.threads[0]).toMatchObject({ id: first.threads[0].id, closed: { how: 'dropped' } })
    expect(next.threads[0].reportAsk).toBeUndefined()
    expect(next.threads[1]).toMatchObject({ askThread: { id: other.id }, reportAsk: { id: other.id } })
    // A keeper too: another decision's ask thread never takes this one.
    const k = place(first, other, keeper, T(20), T(19))
    expect(k.threads.filter((t) => t.askThread?.id === other.id)).toHaveLength(1)
  })
})

/**
 * Every close Walnut writes, by the file that writes it, and whether it rests on his reaction or his
 * words (thread-report-ask.ts closedOnHisWord). A card closed on his word keeps the standing ask's
 * place, closed; any other close hands the ask on. A new file that writes a close fails the guard
 * below until it is in this table.
 */
const CLOSERS: Array<{ file: string; what: string; closed: ThreadClosed; his: boolean }> = [
  { file: 'threads-model.ts', what: 'his own close or Acknowledge (updateThread)', closed: { how: 'acked', at: T(3), by: 'human' }, his: true },
  { file: 'threads-model.ts', what: 'a session\'s close with no word of his (updateThread)', closed: { how: 'dropped', at: T(3), by: 'agent' }, his: false },
  { file: 'threads-model.ts', what: 'a session\'s close quoting his words, or covered by his Acknowledge (updateThread)', closed: { how: 'acked', at: T(3), by: 'agent', onHisWord: true }, his: true },
  { file: 'threads-model.ts', what: 'a reaction of his closes a finished split source (ackReaction)', closed: { how: 'acked', at: T(3), by: 'agent', reacted: true }, his: true },
  { file: 'thread-ack.ts', what: 'his Acknowledge the node filed as Closed (nodePlaced)', closed: { how: 'acked', at: T(3), by: 'agent', reacted: true }, his: true },
  { file: 'thread-settle.ts', what: 'settled: he read it in the chat and went on', closed: { how: 'acked', at: T(3), by: 'agent', settled: 'chat' }, his: true },
  { file: 'thread-settle.ts', what: 'settled: a day passed, he did nothing', closed: { how: 'acked', at: T(3), by: 'agent', settled: 'day' }, his: false },
  { file: 'sign-in-card.ts', what: 'the sign-in card he put away', closed: { how: 'acked', at: T(3), by: 'human', told: true }, his: true },
  { file: 'sign-in-card.ts', what: 'the sign-in card once nothing is owed', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
  { file: 'held-thread-model.ts', what: 'a held item ended by him', closed: { how: 'acked', at: T(3), by: 'human', reacted: true, told: true }, his: true },
  { file: 'held-thread-model.ts', what: 'a held item moot by his act', closed: { how: 'dropped', at: T(3), by: 'human', told: true }, his: true },
  { file: 'held-thread-model.ts', what: 'a held item moot, or its experiment off', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
  { file: 'thread-complete-close.ts', what: 'its task completed a day ago, the answered thread quiet a day', closed: { how: 'acked', at: T(3), by: 'agent', settled: 'complete', why: 'Its task was completed.' }, his: false },
  { file: 'thread-layers.ts', what: 'a parent that only groups, closed as it is made', closed: { how: 'acked', at: T(3), by: 'agent' }, his: false },
  { file: 'thread-merged-record.ts', what: 'merged into another thread', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
  { file: 'thread-acked-since.ts', what: 'back from a merge with nothing left for him: his own Acknowledge of its replies on the kept card, counted', closed: { how: 'acked', at: T(3), by: 'human' }, his: true },
  { file: 'thread-supersede.ts', what: 'stepped aside for a newer card', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
  { file: 'sign-in-card.ts', what: 'the card of the sign-ins he owes, closed or acknowledged by him', closed: { how: 'acked', at: T(3), by: 'human', told: true }, his: true },
  { file: 'sign-in-card.ts', what: 'that card once no letter asks for a sign-in any more', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
  { file: 'ask-threads.ts', what: 'an ask thread with nothing left open', closed: { how: 'dropped', at: T(3), by: 'agent', told: true }, his: false },
]

describe('a standing ask gets its thread', () => {
  it('a place on a thread closed by anyone but him moves: its own thread, or a new one; his own close keeps it', () => {
    const held = (by: 'agent' | 'human') => thread('th-gggg0001', { state: 'pending', closed: { how: 'acked', at: T(3), by }, reportAsk: { id: ASK.id, at: T(2) } })
    const moved = place(file(held('agent')), ASK, keeper, T(10), T(9))
    expect(moved.threads.find((t) => t.id === 'th-gggg0001')?.reportAsk).toBeUndefined()
    const holder = moved.threads.find((t) => t.reportAsk?.id === ASK.id)!
    expect(holder).toMatchObject({ askThread: { id: ASK.id }, state: 'pending' })
    expect(holder.closed).toBeUndefined()
    // His own close stands: the ask is not put on another thread (placeAsk's rule).
    const his = file(held('human'))
    expect(place(his, ASK, keeper, T(10), T(9))).toBe(his)
  })

  it('every closer, as written: a close on his word keeps the place and its own ask thread stays closed; any other hands the ask on', () => {
    for (const c of CLOSERS) {
      const label = `${c.file}: ${c.what}`
      expect(closedOnHisWord({ closed: c.closed }), label).toBe(c.his)
      // A plain thread holding the place.
      const holder = file(thread('th-gggg0002', { state: 'answered', closed: c.closed, reportAsk: { id: ASK.id, at: T(2) } }))
      const a = place(holder, ASK, keeper, T(10), T(9))
      if (c.his) expect(a, label).toBe(holder)
      else expect(a.threads.find((t) => t.id === 'th-gggg0002')?.reportAsk, label).toBeUndefined()
      // Its own ask thread, the place gone (a report that asked nothing in between), asked again.
      const own = file(thread('th-gggg0003', { state: 'pending', messages: [], askThread: { id: ASK.id, at: T(1) }, closed: c.closed, updatedAt: T(3) }))
      const b = place(own, ASK, keeper, T(10), T(9))
      const t = b.threads.find((x) => x.id === 'th-gggg0003')!
      expect(t.reportAsk?.id, label).toBe(ASK.id)
      expect(b.threads, label).toHaveLength(1)
      if (c.his) expect(t.closed, label).toEqual(c.closed)
      else expect(t.closed, label).toBeUndefined()
    }
  })

  it('every file that writes a close is in the table', () => {
    const ROOT = path.resolve(__dirname, '../../..')
    const CLOSE = /closed: \{ (?:\.\.\.[\w.]+, )?how:|\.closed = \{ how:/
    const found = new Set<string>()
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (/\.tsx?$/.test(e.name) && CLOSE.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) found.add(path.basename(rel))
      }
    }
    walk('src')
    expect([...found].sort(), 'a new closer: add its rows to CLOSERS (is it on his word?)').toEqual([...new Set(CLOSERS.map((c) => c.file))].sort())
  })

  it('a report from before the phase moved still asks: the status is the same, its item keeps its own id and finds the thread by the report\'s decision', () => {
    const report = { state: 'needs', at: T(0), ask: ASK.ask, ask_id: ASK.id, ask_kind: 'single', ask_options: [{ id: 'o1', label: 'This week' }, { id: 'o2', label: 'Next week' }], ask_more: ASK.more } as StatusReport
    const standing = { state: 'needs', source: 'session', ask: ASK.ask, at: T(5) } as UserStatus
    expect(standingAskId(standing, report)).toBe(ASK.id)
    // Another ask, a close's hold, one with a decision already, or no report ask: none.
    for (const other of [{ ...standing, ask: 'Water the beds?' }, { ...standing, heldAsk: true as const }, { ...standing, decision: { id: 'ask-garden07', key: 'k' } }]) expect(standingAskId(other, report)).toBeUndefined()
    expect(standingAskId(standing, { ...report, ask_id: undefined })).toBeUndefined()
    expect(standingAskId(standing, { ...report, state: 'working' })).toBeUndefined()
    const item = ownItemOf(standing)!
    expect(item.id).toMatch(/^ask:/)
    const shown: UserStatus = { ...standing, actions: [item, { kind: 'approval', id: 'apr-1', summary: 'Run the sprinkler' }] }
    const places = new Map([[ASK.id, 'th-gggg0004']])
    const out = withAskThreads(shown, places, standingAskId(shown, report))
    expect(out).toEqual({ ...shown, actions: [{ ...item, threadId: 'th-gggg0004' }, shown.actions![1]] })
    // Without the standing id the item names nothing: the same status.
    expect(withAskThreads(shown, places)).toBe(shown)
  })
})

describe('an ask thread takes only the decision it was opened for', () => {
  const opened = () => thread('th-dddd0001', { title: ASK.ask, state: 'pending', messages: [], opener: { text: ASK.more!, at: T(1), from: 'task', by: 'task:task-g' }, askThread: { id: ASK.id, at: T(1) } })
  const mulch: TaskAsk = { id: 'ask-garden02', ask: 'Which mulch for the beds?' }
  for (const on of [true, false]) {
    it(`another decision never goes on it, the experiment ${on ? 'on' : 'off'} (no scope: the place rule alone)`, () => {
      setAskThreads(on)
      setOneCard(true)
      const alone = file(opened())
      // The only open thread is another decision's: nothing takes it.
      expect(placeAsk(alone, mulch, T(5))).toBe(alone)
      expect(askThreadFor(alone.threads, 'th-dddd0001', undefined, { id: mulch.id, ask: mulch.ask })).toBeNull()
      // Counted without it, the one plain open thread is the only one.
      const two = file(opened(), thread('th-dddd0002', { state: 'working', messages: [] }))
      expect(placeAsk(two, mulch, T(5)).threads.map((t) => t.reportAsk?.id ?? null)).toEqual([null, mulch.id])
      // Its own decision, by its id, still goes on it, in whatever words; one under another id is another decision, in the same words too.
      expect(placeAsk(alone, ASK, T(5)).threads[0].reportAsk?.id).toBe(ASK.id)
      expect(placeAsk(alone, { ...ASK, ask: 'When do the tomatoes go out?' }, T(5)).threads[0].reportAsk?.id).toBe(ASK.id)
      expect(placeAsk(alone, { ...ASK, id: 'ask-garden09' }, T(5))).toBe(alone)
    })
  }
})

describe('an ask thread whose place came off closes when nothing else is open on it', () => {
  const marked = (over: Partial<OrgThread> = {}) => thread('th-cccc0001', { state: 'pending', messages: [], opener: { text: 'Why', at: T(1), from: 'task', by: 'task:task-g' }, askThread: { id: ASK.id, at: T(1) }, ...over })
  const LEFT = 'It is asked elsewhere.'
  it('closes: no place, nothing of his unread', () => {
    expect(closeEndedAskThreads(file(marked()), {}, LEFT, T(5)).threads[0].closed).toMatchObject({ how: 'dropped', by: 'agent', why: LEFT, told: true })
  })
  it('stays: it still holds the place', () => {
    const f = file(marked({ reportAsk: { id: ASK.id, at: T(1) } }))
    expect(closeEndedAskThreads(f, {}, LEFT, T(5))).toBe(f)
  })
  it('stays: a word of his written after the report, unanswered', () => {
    const f = file(marked({ state: 'working', by: 'human', messages: [{ id: 'tm-cccc0002', at: T(4), text: 'Wait', via: 'chat' }] }))
    expect(closeEndedAskThreads(f, { reportAt: T(3) }, LEFT, T(5))).toBe(f)
    expect(closeEndedAskThreads(f, {}, LEFT, T(5))).toBe(f)
    // Written before the report: the session read it.
    expect(closeEndedAskThreads(f, { reportAt: T(4.5) }, LEFT, T(5)).threads[0].closed).toBeDefined()
    // Answered in the chat (Walnut put the reply under it): the session read it, and the reply is his to act on first.
    const answered = (acted?: { at: string; how: 'ack' }) => file(marked({ state: 'working', by: 'human', messages: [{ id: 'tm-cccc0002', at: T(4), text: 'Wait', via: 'chat', req: 1, n: 1, answer: { text: 'Ok', at: T(4.2) }, replies: [{ name: 'A1', id: 'rp-cccc00000002', n: 2, from: 'answer', kind: 'answer', at: T(4.2), filedAt: T(4.2), text: 'Ok', ...(acted ? { acted } : {}) }] }] } as unknown as Partial<OrgThread>))
    const unread = answered()
    expect(closeEndedAskThreads(unread, {}, LEFT, T(5))).toBe(unread)
    expect(closeEndedAskThreads(answered({ at: T(4.4), how: 'ack' }), {}, LEFT, T(5)).threads[0].closed).toBeDefined()
  })
  it('stays: a session wrote on it (a result he has not read, a state, a title): an ordinary thread from then on', () => {
    // The review's case: he replied, the session's line wrote its result and its report asks nothing, in one write.
    const his = [{ id: 'tm-cccc0005', at: T(2), text: 'This week', via: 'chat' as const, answer: { text: 'Planted', at: T(3) } }]
    const result = marked({ state: 'answered', reply: 'Planted on Tuesday, staked and watered.', replyAt: T(3), lineState: T(3), lineReplyAt: T(3), by: 'agent', messages: his })
    const k = place(file({ ...result, reportAsk: { id: ASK.id, at: T(1) } }), null, keeper, T(4), T(3))
    expect(k.threads[0].closed).toBeUndefined()
    expect(k.threads[0].reportAsk).toBeUndefined()
    for (const f of [
      file(result),
      file(marked({ state: 'working', by: 'task:task-g', messages: his })),
      file(marked({ state: 'answered', by: 'task:task-g', messages: his })),
      file(marked({ reply: 'Staked', replyAt: T(3), messages: his })),
      // Renamed by its session: its clock moved after Walnut opened it.
      file(marked({ title: 'Tomatoes', updatedAt: T(3), messages: his })),
    ]) expect(closeEndedAskThreads(f, { reportAt: T(9) }, LEFT, T(10))).toBe(f)
  })
  it('stays: a reply of his still on its way, stored needs, watched, or no ask thread at all', () => {
    for (const f of [
      file(marked({ messages: [{ id: 'tm-cccc0003', at: T(2), text: 'Yes', via: 'chat', delivery: { state: 'pending', at: T(2) } }] })),
      file(marked({ state: 'needs' })),
      file(marked({ watched: { at: T(2), by: 'human' } })),
      file(thread('th-cccc0004', { state: 'pending' })),
    ]) expect(closeEndedAskThreads(f, { reportAt: T(9) }, LEFT, T(10))).toBe(f)
  })
})

describe('the held read', () => {
  const asking = (task: object): Parameters<typeof withHeldAsk>[0] => ({
    id: 'task-g', phase: 'NEED_ACTION', status: 'todo', ...task,
    user_status: { state: 'needs', source: 'session', ask: ASK.ask, decision: { id: ASK.id, key: ASK.id }, actions: [{ kind: 'ask', id: ASK.id, summary: ASK.ask, detail: ASK.more }] },
  } as Parameters<typeof withHeldAsk>[0])
  const placed = () => place(file(), ASK, plain).threads

  it('ask_threads alone reads it, for a task with Threads off too', () => {
    const [t] = withHeldAsk(asking(off), placed())
    expect(t).toMatchObject({ state: 'needs', askId: ASK.id, heldAsk: { id: ASK.id, ask: ASK.ask, more: ASK.more } })
  })
  it('threads_one_card alone reads it for a keeper, never for a task with Threads off', () => {
    const threads = placed()
    setAskThreads(false)
    setOneCard(true)
    expect(withHeldAsk(asking(keeper), threads)[0].heldAsk?.id).toBe(ASK.id)
    expect(withHeldAsk(asking(off), threads)[0].heldAsk).toBeUndefined()
  })
  it('both on: read once; both off: as stored', () => {
    const threads = placed()
    setOneCard(true)
    expect(withHeldAsk(asking(off), threads)[0].heldAsk?.id).toBe(ASK.id)
    setOneCard(false)
    setAskThreads(false)
    expect(withHeldAsk(asking(off), threads)[0]).toBe(threads[0])
  })
})

describe('the status names the thread on its ask item', () => {
  const status: UserStatus = { state: 'needs', source: 'session', ask: ASK.ask, actions: [{ kind: 'ask', id: ASK.id, summary: ASK.ask }, { kind: 'approval', id: 'apr-1', summary: 'Run the sprinkler' }] }
  it('the ask item gains threadId; everything else is the same', () => {
    const threads = place(file(), ASK, plain).threads
    const places = askPlacesOf(plain, threads)
    expect([...places]).toEqual([[ASK.id, threads[0].id]])
    const out = withAskThreads(status, places)
    expect(out.actions?.[0]).toEqual({ ...status.actions![0], threadId: threads[0].id })
    const { actions: a, ...restOut } = out
    const { actions: b, ...restIn } = status
    expect(restOut).toEqual(restIn)
    expect(a?.[1]).toBe(b?.[1])
    // No place: the very same status.
    expect(withAskThreads(status, new Map())).toBe(status)
    expect(withAskThreads(status, undefined)).toBe(status)
  })
  it('a snoozed, closed or old unmarked thread names nothing for a task with Threads off', () => {
    const t = place(file(), ASK, plain).threads[0]
    expect(askPlacesOf(off, [{ ...t, snoozed: { until: T(10_000), at: T(15), by: 'human' } }], Date.parse(T(20))).size).toBe(0)
    expect(askPlacesOf(off, [{ ...t, closed: { how: 'acked', at: T(2), by: 'human' } }]).size).toBe(0)
    expect(askPlacesOf(off, [thread('th-dddd0001', { reportAsk: { id: ASK.id, at: T(1) } })]).size).toBe(0)
    expect(askPlacesOf(keeper, [thread('th-dddd0001', { reportAsk: { id: ASK.id, at: T(1) } })]).size).toBe(1)
  })
})
