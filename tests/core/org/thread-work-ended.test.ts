/**
 * A thread's owner is told when the work the thread is with ended (experiment
 * threads_work_ended_tell): the rule, src/core/org/thread-work-ended.ts.
 *
 * The class, not one case: every task phase and every review state of a change is placed as an end
 * or not, and every source name the code knows is placed as a work end or not (three lists, each
 * read from the source: the queue's hint sources, the sources a wait reads as an interruption, and
 * every exported `..._SOURCE` string constant under src/), so a new member fails here until it is
 * placed. Then the matrix of workEndOf (a word of his left open, when the node last wrote, the
 * node's own change on its one open thread), the once-per-end mark, the thread check that does not
 * repeat a told end, and the mark on the thread model.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { loadSources } from '../../helpers/source-files.js'
import { quotedStrings } from '../../helpers/source-literals.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-work-ended'))

import { PHASE_ORDER } from '../../../src/core/phase-order.js'
import { TERMINAL_PHASES } from '../../../src/core/phase.js'
import { CHANGE_REVIEW_END_STATES, CHANGE_REVIEW_STATES, reviewEnded, type ChangeSnapshot } from '../../../src/core/changes/model.js'
import { QUEUE_HINT_SOURCES } from '../../../src/core/hints/hint-send.js'
import {
  ENDED_PHASES, PHASE_ENDS_WORK, REVIEW_STATE_ENDS_WORK, WORK_END_EVENTS, WORK_END_GRACE_MS, WORK_END_MAX_AGE_MS,
  endedToldMark, nodeWroteMs, taskEndedAt, threadWorkTaskIds, workEndDue, workEndOf, type EndTask,
} from '../../../src/core/org/thread-work-ended.js'
import { endedPastCard, ENDED_PAST_GRACE_MS, isOpen, notItsWords, staleFinding } from '../../../src/core/org/thread-audit-rules.js'
import { hisWordOpen } from '../../../src/core/org/thread-ended.js'
import { markEndedTold, markRechecked, moveThreadIn, moveThreadOut, normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')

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
const merged = (agoMs: number) => snap({ review: { state: 'merged' }, ends: { review: iso(agoMs), reviewIs: 'merged' } })
const deployed = (agoMs: number) => snap({ review: { state: 'merged' }, deploy: { pipeline: 'beds', stages: [{ name: 'north-bed', status: 'done' }], done: true }, ends: { deploy: iso(agoMs) } })

describe('every member of each class is placed', () => {
  it('every task phase either ends the work or does not', () => {
    expect(Object.keys(PHASE_ENDS_WORK).sort()).toEqual([...PHASE_ORDER].sort())
    for (const phase of PHASE_ORDER) expect(typeof PHASE_ENDS_WORK[phase], phase).toBe('boolean')
    // The ended phases are the ones the table says, and the older name of NEED_ACTION the thread check has always read.
    expect([...ENDED_PHASES].sort()).toEqual([...PHASE_ORDER.filter((p) => PHASE_ENDS_WORK[p]), 'AGENT_COMPLETE'].sort())
    expect(PHASE_ORDER.filter((p) => PHASE_ENDS_WORK[p])).toEqual(['COMPLETE'])
    // The phases that end the work are the ones the phase machine calls terminal (phase.ts).
    expect(PHASE_ORDER.filter((p) => PHASE_ENDS_WORK[p]).sort()).toEqual([...TERMINAL_PHASES].sort())
  })

  it('every review state of a change either ends its review or does not, as the change model says', () => {
    expect(Object.keys(REVIEW_STATE_ENDS_WORK).sort()).toEqual([...CHANGE_REVIEW_STATES].sort())
    for (const state of CHANGE_REVIEW_STATES) {
      expect(REVIEW_STATE_ENDS_WORK[state], state).toBe(reviewEnded(state))
      expect(REVIEW_STATE_ENDS_WORK[state], state).toBe((CHANGE_REVIEW_END_STATES as readonly string[]).includes(state))
    }
  })

  it('every source name the code knows is placed, and no entry names a source the code lacks', async () => {
    // 1. The sources the queue composes hints for.
    expect(QUEUE_HINT_SOURCES.size).toBeGreaterThan(10)
    // 2. The sources a wait reads as an interruption (not exported: read from the file).
    const wait = fs.readFileSync(path.join(ROOT, 'src/core/task-wait-resume.ts'), 'utf8')
    const m = /const INTERRUPTING_SEND_SOURCES[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(wait)
    expect(m, 'INTERRUPTING_SEND_SOURCES in task-wait-resume.ts').toBeTruthy()
    const interrupting = quotedStrings(m![1])
    expect(interrupting.length).toBeGreaterThan(10)
    // 3. Every exported `..._SOURCE` string constant under src/: a send into a session is named that
    //    way. A value ending in ":" is the head of a family of names, not a name.
    const src = await loadSources(ROOT, ['src'])
    const constants = new Map<string, string>()
    for (const file of src.files) {
      for (const c of src.code(file).matchAll(/^export const ([A-Z_]*_SOURCE)(?:: [^=\n]+)? = '([^'\n]*)'/gm)) {
        if (!c[2].endsWith(':')) constants.set(c[2], `${c[1]} in ${file}`)
      }
    }
    expect(constants.size).toBeGreaterThan(30)
    expect(constants.get('thread-recheck')).toBe('THREAD_RECHECK_SOURCE in src/core/sessions/reminder-rows.ts')
    expect(constants.get('walnut-notify')).toBe('NOTICE_SOURCE in src/core/sessions/subtask-notices.ts')

    const inCode = new Set([...QUEUE_HINT_SOURCES, ...interrupting, ...constants.keys()])
    const placed = new Set(Object.keys(WORK_END_EVENTS))
    const whence = (s: string) => `${s} (${constants.get(s) ?? (QUEUE_HINT_SOURCES.has(s) ? 'QUEUE_HINT_SOURCES' : 'INTERRUPTING_SEND_SOURCES')})`
    expect([...inCode].filter((s) => !placed.has(s)).sort().map(whence), 'a source in the code with no entry in WORK_END_EVENTS: place it').toEqual([])
    expect([...placed].filter((s) => !inCode.has(s)).sort(), 'an entry of WORK_END_EVENTS no code has: remove it').toEqual([])
    const kinds = new Set(['task', 'change', 'request', 'turn', 'none'])
    for (const [source, e] of Object.entries(WORK_END_EVENTS)) {
      expect(kinds.has(e.is), source).toBe(true)
      expect(e.why.length, source).toBeGreaterThan(15)
    }
    // The ends the note names a thread for: a subtask's notice and the two change watchers. The
    // request clock has a peer's reply, and the node's own turn has the rest that are a work end.
    const of = (is: string) => Object.keys(WORK_END_EVENTS).filter((s) => WORK_END_EVENTS[s].is === is).sort()
    expect(of('task')).toEqual(['walnut-notify'])
    expect(of('change')).toEqual(['change-watch', 'pr-watch'])
    expect(of('request')).toEqual(['peer'])
    expect(of('turn')).toEqual(['app-state', 'background-work-ended', 'health-alarm', 'routine-trigger', 'routine-watcher', 'wait-until'])
  }, 60_000)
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
      kind: 'task', at: iso(2 * H), taskId: 'task-trellis', taskTitle: 'Build task-trellis', allEnded: true, tasks: 1, open: 0, owed: false,
    })
  })

  it('a change of its task merged, closed unmerged, or deployed to the end, by the watcher\'s stamp', () => {
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: merged(H) })), NOW)).toEqual({
      kind: 'review', at: iso(H), taskId: 'task-trellis', taskTitle: 'Build task-trellis', label: 'CR-7', reviewState: 'merged', allEnded: false, tasks: 1, open: 1, owed: false,
    })
    const closed = snap({ review: { state: 'closed' }, ends: { review: iso(H), reviewIs: 'closed' } })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: closed })), NOW)).toMatchObject({ kind: 'review', reviewState: 'closed' })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: deployed(H) })), NOW)).toMatchObject({ kind: 'deploy', at: iso(H), label: 'CR-7' })
  })

  it('a review stamp counts only for the end state it is of: one of the other end is no end', () => {
    const of = (state: 'merged' | 'closed', reviewIs?: 'merged' | 'closed') => tasksOf(running('task-trellis', { change_status: snap({ review: { state }, ends: { review: iso(H), ...(reviewIs ? { reviewIs } : {}) } }) }))
    // Stamped at a close, read merged with no open read between: when the merge happened is not known.
    expect(workEndOf(card(), LEAD, of('merged', 'closed'), NOW)).toBeNull()
    expect(workEndOf(card(), LEAD, of('closed', 'merged'), NOW)).toBeNull()
    expect(workEndOf(card(), LEAD, of('merged', 'merged'), NOW)).toMatchObject({ kind: 'review', reviewState: 'merged', at: iso(H) })
    expect(workEndOf(card(), LEAD, of('closed', 'closed'), NOW)).toMatchObject({ kind: 'review', reviewState: 'closed', at: iso(H) })
    // A stamp that names no state is of the state read.
    expect(workEndOf(card(), LEAD, of('merged'), NOW)).toMatchObject({ kind: 'review', reviewState: 'merged' })
    // The deploy's stamp is its own: a review stamp of the other end does not hide it.
    const both = snap({ review: { state: 'merged' }, deploy: { pipeline: 'beds', stages: [{ name: 'north-bed', status: 'done' }], done: true }, ends: { review: iso(2 * H), reviewIs: 'closed', deploy: iso(H) } })
    expect(workEndOf(card(), LEAD, tasksOf(running('task-trellis', { change_status: both })), NOW)).toMatchObject({ kind: 'deploy', at: iso(H) })
  })

  it('a stamp whose state no longer stands in the snapshot, and a snapshot with no stamp, are no end', () => {
    const reopened = snap({ review: { state: 'open' }, ends: { review: iso(H), reviewIs: 'merged' } })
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
    // Asked, answered and summed up three days ago; nothing written since.
    const old = (over: Partial<OrgThread> = {}) => card({
      messages: [{ id: 'tm-trellis0101', at: iso(80 * H), text: 'build the bean trellis', via: 'chat', answer: { text: 'The trellis task builds it.', at: iso(79 * H) } }],
      createdAt: iso(80 * H), replyAt: iso(72 * H), updatedAt: iso(72 * H), ...over,
    } as Partial<OrgThread>)
    expect(workEndOf(old(), LEAD, tasksOf(done('task-trellis', WORK_END_MAX_AGE_MS)), NOW)).toMatchObject({ kind: 'task' })
    expect(workEndOf(old(), LEAD, tasksOf(done('task-trellis', WORK_END_MAX_AGE_MS + 1000)), NOW)).toBeNull()
    expect(workEndOf(old(), LEAD, tasksOf(running('task-trellis', { change_status: merged(30 * H) })), NOW)).toBeNull()
    // A fresh end on the same thread is still told, with the old one beside it.
    const two = tasksOf(done('task-trellis', 30 * H), done('task-compost', H))
    expect(workEndOf(old({ tasks: ['task-trellis', 'task-compost'] }), LEAD, two, NOW)).toMatchObject({ taskId: 'task-compost', allEnded: true })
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

  it('a thread with no task, the one open thread of a node that works itself, is with that node\'s own changes, never its phase', () => {
    const own = card({ tasks: undefined })
    const SOLE = { sole: true }
    const changed = tasksOf(running(WORKER.id, { title: 'Greenhouse', change_status: merged(H) }))
    // "All ended" is said of tasks: a thread with none never reads as over, so its line never says close it.
    expect(workEndOf(own, WORKER, changed, NOW, SOLE)).toEqual({
      kind: 'review', at: iso(H), taskId: WORKER.id, taskTitle: 'Greenhouse', label: 'CR-7', reviewState: 'merged', allEnded: false, tasks: 0, open: 0, owed: false,
    })
    expect(workEndOf(own, WORKER, tasksOf(running(WORKER.id, { change_status: deployed(H) })), NOW, SOLE)).toMatchObject({ kind: 'deploy', allEnded: false, tasks: 0 })
    expect(workEndOf(own, WORKER, tasksOf(done(WORKER.id, 2 * H)), NOW, SOLE)).toBeNull()
    // With several open threads, which one a change of the node belongs to is not recorded: none is named.
    expect(workEndOf(own, WORKER, changed, NOW)).toBeNull()
    expect(workEndOf(own, WORKER, changed, NOW, { sole: false })).toBeNull()
    expect(workEndDue(own, WORKER, changed, NOW, RETRY)).toBeNull()
    expect(workEndDue(own, WORKER, changed, NOW, RETRY, SOLE)).toMatchObject({ kind: 'review', taskId: WORKER.id })
    // With a task on the thread, the node's own change is not that thread's work, its one thread or not.
    expect(workEndOf(card(), WORKER, tasksOf(running(WORKER.id, { change_status: merged(H) }), running('task-trellis')), NOW, SOLE)).toBeNull()
    // A task the store does not know is still a task the thread names: no end, and never "all ended".
    expect(workEndOf(card({ tasks: ['task-gone'] }), WORKER, changed, NOW, SOLE)).toBeNull()
  })

  it('an org node never reads its own changes: it does no work itself', () => {
    const own = card({ tasks: undefined })
    for (const org_role of ['main', 'lead', 'router']) {
      const node = { id: 'node-org', org_role }
      expect(workEndOf(own, node, tasksOf(running('node-org', { org_role, change_status: merged(H) })), NOW, { sole: true }), org_role).toBeNull()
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

describe('a word of his left open on the thread comes first: the end says so', () => {
  const tasks = tasksOf(done('task-trellis', 2 * H))
  // His second message, half an hour after the node's summary and half an hour before the task completed.
  const withHis = (over: Record<string, unknown> = {}) => card({
    messages: [...card().messages, { id: 'tm-trellis0102', at: iso(150 * MIN), text: 'is it tall enough for runner beans?', via: 'chat', ...over }],
  } as Partial<OrgThread>)

  it('his message with no answer, and his question on holding words: the end is told as owed, never as all over', () => {
    expect(hisWordOpen(withHis())).toBe(true)
    expect(workEndOf(withHis(), LEAD, tasks, NOW)).toMatchObject({ kind: 'task', at: iso(2 * H), owed: true })
    const held = withHis({ answer: { text: 'On it, measuring the poles.', at: iso(149 * MIN), interim: true, part: true } })
    expect(hisWordOpen(held)).toBe(true)
    expect(workEndOf(held, LEAD, tasks, NOW)).toMatchObject({ kind: 'task', owed: true })
    expect(workEndDue(held, LEAD, tasks, NOW, RETRY)).toMatchObject({ owed: true })
    // A thread set aside as handed on is on no reply clock: without this line nothing would name it.
    expect(workEndOf({ ...withHis(), state: 'pending' } as OrgThread, LEAD, tasks, NOW)).toMatchObject({ owed: true })
    // Whatever ended: a change of the task too.
    expect(workEndOf(withHis(), LEAD, tasksOf(running('task-trellis', { change_status: merged(H) })), NOW)).toMatchObject({ kind: 'review', owed: true })
  })

  it('once his word has its answer the end is told, and a bare thanks was never a word left open', () => {
    const answered = withHis({ answer: { text: 'Two metres: tall enough for runner beans.', at: iso(140 * MIN) } })
    expect(hisWordOpen(answered)).toBe(false)
    expect(workEndOf(answered, LEAD, tasks, NOW)).toMatchObject({ kind: 'task', at: iso(2 * H), allEnded: true, owed: false })
    expect(workEndOf(withHis({ text: 'thanks' }), LEAD, tasks, NOW)).toMatchObject({ kind: 'task', at: iso(2 * H) })
    // A summary the node wrote itself after his message answers it (and, written after the end, knows it).
    expect(workEndOf(card({ ...withHis(), replyAt: iso(130 * MIN), updatedAt: iso(130 * MIN) }), LEAD, tasks, NOW)).toMatchObject({ kind: 'task' })
    expect(workEndOf(card({ ...withHis(), replyAt: iso(H), updatedAt: iso(H) }), LEAD, tasks, NOW)).toBeNull()
  })
})

describe('when the node last wrote the thread', () => {
  const tasks = tasksOf(done('task-trellis', 2 * H))
  const wrote = (over: Record<string, unknown> = {}) => nodeWroteMs({ createdAt: iso(9 * H), updatedAt: iso(H), by: 'human', messages: [], ...over } as never)

  it('is its summary, its answers and the thread\'s start, and the last write of all only when the node made it', () => {
    expect(wrote()).toBe(NOW - 9 * H)
    expect(wrote({ replyAt: iso(6 * H) })).toBe(NOW - 6 * H)
    expect(wrote({ replyAt: iso(6 * H), messages: [{ answer: { at: iso(4 * H) } }, { answer: { at: iso(7 * H) } }, {}] })).toBe(NOW - 4 * H)
    for (const by of ['agent', `task:${LEAD.id}`, undefined]) expect(wrote({ replyAt: iso(6 * H), by }), String(by)).toBe(NOW - H)
    // A time that cannot be read is skipped; with none at all every end is after it.
    expect(wrote({ replyAt: 'soon' })).toBe(NOW - 9 * H)
    expect(wrote({ createdAt: undefined })).toBe(-Infinity)
  })

  it('an act of his on the card after the end hides no end; a write of the node after it does', () => {
    // His Acknowledge an hour ago moved the thread's clock and wrote nothing of the node's.
    expect(workEndOf(card({ updatedAt: iso(H), by: 'human' }), LEAD, tasks, NOW)).toMatchObject({ kind: 'task', at: iso(2 * H) })
    expect(workEndDue(card({ updatedAt: iso(H), by: 'human' }), LEAD, tasks, NOW, RETRY)).toMatchObject({ kind: 'task' })
    // The node's own last write, its summary, or an answer of its, after the end: it knew.
    expect(workEndOf(card({ updatedAt: iso(H) }), LEAD, tasks, NOW)).toBeNull()
    expect(workEndOf(card({ updatedAt: iso(H), by: 'agent' }), LEAD, tasks, NOW)).toBeNull()
    expect(workEndOf(card({ updatedAt: iso(H), by: 'human', replyAt: iso(H) }), LEAD, tasks, NOW)).toBeNull()
    const answeredSince = card({ updatedAt: iso(H), by: 'human', messages: [{ ...card().messages[0], answer: { text: 'The trellis stands.', at: iso(H) } }] } as Partial<OrgThread>)
    expect(workEndOf(answeredSince, LEAD, tasks, NOW)).toBeNull()
  })

  it('a thread that started after the end is not told of it', () => {
    // Opened by the node an hour ago, an hour after the task completed; his act on it since.
    const opened = (agoMs: number) => card({ createdAt: iso(agoMs), messages: [], reply: undefined, replyAt: undefined, updatedAt: iso(30 * MIN), by: 'human' } as Partial<OrgThread>)
    expect(workEndOf(opened(H), LEAD, tasks, NOW)).toBeNull()
    expect(workEndOf(opened(3 * H), LEAD, tasks, NOW)).toMatchObject({ kind: 'task', at: iso(2 * H) })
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

describe('the thread check does not repeat an end the note told', () => {
  const tasks = tasksOf(done('task-trellis', 2 * H))
  const WHY = 'task task-trellis ended since its last write'
  const finding = (over: Partial<OrgThread> = {}) => staleFinding(card(over), LEAD.id, NOW, tasks)

  it('finds a thread whose task ended since its last write, until a confirmed mark covers that end', () => {
    expect(finding()).toMatchObject({ kind: 'stale', key: 'stale:th-trellis01', why: WHY })
    expect(finding({ endedTold: { end: iso(2 * H), at: iso(115 * MIN) } })).toBeNull()
    // A later end told (the task's change deployed an hour after it completed) covers the task's end too.
    expect(finding({ endedTold: { end: iso(H), at: iso(55 * MIN) } })).toBeNull()
  })

  it('still finds an end the mark does not cover: an earlier one, one whose note is still on its way, one it cannot read', () => {
    expect(finding({ endedTold: { end: iso(4 * H), at: iso(4 * H - 6 * MIN) } })).toMatchObject({ kind: 'stale', why: WHY })
    expect(finding({ endedTold: { end: iso(2 * H), at: iso(115 * MIN), pending: true } })).toMatchObject({ kind: 'stale', why: WHY })
    expect(finding({ endedTold: { end: 'soon', at: iso(115 * MIN) } })).toMatchObject({ kind: 'stale', why: WHY })
  })

  it('a told end silences only that finding: a thread quiet for too long is still found', () => {
    const quiet = { state: 'working', updatedAt: iso(30 * H), endedTold: { end: iso(2 * H), at: iso(115 * MIN) } } as Partial<OrgThread>
    expect(finding(quiet)?.why).toMatch(/^working, nothing written since/)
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
