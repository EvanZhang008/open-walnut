/**
 * A task's own ask lives on its thread (src/core/org/thread-report-ask.ts). With
 * Threads on, a thread must not read "Done" in the Threads pane while the chat above holds the
 * task's ask card, still waiting for an answer: one item would show in two places with
 * conflicting states.
 *
 * The placement rule (the thread the status answer names, else the one his newest message was filed
 * to, else the only open thread, else none), once per decision; the read (the thread reads needs
 * with the ask's id while the task's Action needed item asks it, and its stored state again once it
 * asks no more or asks another decision); and the guard for the
 * conflicting shape: an answered thread holding his newest message, then a report ask written after it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-report-ask'))

import { setOneCard } from '../../../src/core/org/one-card.js'
import { askThreadFor, placeAsk, reportAskOf, taskAskNow, withHeldAsk, withoutOwnAsk } from '../../../src/core/org/thread-report-ask.js'
import { askedOnThreads, needsThreadOf, threadDecisionsOf } from '../../../src/core/org/card-decision.js'
import { decisionsUpPart } from '../../../src/core/sessions/status-thread-asked.js'
import { readThreadLines, threadQuestionBlock, settleStateFromThreads, planThreadWrites } from '../../../src/core/sessions/status-threads.js'
import { readStatusReport } from '../../../src/core/session-hooks/builtins.js'
import { threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import { applyActions } from '../../../src/core/action-needed.js'
import { deriveUserStatus, type StatusReport, type UserStatus } from '../../../src/core/user-status.js'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { HELD_BY_THREAD } from '../../../src/core/org/thread-holds.js'

const NOW = Date.parse('2026-11-20T02:40:00Z')
const T = (min: number) => new Date(Date.parse('2026-11-20T02:00:00Z') + min * 60_000).toISOString()

function thread(id: string, over: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Subject ${id}`, state: 'answered', createdAt: T(0), updatedAt: T(1),
    messages: [{ id: `tm-${id.slice(3)}`, at: T(0), text: 'A request', via: 'chat' }], ...over,
  }
}
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'task-a', threads })

/** A task with Threads on whose status asks `ask` (its Action needed item, as the sync derives it). */
function asking(id: string | null, ask = 'Pick the seed tray size', over: Partial<UserStatus> = {}) {
  const user_status: UserStatus = id
    ? { state: 'needs', source: 'session', ask, decision: { id, key: id }, actions: [{ kind: 'ask', id, summary: ask }], ...over }
    : { state: 'working', ...over }
  return { id: 'task-a', phase: 'NEED_ACTION' as const, status: 'todo' as const, threads_on: true, user_status }
}

// The held ask is the one-card experiment's (threads_one_card): on for this file, off in its own case.
beforeEach(() => setOneCard(true))
afterEach(() => { setOneCard(false) })

describe('with the one-card setting off (threads_one_card)', () => {
  it('a placed ask is kept but never read: the thread reads as stored, and the question asks for no thread', () => {
    setOneCard(false)
    const placed = placeAsk(file(thread('th-aaaaaa01', { reply: 'The plan is written.' })), { id: 'ask-aaaa01', ask: 'Pick the seed tray size' }, T(10)).threads
    const [t] = withHeldAsk(asking('ask-aaaa01'), placed)
    expect(t).toMatchObject({ state: 'answered', reply: 'The plan is written.' })
    expect(t.heldAsk).toBeUndefined()
    expect((t as OrgThread).askId).toBeUndefined()
    const { block } = threadQuestionBlock([{ id: 'th-aaaaaa01', title: 'Seed trays', state: 'answered' }])
    expect(block).not.toContain('FOR_USER_ASK_THREAD')
    expect(block).toContain('What needs the user\'s decision stays on FOR_USER_ASK')
  })
})

