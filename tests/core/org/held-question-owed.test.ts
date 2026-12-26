/**
 * A question of his on holding words (threads_reply_is_card, review round 3): the cases the review
 * reproduced, kept. M1: an answer never lands under a held question while a newer message of his
 * still waits, whatever the turn's window held, and the window starts at what the last turn READ,
 * kept over a restart. M2: with the switch off the turn starts as main's. S1: one result fills only
 * the questions one part held together. M3: a held question is owed whatever the card's state (its
 * waiting row, its overdue line, the reminder by its words, never finished, never settled, and his
 * Acknowledge leaves it open). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { noteRead, replyTurnOf, resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { inReplyTurn } from '../../../src/core/org/thread-question.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView, threadOverdue } from '../../../src/core/org/thread-view.js'
import { doneKind } from '../../../src/core/org/thread-done-kind.js'
import { settleVerdict } from '../../../src/core/org/thread-settle.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { ackAnswersOn, ackClosesCard, owedCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); resetReadMarks() })
const cardsOf = (reply: string) => readCardTags(reply, { reply: true }).cards
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' })).file
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const HOLD = 'Looking into the fence height.'
const GREEN = 'Paint the gate green.'

/** q1 "how tall should the fence be?" held by a working line of an earlier turn. */
function held(): { f: ThreadsFile; id: string } {
  inForce(true)
  const f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', sid: 'S1', at: at(1) }).file
  const id = f.threads[0].id
  return { f: fileParts(f, `${HOLD}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(2) }), id }
}
/** q2 "what colour should the gate be?" at `min`. */
const askGate = (f: ThreadsFile, id: string, min: number) => fileMessage(f, { text: 'what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(min) }).file

/** Turn N ends at 6: what its end saw (q2's thread still queued when `queued`), noted as the reply card write notes it. */
function endTurnN(f: ThreadsFile, id: string, queued: boolean): string | undefined {
  return noteRead('S1', f, (t, m) => !!m.answer || (!(queued && t.id === id) && m.at <= at(6)))
}

describe('M1: a held question is never filled while a newer message of his waits, whatever the window held', () => {
  it("case Q: the window starts at turn N's end and misses q2; the answer does not land under q1", () => {
    const { f, id } = held()
    const r = fileParts(askGate(f, id, 5), `${GREEN}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(6), upTo: at(10) })
    const [q1, q2] = thread(r, id).messages
    expect(q1.answer?.text).toBe(HOLD)
    expect(q1.answer?.interim).toBe(true)
    // 2026-12-12 (thread-answer-earlier.ts): q2, read by an earlier turn (at or before `after`) with no answer at all and
    // newer than any full reply, takes the full answer; q1 keeps its holding words all the same (the old rule, M1).
    expect(q2.answer?.text).toBe(GREEN)
  })

  it('case Q with a restart: turn N+1 starts at what turn N read (the record\'s mark), so the part goes under q2 and q1 stays held', () => {
    const { f, id } = held()
    const g = askGate(f, id, 5)
    // q2 was typed while turn N ran and is still in its queue: turn N read q1 only.
    const mark = endTurnN(g, id, true)
    expect(mark).toBe(at(1))
    // The restart empties the memory; the session record keeps the mark (reply-turn-read.ts keepReadMark).
    resetReadMarks()
    const turn = replyTurnOf('S1', {}, Date.parse(at(10)), { threadsReadAt: mark })
    expect(turn.after).toBe(at(1))
    const [q1, q2] = thread(fileParts(g, `${GREEN}\n<walnut-card thread="${id}" state="answered"/>`, turn), id).messages
    expect(q2.answer?.text).toBe(GREEN)
    expect(q1.answer?.text).toBe(HOLD)
  })

  it('case Q without a restart: the memory holds the same mark', () => {
    const { f, id } = held()
    const g = askGate(f, id, 5)
    endTurnN(g, id, true)
    const turn = replyTurnOf('S1', {}, Date.parse(at(10)))
    const [q1, q2] = thread(fileParts(g, `${GREEN}\n<walnut-card thread="${id}" state="answered"/>`, turn), id).messages
    expect(q2.answer?.text).toBe(GREEN)
    expect(q1.answer?.text).toBe(HOLD)
  })

  it('q2 typed after turn N ended is turn N+1\'s, restart or not', () => {
    const { f, id } = held()
    const mark = endTurnN(f, id, false)
    const g = askGate(f, id, 8)
    resetReadMarks()
    const turn = replyTurnOf('S1', {}, Date.parse(at(10)), { threadsReadAt: mark })
    const [q1, q2] = thread(fileParts(g, `${GREEN}\n<walnut-card thread="${id}" state="answered"/>`, turn), id).messages
    expect(q2.answer?.text).toBe(GREEN)
    expect(q1.answer?.text).toBe(HOLD)
  })
})

