/**
 * Two kinds of finished thread, by the node's own word (src/core/org/thread-done-kind.ts): `done`
 * (nothing for him to review) is its own group, counts for nothing and closes a day after its newest
 * answer; `answered` waits for him as before and never closes by a clock. Its look (a folded group,
 * Done reading "For your information") is the second switch's.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { DONE_DAY_MS, DONE_KINDS_CLAUSE, doneDayPassed, doneHoldsResult, doneKind, setDoneKindRead, withDoneKinds } from '../../../src/core/org/thread-done-kind.js'
import { rememberDoneRead, resetDoneReads } from '../../../src/core/org/done-has-result.js'
import { FOR_INFO_LABEL, drawnGroups, groupLabel, groupThreads, threadCounts, threadGroupOf, threadsForHim } from '../../../src/core/org/thread-groups.js'
import { doneDayFile, setSettle } from '../../../src/core/org/thread-settle.js'
import { patchForLine } from '../../../src/core/sessions/status-threads.js'

const TASK = 'garden-lead'
const T0 = Date.parse('2026-11-30T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const HOUR = 3600_000

/** He asked to order seed trays; the node answered and its line said done. */
function done(over: Partial<OrgThread> = {}): { file: ThreadsFile; t: OrgThread } {
  const one = fileMessage(emptyThreads(TASK), { text: 'Order the seed trays, please.', via: 'chat', sid: 'sess-1', at: at(0) })
  const t: OrgThread = {
    ...one.thread, state: 'answered', reply: 'Ordered: twelve trays arrive Friday.', replyAt: at(2), doneAt: at(2),
    messages: [{ ...one.thread.messages[0], answer: { text: 'Ordered the twelve trays.', at: at(1), sid: 'sess-1' } }],
    ...over,
  }
  return { file: { ...one.file, threads: [t] }, t }
}

const on = (group = false) => setDoneKindRead(() => ({ counts: true, group }))
afterEach(() => { setDoneKindRead(() => ({ counts: false, group: false })); setSettle(false); resetDoneReads() })

describe('the finished kind', () => {
  it('is a done thread nothing came to since; his word or a newer summary makes it the ordinary kind', () => {
    expect(doneKind(done().t)).toBe(true)
    expect(doneKind(done({ doneAt: undefined }).t)).toBe(false)
    const { t } = done()
    expect(doneKind({ ...t, messages: [...t.messages, { id: 'tm-bbbbbb', at: at(5), text: 'And the soil?', via: 'chat' }] })).toBe(false)
    expect(doneKind({ ...t, replyAt: at(9) })).toBe(false)
    expect(doneKind({ ...t, state: 'working' })).toBe(false)
  })

  it('a status line writes it: done on his request records it with the switch on, answered ends it', () => {
    const { t } = done({ doneAt: undefined })
    expect(patchForLine(t, { id: t.id, state: 'done', progress: 'Ordered: twelve trays arrive Friday.' } as never)).toBeNull()
    setSettle(true)
    expect(patchForLine(t, { id: t.id, state: 'done', progress: 'Ordered: twelve trays arrive Friday.' } as never)).toEqual({ line_done: true })
    const w = updateThread({ version: 1, taskId: TASK, threads: [t] }, t.id, { line_done: true }, `task:${TASK}`, at(3), undefined, { line: true })
    expect(w.thread.doneAt).toBe(at(3))
    // An op never writes it.
    expect(updateThread({ version: 1, taskId: TASK, threads: [t] }, t.id, { line_done: true, title: 'Seed trays' }, `task:${TASK}`, at(3)).thread.doneAt).toBeUndefined()
    const back = updateThread(w.file, t.id, { state: 'answered', reply: 'The trays came with a cracked lid: check it?' }, `task:${TASK}`, at(4), undefined, { line: true })
    expect(back.thread.doneAt).toBeUndefined()
  })

  it('a decision of his set aside is never the finished kind: a done line writes no mark, ends an older one, and the same words again write nothing', () => {
    setSettle(true)
    const askAfterAnswer = { patch: { state: 'needs' as const, ask: 'Order the lids too?' }, by: `task:${TASK}` as const, at: at(2), for: 'tm-aaaaaa', own: true as const }
    const line = (t: OrgThread) => patchForLine(t, { id: t.id, state: 'done', progress: 'Ordered: twelve trays arrive Friday.' } as never)
    const marked = done({ askAfterAnswer }).t
    expect(doneKind(marked)).toBe(false)
    expect(line(marked)).toEqual({ line_done: false })
    expect(line(done({ askAfterAnswer, doneAt: undefined }).t)).toBeNull()
  })
})

