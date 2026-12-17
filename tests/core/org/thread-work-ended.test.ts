/**
 * A thread's owner is told when the work the thread is with ended (experiment
 * threads_work_ended_tell): the rule, src/core/org/thread-work-ended.ts.
 *
 * The class, not one case: every task phase and every review state of a change is placed as an end
 * or not, and every send source that can start a turn in a session is placed as a work end or not;
 * each list is read from its source, so a new member fails here until it is placed. Then the matrix
 * of workEndOf, the once-per-end mark, and the mark on the thread model.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { quotedStrings } from '../../helpers/source-literals.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-work-ended'))

import { PHASE_ORDER } from '../../../src/core/phase-order.js'
import { CHANGE_REVIEW_END_STATES, CHANGE_REVIEW_STATES, reviewEnded, type ChangeSnapshot } from '../../../src/core/changes/model.js'
import { QUEUE_HINT_SOURCES } from '../../../src/core/hints/hint-send.js'
import {
  ENDED_PHASES, PHASE_ENDS_WORK, REVIEW_STATE_ENDS_WORK, WORK_END_EVENTS, WORK_END_GRACE_MS, WORK_END_MAX_AGE_MS,
  endedToldMark, taskEndedAt, threadWorkTaskIds, workEndDue, workEndOf, type EndTask,
} from '../../../src/core/org/thread-work-ended.js'
import { endedPastCard, ENDED_PAST_GRACE_MS, isOpen, notItsWords } from '../../../src/core/org/thread-audit-rules.js'
import { markEndedTold, markRechecked, moveThreadIn, moveThreadOut, normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const MIN = 60_000
const H = 60 * MIN
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString()
const LEAD = { id: 'lead-orchard', org_role: 'lead' }
const WORKER = { id: 'task-greenhouse' }
const RETRY = 10 * MIN

/** His request, answered in the chat and handed to the trellis task; last written three hours ago. */
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-trellis01', title: 'Trellis for the beans', titled: true, state: 'answered', tasks: ['task-trellis'],
  messages: [{ id: 'tm-trellis0101', at: iso(5 * H), text: 'build the bean trellis', via: 'chat', answer: { text: 'The trellis task builds it.', at: iso(5 * H - MIN) } }],
  reply: 'The trellis task builds it.', replyAt: iso(3 * H), createdAt: iso(5 * H), updatedAt: iso(3 * H), by: `task:${LEAD.id}`, ...over,
}) as OrgThread

const running = (id: string, over: Partial<EndTask> = {}): EndTask => ({ id, title: `Build ${id}`, phase: 'IN_PROGRESS', ...over })
const done = (id: string, agoMs: number, over: Partial<EndTask> = {}): EndTask => ({ id, title: `Build ${id}`, phase: 'COMPLETE', phase_changed_at: iso(agoMs), completed_at: iso(agoMs), ...over })
const tasksOf = (...ts: EndTask[]) => new Map(ts.map((t) => [t.id, t] as const))
const CR = 'https://review.acme.dev/r/7'
const snap = (over: Partial<ChangeSnapshot>): Record<string, ChangeSnapshot> => ({ [CR]: { provider: 'acme:reviews', url: CR, label: 'CR-7', checkedAt: iso(0), ...over } })
const merged = (agoMs: number) => snap({ review: { state: 'merged' }, ends: { review: iso(agoMs) } })
const deployed = (agoMs: number) => snap({ review: { state: 'merged' }, deploy: { pipeline: 'beds', stages: [{ name: 'north-bed', status: 'done' }], done: true }, ends: { deploy: iso(agoMs) } })