describe('M2: with the switch off the turn starts as main\'s', () => {
  it('no read mark and no turn end reach the start; a question typed during the previous turn stays in the answered check', () => {
    inForce(false)
    const report = { session_id: 'S-other', turn_ended_at: at(30) } as never
    // The record's mark is ignored: main has no start for a session whose report names another.
    const turn = replyTurnOf('S1', { status_report: report }, Date.parse(at(10)), { threadsReadAt: at(6) })
    expect(turn.after).toBeUndefined()
    // His question typed at 5, while the turn before (ended at 6) ran and before it read it: in this turn.
    expect(inReplyTurn({ sid: 'S1', at: at(5) }, turn)).toBe(true)
    // This session's own report is main's start, as before.
    expect(replyTurnOf('S1', { status_report: { session_id: 'S1', turn_ended_at: at(4) } as never }, Date.parse(at(10)), { threadsReadAt: at(6) }).after).toBe(at(4))
  })
})

describe('S1: one result fills only the questions held together', () => {
  it('case R: q1 and q2 held in different turns; the result fills q2 only, q1 stays owed until the next result', () => {
    const { f, id } = held()
    let g = fileMessage(f, { text: 'and which wire?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    g = fileParts(g, `Checking the wire.\n<walnut-card thread="${id}" state="working"/>`, { after: at(4), upTo: at(6) })
    expect(thread(g, id).messages.map((m) => m.answer?.text)).toEqual([HOLD, 'Checking the wire.'])
    g = fileParts(g, `Welded mesh is the wire.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(7), upTo: at(10) })
    expect(thread(g, id).messages.map((m) => m.answer?.text)).toEqual([HOLD, 'Welded mesh is the wire.'])
    g = fileParts(g, `The fence is 1.2 metres.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(11), upTo: at(14) })
    expect(thread(g, id).messages.map((m) => m.answer?.text)).toEqual(['The fence is 1.2 metres.', 'Welded mesh is the wire.'])
  })

  it('two questions one part held together are filled together by the next result', () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', sid: 'S1', at: at(1) }).file
    const id = f.threads[0].id
    f = fileMessage(f, { text: 'and which wire?', via: 'chat', sid: 'S1', threadId: id, at: at(2) }).file
    f = fileParts(f, `Checking both.\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) })
    f = fileParts(f, `1.2 metres of welded mesh.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(4), upTo: at(6) })
    expect(thread(f, id).messages.map((m) => m.answer?.text)).toEqual(['1.2 metres of welded mesh.', '1.2 metres of welded mesh.'])
  })
})

describe('M3: a held question is owed whatever the card\'s state', () => {
  /** Case S: q1 held, q2 asked and answered, the thread answered (once q2's answer is on it: a bare answered with only holding words to read is refused, thread-answered-readable.ts). */
  function caseS(): { f: ThreadsFile; id: string; t: OrgThread } {
    const { f, id } = held()
    let g = fileParts(askGate(f, id, 5), `${GREEN}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(4), upTo: at(10) })
    g = updateThread(g, id, { state: 'answered' }, BY, at(10)).file
    return { f: g, id, t: thread(g, id) }
  }

  it('case S: the held question keeps its waiting row and the overdue line on the answered card', () => {
    const { t } = caseS()
    expect(t.state).toBe('answered')
    expect(t.messages.map((m) => m.answer?.text)).toEqual([HOLD, GREEN])
    const v = cardView(t, new Set(), { reply: true })
    expect(v.waiting.flatMap((x) => x.messages.map((m) => m.text))).toEqual(['how tall should the fence be?'])
    const o = threadOverdue(t, Date.parse(at(60 * 24 * 3)))
    expect(o?.why).toBe('reply')
    expect(o?.holding).toBe(true)
  })

  it('the node is reminded, by the question\'s own words, while no answer came after it', () => {
    const t = { ...caseS().t, state: 'working', messages: caseS().t.messages.slice(0, 1) } as OrgThread
    const now = Date.parse(at(60 * 24 * 3))
    const due = threadsDueRecheck([t], now)
    expect(due.map((d) => d.thread.id)).toEqual([t.id])
    expect(threadRecheckBody(due, now)).toContain('his question "how tall should the fence be?" has only your holding words')
    // On case S itself the answer to his next message came after it: he has that one in front of him (thread-reminded.ts).
    expect(threadsDueRecheck([caseS().t], now)).toEqual([])
  })

  it('never finished (a done line), never settled by Walnut', () => {
    const { f, t } = caseS()
    expect(doneKind({ ...t, doneAt: at(11) })).toBe(false)
    expect(settleVerdict(t, f, { now: Date.parse(at(60)) })).toMatchObject({ closes: false, why: 'unanswered' })
  })

  it('his Acknowledge reads the answers drawn and leaves the card open', () => {
    const { t: s } = caseS()
    // The answer came after both questions: his card says nobody waits (thread-status5.ts unansweredOf), so his Acknowledge may close it.
    expect(owedCardAck(s)).toBeNull()
    // Held after that answer, the question is owed.
    const [q1, q2] = s.messages
    const t = { ...s, messages: [q2, { ...q1, at: at(11), readsNothing: true, answer: { ...q1.answer!, at: at(11.5), filedAt: at(11.5) } }] } as OrgThread
    const seen = owedCardAck(t)
    expect(seen?.map((x) => x.id)).toEqual([q2.id])
    const acked = ackAnswersOn(t, seen!, at(12))
    expect(acked.ok && acked.last).toBe(false)
    expect(ackClosesCard(t, acked)).toBe(false)
    // Without a held question his Acknowledge goes on as before (owedCardAck answers null).
    expect(owedCardAck({ ...t, messages: t.messages.slice(0, 1) })).toBeNull()
  })
})
