/**
 * Two kinds of finished thread, by the node's own word (src/core/org/thread-done-kind.ts): `done`
 * (nothing for him to review) is its own group, counts for nothing and closes a day after its newest
 * answer; `answered` waits for him as before and never closes by a clock. Its look (a folded group,
 * Done reading "To review") is the second switch's.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { DONE_DAY_MS, doneDayPassed, doneKind, setDoneKindRead } from '../../../src/core/org/thread-done-kind.js'
import { drawnGroups, groupLabel, groupThreads, threadCounts, threadGroupOf, threadsForHim } from '../../../src/core/org/thread-groups.js'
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
afterEach(() => { setDoneKindRead(() => ({ counts: false, group: false })); setSettle(false) })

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
    expect(groupLabel('read')).toBe('To review')
    expect(groupLabel('finished')).toBe('Done')
  })
})

describe('its clock', () => {
  it('23 hours after its newest answer it stays, 25 hours it closes, "Done, a day passed", answers known', () => {
    const { file, t } = done()
    const newest = Date.parse(at(2))
    expect(doneDayFile(file, newest + 23 * HOUR).closed).toEqual([])
    const r = doneDayFile(file, newest + 25 * HOUR)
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
    expect(doneDayFile({ ...file, threads: [his] }, T0 + 30 * HOUR).closed).toEqual([])
    // Done again after its new answer: the day counts from that answer.
    const again = { ...his, state: 'answered' as const, doneAt: at(70), messages: his.messages.map((m, i) => (i === 1 ? { ...m, answer: { text: 'Thursday is the soonest.', at: at(69) } } : m)) }
    expect(doneDayPassed(again, Date.parse(at(70)) + 23 * HOUR)).toBe(false)
    expect(doneDayPassed(again, Date.parse(at(70)) + 25 * HOUR)).toBe(true)
  })

  it('an answered thread never closes by the clock; nor one he watches or snoozed', () => {
    expect(doneDayFile(done({ doneAt: undefined }).file, T0 + 90 * 24 * HOUR).closed).toEqual([])
    expect(doneDayFile(done({ watched: { at: at(3), by: 'human' } }).file, T0 + 30 * HOUR).closed).toEqual([])
    expect(doneDayFile(done({ snoozed: { until: at(60 * 48), at: at(3), by: 'human' } }).file, T0 + 30 * HOUR).closed).toEqual([])
  })
})