describe('every member of each class is placed', () => {
  it('every task phase either ends the work or does not', () => {
    expect(Object.keys(PHASE_ENDS_WORK).sort()).toEqual([...PHASE_ORDER].sort())
    for (const phase of PHASE_ORDER) expect(typeof PHASE_ENDS_WORK[phase], phase).toBe('boolean')
    // The ended phases are the ones the table says, and the older name of NEED_ACTION the thread check has always read.
    expect([...ENDED_PHASES].sort()).toEqual([...PHASE_ORDER.filter((p) => PHASE_ENDS_WORK[p]), 'AGENT_COMPLETE'].sort())
    expect(PHASE_ORDER.filter((p) => PHASE_ENDS_WORK[p])).toEqual(['COMPLETE'])
  })

  it('every review state of a change either ends its review or does not, as the change model says', () => {
    expect(Object.keys(REVIEW_STATE_ENDS_WORK).sort()).toEqual([...CHANGE_REVIEW_STATES].sort())
    for (const state of CHANGE_REVIEW_STATES) {
      expect(REVIEW_STATE_ENDS_WORK[state], state).toBe(reviewEnded(state))
      expect(REVIEW_STATE_ENDS_WORK[state], state).toBe((CHANGE_REVIEW_END_STATES as readonly string[]).includes(state))
    }
  })

  it('every send source that can start a turn in a session is placed, and no entry names a source the code lacks', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/task-wait-resume.ts'), 'utf8')
    const m = /const INTERRUPTING_SEND_SOURCES[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(src)
    expect(m, 'INTERRUPTING_SEND_SOURCES in task-wait-resume.ts').toBeTruthy()
    const interrupting = quotedStrings(m![1])
    expect(interrupting.length).toBeGreaterThan(10)
    expect(QUEUE_HINT_SOURCES.size).toBeGreaterThan(10)
    const inCode = [...new Set([...QUEUE_HINT_SOURCES, ...interrupting])].sort()
    expect(Object.keys(WORK_END_EVENTS).sort()).toEqual(inCode)
    const kinds = new Set(['task', 'change', 'request', 'turn', 'none'])
    for (const [source, e] of Object.entries(WORK_END_EVENTS)) {
      expect(kinds.has(e.is), source).toBe(true)
      expect(e.why.length, source).toBeGreaterThan(15)
    }
    // The ends the note names a thread for: a subtask's notice and the two change watchers.
    const of = (is: string) => Object.keys(WORK_END_EVENTS).filter((s) => WORK_END_EVENTS[s].is === is).sort()
    expect(of('task')).toEqual(['walnut-notify'])
    expect(of('change')).toEqual(['change-watch', 'pr-watch'])
    expect(of('request')).toEqual(['peer'])
    expect(of('turn')).toEqual(['app-state', 'routine-trigger', 'routine-watcher', 'wait-until'])
  })
})

describe('the work a thread is with', () => {
  it('is the tasks it lists and the tasks an answer handed his request to, once each, never the node itself', () => {
    const t = card({
      tasks: ['task-trellis', LEAD.id],
      messages: [
        { id: 'tm-trellis0101', at: iso(5 * H), text: 'build the bean trellis', via: 'chat', answer: { text: 'Handed on.', at: iso(4 * H), handedTo: ['task-compost', 'task-trellis', LEAD.id] } },
        { id: 'tm-trellis0102', at: iso(4 * H), text: 'and the netting', via: 'chat' },
      ],
    } as Partial<OrgThread>)
    expect(threadWorkTaskIds(t, LEAD.id)).toEqual(['task-trellis', 'task-compost'])
    expect(threadWorkTaskIds(card({ tasks: undefined }), LEAD.id)).toEqual([])
  })
})