describe('the server decides the kind by meaning, not by the word', () => {
  const line = (t: OrgThread, progress?: string, state: 'done' | 'answered' | 'working' | 'waiting' = 'done') =>
    patchForLine(t, { id: t.id, state, ...(progress ? { progress } : {}) } as never, TASK)

  it('a done line whose words hold a proof, or ask him to check it, is the ordinary answered kind', () => {
    setSettle(true)
    const { t } = done({ doneAt: undefined })
    expect(line(t, 'Twelve trays ordered; the receipt is at /tmp/garden/receipt.pdf')).toEqual({ state: 'answered', reply: 'Twelve trays ordered; the receipt is at /tmp/garden/receipt.pdf' })
    expect(line(t, 'Twelve trays ordered: https://example.com/order/12')).not.toHaveProperty('line_done')
    expect(line(t, 'Twelve trays ordered; please check the size before Friday.')).not.toHaveProperty('line_done')
    // Chinese words that ask him to check it, as test data (escapes): "please verify".
    expect(line(t, 'Twelve trays ordered, \u8bf7\u9a8c\u8bc1.')).not.toHaveProperty('line_done')
    expect(line(t, 'Twelve trays ordered; they arrive Friday.')).toMatchObject({ line_done: true })
    // No words: what his card shows, the chat answer, is read the same way.
    const withProof = { ...t, reply: undefined, messages: [{ ...t.messages[0], answer: { text: 'Ordered. Receipt: /tmp/garden/receipt.pdf', at: at(1) } }] } as OrgThread
    expect(line(withProof)).toBeNull()
    expect(doneHoldsResult('Booked for Tuesday morning.')).toBe(false)
  })

  it('a done line the Done check read as a result for him, or as asking him, is answered; one it read as nothing new is done', () => {
    setSettle(true)
    const { t } = done({ doneAt: undefined })
    rememberDoneRead(TASK, t.id, 'The hedge is booked for Tuesday morning.', 'result')
    expect(line(t, 'The hedge is booked for Tuesday morning.')).not.toHaveProperty('line_done')
    rememberDoneRead(TASK, t.id, 'Handed the hedge to the garden crew.', 'handed')
    expect(line(t, 'Handed the hedge to the garden crew.')).toMatchObject({ line_done: true })
  })

  it('any other line on a done thread ends the mark, even one that writes nothing else; an unchanged done keeps its clock', () => {
    setSettle(true)
    const { file, t } = done()
    for (const state of ['answered', 'working', 'waiting'] as const) {
      const p = line(t, undefined, state)
      expect(p, state).toMatchObject({ line_done: false })
      const w = updateThread(file, t.id, p!, `task:${TASK}`, at(5), undefined, { line: true })
      expect(w.thread.doneAt, state).toBeUndefined()
    }
    // The same done again writes nothing: the day still counts from its answer.
    expect(line(t, 'Ordered: twelve trays arrive Friday.')).toBeNull()
    // A done that now holds something for him ends the mark too.
    expect(line(t, 'Ordered: twelve trays arrive Friday. Receipt: /tmp/garden/receipt.pdf')).toMatchObject({ state: 'answered', line_done: false })
    // An op that says a state or new words ends it as well.
    expect(updateThread(file, t.id, { state: 'working' }, `task:${TASK}`, at(5)).thread.doneAt).toBeUndefined()
  })

  it('the texts a node reads say the two kinds with the switch on, and are the same with it off', () => {
    const old = 'answered: the result he asked for is in; done: finished'
    expect(withDoneKinds(old, false)).toBe(old)
    expect(withDoneKinds(old, true)).toBe(`answered: ${DONE_KINDS_CLAUSE.answered}; done: ${DONE_KINDS_CLAUSE.done}`)
  })
})

describe('it counts for nothing, in a group of its own', () => {
  it('switch off: Done as today, counted', () => {
    const { t } = done()
    expect(threadGroupOf(t, true, T0)).toBe('read')
    expect(threadsForHim([t], T0)).toEqual([t])
  })

  it('switch on: its own group, out of every count; drawn inside Done unless the group switch is on', () => {
    on()
    const { t } = done()
    const answered = { ...done({ doneAt: undefined }).t, id: 'th-cccccc' }
    expect(threadGroupOf(t, true, T0)).toBe('finished')
    expect(threadsForHim([t, answered], T0)).toEqual([answered])
    expect(threadCounts([t], T0)).toEqual({ shown: 0, needs: 0 })
    const g = groupThreads([t, answered], T0)
    expect(g.finished).toEqual([t])
    expect(drawnGroups(g).read.map((x) => x.id).sort()).toEqual([t.id, answered.id].sort())
    expect(drawnGroups(g).finished).toEqual([])
    expect(groupLabel('read')).toBe('Done')
    on(true)
    expect(drawnGroups(g)).toBe(g)
    expect(groupLabel('read')).toBe(FOR_INFO_LABEL)
    expect(groupLabel('finished')).toBe('Done')
  })
})

