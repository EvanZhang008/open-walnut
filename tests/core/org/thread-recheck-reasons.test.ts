/**
 * The lines of the thread reminder's note that are not overdue ones (src/core/org/thread-recheck.ts
 * NOTE_REASONS): one entry per reason, each behind its own switch. The first is a thread whose work
 * ended (experiment threads_work_ended_tell, thread-work-ended.ts).
 *
 * Covered: every reason of the table has its switch, its due rule, its line and its mark (a new
 * entry fails until it has them); the ended line's words in each form (every task ended, its one
 * task still open, several open, no task) and how long it is; a node's own change naming only its
 * one open thread; a note with ended and overdue lines, a quiet thread that is both, a thread that
 * owes him an answer keeping its overdue line, the cap of eight; and with no such line the note is
 * what it was before the table, byte for byte. The pass that drops these lines while the node is in
 * a turn is in tests/e2e/thread-work-ended.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { EXPERIMENTAL_FEATURES, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import {
  NOTE_REASONS, RETRY_MS, endedLine, noteLinesDue, noteNames, threadRecheckBody, threadRecheckMessage, threadsDueRecheck,
  type NoteLine, type NoteReasonContext,
} from '../../../src/core/org/thread-recheck.js'
import type { EndTask, WorkEnd } from '../../../src/core/org/thread-work-ended.js'
import { THREADS_WRITE_END } from '../../../src/lib/turn-end-marker.js'

const T0 = Date.parse('2026-12-10T08:00:00Z')
const MIN = 60_000
const H = 60 * MIN
const NOW = T0 + 4 * H
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const LEAD = { id: 'lead-orchard', org_role: 'lead' }
const TASK_ID = '0f3a9c1e-7b2d-5e4f-8a6b-1c2d3e4f5a6b'

afterEach(() => setThreadsKept(false))

/** Answered and handed to the trellis task, last written an hour after T0; he read the answer. */
const answered = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-trellis0${n}`, title: `Trellis row ${n}`, titled: true, state: 'answered', tasks: [`task-row-${n}`], by: `task:${LEAD.id}`,
  messages: [{ id: `tm-trellis0${n}01`, at: iso(0), text: `build trellis row ${n}`, via: 'chat', answer: { text: 'The row task builds it.', at: iso(MIN) }, readAt: iso(2 * MIN) }],
  reply: 'The row task builds it.', replyAt: iso(H), createdAt: iso(0), updatedAt: iso(H), ...over,
}) as OrgThread
/** His message with no reply since T0. */
const unanswered = (id: string, title: string): OrgThread => ({
  id, title, titled: true, state: 'new', by: 'human', createdAt: iso(0), updatedAt: iso(0),
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(0), text: 'did the seedlings get water?', via: 'chat' }],
}) as OrgThread
/** Answered and read, then he asked again two hours after T0 and got no reply. */
const askedAgain = (n: number): OrgThread => ({
  ...answered(n), state: 'working',
  messages: [...answered(n).messages, { id: `tm-trellis0${n}02`, at: iso(2 * H), text: 'and the netting?', via: 'chat' }],
}) as OrgThread
/** His question holds only the node's holding words; the thread was set aside as handed on. */
const onHold = (n: number): OrgThread => ({
  ...answered(n), state: 'pending',
  messages: [{ id: `tm-trellis0${n}01`, at: iso(0), text: `how tall is trellis row ${n}?`, via: 'chat', answer: { text: 'Looking into it.', at: iso(MIN), interim: true } }],
}) as OrgThread
const done = (id: string, at: number): EndTask => ({ id, title: `Row ${id}`, phase: 'COMPLETE', phase_changed_at: iso(at), completed_at: iso(at) })
const ctx = (tasks: EndTask[]): NoteReasonContext => ({ node: LEAD, tasks: new Map(tasks.map((t) => [t.id, t] as const)), nowMs: NOW })
const end = (over: Partial<WorkEnd> = {}): WorkEnd => ({ kind: 'task', at: iso(3 * H), taskId: TASK_ID, taskTitle: 'Build the bean trellis', allEnded: true, tasks: 1, open: 0, ...over })

describe('every reason of the note', () => {
  const entries = Object.entries(NOTE_REASONS)

  it('has a switch that is its own experiment, off until turned on alone', () => {
    expect(entries.map(([name]) => name)).toEqual(['ended', 'unseen'])
    for (const [name, reason] of entries) {
      const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === reason.switch)
      expect(feature, name).toBeTruthy()
      expect(feature!.default, name).toBe(false)
      expect(keepsOwnSwitch(reason.switch), name).toBe(true)
    }
  })

  it.each(entries)('%s has a due rule, a line, a mark, and words for the head and the envelope', (_name, reason) => {
    expect(typeof reason.due).toBe('function')
    expect(typeof reason.line).toBe('function')
    expect(typeof reason.mark).toBe('function')
    expect(reason.head.trim().length).toBeGreaterThan(20)
    expect(reason.about.trim().length).toBeGreaterThan(10)
    // Its due rule answers null for a thread it does not name, so the note is unchanged for it.
    expect(reason.due(unanswered('th-water00001', 'Water the seedlings'), ctx([]))).toBeNull()
  })

  it('the ended reason is due once the task of a thread completed after its last write, and is the experiment the brief names', () => {
    expect(NOTE_REASONS.ended.switch).toBe('threads_work_ended_tell')
    const lines = noteLinesDue([answered(1), answered(2), unanswered('th-water00001', 'Water the seedlings')], ctx([done('task-row-1', 3 * H), done('task-row-2', 30 * MIN)]), ['ended'])
    expect(lines.map((l) => [l.thread.id, l.reason])).toEqual([['th-trellis01', 'ended']])
    expect(lines[0].fact).toMatchObject({ kind: 'task', taskId: 'task-row-1', at: iso(3 * H) })
    expect(lines[0].text).toBe(endedLine(answered(1), lines[0].fact as WorkEnd, NOW))
    // No reason on: no line.
    expect(noteLinesDue([answered(1)], ctx([done('task-row-1', 3 * H)]), [])).toEqual([])
    // Told already: not due; a pending mark is tried again after the retry gap.
    const told = answered(1, { endedTold: { end: iso(3 * H), at: iso(3 * H + 10 * MIN) } })
    expect(noteLinesDue([told], ctx([done('task-row-1', 3 * H)]), ['ended'])).toEqual([])
    const pending = (agoMs: number) => answered(1, { endedTold: { end: iso(3 * H), at: new Date(NOW - agoMs).toISOString(), pending: true } })
    expect(noteLinesDue([pending(RETRY_MS - MIN)], ctx([done('task-row-1', 3 * H)]), ['ended'])).toEqual([])
    expect(noteLinesDue([pending(RETRY_MS)], ctx([done('task-row-1', 3 * H)]), ['ended'])).toHaveLength(1)
  })

  it('a change of the node\'s own names its thread only while that is the one open thread of its own', () => {
    const WORKER = { id: 'task-greenhouse' }
    const CR = 'https://review.acme.dev/r/7'
    const changed: EndTask = {
      id: WORKER.id, title: 'Greenhouse', phase: 'IN_PROGRESS',
      change_status: { [CR]: { provider: 'acme:reviews', url: CR, label: 'CR-7', checkedAt: iso(4 * H), review: { state: 'merged' }, ends: { review: iso(3 * H), reviewIs: 'merged' } } },
    }
    const own: NoteReasonContext = { node: WORKER, tasks: new Map([[WORKER.id, changed]]), nowMs: NOW }
    const noTask = (n: number, over: Partial<OrgThread> = {}) => answered(n, { tasks: undefined, ...over })
    const named = (threads: OrgThread[], c: NoteReasonContext = own) => noteLinesDue(threads, c, ['ended']).map((l) => l.thread.id)

    const lines = noteLinesDue([noTask(1)], own, ['ended'])
    expect(lines.map((l) => l.thread.id)).toEqual(['th-trellis01'])
    // No task on it: one line on what ended, never "close it".
    expect(lines[0].text).toBe('- th-trellis01 "Trellis row 1": the change CR-7 of task "Greenhouse" was merged 1 hour ago, after this thread was last written (state answered). '
      + 'Bring it up to date in ONE line with thread_update: what ended and what still runs. Close it only when all of it is over.')
    // A closed thread and a thread of a task below are not open threads of its own.
    const closed = noTask(2, { closed: { how: 'acked', at: iso(2 * H), by: 'human' } } as Partial<OrgThread>)
    const below = { ...noTask(3), owner: { task_id: 'task-row-3', title: 'Row 3' } } as OrgThread
    expect(named([noTask(1), closed, below])).toEqual(['th-trellis01'])
    // Two open threads, with or without a task on the other: which one the change belongs to is not recorded.
    expect(named([noTask(1), noTask(2)])).toEqual([])
    expect(named([noTask(1), answered(2)])).toEqual([])
    // The count is the note's own, taken from the threads it was given: a caller's number is not read.
    expect(named([noTask(1), noTask(2)], { ...own, ownOpen: 1 })).toEqual([])
    expect(named([noTask(1)], { ...own, ownOpen: 5 })).toEqual(['th-trellis01'])
  })
})

describe('the line of a thread whose work ended', () => {
  const t = answered(1, { title: 'Trellis for the beans' })

  it('every task ended: close it, or one line on how it ended', () => {
    expect(endedLine(t, end(), NOW)).toBe(
      `- th-trellis01 "Trellis for the beans": task "Build the bean trellis" (${TASK_ID}) completed 1 hour ago, after this thread was last written (state answered). `
      + 'Its work ended: close it now (thread_update with close_why) when nothing is left for him to read or decide; else say how it ended in ONE line with thread_update (answered with the summary). No further progress line.',
    )
    setThreadsKept(true)
    expect(endedLine(t, end(), NOW)).toBe(
      `- th-trellis01 "Trellis for the beans": task "Build the bean trellis" (${TASK_ID}) completed 1 hour ago, after this thread was last written (state answered). `
      + 'Its work ended: close it now (thread_update with close_why) when nothing is left for him to read or decide; else say how it ended in ONE line in Walnut\'s status question (answered with the result, or done). No further progress line.',
    )
  })

  it('a change ended and every task of the thread has ended: the same close line', () => {
    const tail = '. Its work ended: close it now (thread_update with close_why)'
    expect(endedLine(t, end({ kind: 'deploy', label: 'CR-7' }), NOW)).toContain(`: the change CR-7 of task "Build the bean trellis" finished deploying 1 hour ago, after this thread was last written (state answered)${tail}`)
    expect(endedLine(t, end({ kind: 'review', label: 'CR-7', reviewState: 'closed' }), NOW)).toContain(`the change CR-7 of task "Build the bean trellis" was closed unmerged 1 hour ago, after this thread was last written (state answered)${tail}`)
  })

  it('a change ended while the thread\'s one task is still open: one line on what ended and what still runs, never "close it now"', () => {
    const review = end({ kind: 'review', label: 'CR-7', reviewState: 'merged', allEnded: false, open: 1 })
    expect(endedLine(t, review, NOW)).toBe(
      '- th-trellis01 "Trellis for the beans": the change CR-7 of task "Build the bean trellis" was merged 1 hour ago, after this thread was last written (state answered); '
      + 'its task is still open. Bring it up to date in ONE line with thread_update: what ended and what still runs. Close it only when all of it is over.',
    )
    expect(endedLine(t, { ...review, reviewState: 'closed' }, NOW)).toContain('was closed unmerged 1 hour ago, after this thread was last written (state answered); its task is still open. Bring it up to date')
    expect(endedLine(t, { ...review, kind: 'deploy' }, NOW)).toContain('finished deploying 1 hour ago, after this thread was last written (state answered); its task is still open. Bring it up to date')
    setThreadsKept(true)
    expect(endedLine(t, review, NOW)).toContain('; its task is still open. Bring it up to date in ONE line in Walnut\'s status question: what ended and what still runs. Close it only when all of it is over.')
    for (const kind of ['review', 'deploy'] as const) expect(endedLine(t, { ...review, kind }, NOW)).not.toContain('close it now')
  })

  it('a thread with no task (the node\'s own change): one line on what ended, with no count and no close', () => {
    const own = end({ kind: 'review', label: 'CR-7', reviewState: 'merged', taskTitle: 'Greenhouse', allEnded: false, tasks: 0, open: 0 })
    expect(endedLine(t, own, NOW)).toBe(
      '- th-trellis01 "Trellis for the beans": the change CR-7 of task "Greenhouse" was merged 1 hour ago, after this thread was last written (state answered). '
      + 'Bring it up to date in ONE line with thread_update: what ended and what still runs. Close it only when all of it is over.',
    )
    setThreadsKept(true)
    const kept = endedLine(t, { ...own, kind: 'deploy' }, NOW)
    expect(kept).toContain('finished deploying 1 hour ago, after this thread was last written (state answered). Bring it up to date in ONE line in Walnut\'s status question: what ended')
    expect(kept).not.toContain('close it now')
    expect(kept).not.toContain('still open')
  })

  it('one of several tasks ended: one line on what ended and what still runs, and no close', () => {
    const some = end({ allEnded: false, tasks: 3, open: 2 })
    expect(endedLine(t, some, NOW)).toBe(
      `- th-trellis01 "Trellis for the beans": task "Build the bean trellis" (${TASK_ID}) completed 1 hour ago, after this thread was last written (state answered); `
      + '2 of its 3 tasks are still open. Bring it up to date in ONE line with thread_update: what ended and what still runs. Close it only when all of it is over.',
    )
    setThreadsKept(true)
    expect(endedLine(t, some, NOW)).toContain('Bring it up to date in ONE line in Walnut\'s status question: what ended')
    // A change that ended on a thread with several tasks, some open: the same line, never "close it now".
    const review = endedLine(t, end({ kind: 'review', label: 'CR-7', reviewState: 'merged', allEnded: false, tasks: 2, open: 2 }), NOW)
    expect(review).toContain('; 2 of its 2 tasks are still open.')
    expect(review).not.toContain('close it now')
  })

  it('cuts a long task title and a long label, and stays a short line', () => {
    const long = end({ taskTitle: 'Rebuild the whole south greenhouse frame before the first frost of the season', kind: 'review', label: `garden-tools#${'9'.repeat(60)}`, reviewState: 'merged' })
    const line = endedLine(answered(1, { title: 'T'.repeat(60) }), long, NOW)
    // The cut ends in an ellipsis (U+2026), as the held words' cut does.
    expect(line).toContain('of task "Rebuild the whole south greenhouse fram\u2026" was merged')
    expect(line).toContain(`the change garden-tools#${'9'.repeat(26)}\u2026 of task`)
    // Measured with a 60 character thread title, a task title and a label at their cut, and a full task id.
    const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
    const full = (kept: boolean) => { setThreadsKept(kept); return bytes(endedLine(answered(1, { title: 'T'.repeat(60) }), end({ taskTitle: 'R'.repeat(80) }), NOW)) }
    // 458 and 475 bytes when this was written: 150 of them are the two titles and the two ids.
    expect(full(false)).toBeLessThanOrEqual(460)
    expect(full(true)).toBeLessThanOrEqual(480)
    // What Walnut's own words cost, the thread's title, the task's title and its id aside.
    setThreadsKept(true)
    const fixed = bytes(endedLine(answered(1, { id: '', title: '' }), end({ taskTitle: '', taskId: '' }), NOW))
    expect(fixed).toBeLessThanOrEqual(350)
    // The lines that do not say "close it" are within the same caps, and shorter than the one that does.
    const open: Array<[string, Partial<WorkEnd>]> = [
      ['its one task still open', { allEnded: false, tasks: 1, open: 1 }],
      ['several tasks still open', { allEnded: false, tasks: 12, open: 11 }],
      ['no task', { allEnded: false, tasks: 0, open: 0 }],
    ]
    for (const kept of [false, true]) {
      setThreadsKept(kept)
      const close = bytes(endedLine(answered(1, { title: 'T'.repeat(60) }), end({ taskTitle: 'R'.repeat(80) }), NOW))
      for (const [name, form] of open) {
        const line = bytes(endedLine(answered(1, { title: 'T'.repeat(60) }), end({ taskTitle: 'R'.repeat(80), ...form }), NOW))
        expect(line, `${name}, kept ${kept}`).toBeLessThanOrEqual(kept ? 480 : 460)
        expect(line, `${name}, kept ${kept}`).toBeLessThan(close)
        expect(bytes(endedLine(answered(1, { id: '', title: '' }), end({ taskTitle: '', taskId: '', ...form }), NOW)), `${name}, kept ${kept}`).toBeLessThanOrEqual(350)
      }
    }
  })
})