describe('which thread an ask goes on', () => {
  it('the thread the status answer names', () => {
    const threads = [thread('th-aaaaaa01'), thread('th-aaaaaa02', { messages: [{ id: 'tm-aaaaaa02', at: T(9), text: 'Newer', via: 'chat' }] })]
    expect(askThreadFor(threads, 'th-aaaaaa01')).toBe('th-aaaaaa01')
  })

  it('else the open thread his newest message was filed to', () => {
    const threads = [thread('th-aaaaaa01'), thread('th-aaaaaa02', { messages: [{ id: 'tm-aaaaaa02', at: T(9), text: 'Newer', via: 'chat' }] })]
    expect(askThreadFor(threads)).toBe('th-aaaaaa02')
    // A name that cannot take it (closed) falls to the rule.
    expect(askThreadFor([...threads, thread('th-aaaaaa03', { closed: { how: 'acked', at: T(2), by: 'human' } })], 'th-aaaaaa03')).toBe('th-aaaaaa02')
  })

  it('else the only open thread', () => {
    // His newest message is in a closed thread: not that one, the only open one.
    const threads = [thread('th-aaaaaa01'), thread('th-aaaaaa02', { closed: { how: 'acked', at: T(9), by: 'human' }, messages: [{ id: 'tm-aaaaaa02', at: T(9), text: 'Newer', via: 'chat' }] })]
    expect(askThreadFor(threads)).toBe('th-aaaaaa01')
    const opened = thread('th-aaaaaa04', { messages: [], opener: { text: 'I follow the rollout', at: T(3), from: 'node', by: 'task:task-a' } })
    expect(askThreadFor([opened])).toBe('th-aaaaaa04')
  })

  it('else none: the ask stays a plain ask', () => {
    const a = thread('th-aaaaaa01', { messages: [], opener: { text: 'One', at: T(3), from: 'node', by: 'task:task-a' } })
    const b = thread('th-aaaaaa02', { messages: [], opener: { text: 'Two', at: T(4), from: 'node', by: 'task:task-a' } })
    expect(askThreadFor([a, b])).toBeNull()
    expect(askThreadFor([])).toBeNull()
    // A thread already waiting on him for another ask never takes this one.
    expect(askThreadFor([thread('th-aaaaaa05', { state: 'needs' })])).toBeNull()
    const f = file(a, b)
    expect(placeAsk(f, { id: 'ask-aaaa01', ask: 'Pick one' }, T(10))).toBe(f)
  })

  it('an ask older than what he wrote goes on no thread he opened since, unless the answer names it', () => {
    // The session has asked "send me the next one" since before he wrote anything; he then wrote at minutes 0 and 9.
    const wrote = thread('th-aaaaaa02', { messages: [{ id: 'tm-aaaaaa02', at: T(9), text: 'How deep do I plant garlic?', via: 'chat' }] })
    const threads = [thread('th-aaaaaa01'), wrote]
    expect(askThreadFor(threads, undefined, T(-1))).toBeNull()
    expect(askThreadFor([wrote], undefined, T(5))).toBeNull()
    expect(askThreadFor(threads, 'th-aaaaaa02', T(-1))).toBe('th-aaaaaa02')
    // An ask that began between his two messages is about the one before it, never the one after.
    expect(askThreadFor(threads, undefined, T(5))).toBe('th-aaaaaa01')
    // An ask that began after his message is about it, as before.
    expect(askThreadFor(threads, undefined, T(10))).toBe('th-aaaaaa02')
    expect(askThreadFor([wrote], undefined, T(9))).toBe('th-aaaaaa02')
    // The only open thread he wrote on both before and after it still takes it; one a node opened (no message of his) too.
    const both = thread('th-aaaaaa03', { messages: [{ id: 'tm-aaaaaa04', at: T(2), text: 'Garlic bed', via: 'chat' }, { id: 'tm-aaaaaa05', at: T(9), text: 'And onions', via: 'chat' }] })
    expect(askThreadFor([both], undefined, T(5))).toBe('th-aaaaaa03')
    expect(askThreadFor([thread('th-aaaaaa06', { messages: [], opener: { text: 'I follow the rollout', at: T(8), from: 'node', by: 'task:task-a' } })], undefined, T(5))).toBe('th-aaaaaa06')
    const f = file(...threads)
    expect(placeAsk(f, { id: 'ask-aaaa01', ask: 'Send the next one', since: T(-1) }, T(10))).toBe(f)
    const placed = placeAsk(f, { id: 'ask-aaaa02', ask: 'Raised bed or pots?', since: T(10) }, T(10))
    expect(placed.threads.map((t) => t.reportAsk?.id)).toEqual([undefined, 'ask-aaaa02'])
    // The place it holds stays when he writes there again without answering it.
    const later = { ...placed, threads: placed.threads.map((t) => (t.id === wrote.id ? { ...t, messages: [...t.messages, { id: 'tm-aaaaaa03', at: T(12), text: 'And how far apart?', via: 'chat' as const }] } : t)) }
    expect(placeAsk(later, { id: 'ask-aaaa02', ask: 'Raised bed or pots?', since: T(10) }, T(13))).toBe(later)
  })

  it('when a decision began: the report\'s own time when it is new in it, else the start it keeps', () => {
    const r: StatusReport = { state: 'needs', ask: 'Pick the seed tray size', ask_id: 'ask-aaaa01', at: T(10), turn_ended_at: T(9) }
    // New in this report (its stamp is its own turn's): the report's time.
    expect(reportAskOf({ ...r, ask_since: T(9) })?.since).toBe(T(10))
    // Written mid-turn, where the stamp is the turn before's end: still the report's time, so the thread of the message that began this turn takes it.
    expect(reportAskOf({ ...r, at: T(30), turn_ended_at: T(9), ask_since: T(9) })?.since).toBe(T(30))
    // Kept from the reports before: the start it kept.
    expect(reportAskOf({ ...r, at: T(30), turn_ended_at: T(29), ask_since: T(9) })?.since).toBe(T(9))
    // A report an older build stored has no stamp: its own time.
    expect(reportAskOf(r)?.since).toBe(T(10))
  })
})

