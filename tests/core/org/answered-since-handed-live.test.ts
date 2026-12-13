/**
 * The 2026-12-13 replay (answered-since.ts): an answered thread whose summary the node wrote after
 * his last message, one of his older questions on a hand-off row that was never settled, and a
 * long-lived teammate whose status is written again every hour or two. Each status write after the
 * summary brought the old question back to the overdue note ("only your holding words so far"),
 * three times in three hours. A handed task's live status is no record of the hand-off's result:
 * only something recorded after the summary makes the thread owe him again (a settle after the
 * summary, a new asking message of his). The thread: tests/core/org/orchard-thread.ts. Invented
 * garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { answeredSince, heldOwed, owesNothingSince } from '../../../src/core/org/answered-since.js'
import { threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { handedWorkOf } from '../../../src/core/org/thread-at-work.js'
import { setHandedWorkRead } from '../../../src/core/org/handed-work-read.js'
import { emptyThreads, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { needName, resultDue } from '../../../src/core/sessions/status-thread-pick.js'
import { ID, NODE, OPEN_Q, SUMMARY_AT, ask, at, orchardOf, orchardThread, teammate, type Ans } from './orchard-thread.js'

afterEach(() => { setThreadsKept(false); setHandedWorkRead(() => undefined) })

const ms = (iso: string) => Date.parse(iso)
const SUMMARY_2 = 'The pears along the north wall, the plums by the pond; the graft took, the hedge waits for May.'
/** The turn-end pick's needs that say the node owes him something on the thread. */
const OWING_NEEDS = ['behind', 'overdue', 'owed'] as const

/** The same thread with one of his messages' answers changed. */
function withAnswer(t: OrgThread, id: string, patch: Partial<Ans>): OrgThread {
  return { ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { ...m.answer!, ...patch } } : m)) }
}
const STEPS = [at(1, 9, 0), at(1, 10, 30), at(1, 12, 0)]

describe('an answered thread is not reminded again because a handed task changed status', () => {
  it('the replay holds the measured shape: answered, summary after his last message, one row never settled', () => {
    const t = orchardThread()
    expect(t.state).toBe('answered')
    expect(t.replyAt).toBe(SUMMARY_AT)
    expect(t.messages).toHaveLength(10)
    expect(t.messages.filter((m) => m.answer?.handedTo && !m.answer.handedSettledAt).map((m) => m.id)).toEqual(['tm-6'])
  })

  for (const [i, stamp] of STEPS.entries()) {
    it(`status change ${i + 1} of the handed task after the summary, not working: nothing reminds the node`, () => {
      const t = orchardThread()
      const tasks = teammate('waiting', stamp)
      const work = handedWorkOf(tasks)
      setHandedWorkRead(() => work)
      // The incident's notes came 31 to 34 minutes after each status write.
      for (const now of [ms(stamp) + 31 * 60_000, ms(stamp) + 3 * 3600_000]) {
        expect(threadsDueRecheck([t], now, tasks)).toEqual([])
        expect(threadOverdue(t, now, undefined, work)).toBeNull()
        expect(threadOverdue(t, now)).toBeNull()
        expect(OWING_NEEDS).not.toContain(needName(t, now))
        expect(resultDue(t, work)).toBe(false)
      }
      expect(owesNothingSince(t)).toBe(true)
      expect(t.messages.some((m) => heldOwed(t, m))).toBe(false)
    })
  }

  it('a settle recorded after the summary makes it owed, one reminder; a summary written after the settle ends it', () => {
    const tasks = teammate('waiting', at(1, 9, 50))
    const work = handedWorkOf(tasks)
    setHandedWorkRead(() => work)
    const settled = withAnswer(orchardThread(), 'tm-6', { handedAsks: ['rq-3'], handedSettledAt: at(1, 10, 0) })
    expect(answeredSince(settled, settled.messages[5]!)).toBe(false)
    expect(heldOwed(settled, settled.messages[5]!)).toBe(true)
    const now = ms(at(1, 11, 0))
    const due = threadsDueRecheck([settled], now, tasks)
    expect(due.map((d) => d.thread.id)).toEqual([ID])
    expect(threadRecheckBody(due, now)).toContain(JSON.stringify(OPEN_Q))
    // Once told for this stretch, the next pass says nothing more.
    const told = { ...settled, recheck: { since: due[0]!.overdue.since, at: new Date(now).toISOString() } } as OrgThread
    expect(threadsDueRecheck([told], now + 20 * 60_000, tasks)).toEqual([])
    // The node writes its result after the settle: owed no more, by every reader.
    const answered = orchardOf(updateThread({ ...emptyThreads('node-1'), threads: [settled] }, ID, { state: 'answered', reply: SUMMARY_2 }, NODE, at(1, 11, 30)).file)
    for (const later of [ms(at(1, 12, 5)), ms(at(1, 18, 0))]) {
      expect(threadsDueRecheck([answered], later, tasks)).toEqual([])
      expect(threadOverdue(answered, later, undefined, work)).toBeNull()
      expect(OWING_NEEDS).not.toContain(needName(answered, later))
    }
    expect(owesNothingSince(answered)).toBe(true)
  })

  it('a new asking message of his after the summary makes it owed', () => {
    const tasks = teammate('waiting', at(1, 8, 0))
    const t = orchardThread()
    const asked = { ...t, messages: [...t.messages, ask('tm-11', at(1, 9, 0), 'and should the old apple tree come out?')] } as OrgThread
    expect(answeredSince(asked)).toBe(false)
    expect(owesNothingSince(asked)).toBe(false)
    expect(threadsDueRecheck([asked], ms(at(1, 10, 0)), tasks).map((d) => d.thread.id)).toEqual([ID])
  })
})
