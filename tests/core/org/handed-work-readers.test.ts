/**
 * Every reader of the reply clock asks the one fact "a task this question was handed to is at work"
 * (review round 2, F1; src/core/org/thread-at-work.ts handedWorkOf, read through setHandedWorkRead
 * where a reader holds no list of tasks): his view's sight rule, the status question's overdue
 * times, its overdue mark and its need rank. The clock runs again from when the task's state last
 * changed, never from a stray write to it (F2). The reviewer's round-2 repros are kept here.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { noteHandedOn, resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { REPLY_DUE_MS, shownToHim, threadOverdue } from '../../../src/core/org/thread-view.js'
import { _handedWorkBuildsForTesting, handedWorkOf, setHandedWorkRead, type StampedTask } from '../../../src/core/org/thread-at-work.js'
import { threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { overdueTimes, pickForReminder } from '../../../src/core/sessions/status-thread-remind.js'
import { needName } from '../../../src/core/sessions/status-thread-pick.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'lead-1'
const BY = `task:${NODE}` as const
const W = 'task-fence-1'
const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 3, 9, min, s)).toISOString()
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); resetHandedOn(); setHandedWorkRead(() => undefined) })
const whole = (text: string, min: number, s = 0): ThreadAnswer => ({ text, at: at(min, s), sid: 'S1', host: '__local__' })
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const working: StampedTask = { id: W, phase: 'IN_PROGRESS', user_status: { state: 'working', at: at(2) } as never }

/** A working card whose only question of his was handed to W and holds the hand-off's words. */
function handedCard(): OrgThread {
  inForce(true)
  const r = fileMessage(emptyThreads(NODE), { text: 'why is the gate still open', via: 'chat', sid: 'S1', at: at(1) })
  noteHandedOn(r.thread, [W], at(2))
  const f = setAnswers(r.file, new Map([[r.message.id, whole('I passed this to the gate task.', 3)]]), { upTo: at(3, 5) }).file
  return { ...thread(f, r.thread.id), state: 'working' }
}
const threeHours = Date.parse(at(1)) + 3 * 3600_000

describe('F1: every reader of the reply clock asks whether a handed task works', () => {
  // The reviewer's limit (a): shown to him after an hour while its task works.
  it('his view keeps it out of sight while the task works; with no task known, as before', () => {
    const t = handedCard()
    expect(shownToHim(t, new Set(), threeHours)).toBe(true)
    setHandedWorkRead(() => handedWorkOf([working]))
    expect(threadOverdue(t, threeHours)).toBeNull()
    expect(shownToHim(t, new Set(), threeHours)).toBe(false)
  })

  it('the status question: no overdue time, no overdue mark, no overdue rank while the task works', () => {
    // Its summary written after his message, so the rank reads the clock (not a summary behind him).
    const t = { ...handedCard(), reply: 'The gate task has it.', replyAt: at(4), by: BY, updatedAt: at(4) } as OrgThread
    expect(overdueTimes([t], threeHours)).toHaveLength(1)
    expect(needName(t, threeHours)).toBe('overdue')
    setHandedWorkRead(() => handedWorkOf([working]))
    expect(overdueTimes([t], threeHours)).toEqual([])
    expect(needName(t, threeHours)).not.toBe('overdue')
    const { picked } = pickForReminder([t], true, threeHours, new Map())
    expect(picked.every((x) => !(x as { overdue?: boolean }).overdue)).toBe(true)
  })

  it('once the task stops, every reader runs the clock again, from when it stopped', () => {
    const t = handedCard()
    setHandedWorkRead(() => handedWorkOf([{ id: W, phase: 'IN_PROGRESS', user_status: { state: 'waiting', at: at(120) } as never }]))
    expect(threadOverdue(t, Date.parse(at(120)) + REPLY_DUE_MS - 1)).toBeNull()
    const o = threadOverdue(t, Date.parse(at(120)) + REPLY_DUE_MS + 1)!
    expect(o.since).toBe(at(120))
    expect(overdueTimes([t], Date.parse(at(120)) + REPLY_DUE_MS + 1)).toEqual([Date.parse(at(120)) + REPLY_DUE_MS])
  })
})