describe('the place, once per decision', () => {
  const ask = { id: 'ask-aaaa01', ask: 'Pick the seed tray size' }

  it('places once; the same decision again changes nothing', () => {
    const f = file(thread('th-aaaaaa01'))
    const once = placeAsk(f, ask, T(10))
    expect(once.threads[0].reportAsk).toEqual({ id: 'ask-aaaa01', at: T(10), ask: 'Pick the seed tray size' })
    // No clock moves: nothing he reads changed yet.
    expect(once.threads[0].updatedAt).toBe(T(1))
    expect(placeAsk(once, ask, T(11))).toBe(once)
    // A closed thread that held it keeps it closed: the ask is not put on another one.
    const closed = { ...once, threads: [{ ...once.threads[0], closed: { how: 'acked' as const, at: T(12), by: 'human' as const } }, thread('th-aaaaaa02')] }
    expect(placeAsk(closed, ask, T(13))).toBe(closed)
  })

  it('a different decision takes the place, and the older one goes', () => {
    const f = placeAsk(file(thread('th-aaaaaa01'), thread('th-aaaaaa02', { messages: [{ id: 'tm-x', at: T(9), text: 'Newer', via: 'chat' }] })), ask, T(10))
    expect(f.threads.find((t) => t.reportAsk)?.id).toBe('th-aaaaaa02')
    const next = placeAsk(f, { id: 'ask-bbbb02', ask: 'Order compost now?' }, T(20), 'th-aaaaaa01')
    expect(next.threads.map((t) => t.reportAsk?.id)).toEqual(['ask-bbbb02', undefined])
  })

  it('a report that asks nothing takes every place off; asked again, the rule places it again', () => {
    const f = placeAsk(file(thread('th-aaaaaa01')), ask, T(10))
    const cleared = placeAsk(f, null, T(20))
    expect(cleared.threads[0].reportAsk).toBeUndefined()
    expect(placeAsk(cleared, null, T(21))).toBe(cleared)
    expect(placeAsk(cleared, ask, T(30)).threads[0].reportAsk).toMatchObject({ id: 'ask-aaaa01', at: T(30) })
  })

  it('the task naming another thread moves it there', () => {
    const f = placeAsk(file(thread('th-aaaaaa01'), thread('th-aaaaaa02')), ask, T(10), 'th-aaaaaa01')
    const moved = placeAsk(f, ask, T(11), 'th-aaaaaa02')
    expect(moved.threads.map((t) => t.reportAsk?.id)).toEqual([undefined, 'ask-aaaa01'])
  })

  it('a stored place survives a read, and a broken one is dropped (an older build keeps it unread)', () => {
    const f = placeAsk(file(thread('th-aaaaaa01')), ask, T(10))
    expect(normalizeThreads(JSON.parse(JSON.stringify(f)), 'task-a').threads[0].reportAsk?.id).toBe('ask-aaaa01')
    const broken = { ...f, threads: [{ ...f.threads[0], reportAsk: { id: 7 } }] }
    expect(normalizeThreads(broken, 'task-a').threads[0].reportAsk).toBeUndefined()
  })

  it('only a real ask with its decision id is placed: none for another task\'s, or a kindless one', () => {
    const r: StatusReport = { state: 'needs', ask: 'Pick the seed tray size', ask_id: 'ask-aaaa01', at: T(10) }
    // `asked`: the decision whole as the report asks it, what a card is compared with (taskAskWords).
    expect(reportAskOf(r)).toEqual({ id: 'ask-aaaa01', ask: 'Pick the seed tray size', since: T(10), asked: { id: 'ask-aaaa01', ask: 'Pick the seed tray size' }, explained: '' })
    // What stands under the question, whole: its place is made anew when it changes.
    expect(reportAskOf({ ...r, ask_more: ' Deep trays fit the shelf. ' })?.explained).toBe('Deep trays fit the shelf.')
    expect(reportAskOf({ ...r, same_as: 'task-b' })).toBeNull()
    // The task it left it to was found to ask something else: its own again (decision-owner.ts).
    const left = { taskId: 'task-b', askKey: 'k' }
    expect(reportAskOf({ ...r, same_as: 'task-b', decision_owner: left })).toBeNull()
    expect(reportAskOf({ ...r, same_as: 'task-b', decision_owner: { ...left, apart: 'other' } })?.id).toBe('ask-aaaa01')
    expect(reportAskOf({ ...r, kindless_ask: true })).toBeNull()
    expect(reportAskOf({ ...r, ask_id: undefined })).toBeNull()
    expect(reportAskOf({ state: 'waiting', at: T(10) })).toBeNull()
  })
})