describe('the latest end of a thread\'s work', () => {
  it('a task that completed after the thread was last written', () => {
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', 2 * H)), NOW)).toEqual({
      kind: 'task', at: iso(2 * H), taskId: 'task-trellis', taskTitle: 'Build task-trellis', allEnded: true, tasks: 1, open: 0,
    })
  })

  it('a change of its task merged, closed unmerged, or deployed to the end, by the watcher\'s stamp', () => {
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: merged(H) })), NOW)).toEqual({
      kind: 'review', at: iso(H), taskId: 'task-trellis', taskTitle: 'Build task-trellis', label: 'CR-7', reviewState: 'merged', allEnded: false, tasks: 1, open: 1,
    })
    const closed = snap({ review: { state: 'closed' }, ends: { review: iso(H) } })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: closed })), NOW)).toMatchObject({ kind: 'review', reviewState: 'closed' })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: deployed(H) })), NOW)).toMatchObject({ kind: 'deploy', at: iso(H), label: 'CR-7' })
  })

  it('a stamp whose state no longer stands in the snapshot, and a snapshot with no stamp, are no end', () => {
    const reopened = snap({ review: { state: 'open' }, ends: { review: iso(H) } })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: reopened })), NOW)).toBeNull()
    const undone = snap({ deploy: { pipeline: 'beds', stages: [{ name: 'north-bed', status: 'running' }], done: false }, ends: { deploy: iso(H) } })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: undone })), NOW)).toBeNull()
    // Merged on the first read: when it ended is not known, so nothing is told.
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: snap({ review: { state: 'merged' } }) })), NOW)).toBeNull()
  })

  it('the latest of several ends wins', () => {
    const end = workEndOf(card(), LEAD, tasksOf(done('task-trellis', 2 * H, { change_status: deployed(H) })), NOW)
    expect(end).toMatchObject({ kind: 'deploy', at: iso(H), allEnded: true })
  })

  it('an end before the thread was last written is none: its write already knew', () => {
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', 4 * H)), NOW)).toBeNull()
    expect(workEndOf(card({ updatedAt: iso(30 * MIN) }), LEAD, tasksOf(running('task-trellis', { change_status: merged(H) })), NOW)).toBeNull()
  })

  it('an end inside the grace waits: the turn it starts usually writes the thread first', () => {
    expect(WORK_END_GRACE_MS).toBe(5 * MIN)
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', WORK_END_GRACE_MS - 1000)), NOW)).toBeNull()
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', WORK_END_GRACE_MS)), NOW)).toMatchObject({ kind: 'task' })
    // An older end that passed the grace is told while a newer one still waits.
    const two = tasksOf(done('task-trellis', H), done('task-compost', MIN))
    expect(workEndOf(card({ tasks: ['task-trellis', 'task-compost'] }), LEAD, two, NOW)).toMatchObject({ taskId: 'task-trellis', allEnded: true })
  })

  it('an end older than a day is told no more: the first pass after the switch names only the last day\'s ends', () => {
    expect(WORK_END_MAX_AGE_MS).toBe(24 * H)
    const old = card({ updatedAt: iso(72 * H) })
    expect(workEndOf(old, LEAD, tasksOf(done('task-trellis', WORK_END_MAX_AGE_MS)), NOW)).toMatchObject({ kind: 'task' })
    expect(workEndOf(old, LEAD, tasksOf(done('task-trellis', WORK_END_MAX_AGE_MS + 1000)), NOW)).toBeNull()
    expect(workEndOf(old, LEAD, tasksOf(running('task-trellis', { change_status: merged(30 * H) })), NOW)).toBeNull()
    // A fresh end on the same thread is still told, with the old one beside it.
    const two = tasksOf(done('task-trellis', 30 * H), done('task-compost', H))
    expect(workEndOf(card({ updatedAt: iso(72 * H), tasks: ['task-trellis', 'task-compost'] }), LEAD, two, NOW)).toMatchObject({ taskId: 'task-compost', allEnded: true })
  })

  it.each([
    ['a decision waiting on him', { state: 'needs' }],
    ['put aside by him', { snoozed: { until: iso(-H), at: iso(MIN) } }],
    ['closed', { closed: { how: 'acked', at: iso(MIN), by: 'human' } }],
    ['moved away', { closed: { how: 'dropped', at: iso(MIN), by: 'agent' }, movedTo: { task: 'lead-b', title: 'Beds', at: iso(MIN), by: 'agent' } }],
    ['a thread of a task below', { owner: { task_id: 'task-trellis', title: 'Build the trellis' } }],
    ['held by a letter', { letter: { id: 'lt-1' } }],
    ['held by a Board choice', { choice: { id: 'ch-1' } }],
    ['held by the task\'s own ask', { reportAsk: { id: 'ask-1' } }],
    ['held by another task\'s ask', { askOwner: { task: 'task-compost' } }],
  ])('never names a thread that is %s', (_name, over) => {
    const t = card(over as unknown as Partial<OrgThread>)
    expect(workEndOf(t, LEAD, tasksOf(done('task-trellis', 2 * H)), NOW)).toBeNull()
  })

  it('reads the same two predicates the thread check reads', () => {
    expect(isOpen(card())).toBe(true)
    expect(isOpen(card({ closed: { how: 'acked', at: iso(MIN), by: 'human' } } as Partial<OrgThread>))).toBe(false)
    expect(notItsWords(card())).toBe(false)
    expect(notItsWords(card({ choice: { id: 'ch-1' } } as unknown as Partial<OrgThread>))).toBe(true)
  })

  it('a task named only by a handed-on answer counts', () => {
    const t = card({ tasks: undefined, messages: [{ id: 'tm-trellis0101', at: iso(5 * H), text: 'build the bean trellis', via: 'chat', answer: { text: 'Handed on.', at: iso(4 * H), handedTo: ['task-trellis'] } }] } as Partial<OrgThread>)
    expect(workEndOf(t, LEAD, tasksOf(done('task-trellis', 2 * H)), NOW)).toMatchObject({ kind: 'task', taskId: 'task-trellis', tasks: 1 })
  })

  it('one of several tasks ended: the end is named with how many are still open', () => {
    const t = card({ tasks: ['task-trellis', 'task-compost', 'task-mulch'] })
    const end = workEndOf(t, LEAD, tasksOf(done('task-trellis', 2 * H), running('task-compost'), running('task-mulch')), NOW)
    expect(end).toMatchObject({ kind: 'task', taskId: 'task-trellis', allEnded: false, tasks: 3, open: 2 })
  })

  it('a task the store does not know has neither ended nor is open; the node itself is never its own work\'s end', () => {
    expect(workEndOf(card({ tasks: ['task-gone'] }), LEAD, tasksOf(), NOW)).toBeNull()
    expect(workEndOf(card({ tasks: ['task-trellis', 'task-gone'] }), LEAD, tasksOf(done('task-trellis', 2 * H)), NOW)).toMatchObject({ tasks: 1, open: 0, allEnded: true })
    expect(workEndOf(card({ tasks: [WORKER.id] }), WORKER, tasksOf(done(WORKER.id, 2 * H)), NOW)).toBeNull()
  })

  it('a thread with no task on a node that works itself is with that node\'s own changes, never its phase', () => {
    const own = card({ tasks: undefined })
    expect(workEndOf(own, WORKER, tasksOf(running(WORKER.id, { title: 'Greenhouse', change_status: merged(H) })), NOW)).toEqual({
      kind: 'review', at: iso(H), taskId: WORKER.id, taskTitle: 'Greenhouse', label: 'CR-7', reviewState: 'merged', allEnded: true, tasks: 0, open: 0,
    })
    expect(workEndOf(own, WORKER, tasksOf(done(WORKER.id, 2 * H)), NOW)).toBeNull()
    // With a task on the thread, the node's own change is not that thread's work.
    expect(workEndOf(card(), WORKER, tasksOf(running(WORKER.id, { change_status: merged(H) }), running('task-trellis')), NOW)).toBeNull()
  })

  it('an org node never reads its own changes: it does no work itself', () => {
    const own = card({ tasks: undefined })
    for (const org_role of ['main', 'lead', 'router']) {
      const node = { id: 'node-org', org_role }
      expect(workEndOf(own, node, tasksOf(running('node-org', { org_role, change_status: merged(H) })), NOW), org_role).toBeNull()
    }
  })

  it('a completed task with only one of its two times is read by the one it has, and with none is no end', () => {
    expect(taskEndedAt({ phase: 'COMPLETE', phase_changed_at: iso(2 * H), completed_at: iso(9 * H) })).toBe(NOW - 2 * H)
    expect(taskEndedAt({ phase: 'COMPLETE', completed_at: iso(2 * H) })).toBe(NOW - 2 * H)
    expect(Number.isNaN(taskEndedAt({ phase: 'COMPLETE' }))).toBe(true)
    expect(Number.isNaN(taskEndedAt({ phase: 'NEED_ACTION', phase_changed_at: iso(2 * H) }))).toBe(true)
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', 2 * H, { phase_changed_at: undefined })), NOW)).toMatchObject({ at: iso(2 * H) })
    expect(workEndOf(card(), LEAD, tasksOf({ id: 'task-trellis', title: 'Trellis', phase: 'COMPLETE' }), NOW)).toBeNull()
    // The older name of NEED_ACTION, as the thread check reads it.
    expect(workEndOf(card(), LEAD, tasksOf({ ...done('task-trellis', 2 * H), phase: 'AGENT_COMPLETE' as never }), NOW)).toMatchObject({ kind: 'task', allEnded: true })
  })

  it('the thread check reads when a task ended through the same reader, with its own longer grace', () => {
    const named = tasksOf(done('task-trellis', 2 * H))
    expect(endedPastCard(card(), LEAD.id, named, NOW)).toEqual({ task: named.get('task-trellis'), at: NOW - 2 * H })
    expect(endedPastCard(card(), LEAD.id, tasksOf(done('task-trellis', ENDED_PAST_GRACE_MS - MIN)), NOW)).toBeNull()
    // Inside the check's grace and past this rule's: the note names it hours before the check would.
    expect(workEndOf(card(), LEAD, tasksOf(done('task-trellis', ENDED_PAST_GRACE_MS - MIN)), NOW)).toMatchObject({ kind: 'task' })
    expect(endedPastCard(card(), LEAD.id, tasksOf(running('task-trellis')), NOW)).toBeNull()
  })
})