describe('the note', () => {
  const water = unanswered('th-water00001', 'Water the seedlings')
  const overdue = () => threadsDueRecheck([water], NOW)
  const OVERDUE_LINE = '- th-water00001 "Water the seedlings": his last message (4 hours ago) has no reply on this thread (state new). Answer it now: thread_update with the summary and answered or needs, or pending if it only went to a team.'
  const OVERDUE_HEAD = 'These threads are due a check. Answer missing replies; an unchanged ask is not a reason to remind him again.'
  const lineOf = (t: OrgThread, n: number): NoteLine => { const fact = end({ taskId: `task-row-${n}` }); return { thread: t, reason: 'ended', fact, text: endedLine(t, fact, NOW) } }
  const line = (n: number): NoteLine => lineOf(answered(n), n)

  it('with no line of another reason is what it was before the table, byte for byte', () => {
    expect(overdue()).toHaveLength(1)
    const body = `${OVERDUE_HEAD}\n${OVERDUE_LINE}\n${THREADS_WRITE_END}`
    expect(threadRecheckBody(overdue(), NOW)).toBe(body)
    expect(threadRecheckBody(overdue(), NOW, [])).toBe(body)
    const envelope = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: threads', outcome: 'threads-overdue', note: 'threads with no reply for too long' }, body })
    expect(threadRecheckMessage(overdue(), NOW)).toBe(envelope)
    expect(threadRecheckMessage(overdue(), NOW, [])).toBe(envelope)
  })

  it('with Walnut keeping the threads, the two overdue lines still say the status question in the same words', () => {
    setThreadsKept(true)
    expect(threadRecheckBody(overdue(), NOW)).toContain('(state new). Answer it now; its line (in Walnut\'s status question) sets its summary and state (waiting if a team has it); a decision for him is thread_update into needs.')
    const quiet = { ...answered(5), state: 'working', updatedAt: iso(5 * MIN) } as OrgThread
    const due = threadsDueRecheck([quiet], NOW)
    expect(due).toHaveLength(1)
    expect(threadRecheckBody(due, NOW)).toContain('he does not see it. Give it a line in Walnut\'s status question: answered with the result, waiting if a team has it, or done.')
  })

  it('names ended threads first, then the overdue ones, and its head and envelope say both', () => {
    const body = threadRecheckBody(overdue(), NOW, [line(1)])
    expect(body).toBe([
      `${NOTE_REASONS.ended.head} The other threads are due a check. Answer missing replies; an unchanged ask is not a reason to remind him again.`,
      line(1).text, OVERDUE_LINE, THREADS_WRITE_END,
    ].join('\n'))
    const message = threadRecheckMessage(overdue(), NOW, [line(1)])
    expect(message).toContain('outcome="threads-overdue"')
    expect(message).toContain('note="threads whose work ended, and threads with no reply for too long"')
  })

  it('with only ended lines never says a thread had no reply for too long', () => {
    const message = threadRecheckMessage([], NOW, [line(1), line(2)])
    expect(message).toContain('note="threads whose work ended"')
    expect(message).not.toContain('no reply for too long')
    expect(message).not.toContain('due a check')
    expect(threadRecheckBody([], NOW, [line(1), line(2)])).toBe([NOTE_REASONS.ended.head, line(1).text, line(2).text, THREADS_WRITE_END].join('\n'))
  })

  it('a thread that owes him an answer keeps its overdue line: no other reason\'s line stands in for it, and that reason is told with the note', () => {
    const asked = askedAgain(4)
    const held = onHold(5)
    const due = threadsDueRecheck([asked, held], NOW)
    expect(due.map((d) => d.thread.id)).toEqual(['th-trellis04', 'th-trellis05'])
    expect(due[0].overdue.unanswered).toBe(true)
    expect(due[1].overdue.holding).toBe(true)
    // The ended rule names both as owed (thread-work-ended.ts): its line asks for his answer and never says close...
    const ended = ctx([done('task-row-4', 3 * H), done('task-row-5', 3 * H)])
    const owedLines = noteLinesDue([asked, held], ended, ['ended'])
    expect(owedLines.map((l) => [l.thread.id, (l.fact as WorkEnd).owed])).toEqual([['th-trellis04', true], ['th-trellis05', true]])
    for (const l of owedLines) {
      expect(l.text).toContain('A message of his on it still has no answer: give him that answer now')
      expect(l.text).toContain('Do not close it before he has it.')
      expect(l.text).not.toMatch(/close it now|Bring it up to date/)
      expect(Buffer.byteLength(l.text)).toBeLessThan(520)
    }
    expect(noteLinesDue([answered(4), answered(5)], ended, ['ended']).map((l) => [l.thread.id, (l.fact as WorkEnd).owed])).toEqual([['th-trellis04', false], ['th-trellis05', false]])
    // ...and while the reply clock names such a thread in the same note, its overdue line stands alone:
    // the other reason's line is dropped from the note and comes back as `covered`, marked told with
    // it (the overdue line asks for the same answer; unmarked, the next pass would wake the node again).
    const names = noteNames(due, [lineOf(asked, 4), lineOf(held, 5), line(1)])
    expect(names.lines.map((l) => l.thread.id)).toEqual(['th-trellis01'])
    expect(names.covered.map((l) => l.thread.id)).toEqual(['th-trellis04', 'th-trellis05'])
    // One past the note's cap is not shown by its overdue line either: its other line is not covered, and stays due.
    const crowd = Array.from({ length: 8 }, (_, i) => line(10 + i))
    expect(noteNames(due, [...crowd, lineOf(asked, 4)]).covered).toEqual([])
    expect(names.shown).toEqual(due)
    expect(names.woke).toEqual(due)
    const named = threadRecheckBody(names.shown, NOW, names.lines).split('\n').filter((l) => l.startsWith('- th-'))
    expect(named).toHaveLength(3)
    expect(named[0]).toBe(line(1).text)
    expect(named[1]).toContain('- th-trellis04 "Trellis row 4": his last message (2 hours ago) has no reply on this thread (state working).')
    expect(named[2]).toContain('- th-trellis05 "Trellis row 5": ')
    expect(named[2]).toContain('only your holding words so far (state pending')
    for (const l of named.slice(1)) expect(l).not.toMatch(/Its work ended|Bring it up to date|completed/)
  })

  it('a quiet working thread both overdue and ended gets the ended line only, and its overdue stretch is still recorded as woken', () => {
    const both = { ...answered(3), state: 'working', updatedAt: iso(5 * MIN) } as OrgThread
    const due = threadsDueRecheck([both, water], NOW)
    expect(due.map((d) => d.thread.id)).toEqual(['th-trellis03', 'th-water00001'])
    // Quiet: nothing of his waits on it, so the ended line asks for its write too.
    expect(due[0].overdue).toMatchObject({ why: 'reply', unanswered: false })
    expect(due[0].overdue.holding).toBeUndefined()
    const extra = noteLinesDue([both, water], ctx([done('task-row-3', 2 * H)]), ['ended'])
    expect(extra.map((l) => l.thread.id)).toEqual(['th-trellis03'])
    const names = noteNames(due, extra)
    expect(names.lines).toEqual(extra)
    expect(names.covered).toEqual([])
    expect(names.shown.map((d) => d.thread.id)).toEqual(['th-water00001'])
    expect(names.woke.map((d) => d.thread.id)).toEqual(['th-trellis03', 'th-water00001'])
    const body = threadRecheckBody(names.shown, NOW, names.lines)
    expect(body.split('\n').filter((l) => l.startsWith('- th-trellis03'))).toEqual([extra[0].text])
    expect(body).not.toContain('still working')
  })

  it('names eight threads at most, ended ones first; an overdue thread past the cap waits unmarked for the next pass', () => {
    const extra = Array.from({ length: 6 }, (_, i) => line(i + 1))
    const many = Array.from({ length: 5 }, (_, i) => unanswered(`th-water0000${i + 1}`, `Bed ${i + 1}`))
    const due = threadsDueRecheck(many, NOW)
    expect(due).toHaveLength(5)
    const names = noteNames(due, extra)
    expect(names.lines).toHaveLength(6)
    expect(names.shown.map((d) => d.thread.id)).toEqual(['th-water00001', 'th-water00002'])
    expect(names.woke).toEqual(names.shown)
    expect(threadRecheckBody(names.shown, NOW, names.lines).split('\n').filter((l) => l.startsWith('- th-'))).toHaveLength(8)
    // More ended threads than the note holds: eight of them, no overdue line, the rest next pass.
    const nine = noteNames(due, Array.from({ length: 9 }, (_, i) => line(i + 1)))
    expect(nine.lines).toHaveLength(8)
    expect(nine.shown).toEqual([])
    expect(nine.woke).toEqual([])
    // Nothing of another reason: the overdue threads as they were.
    expect(noteNames(due, [])).toEqual({ lines: [], covered: [], shown: due, woke: due })
  })
})