describe('its clock', () => {
  it('23 hours after its newest answer it stays, 25 hours it closes, "Done, a day passed", answers known', () => {
    const { file, t } = done()
    const newest = Date.parse(at(2))
    expect(doneDayFile(file, { now: newest + 23 * HOUR }).closed).toEqual([])
    const r = doneDayFile(file, { now: newest + 25 * HOUR })
    expect(r.closed).toEqual([t.id])
    const c = r.file.threads[0]
    expect(c.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'day' })
    expect(c.messages[0].readAt).toBe(new Date(newest + 25 * HOUR).toISOString())
    expect(c.known?.through).toBe(c.messages[0].id)
    expect(DONE_DAY_MS).toBe(24 * HOUR)
  })

  it('a new message of his resets it: the thread is his again', () => {
    const { file, t } = done()
    const his = { ...t, state: 'working' as const, messages: [...t.messages, { id: 'tm-dddddd', at: at(60), text: 'Can they come sooner?', via: 'chat' as const }] }
    expect(doneDayFile({ ...file, threads: [his] }, { now: T0 + 30 * HOUR }).closed).toEqual([])
    // Done again after its new answer: the day counts from that answer.
    const again = { ...his, state: 'answered' as const, doneAt: at(70), messages: his.messages.map((m, i) => (i === 1 ? { ...m, answer: { text: 'Thursday is the soonest.', at: at(69) } } : m)) }
    expect(doneDayPassed(again, Date.parse(at(70)) + 23 * HOUR)).toBe(false)
    expect(doneDayPassed(again, Date.parse(at(70)) + 25 * HOUR)).toBe(true)
  })

  it('the day closes nothing that still waits on him: a decision asked in a task, a linked task running or asking him', () => {
    const { file, t } = done({ tasks: ['task-shed'] })
    const day = T0 + 30 * HOUR
    const running = new Map([['task-shed', { id: 'task-shed', phase: 'IN_PROGRESS' as const }]])
    expect(doneDayFile(file, { now: day, tasks: running }).closed).toEqual([])
    const asking = new Map([['task-shed', { id: 'task-shed', phase: 'COMPLETE' as const, user_status: { state: 'needs' } as never }]])
    expect(doneDayFile(file, { now: day, tasks: asking }).closed).toEqual([])
    const ended = new Map([['task-shed', { id: 'task-shed', phase: 'COMPLETE' as const }]])
    expect(doneDayFile(file, { now: day, tasks: ended }).closed).toEqual([t.id])
    const extras = new Map([[t.id, { askedIn: { task: 'task-shed' } as never }]])
    expect(doneDayFile(file, { now: day, tasks: ended, extras }).closed).toEqual([])
  })

  it('the day asks the same: a summary with a proof the answer never showed, or an answer shared with another thread, keeps it', () => {
    const day = T0 + 30 * HOUR
    expect(doneDayFile(done({ reply: 'Ordered: twelve trays, receipt at /tmp/garden/trays.pdf' }).file, { now: day }).closed).toEqual([])
    const { file, t } = done()
    const other = fileMessage({ ...file, threads: [] }, { text: 'And the pots?', via: 'chat', sid: 'sess-1', at: at(0.5) }).thread
    const shared = { ...file, threads: [t, { ...other, state: 'answered' as const, messages: other.messages.map((m) => ({ ...m, answer: t.messages[0].answer! })) }] }
    expect(doneDayFile(shared, { now: day }).closed).toEqual([])
  })

  it('an answered thread never closes by the clock; nor one he watches or snoozed', () => {
    expect(doneDayFile(done({ doneAt: undefined }).file, { now: T0 + 90 * 24 * HOUR }).closed).toEqual([])
    expect(doneDayFile(done({ watched: { at: at(3), by: 'human' } }).file, { now: T0 + 30 * HOUR }).closed).toEqual([])
    expect(doneDayFile(done({ snoozed: { until: at(60 * 48), at: at(3), by: 'human' } }).file, { now: T0 + 30 * HOUR }).closed).toEqual([])
  })
})
