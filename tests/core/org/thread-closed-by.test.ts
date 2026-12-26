/**
 * Who closed a thread (src/core/org/thread-closed-by.ts), the one rule every line door reads: its
 * window of a day, the one reopen write, and the two places a closed parent meets a
 * branch: a branch under a thread Walnut closed by itself is let through and leaves the parent closed
 * (thread-layers.ts), and an open branch never keeps a parent from Walnut's close (thread-settle.ts
 * waitsOnHim). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { closedBy, closedByHim, closedToday, closedUpdate, CLOSED_BY, opensForNews, reopened, reopenedState, REOPEN_WINDOW_MS, settledByWalnut } from '../../../src/core/org/thread-closed-by.js'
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

  it('thread-settle.ts reads the same rule; news opens what Walnut or an agent closed, and the cards of today are those Walnut closed within the day', () => {
    expect(settleReexport).toBe(settledByWalnut)
    expect(REOPEN_WINDOW_MS).toBe(ARCHIVE_AFTER_MS)
    const at = Date.parse(AT)
    expect(closedToday(bed('th-b1', WALNUT), at + 60_000)).toBe(true)
    expect(closedToday(bed('th-b1', WALNUT), at + REOPEN_WINDOW_MS)).toBe(false)
    expect(settledByWalnut(bed('th-b1', WALNUT))).toBe(true)
    for (const c of [HIM, SESSION]) expect(closedToday(bed('th-b2', c), at + 60_000)).toBe(false)
    expect([WALNUT, SESSION, { ...HIM, reacted: true as const }, HIM, { ...SESSION, onHisWord: true as const }].map((c) => opensForNews(bed('th-b2', c)))).toEqual([true, true, true, false, false])
    expect(opensForNews(bed('th-b2'))).toBe(false)
    expect(opensForNews(bed('th-b2', WALNUT, { mergedInto: { id: 'th-a1', title: 'Bed a1', at: AT, by: 'task:garden' } }))).toBe(false)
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
    expect(reopened({ ...t, openedAgain: { at: AT, was: WALNUT } }, AT).openedAgain).toBeUndefined()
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

describe("a node's thread_update on a card Walnut or an agent closed: the card line's rule", () => {
  const at = Date.parse(AT)
  const t = bed('th-g1g1g1', WALNUT, { reply: 'Two spades.' })
  const file = (closed: ThreadClosed = WALNUT): ThreadsFile => ({ version: 1, taskId: 'garden', threads: [bed('th-g1g1g1', closed, { reply: 'Two spades.' })] } as ThreadsFile)
  // Three days on: the age of a close refuses nothing.
  const later = new Date(at + 3 * REOPEN_WINDOW_MS).toISOString()
  const codeOf = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return e instanceof ThreadError ? e.code : String(e) } }
  const LIME = 'The lab says the bed needs a bucket of lime per square metre.'

  it.each([['Walnut', WALNUT], ['an agent', SESSION]] as const)('closed by %s: news, a decision or an explicit reopen opens it, at any age', (_who, closed) => {
    const shut = bed('th-g1g1g1', closed, { reply: 'Two spades.' })
    expect(closedUpdate(shut, { reply: LIME })).toEqual({ reply: LIME, reopen: true })
    expect(closedUpdate(shut, { state: 'needs', ask: 'Which mix?' })).toMatchObject({ reopen: true })
    expect(closedUpdate(shut, { reopen: true, state: 'working' })).toMatchObject({ reopen: true })
    const opened = updateThread(file(closed), 'th-g1g1g1', { reply: LIME }, 'task:garden', later).thread
    expect(opened.closed).toBeUndefined()
    expect(opened.reply).toBe(LIME)
    // The same words with a close that closes nothing are read as the words alone.
    expect(updateThread(file(closed), 'th-g1g1g1', { reply: LIME, close: closed.how }, 'task:garden', later).thread.closed).toBeUndefined()
    // With no state and no new words it waits: left answered, it would settle again at that turn's end.
    const bare = updateThread(file(closed), 'th-g1g1g1', { reopen: true }, 'task:garden', later).thread
    expect(bare).toMatchObject({ state: 'pending', reply: 'Two spades.' })
    expect(bare.closed).toBeUndefined()
  })

  it.each([['Walnut', WALNUT], ['an agent', SESSION]] as const)('closed by %s on a question: opened again it asks him again, so it names its kind, and never turns into waiting in silence', (_who, closed) => {
    const asked = { version: 1, taskId: 'garden', threads: [bed('th-g1g1g1', closed, { state: 'needs', ask: 'Lime or compost?', reply: 'Two spades.' })] } as ThreadsFile
    const kind = { user_kind: 'user_own', user_kind_why: 'He asked to choose it himself', options: [{ label: 'Lime' }, { label: 'Compost' }] } as const
    for (const patch of [{ reopen: true }, { reply: LIME }, { reopen: true, reply: LIME }]) expect(codeOf(() => updateThread(asked, 'th-g1g1g1', patch, 'task:garden', later)), JSON.stringify(patch)).toBe('user_kind')
    const open = updateThread(asked, 'th-g1g1g1', { reopen: true, ...kind }, 'task:garden', later).thread
    expect(open.closed).toBeUndefined()
    expect(open.state).toBe('needs')
    // A result in its place asks nothing.
    expect(updateThread(asked, 'th-g1g1g1', { state: 'answered', reply: LIME }, 'task:garden', later).thread.state).toBe('answered')
  })

  it.each([['Walnut', WALNUT], ['an agent', SESSION]] as const)('closed by %s: a state alone, or words that only tell how the work goes, keep it closed and the answer he read; the words are the latest line', (_who, closed) => {
    const shut = bed('th-g1g1g1', closed, { reply: 'Two spades.' })
    expect(closedUpdate(shut, { state: 'working' })).toEqual({})
    // However long: wip and snoozed only tell, the status rule reads neither as his (reply-said.ts).
    for (const words of ['Sowing a test row.', `${LIME} I dig it in this week, one bed a day, and measure again after the rain.`]) for (const state of ['working', 'pending'] as const) expect(closedUpdate(shut, { state, reply: words })).toEqual({ latest: words })
    expect(closedUpdate(shut, { state: 'answered', reply: 'Two spades.' })).toEqual({})
    const still = updateThread(file(closed), 'th-g1g1g1', { state: 'working' }, 'task:garden', later).thread
    expect(still).toMatchObject({ closed, state: 'answered', reply: 'Two spades.', updatedAt: AT })
    expect(still.latest).toBeUndefined()
    expect(updateThread(file(closed), 'th-g1g1g1', { state: 'working', reply: 'Sowing a test row to see what comes up.' }, 'task:garden', later).thread)
      .toMatchObject({ closed, state: 'answered', reply: 'Two spades.', latest: 'Sowing a test row to see what comes up.' })
  })

  it('a real close, a title, a card he closed and one merged away are not this rule\'s', () => {
    expect(closedUpdate(t, { close: 'dropped', reply: 'Gone.' })).toBeNull()
    expect(closedUpdate(t, { title: 'Bed g1 rows' })).toBeNull()
    expect(closedUpdate(bed('th-g2', HIM), { reply: 'Later news.' })).toBeNull()
    for (const patch of [{ reply: 'Later news.' }, { reopen: true }, { state: 'answered', reply: 'Later news.', close: 'acked' }] as const) expect(codeOf(() => updateThread(file(HIM), 'th-g1g1g1', patch, 'task:garden', later))).toBe('thread_closed')
    // A merged thread lives on in the other one: not even a bare reopen opens its emptied record.
    const merged = file(SESSION)
    merged.threads = merged.threads.map((x) => ({ ...x, mergedInto: { id: 'th-b2b2b2', title: 'Herb bed', at: AT, by: 'task:garden' as const } }))
    expect(codeOf(() => updateThread(merged, 'th-g1g1g1', { reopen: true }, 'task:garden', later))).toBe('thread_closed')
  })

  // Review r3, minor 2: a session Walnut cannot place writes as 'agent' through the same door (thread-caller.ts).
  it('whatever the caller kind: a session\'s own write through its door meets the same rule; Walnut\'s own write is not this rule\'s', () => {
    const door = { author: true }
    const opened = updateThread(file(), 'th-g1g1g1', { state: 'answered', reply: LIME }, 'agent', later, undefined, door).thread
    expect(opened.closed).toBeUndefined()
    expect(opened.reply).toBe(LIME)
    expect(updateThread(file(), 'th-g1g1g1', { state: 'working', reply: 'Sowing a test row to see what comes up.' }, 'agent', later, undefined, door).thread)
      .toMatchObject({ closed: WALNUT, state: 'answered', reply: 'Two spades.', latest: 'Sowing a test row to see what comes up.' })
    // Walnut's own write (the answered check clearing its summary): no door, its closed card stays closed.
    expect(updateThread(file(), 'th-g1g1g1', { state: 'answered', reply: '' }, 'agent', later).thread.closed).toEqual(WALNUT)
  })
})