describe('the read: needs while the task asks it', () => {
  const placed = placeAsk(file(thread('th-aaaaaa01', { reply: 'The plan is written.' })), { id: 'ask-aaaa01', ask: 'Pick the seed tray size' }, T(10)).threads

  it('reads needs with the ask id, its summary leading with the question', () => {
    const [t] = withHeldAsk(asking('ask-aaaa01'), placed)
    expect(t).toMatchObject({ state: 'needs', askId: 'ask-aaaa01', reply: 'Pick the seed tray size\n\nThe plan is written.' })
    expect(t.heldAsk).toEqual({ id: 'ask-aaaa01', ask: 'Pick the seed tray size', reply: 'The plan is written.', was: 'answered', at: T(10) })
    // The task's status counts it: the thread's needs count leaves it out, and it keeps no overdue clock of its own.
    expect(threadCounts([t], NOW)).toMatchObject({ shown: 1, needs: 0 })
    expect(threadOverdue(t, NOW + 3 * 24 * 3600_000)).toBeNull()
    // Read above its owner (threads_pop_up), it is no thread waiting below: the owner's status carries it up.
    expect(threadCounts([{ ...t, owner: { task_id: 'task-a', title: 'A' } }], NOW).below).toBeUndefined()
  })

  // 2026-11-29: a card that took a task's ask showed its question and nothing else. What the task's
  // own card says under the question (the ask's detail) comes with it, above the thread's summary.
  it('what stands under the question on the task\'s own card stands under it here too', () => {
    const more = 'Deep trays hold the tomato roots; shallow ones fit two more per shelf.'
    const withMore = asking('ask-aaaa01', 'Pick the seed tray size', { actions: [{ kind: 'ask', id: 'ask-aaaa01', summary: 'Pick the seed tray size', detail: more }] })
    expect(taskAskNow(withMore)).toMatchObject({ ask: 'Pick the seed tray size', more })
    const [t] = withHeldAsk(withMore, placed)
    expect(t.heldAsk).toEqual({ id: 'ask-aaaa01', ask: 'Pick the seed tray size', more, reply: 'The plan is written.', was: 'answered', at: T(10) })
    expect(t.reply).toBe(`Pick the seed tray size\n\n${more}\n\nThe plan is written.`)
    // On a thread with no summary of its own the detail is all that stands under it.
    const bare = placeAsk(file(thread('th-aaaaaa01', {})), { id: 'ask-aaaa01', ask: 'Pick the seed tray size' }, T(10)).threads
    const [alone] = withHeldAsk(withMore, bare)
    expect(alone.heldAsk).toEqual({ id: 'ask-aaaa01', ask: 'Pick the seed tray size', more, was: alone.heldAsk!.was, at: T(10) })
    expect(alone.reply).toBe(`Pick the seed tray size\n\n${more}`)
    const [none] = withHeldAsk(asking('ask-aaaa01'), bare)
    expect(none.heldAsk).not.toHaveProperty('reply')
    expect(none.heldAsk).not.toHaveProperty('more')
  })

  // 2026-11-25, a live walk: the thread's stored ask of an older decision stayed beside the held
  // ask's new choices and id, so the card asked the old question over the new buttons.
  it('while it shows the held ask, its ask is that ask\'s words too; nothing stored changes, and a thread not holding it keeps its own', () => {
    const older = placed.map((t) => ({ ...t, ask: 'Clay pots or plastic trays?' }))
    const stored = JSON.stringify(older)
    const [t] = withHeldAsk(asking('ask-aaaa01'), older)
    expect(t).toMatchObject({ state: 'needs', askId: 'ask-aaaa01', ask: 'Pick the seed tray size' })
    expect(JSON.stringify(older)).toBe(stored)
    expect(withHeldAsk(asking(null), older)[0].ask).toBe('Clay pots or plastic trays?')
    expect(withHeldAsk(asking('ask-aaaa01'), [thread('th-aaaaaa02', { ask: 'Clay pots or plastic trays?' })])[0].ask).toBe('Clay pots or plastic trays?')
  })

  it('the next report without the ask: the thread reads its stored state again', () => {
    const [t] = withHeldAsk(asking(null), placed)
    expect(t.state).toBe('answered')
    expect(t.heldAsk).toBeUndefined()
    expect(t.reply).toBe('The plan is written.')
  })

  // 2026-11-20: a card that already had an answer stayed in Needs you.
  // His reply on the thread after the task asked is his answer, waiting
  // for the task to read it: the thread reads as stored until the task asks again.
  it('his reply on the thread after the ask: not held, until the task asks again', () => {
    const asked = asking('ask-aaaa01', 'Pick the seed tray size', { at: T(10) })
    const reply = { id: 'tm-reply01', at: T(12), text: 'The 72-cell ones', via: 'follow-up' as const, delivery: { state: 'claimed' as const, at: T(12) } }
    const replied = placed.map((t) => ({ ...t, state: 'working' as const, messages: [...t.messages, reply] }))
    const [t] = withHeldAsk(asked, replied)
    expect(t.state).toBe('working')
    expect(t.heldAsk).toBeUndefined()
    // An agent's reply on his behalf, or one that never went, is not his answer.
    for (const delivery of [{ state: 'claimed' as const, at: T(12), by: 'task:task-b' }, { state: 'dropped' as const, at: T(13) }]) {
      expect(withHeldAsk(asked, placed.map((x) => ({ ...x, messages: [...x.messages, { ...reply, delivery }] })))[0].state).toBe('needs')
    }
    // His word before the ask was written is no answer to it.
    expect(withHeldAsk(asking('ask-aaaa01', 'Pick the seed tray size', { at: T(14) }), replied)[0].state).toBe('needs')
  })

  it('a different decision: not held', () => {
    expect(withHeldAsk(asking('ask-bbbb02'), placed)[0].state).toBe('answered')
  })

  it('an ask that sleeps, went to another task or was answered for him: not held', () => {
    const snoozed = asking('ask-aaaa01')
    snoozed.user_status.actions = [{ kind: 'ask', id: 'ask-aaaa01', summary: 'Pick', snoozedUntil: T(600) }]
    expect(withHeldAsk(snoozed, placed)[0].state).toBe('answered')
    expect(withHeldAsk(asking('ask-aaaa01', 'Pick', { sameAsk: { id: 'task-b' } as never }), placed)[0].state).toBe('answered')
    expect(withHeldAsk(asking('ask-aaaa01', 'Pick', { answeredFor: { by: 'x', byTitle: 'Lead', at: T(5), ask: 'Pick' } }), placed)[0].state).toBe('answered')
  })

  it('a thread he snoozed reads as stored, in its Snoozed section', () => {
    const snoozed = [{ ...placed[0], snoozed: { until: new Date(Date.now() + 3600_000).toISOString(), at: new Date().toISOString(), by: 'human' as const } }]
    expect(withHeldAsk(asking('ask-aaaa01'), snoozed)[0].state).toBe('answered')
  })

  it('a closed thread, a finished task, or a task without Threads: not held', () => {
    expect(withHeldAsk(asking('ask-aaaa01'), [{ ...placed[0], closed: { how: 'acked', at: T(12), by: 'human' } }])[0].state).toBe('answered')
    expect(withHeldAsk({ ...asking('ask-aaaa01'), phase: 'COMPLETE' }, placed)[0].state).toBe('answered')
    expect(withHeldAsk({ ...asking('ask-aaaa01'), threads_on: false }, placed)[0].state).toBe('answered')
    expect(withHeldAsk({ ...asking('ask-aaaa01'), org_role: 'lead' }, placed)[0].state).toBe('answered')
  })

  it('the ask its status shows is the one with no Action needed list yet too (an older status)', () => {
    const s = asking('ask-aaaa01')
    delete s.user_status.actions
    expect(taskAskNow(s)).toEqual({ id: 'ask-aaaa01', ask: 'Pick the seed tray size' })
  })
})

