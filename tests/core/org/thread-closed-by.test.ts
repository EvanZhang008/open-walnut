/**
 * Who closed a thread (src/core/org/thread-closed-by.ts), the one rule every line door reads: its
 * window for a session's line, the one reopen write, and the two places a closed parent meets a
 * branch: a branch under a thread Walnut closed by itself is let through and leaves the parent closed
 * (thread-layers.ts), and an open branch never keeps a parent from Walnut's close (thread-settle.ts
 * waitsOnHim). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { closedBy, closedByHim, CLOSED_BY, opensForLine, reopened, reopenedState, REOPEN_WINDOW_MS, settledByWalnut, settledUpdate } from '../../../src/core/org/thread-closed-by.js'
import { ARCHIVE_AFTER_MS } from '../../../src/core/org/thread-groups.js'
import { settledByWalnut as settleReexport, waitsOnHim } from '../../../src/core/org/thread-settle.js'
import { branchFor, withBranch } from '../../../src/core/org/thread-layers.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { HIDDEN_STATES, THREAD_STATES, ThreadError, updateThread, type OrgThread, type ThreadClosed, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { underHisClose } from '../../../src/core/org/thread-under.js'

const AT = '2026-12-11T08:00:00.000Z'
function bed(id: string, closed?: ThreadClosed, more: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Bed ${id.slice(-2)}`, titled: true, state: 'answered', createdAt: AT, updatedAt: AT, by: 'task:garden',
    messages: [{ id: `tm-${id.slice(3)}`, at: AT, text: 'How deep is the bed?', via: 'chat', sid: 's1', answer: { text: 'Two spades.', at: AT, sid: 's1' } }],
    ...(closed ? { closed } : {}), ...more,
  }
}
const WALNUT: ThreadClosed = { how: 'acked', at: AT, by: 'agent', settled: 'chat' }
const HIM: ThreadClosed = { how: 'acked', at: AT, by: 'human' }
const SESSION: ThreadClosed = { how: 'dropped', at: AT, by: 'task:garden' }

describe('who closed a thread', () => {
  it('names every closer, and a thread moved or merged is gone whoever closed it', () => {
    expect(closedBy(bed('th-a1'))).toBeNull()
    expect(closedBy(bed('th-a2', WALNUT))).toBe('walnut')
    expect(closedBy(bed('th-a3', { ...WALNUT, settled: 'day' }))).toBe('walnut')
    expect(closedBy(bed('th-a4', HIM))).toBe('him')
    expect(closedBy(bed('th-a5', { how: 'acked', at: AT, by: 'task:garden', onHisWord: true }))).toBe('him')
    expect(closedBy(bed('th-a6', SESSION))).toBe('session')
    expect(closedBy(bed('th-a7', { how: 'dropped', at: AT, by: 'agent' }))).toBe('session')
    expect(closedBy(bed('th-a8', WALNUT, { mergedInto: { id: 'th-a1', title: 'Bed a1', at: AT, by: 'task:garden' } }))).toBe('gone')
    // Closed for him by a reaction elsewhere (his split, a choice he answered): not his own close of it.
    expect(closedBy(bed('th-a9', { ...HIM, reacted: true }))).toBe('session')
    expect(closedByHim(bed('th-a9', { ...HIM, reacted: true }))).toBe(false)
    expect(new Set(CLOSED_BY)).toEqual(new Set(['walnut', 'him', 'session', 'gone']))
  })

  it('thread-settle.ts reads the same rule; a line opens only what Walnut closed within the day', () => {
    expect(settleReexport).toBe(settledByWalnut)
    expect(REOPEN_WINDOW_MS).toBe(ARCHIVE_AFTER_MS)
    const at = Date.parse(AT)
    expect(opensForLine(bed('th-b1', WALNUT), at + 60_000)).toBe(true)
    expect(opensForLine(bed('th-b1', WALNUT), at + REOPEN_WINDOW_MS)).toBe(false)
    expect(settledByWalnut(bed('th-b1', WALNUT))).toBe(true)
    for (const c of [HIM, SESSION]) expect(opensForLine(bed('th-b2', c), at + 60_000)).toBe(false)
    expect(closedByHim(bed('th-b3', HIM))).toBe(true)
    expect(closedByHim(bed('th-b3', { how: 'acked', at: AT, by: 'task:garden', onHisWord: true }))).toBe(true)
    for (const c of [WALNUT, SESSION]) expect(closedByHim(bed('th-b3', c))).toBe(false)
  })

  it('a new one-line summary keeps the time, and names the task that wrote it unless the last write was his', () => {
    const at = '2026-12-11T09:00:00.000Z'
    const write = (by: OrgThread['by']) => updateThread({ version: 1, taskId: 'garden', threads: [bed('th-f1', undefined, { by })] }, 'th-f1', { latest: 'Bed f1: dug two spades deep, ready to plant.' }, 'task:shed', at).thread
    expect(write('task:garden')).toMatchObject({ by: 'task:shed', updatedAt: AT })
    expect(write('user')).toMatchObject({ by: 'user', updatedAt: AT })
  })

  it('one reopen write: the close, the done mark and the state mark go, a hidden state comes back answered unless named', () => {
    const t = bed('th-e1', { ...WALNUT, settled: 'day' }, { doneAt: AT, lineState: AT, state: 'working' })
    const open = reopened(t, '2026-12-11T09:00:00.000Z')
    expect(open.closed).toBeUndefined()
    expect(open.doneAt).toBeUndefined()
    expect(open.lineState).toBeUndefined()
    expect(open.state).toBe('answered')
    expect(open.updatedAt).toBe('2026-12-11T09:00:00.000Z')
    expect(open.messages).toEqual(t.messages)
    expect(reopened(t, AT, true).state).toBe('working')
    // The hidden states are the view's own (threads-model.ts HIDDEN_STATES), never a copy.
    for (const st of THREAD_STATES) expect(reopenedState(st, false) === 'answered' && st !== 'answered', st).toBe(HIDDEN_STATES.has(st))
  })

  it('a branch under a thread Walnut closed is let through and leaves it closed; under one he or a session closed it is refused', () => {
    setThreadsLayers(true)
    const file = (closed: ThreadClosed): ThreadsFile => ({ taskId: 'garden', threads: [bed('th-c1c1c1', closed), bed('th-c2c2c2')] } as ThreadsFile)
    const w = file(WALNUT)
    const laid = withBranch(w, 'th-c2c2c2', branchFor(w, 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT), { by: 'task:garden', at: AT })
    expect(laid.threads.find((t) => t.id === 'th-c1c1c1')!.closed).toEqual(WALNUT)
    expect(laid.threads.find((t) => t.id === 'th-c2c2c2')!.branchOf?.id).toBe('th-c1c1c1')
    for (const c of [HIM, SESSION]) expect(() => branchFor(file(c), 'th-c2c2c2', { id: 'th-c1c1c1', via: 'said' }, 'task:garden', AT)).toThrow(/is closed/)
  })

  it('an open thread under it never keeps a parent from Walnut\'s close', () => {
    const parent = bed('th-d1')
    const row = bed('th-d2', undefined, {
      state: 'working', branchOf: { id: 'th-d1', name: 'Bed d1', by: 'task:garden', at: AT, via: 'said' },
      messages: [{ id: 'tm-d2', at: AT, text: 'And the leeks?', via: 'chat', sid: 's1' }],
    })
    const alone = waitsOnHim(parent, { taskId: 'garden', threads: [parent] } as ThreadsFile, { now: Date.parse(AT) })
    expect(waitsOnHim(parent, { taskId: 'garden', threads: [parent, row] } as ThreadsFile, { now: Date.parse(AT) })).toBe(alone)
  })

  it('an under= naming a thread he closed is his close; an open thread under it takes a branch of its own, and one Walnut or a session closed is not', () => {
    const file = (closed: ThreadClosed): ThreadsFile => ({ taskId: 'garden', threads: [bed('th-f1f1f1', closed), bed('th-f2f2f2', undefined, { branchOf: { id: 'th-f1f1f1', name: 'Bed f1', by: 'task:garden', at: AT, via: 'said' } })] } as ThreadsFile)
    expect(underHisClose(file(HIM), 'th-f1f1f1')).toBe(true)
    expect(underHisClose(file(HIM), 'th-f2f2f2')).toBe(false)
    for (const c of [WALNUT, SESSION, { ...HIM, reacted: true }]) expect(underHisClose(file(c), 'th-f1f1f1')).toBe(false)
    expect(underHisClose(file(HIM), 'th-nonenone')).toBe(false)
  })
})

describe("a node's thread_update on a card Walnut closed: the card line's rule (R2)", () => {
  const at = Date.parse(AT)
  const t = bed('th-g1g1g1', WALNUT, { reply: 'Two spades.' })
  const file = (): ThreadsFile => ({ version: 1, taskId: 'garden', threads: [bed('th-g1g1g1', WALNUT, { reply: 'Two spades.' })] } as ThreadsFile)
  const later = new Date(at + 60_000).toISOString()
  const codeOf = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return e instanceof ThreadError ? e.code : String(e) } }

  it('news, a decision or an explicit reopen within the day opens it', () => {
    expect(settledUpdate(t, { reply: 'The lab says the bed needs a bucket of lime per square metre.' }, at + 60_000)).toEqual({ patch: { reply: 'The lab says the bed needs a bucket of lime per square metre.', reopen: true } })
    expect(settledUpdate(t, { state: 'needs', ask: 'Which mix?' }, at + 60_000)).toMatchObject({ patch: { reopen: true } })
    expect(settledUpdate(t, { reopen: true, state: 'working' }, at + 60_000)).toMatchObject({ patch: { reopen: true } })
    const long = 'The soil test came back from the lab this morning: the bed needs a bucket of lime per square metre, dug in two weeks before sowing.'
    expect(settledUpdate(t, { state: 'working', reply: long }, at + 60_000)).toMatchObject({ patch: { reopen: true, reply: long } })
    const opened = updateThread(file(), 'th-g1g1g1', { reply: 'The lab says the bed needs lime.' }, 'task:garden', later)
    expect(opened.thread.closed).toBeUndefined()
    expect(opened.thread.reply).toBe('The lab says the bed needs lime.')
  })

  it('a state alone, or a short progress update, keeps it closed and the answer he read; its words are the latest line', () => {
    expect(settledUpdate(t, { state: 'working' }, at + 60_000)).toEqual({ patch: {} })
    expect(settledUpdate(t, { state: 'working', reply: 'Sowing a test row.' }, at + 60_000)).toEqual({ patch: { latest: 'Sowing a test row.' } })
    expect(settledUpdate(t, { state: 'answered', reply: 'Two spades.' }, at + 60_000)).toEqual({ patch: {} })
    const f = file()
    const still = updateThread(f, 'th-g1g1g1', { state: 'working' }, 'task:garden', later)
    expect(still.thread).toMatchObject({ closed: WALNUT, state: 'answered', reply: 'Two spades.', updatedAt: AT })
    expect(still.thread.latest).toBeUndefined()
    const short = updateThread(f, 'th-g1g1g1', { state: 'working', reply: 'Sowing a test row to see what comes up.' }, 'task:garden', later)
    expect(short.thread.closed).toEqual(WALNUT)
    expect(short.thread.state).toBe('answered')
    expect(short.thread.reply).toBe('Two spades.')
    expect(short.thread.latest).toBe('Sowing a test row to see what comes up.')
  })

  it('past the window it is refused as the card line is; a close, his own write and Walnut\'s own are not this rule\'s', () => {
    const old = at + REOPEN_WINDOW_MS + 60_000
    expect(settledUpdate(t, { reply: 'Later news.' }, old)).toMatchObject({ refused: expect.stringMatching(/over a day ago/) })
    // The refusal names the way for a matter that is not finished, and that way works at any age.
    expect(settledUpdate(t, { reply: 'Later news.' }, old)).toMatchObject({ refused: expect.stringMatching(/reopen: true/) })
    expect(settledUpdate(t, { reopen: true, state: 'pending', latest: 'The lime is not ordered yet.' }, old)).toMatchObject({ patch: { reopen: true, state: 'pending' } })
    // With no state and no new words it waits: left answered, it would settle again at that turn's end.
    const bare = updateThread(file(), 'th-g1g1g1', { reopen: true }, 'task:garden', new Date(old).toISOString()).thread
    expect(bare).toMatchObject({ state: 'pending', reply: 'Two spades.' })
    expect(bare.closed).toBeUndefined()
    // A merged thread lives on in the other one: not even a bare reopen opens its emptied record.
    const merged = file()
    merged.threads = merged.threads.map((x) => (x.id === 'th-g1g1g1' ? { ...x, closed: SESSION, mergedInto: { id: 'th-b2b2b2', title: 'Herb bed', at: AT } } : x))
    expect(codeOf(() => updateThread(merged, 'th-g1g1g1', { reopen: true }, 'task:garden', new Date(old).toISOString()))).toBe('thread_closed')
    expect(codeOf(() => updateThread(file(), 'th-g1g1g1', { reply: 'Later news.' }, 'task:garden', new Date(old).toISOString()))).toBe('thread_closed')
    expect(settledUpdate(t, { close: 'dropped', reply: 'Gone.' }, old)).toBeNull()
    expect(settledUpdate(t, { title: 'Bed g1 rows' }, old)).toBeNull()
    for (const c of [HIM, SESSION]) expect(settledUpdate(bed('th-g2', c), { reply: 'Later news.' }, at + 60_000)).toBeNull()
  })

  // Review r3, minor 2: a session Walnut cannot place writes as 'agent' through the same door (thread-caller.ts).
  it('whatever the caller kind: a session\'s own write through its door meets the same rule; Walnut\'s own write is not this rule\'s', () => {
    const door = { author: true }
    const opened = updateThread(file(), 'th-g1g1g1', { state: 'answered', reply: 'The lab says the bed needs lime.' }, 'agent', later, undefined, door)
    expect(opened.thread.closed).toBeUndefined()
    expect(opened.thread.reply).toBe('The lab says the bed needs lime.')
    const short = updateThread(file(), 'th-g1g1g1', { state: 'working', reply: 'Sowing a test row to see what comes up.' }, 'agent', later, undefined, door)
    expect(short.thread).toMatchObject({ closed: WALNUT, state: 'answered', reply: 'Two spades.', latest: 'Sowing a test row to see what comes up.' })
    expect(codeOf(() => updateThread(file(), 'th-g1g1g1', { reply: 'Later news.' }, 'agent', new Date(at + REOPEN_WINDOW_MS + 60_000).toISOString(), undefined, door))).toBe('thread_closed')
    // Walnut's own write (the answered check clearing its summary): no door, its closed card stays closed.
    expect(updateThread(file(), 'th-g1g1g1', { state: 'answered', reply: '' }, 'agent', later).thread.closed).toEqual(WALNUT)
  })
})