describe('told once per end', () => {
  const tasks = tasksOf(done('task-trellis', 2 * H))
  const end = workEndOf(card(), LEAD, tasks, NOW)!

  it('an end with no mark is due, and not again once its mark is confirmed', () => {
    expect(workEndDue(card(), LEAD, tasks, NOW, RETRY)).toEqual(end)
    const told = card({ endedTold: endedToldMark(end, iso(MIN), false) })
    expect(told.endedTold).toEqual({ end: iso(2 * H), at: iso(MIN) })
    expect(workEndDue(told, LEAD, tasks, NOW, RETRY)).toBeNull()
  })

  it('a later end is due again', () => {
    const told = card({ endedTold: { end: iso(2 * H), at: iso(110 * MIN) } })
    const later = tasksOf(done('task-trellis', 2 * H, { change_status: deployed(H) }))
    expect(workEndDue(told, LEAD, later, NOW, RETRY)).toMatchObject({ kind: 'deploy', at: iso(H) })
  })

  it('a mark still pending is tried again once it is as old as the retry gap, never sooner', () => {
    const pending = (agoMs: number) => card({ endedTold: endedToldMark(end, iso(agoMs), true) })
    expect(pending(MIN).endedTold).toEqual({ end: iso(2 * H), at: iso(MIN), pending: true })
    expect(workEndDue(pending(RETRY - MIN), LEAD, tasks, NOW, RETRY)).toBeNull()
    expect(workEndDue(pending(RETRY), LEAD, tasks, NOW, RETRY)).toEqual(end)
  })

  it('a mark whose time cannot be read does not silence the end', () => {
    expect(workEndDue(card({ endedTold: { end: 'soon', at: iso(MIN) } }), LEAD, tasks, NOW, RETRY)).toEqual(end)
  })

  it('the node\'s own write after the end settles it: nothing is due', () => {
    expect(workEndDue(card({ updatedAt: iso(H) }), LEAD, tasks, NOW, RETRY)).toBeNull()
  })
})