describe('the question names the thread its ask is about', () => {
  const open = [{ id: 'th-aaaaaa01', title: 'Seed trays', state: 'answered' as const }, { id: 'th-aaaaaa02', title: 'Compost', state: 'working' as const }]

  it('asks for it in one short sentence, and reads it back by its ref', () => {
    const { block, refs } = threadQuestionBlock(open)
    expect(block).toContain('FOR_USER_ASK_THREAD: <ref>')
    const answer = ['FOR_USER_STATE: needs-you', 'FOR_USER_ASK: Pick the seed tray size?', 'FOR_USER_ASK_THREAD: t2', 'FOR_USER_ASK_OWN: spending: it buys trays', 'FOR_USER_THREAD: t1 | answered | Sizes compared.'].join('\n')
    expect(readThreadLines(answer, refs).ask_thread).toBe('th-aaaaaa02')
    // The ask's own words end before the line (FOR_USER_ASK_THREAD is a label of its own).
    expect(readStatusReport(answer)?.ask).toBe('Pick the seed tray size?')
    expect(readThreadLines('FOR_USER_ASK_THREAD: t9', refs).ask_thread).toBeUndefined()
    expect(readThreadLines('FOR_USER_ASK_THREAD: none', refs).ask_thread).toBeUndefined()
    // The ref with its title after it, as a session may write it.
    expect(readThreadLines('FOR_USER_ASK_THREAD: t1 "Seed trays"', refs).ask_thread).toBe('th-aaaaaa01')
    expect(readThreadLines('FOR_USER_ASK_THREAD: **t2** (Compost)', refs).ask_thread).toBe('th-aaaaaa02')
  })
})

/**
 * The guard for the conflicting shape: a library label task, Threads on,
 * one thread "Shelf label layout 2" answered by the task, known through his second message, his
 * newest message filed there; then a report asking him to design the labels and map, written right
 * after the thread's reply. One card: the thread reads Needs you with the ask, nothing reads Done,
 * and the ask counts once.
 */