describe('F2: the clock runs from the task\'s last change of state, never from a stray write', () => {
  it('a stopped task written to every few minutes: the reminder still comes at the same time', () => {
    const t = handedCard()
    const stopped = { id: W, phase: 'IN_PROGRESS' as const, user_status: { state: 'waiting', at: at(30) } as never }
    const due = (writtenAt: string) => threadOverdue(t, Date.parse(at(30)) + REPLY_DUE_MS + 1, undefined, handedWorkOf([{ ...stopped, updated_at: writtenAt } as StampedTask]))?.dueAt
    const first = due(at(31))
    expect(first).toBe(new Date(Date.parse(at(30)) + REPLY_DUE_MS).toISOString())
    for (const m of [35, 40, 45, 50, 55]) expect(due(at(m))).toBe(first)
  })

  it('a finished task runs it from its completion', () => {
    const t = handedCard()
    const work = handedWorkOf([{ id: W, phase: 'COMPLETE', completed_at: at(50), updated_at: at(90) } as StampedTask])
    expect(threadOverdue(t, Date.parse(at(50)) + REPLY_DUE_MS + 1, undefined, work)?.since).toBe(at(50))
  })
})

describe('the lookup is built once per list of tasks', () => {
  // 2026-12-04, the Mac: each pass of the thread recheck built it again for every node from the
  // same 8,600 tasks, about 33 MB each (332 MB a pass of 10 nodes, measured on a copy).
  it('every node of one pass reads the same lookup; a new list builds a new one', () => {
    const t = handedCard()
    const list: StampedTask[] = [working]
    const before = _handedWorkBuildsForTesting()
    for (let node = 0; node < 10; node++) threadsDueRecheck([t], threeHours, list as never)
    expect(_handedWorkBuildsForTesting()).toBe(before + 1)
    expect(handedWorkOf(list)(W)).toMatchObject({ working: true })
    // The next pass reads the tasks again: a new list, its state as it stands now.
    const next: StampedTask[] = [{ id: W, phase: 'IN_PROGRESS', user_status: { state: 'waiting', at: at(120) } as never }]
    expect(handedWorkOf(next)(W)).toMatchObject({ working: false })
    expect(_handedWorkBuildsForTesting()).toBe(before + 2)
  })
})

describe('the reviewer\'s round-2 repros, kept', () => {
  it('R2 on the message keying: held after the merge', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'why is the gate still open', via: 'chat', sid: 'S1', at: at(1) }).file
    const older = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, whole('Fixed the hinge.', 2)]])).file
    const r2 = fileMessage(f, { text: 'the hens got out again last night', via: 'chat', sid: 'S1', at: at(20) })
    noteHandedOn(r2.thread, [W], at(20, 6))
    const merged = mergeThreads(r2.file, r2.thread.id, older, BY, at(20, 16)).file
    const a = thread(setAnswers(merged, new Map([[r2.message.id, whole('I passed this to the gate task.', 20, 15)]]), { upTo: at(20, 20) }).file, older).messages.find((m) => m.id === r2.message.id)!.answer!
    expect(a).toMatchObject({ interim: true, handedTo: [W] })
  })

  // Accepted (L2): both questions waited at the hand-off, and one whole reply covers both.
  it('two questions waiting at the hand-off: both replies held', () => {
    inForce(true)
    let r = fileMessage(emptyThreads(NODE), { text: 'what height is the fence', via: 'chat', sid: 'S1', at: at(1) })
    const id = r.thread.id
    const q1 = r.message.id
    r = fileMessage(r.file, { text: 'and fix the gate latch', via: 'chat', sid: 'S1', at: at(1, 30), threadId: id })
    const q2 = r.message.id
    noteHandedOn(thread(r.file, id), [W], at(2))
    const reply = whole('Two metres. I gave the latch to the fence task.', 3)
    const out = thread(setAnswers(r.file, new Map([[q1, reply], [q2, reply]]), { upTo: at(3, 5) }).file, id)
    expect(out.messages.find((m) => m.id === q1)!.answer).toMatchObject({ interim: true })
    expect(out.messages.find((m) => m.id === q2)!.answer).toMatchObject({ interim: true })
  })
})