describe('the mark on the thread', () => {
  const file = (t: OrgThread): ThreadsFile => ({ version: 1, taskId: LEAD.id, threads: [t] })

  it('moves no clock: the thread\'s last write stays, so only the mark keeps the end from being told twice', () => {
    const before = card()
    const after = markEndedTold(file(before), new Map([[before.id, { end: iso(2 * H), at: iso(0) }]])).threads[0]
    expect(after.endedTold).toEqual({ end: iso(2 * H), at: iso(0) })
    expect(after.updatedAt).toBe(before.updatedAt)
    expect({ ...after, endedTold: undefined }).toEqual({ ...before, endedTold: undefined })
    // Its own mark: the overdue clock's stays what it was, and marking that one leaves this one.
    const both = markRechecked(file(after), new Map([[before.id, { since: iso(H), at: iso(0), why: 'reply' as const }]])).threads[0]
    expect(both.endedTold).toEqual(after.endedTold)
    expect(markEndedTold(file(both), new Map([[before.id, { end: iso(H), at: iso(0) }]])).threads[0].recheck).toEqual(both.recheck)
    expect(markEndedTold(file(before), new Map())).toEqual(file(before))
  })

  it('a well-formed mark is kept through a read, a malformed one is dropped', () => {
    const read = (endedTold: unknown) => normalizeThreads({ version: 1, taskId: LEAD.id, threads: [{ ...card(), endedTold }] }, LEAD.id).threads[0]
    expect(read({ end: iso(2 * H), at: iso(0), pending: true }).endedTold).toEqual({ end: iso(2 * H), at: iso(0), pending: true })
    for (const bad of ['yes', 7, null, { end: iso(H) }, { at: iso(H) }, { end: 3, at: iso(H) }]) expect(read(bad).endedTold, JSON.stringify(bad)).toBeUndefined()
  })

  it('goes where the overdue mark goes on a move: neither stays behind nor arrives', () => {
    const marked = card({ state: 'working', endedTold: { end: iso(2 * H), at: iso(H) }, recheck: { since: iso(2 * H), at: iso(H), why: 'reply' } })
    const out = moveThreadOut(file(marked), marked.id, { task: 'lead-beds', title: 'Beds' }, 'agent', iso(0))
    expect(out.file.threads[0].endedTold).toBeUndefined()
    expect(out.file.threads[0].recheck).toBeUndefined()
    const arrived = moveThreadIn({ version: 1, taskId: 'lead-beds', threads: [] }, out.thread, { task: LEAD.id, title: 'Orchard' }, 'agent', iso(0)).thread
    expect(arrived.endedTold).toBeUndefined()
    expect(arrived.recheck).toBeUndefined()
  })
})