describe('a thread never reads Done while its task waits on the user', () => {
  const ASK = 'Design the library shelf labels and the map for them, then send them here'
  const ID = 'ask-shed01'
  const before: OrgThread = {
    id: 'th-00000047', title: 'Shelf label layout 2', titled: true, state: 'answered',
    reply: 'Walked through the returns flow; next step: you design the labels and map', replyAt: '2026-11-20T02:33:50.000Z', reply_by: 'task:task-a',
    createdAt: '2026-11-20T01:40:00.000Z', updatedAt: '2026-11-20T02:33:50.000Z',
    messages: [
      { id: 'tm-aa000001', at: '2026-11-20T01:40:00.000Z', text: 'Let us do shelf label layout', via: 'chat', answer: { text: 'Sure, the topic is a village library.', at: '2026-11-20T01:41:00.000Z' } },
      { id: 'tm-aa000002', at: '2026-11-20T02:00:00.000Z', text: 'What should the flow be?', via: 'chat', answer: { text: 'Return, sort, shelve.', at: '2026-11-20T02:01:00.000Z' } },
      { id: 'tm-aa000003', at: '2026-11-20T02:33:00.000Z', text: 'Ok what next', via: 'chat' },
    ],
    known: { through: 'tm-aa000002', by: 'task:task-a', at: '2026-11-20T02:02:00.000Z' },
  }

  it('the status answer places the ask on that thread, and the thread reads Needs you with it', () => {
    const { refs } = threadQuestionBlock([before])
    const answer = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ASK}`, 'FOR_USER_ASK_OWN: user_own: it is his own label design', 'FOR_USER_THREAD: t1 | answered | Walked through the returns flow; next step: you design the labels and map'].join('\n')
    const read = readStatusReport(answer)!
    const { threads, threads_new, ask_thread, ...report } = settleStateFromThreads({ ...read, ...readThreadLines(answer, refs) })
    const stored: StatusReport = { ...report, ask_id: ID, at: '2026-11-20T02:34:00.000Z' }
    // The same write the status answer makes: its lines first, then the ask on its thread.
    const { writes } = planThreadWrites(file(before), threads ?? [], threads_new ?? [])
    expect(writes).toEqual([])
    const ask = reportAskOf(stored)!
    const placed = placeAsk(file(before), ask, '2026-11-20T02:34:00.000Z', ask_thread)
    expect(placed.threads[0].reportAsk?.id).toBe(ID)

    // The task's status as the sync derives it, its counts read from the threads as he reads them.
    const derive = (threadsNow: OrgThread[]) => applyActions(deriveUserStatus({
      phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: stored, threads: threadCounts(threadsNow, NOW),
    }, NOW), [], undefined)
    const first = derive(placed.threads)
    const task = { id: 'task-a', phase: 'NEED_ACTION' as const, status: 'todo' as const, threads_on: true, user_status: first }
    const shown = withHeldAsk(task, placed.threads)
    const status = derive(shown)

    // The thread: Needs you with the ask, never Done (answered), the same decision id.
    expect(shown[0]).toMatchObject({ state: 'needs', askId: ID, heldAsk: { id: ID, ask: ASK } })
    expect(shown[0].reply?.startsWith(ASK)).toBe(true)
    // The task: one ask, its own (never a second "Answer the thread"), its one Action needed item
    // carrying the id the thread holds: one decision, one id, counted once.
    expect(status).toMatchObject({ state: 'needs', source: 'session' })
    expect(status.actions?.filter((i) => i.kind === 'ask').map((i) => i.id)).toEqual([ID])
    expect(threadCounts(shown, NOW).needs).toBe(0)
    expect(new Set(shown.filter((t) => t.heldAsk).map((t) => t.heldAsk!.id))).toEqual(new Set(status.actions!.map((i) => i.id)))

    // His answer: the turn runs, the status asks no more, the thread reads what its lines say.
    const after = withHeldAsk({ ...task, user_status: { state: 'working' } }, placed.threads)
    expect(after[0].state).toBe('answered')
  })
})

// 2026-11-25: a card line put a decision on a thread (stored needs), the status answer named the
// same decision as the task's ask, and the place rule put it on the other open thread.
describe('a decision a thread already carries in needs is that thread\'s (threads_reply_tag)', () => {
  const ASK = 'Raised bed or planting straight in the ground for the tomatoes?'
  const needs = thread('th-aaaaaa01', { state: 'needs', ask: ASK, reply: 'Pick one; the raised bed warms sooner.', options: [{ label: 'Raised bed', recommended: true }, { label: 'In the ground' }] })
  const other = thread('th-aaaaaa02', { title: 'Compost heap', messages: [{ id: 'tm-aaaaaa02', at: T(-5), text: 'When do I start it?', via: 'chat' }] })
  const OPTIONS = [{ label: 'Raised bed', recommended: true }, { label: 'In the ground' }]
  /** The status answer's ask: the same decision reworded, offering the same choices. */
  const reworded = { id: 'ask-aaaa01', ask: 'Pick where the tomatoes go: in a raised bed, or planted straight in the ground?', options: OPTIONS }
  /** The same as the threads compare it (its choices' words). */
  const words = { ...reworded, options: OPTIONS.map((o) => o.label) }

  it('on: the same question reworded with the same choices is no evidence either (2026-12-15): the ask is placed by the rule', () => {
    expect(needsThreadOf([needs, other], words)).toBeNull()
    expect(placeAsk(file(needs, other), reworded, T(10)).threads.find((t) => t.reportAsk)?.id).toBe('th-aaaaaa02')
    // The card holding the ask's id for certain is the one that carries it: no place beside it, and an earlier one goes.
    const f = file({ ...needs, askId: 'ask-aaaa01' }, other)
    expect(placeAsk(f, reworded, T(10))).toBe(f)
    const placed = file({ ...needs, askId: 'ask-aaaa01' }, { ...other, reportAsk: { id: 'ask-aaaa01', at: T(8) } })
    expect(placeAsk(placed, reworded, T(10)).threads.some((t) => t.reportAsk)).toBe(false)
  })

  it('on: two decisions whose words are alike are two, whether the card got the task\'s id by its words or holds its own (2026-12-15)', () => {
    const DAYS = [{ id: 'o1', label: 'Monday' }, { id: 'o2', label: 'Tuesday' }]
    const apple = { id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?', options: DAYS }
    const appleWords = { ...apple, options: DAYS.map((o) => o.label) }
    const hedge = thread('th-aaaaaa03', { title: 'Hedge', state: 'needs', ask: 'Which day should the hedge be trimmed?', options: DAYS })
    // The words alone, or the task's id the card line got because of them (ask-id-words.ts), find no thread.
    for (const card of [hedge, { ...hedge, askId: 'ask-4ed9e001' }, { ...hedge, askId: apple.id, askIdByWords: `apart:${apple.id}` }]) {
      expect(needsThreadOf([card, other], appleWords)).toBeNull()
      // The task's own ask is placed beside it, so both wait on him.
      expect(placeAsk(file(card, other), apple, T(10)).threads.find((t) => t.reportAsk)?.id).toBe('th-aaaaaa02')
      // The card holds no Action needed item of the task's.
      expect(HELD_BY_THREAD.ask!({ id: apple.id }, card)).toBe(false)
    }
    // The card names no decision by an id it holds only by words: no teammate's fold reads it as the task's;
    // the status question still shows that id with its door (M2).
    const byWords = { ...hedge, askId: apple.id, askIdByWords: `apart:${apple.id}` }
    expect(threadDecisionsOf({ threads_on: true }, [byWords, other])).toMatchObject([{ thread: 'th-aaaaaa03', ask: 'Which day should the hedge be trimmed?', open: true }])
    expect(threadDecisionsOf({ threads_on: true }, [byWords, other])[0].id).toBeUndefined()
    expect(askedOnThreads({ threads_on: true }, [byWords, other])).toEqual([{ ask: 'Which day should the hedge be trimmed?', thread: 'th-aaaaaa03' }])
    expect(decisionsUpPart(askedOnThreads({ threads_on: true }, [byWords, other]))).toContain('th-aaaaaa03 "Which day should the hedge be trimmed?"')
    // M3: a mark written before this release (the bare id) still holds on screen, as its folds and holds relied on it.
    const oldMark = { ...hedge, askId: apple.id, askIdByWords: apple.id }
    expect(needsThreadOf([oldMark, other], appleWords)?.id).toBe('th-aaaaaa03')
    expect(HELD_BY_THREAD.ask!({ id: apple.id }, oldMark)).toBe(true)
    expect(askedOnThreads({ threads_on: true }, [oldMark, other])).toEqual([{ ask: 'Which day should the hedge be trimmed?', thread: 'th-aaaaaa03', id: apple.id }])
    // Held for certain, it is the task's decision: found, and it holds the item.
    const named = { ...hedge, askId: apple.id }
    expect(needsThreadOf([named, other], appleWords)?.id).toBe('th-aaaaaa03')
    expect(HELD_BY_THREAD.ask!({ id: apple.id }, named)).toBe(true)
  })

  it('on: the decision id the thread stores decides, whatever the words', () => {
    const named = { ...needs, askId: 'ask-aaaa01' }
    expect(needsThreadOf([named, other], { id: 'ask-aaaa01', ask: 'Where do the tomatoes go?' })?.id).toBe('th-aaaaaa01')
    // Another id with its choices left out is another decision (2026-12-15: alike words never make two one) ...
    expect(needsThreadOf([named, other], { id: 'ask-bbbb02', ask: ASK })).toBeNull()
    // ... but the same question with the same choices word for word, case and spaces aside, is the same decision (H2a).
    expect(needsThreadOf([named, other], { id: 'ask-bbbb02', ask: ` raised BED or planting straight in the  ground for the tomatoes?`, options: ['raised bed', 'In the ground'] })?.id).toBe('th-aaaaaa01')
    // The id rule's case: a report's id (ask-) in any case; a thread's own stamp (threads_pop_up) only as written.
    expect(needsThreadOf([{ ...needs, askId: 'ASK-AAAA01' }, other], { id: 'ask-aaaa01', ask: 'Where do the tomatoes go?' })?.id).toBe('th-aaaaaa01')
    expect(needsThreadOf([{ ...needs, askId: 'ak-0123456789' }, other], { id: 'ak-0123456789', ask: 'Where do the tomatoes go?' })?.id).toBe('th-aaaaaa01')
    expect(needsThreadOf([{ ...needs, askId: 'AK-0123456789' }, other], { id: 'ak-0123456789', ask: 'Where do the tomatoes go?' })).toBeNull()
  })

  it('on: shared words alone are no evidence (review 2026-11-25, B2): reworded with no choices, or two decisions of one subject', () => {
    expect(needsThreadOf([needs, other], { id: 'ask-aaaa01', ask: reworded.ask })).toBeNull()
    const PAIRS: Array<[string, string]> = [
      ['Should the orchard fence be two metres tall or three?', 'Should the orchard fence gate be painted green or brown?'],
      ['Turn the sync toggle on by default?', 'Shorten the sync toggle description?'],
      // Chinese: turn the sync toggle on by default? / shorten the sync toggle's description?
      ['\u8981\u4e0d\u8981\u628a\u540c\u6b65\u5f00\u5173\u9ed8\u8ba4\u6253\u5f00\uff1f', '\u8981\u4e0d\u8981\u628a\u540c\u6b65\u5f00\u5173\u7684\u8bf4\u660e\u6539\u77ed\uff1f'],
    ]
    for (const [a, b] of PAIRS) {
      expect(needsThreadOf([thread('th-aaaaaa03', { state: 'needs', ask: a })], { id: 'ask-cccc03', ask: b }), b).toBeNull()
      // Yes and no are no choices of their own.
      expect(needsThreadOf([thread('th-aaaaaa03', { state: 'needs', ask: a, options: [{ label: 'Yes' }, { label: 'No' }] })], { id: 'ask-cccc03', ask: b, options: ['Yes', 'No'] }), b).toBeNull()
    }
  })

  it('on: another decision is still placed by the rule (another target, another number, a "not")', () => {
    for (const ask of ['Order 40 or 60 bags of soil for the compost heap?', 'Raised bed or planting straight in the ground for the beans?', 'Do not use a raised bed for the tomatoes?']) {
      expect(needsThreadOf([needs, other], { ask, options: words.options }), ask).toBeNull()
      expect(placeAsk(file(needs, other), { id: 'ask-bbbb02', ask }, T(10)).threads.find((t) => t.reportAsk)?.id, ask).toBe('th-aaaaaa02')
    }
  })

  it('on: only an open thread that waits on him for its own decision counts', () => {
    // Found by the id it holds for certain (since 2026-12-15 words alone find none).
    const held = { ...needs, askId: 'ask-aaaa0101' }
    const asked = { id: 'ask-aaaa0101', ask: ASK }
    expect(needsThreadOf([held], asked)?.id).toBe('th-aaaaaa01')
    expect(needsThreadOf([{ ...held, state: 'answered' }], asked)).toBeNull()
    expect(needsThreadOf([{ ...held, closed: { how: 'acked', at: T(2), by: 'human' } }], asked)).toBeNull()
    expect(needsThreadOf([{ ...held, askOwner: { task: 'task-b', at: T(2), by: 'task:task-a' } }], asked)).toBeNull()
    // With no ask of its own (its summary's first sentence asks it), the id still finds it.
    expect(needsThreadOf([{ ...held, ask: undefined, reply: `${ASK} I recommend the raised bed.` }], asked)?.id).toBe('th-aaaaaa01')
  })

  it('the report without its ask keeps its state and words, and every field of the ask goes', () => {
    const report: StatusReport = { state: 'needs', at: T(10), now: 'The choice is laid out.', next: 'He picks.', ask: ASK, ask_kind: 'single', ask_options: [{ label: 'Raised bed' }, { label: 'In the ground' }], ask_own: { kind: 'spending', why: 'it costs twice the budget' }, ask_id: 'ask-aaaa01', ask_rev: 1, ask_new: 'a new price', ask_said: true, ask_since: T(5), needs_since: T(5) }
    expect(withoutOwnAsk(report)).toEqual({ state: 'needs', at: T(10), now: 'The choice is laid out.', next: 'He picks.', needs_since: T(5) })
  })

  it('the question names the decisions that are up, for a task only, at most three, each cut, with the decision id a card stores', () => {
    expect(askedOnThreads({ threads_on: true }, [needs, other])).toEqual([{ ask: ASK, thread: 'th-aaaaaa01' }])
    expect(askedOnThreads({ threads_on: true }, [{ ...needs, askId: 'ask-aaaa01' }, other])).toEqual([{ ask: ASK, thread: 'th-aaaaaa01', id: 'ask-aaaa01' }])
    expect(askedOnThreads({ threads_on: true, org_role: 'lead' }, [needs, other])).toEqual([])
    // Its own question stored as left open too is that one question, named once.
    const at = '2026-12-24T09:00:00.000Z', own = { name: 'A1', at, filedAt: at, kind: 'ask', from: 'ask', text: ASK, ask: ASK, askId: 'ask-aaaa01', undecided: true, keptOpen: at }
    const kept = { ...needs, askId: 'ask-aaaa01', messages: [{ id: 'tm-aaaaaa01', at, text: 'The hedge, please.', via: 'chat', replies: [own] }] } as never
    expect(askedOnThreads({ threads_on: true }, [kept]).map((d) => d.ask)).toEqual([ASK])
    const TAIL = ' None of these is said again in FOR_USER_ASK, however worded (your earlier ask too, once a card asks it): he would see it twice and answer one. FOR_USER_ASK is for another decision only; for one of these, FOR_USER_ASK_SAME is its card\'s id (th-...). FOR_USER_STATE is needs-you while one waits on him.'
    const up = (ask: string) => ({ ask, thread: 'th-aaaaaa01' })
    expect(decisionsUpPart([])).toBe('')
    // By its card, which the answer names when it asks that decision again in other words.
    expect(decisionsUpPart([up(ASK)])).toBe(`\nYour threads' cards already ask him: th-aaaaaa01 "${ASK}".${TAIL}`)
    // The newest first: the one just put up is the one its session says again.
    expect(decisionsUpPart(['One?', 'Two?', 'Three?', 'Four?'].map((q, i) => ({ ...up(q), since: `2026-12-24T09:0${i}:00.000Z` })))).toContain('th-aaaaaa01 "Four?"; th-aaaaaa01 "Three?"; th-aaaaaa01 "Two?".')
    const many = decisionsUpPart(['One?', 'Two?', 'Three?', 'Four?', 'x'.repeat(400)].map(up))
    expect(many).toContain('"One?"; th-aaaaaa01 "Two?"; th-aaaaaa01 "Three?".')
    expect(many).not.toContain('Four?')
    expect(Buffer.byteLength(decisionsUpPart([up('x'.repeat(400))]))).toBeLessThanOrEqual(355 + 160 + 15)
  })

  it('N2: a status answer naming a card\'s id asks no decision of its own, whatever its words; with no id the strict rule stays', () => {
    const card = thread('th-aaaaaa05', { state: 'needs', ask: 'Wood or plastic for the compost bin?', askId: 'ask-b1ab1a' })
    expect(needsThreadOf([card], { id: 'ask-b1ab1a', ask: 'Should the compost bin be wood or plastic?' })?.id).toBe('th-aaaaaa05')
    expect(needsThreadOf([card], { ask: 'Should the compost bin be wood or plastic?' })).toBeNull()
  })
})
