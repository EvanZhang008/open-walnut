/**
 * Holding words under a question of his (threads_reply_is_card, review round 2): a later answer is
 * filed under the question it answers and never under an older held one it does not (M1); with no
 * turn start known a part goes under his newest message at most (M2); holding words are no answer
 * while the node still works on the thread (M3); with the switch off the answered check reads his
 * messages as main does (M4). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { turnMessages } from '../../../src/core/org/reply-part.js'
import { replyTurnOf } from '../../../src/core/org/reply-card.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView, threadOverdue } from '../../../src/core/org/thread-view.js'
import { heldOpen, mayFillHeld, waitsForAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { hisWordOpen } from '../../../src/core/org/thread-ended.js'
import { waitsOnHim } from '../../../src/core/org/thread-settle.js'
import { answerCandidates } from '../../../src/core/org/thread-answered-check.js'
import { threadRead } from '../../../src/ops/org-answer-shapes.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))
const cardsOf = (reply: string) => readCardTags(reply, { reply: true }).cards
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' })).file
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const HOLD = 'Looking into the fence height.'

/** q1 "how tall should the fence be?" held by a working line. */
function held(): { f: ThreadsFile; id: string } {
  inForce(true)
  const f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', sid: 'S1', at: at(1) }).file
  const id = f.threads[0].id
  return { f: fileParts(f, `${HOLD}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(2) }), id }
}

describe('M1: a later answer never lands under an older held question it does not answer', () => {
  it('a turn that answers q2 files its part under q2 only; q1 keeps its holding words', () => {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'also, what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    const r = fileParts(g, `Paint the gate green to match the shed.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(3), upTo: at(6) })
    const [q1, q2] = thread(r, id).messages
    expect(q1.answer?.text).toBe(HOLD)
    expect(q1.answer?.interim).toBe(true)
    expect(q2.answer?.text).toContain('green')
  })

  it('a turn that answers no newer message delivers what was promised: its part fills q1', () => {
    const { f, id } = held()
    const r = fileParts(f, `The fence is 1.2 metres, posts every two metres.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(3), upTo: at(6) })
    const q1 = thread(r, id).messages[0]
    expect(q1.answer?.text).toContain('1.2 metres')
    expect(q1.answer?.interim).toBeUndefined()
  })

  it('a turn that names q1 among the messages it answered fills it, even beside a newer q2', () => {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'and the gate colour?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    const [q1, q2] = thread(g, id).messages
    const answer = { text: 'Fence 1.2 metres; gate green.', at: at(7), part: true as const }
    const r = setAnswers(g, new Map([[q1.id, answer], [q2.id, answer]])).file
    expect(thread(r, id).messages.map((m) => m.answer?.text)).toEqual([answer.text, answer.text])
  })

  it('a thread_update summary does not fill q1 while a newer message of his still waits', () => {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    const r = updateThread(g, id, { reply: 'The gate hinges arrive Friday from the yard.', state: 'answered' }, BY, at(6)).file
    expect(thread(r, id).messages[0].answer?.text).toBe(HOLD)
  })

  it('a thread_update summary with nothing newer waiting fills q1 (the node delivers)', () => {
    const { f, id } = held()
    const r = updateThread(f, id, { reply: 'The fence is 1.2 metres.', state: 'answered' }, BY, at(6)).file
    expect(thread(r, id).messages[0].answer?.text).toBe('The fence is 1.2 metres.')
  })

  it('on a thread the node calls answered a held question is an earlier exchange: not waiting, not overdue, no interim in thread_get', () => {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    const parts = fileParts(g, `Green.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(3), upTo: at(6) })
    // The line's state, as the turn's end writes it (applyThreadLines).
    const r = updateThread(parts, id, { state: 'answered' }, BY, at(6), undefined, { line: true }).file
    const t = thread(r, id)
    expect(t.state).toBe('answered')
    expect(heldOpen(t, t.messages[0])).toBe(false)
    const v = cardView(t, new Set(), { reply: true })
    expect(v.waiting.flatMap((x) => x.messages.map((m) => m.id))).not.toContain(t.messages[0].id)
    expect((v.entries ?? []).flatMap((e) => e.exchange?.messages.map((m) => m.id) ?? [])).not.toContain(t.messages[0].id)
    expect(threadOverdue(t, Date.parse(at(60 * 24 * 3)))?.holding).toBeFalsy()
    const read = threadRead(t as never) as { messages_shown: Array<{ id: string; answer?: { interim?: boolean } }> }
    expect(read.messages_shown.find((m) => m.id === t.messages[0].id)?.answer?.interim).toBeUndefined()
  })

  it('while the node works on it the held question waits and thread_get says interim', () => {
    const { f, id } = held()
    const t = thread(f, id)
    expect(heldOpen(t, t.messages[0])).toBe(true)
    expect(cardView(t, new Set(), { reply: true }).waiting.length).toBe(1)
    const read = threadRead(t as never) as { messages_shown: Array<{ answer?: { interim?: boolean } }> }
    expect(read.messages_shown[0].answer?.interim).toBe(true)
  })

  it('mayFillHeld: the one rule', () => {
    const t = { messages: [{ id: 'tm-a1', at: at(1) }, { id: 'tm-b2', at: at(5) }] }
    expect(mayFillHeld(t, t.messages[0], new Set())).toBe(true)
    expect(mayFillHeld(t, t.messages[0], new Set(['tm-b2']))).toBe(false)
    expect(mayFillHeld(t, t.messages[0], new Set(['tm-a1', 'tm-b2']))).toBe(true)
  })
})

describe('M2: with the turn start unknown, the part goes under his newest message at most', () => {
  it("a restart where the stored report names another session: the session record's last turn end is the start", () => {
    const report = { session_id: 'S-other', turn_ended_at: at(30) } as never
    expect(replyTurnOf('S-restarted', { status_report: report }, Date.parse(at(50)), at(40)).after).toBe(at(40))
    // This session's own report still wins, and with neither the start stays unknown.
    expect(replyTurnOf('S-own', { status_report: { session_id: 'S-own', turn_ended_at: at(45) } as never }, Date.parse(at(50)), at(40)).after).toBe(at(45))
    expect(replyTurnOf('S-new', { status_report: report }, Date.parse(at(50))).after).toBeUndefined()
  })

  it('repro C: q1 answered long ago by a description only never takes the answer meant for q2', () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { reply: 'Two metres, welded mesh.', state: 'answered' }, BY, at(2)).file
    f = fileMessage(f, { text: 'which gate colour?', via: 'chat', threadId: id, at: at(40) }).file
    f = fileParts(f, `Green.\n<walnut-card thread="${id}" state="answered"/>`, { upTo: at(41) })
    expect(thread(f, id).messages.map((m) => m.answer?.text)).toEqual([undefined, 'Green.'])
  })

  it("a new session's first turn: only the newest unanswered message, written after the thread's last answer", () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'which hedge?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    f = fileMessage(f, { text: 'and how wide?', via: 'chat', threadId: id, at: at(3) }).file
    const t = thread(f, id)
    expect(turnMessages(t, { upTo: at(4) }, () => true).map((m) => m.id)).toEqual([t.messages[1].id])
  })

  it('no start known and his newest message already has its answer: no message takes the part', () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'which hedge?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Beech.', at: at(2) }]])).file
    expect(turnMessages(thread(f, id), { upTo: at(9) }, () => true)).toEqual([])
  })

  it('a message filed before the description was written is not this turn\'s', () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'which hedge?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { reply: 'Beech, planted in March.', state: 'answered' }, BY, at(2)).file
    expect(turnMessages(thread(f, id), { upTo: at(9) }, () => true)).toEqual([])
  })
})

describe('M3: holding words are no answer while the node still works on the thread', () => {
  it('his question with only holding words is still open (hisWordOpen), and waitsOnHim keeps the card after his thanks', () => {
    const { f, id } = held()
    expect(hisWordOpen(thread(f, id))).toBe(true)
    const g = fileMessage(f, { text: 'thanks', via: 'chat', sid: 'S1', threadId: id, at: at(4) }).file
    expect(waitsOnHim(thread(g, id), g, { now: Date.parse(at(10)) })).toBe('unanswered')
  })

  it('once the result is filed his word is answered', () => {
    const { f, id } = held()
    const r = fileParts(f, `The fence is 1.2 metres.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(3), upTo: at(6) })
    expect(hisWordOpen(thread(r, id))).toBe(false)
  })

  it('waitsForAnswer: none, or a held one on an owing thread', () => {
    expect(waitsForAnswer({ state: 'working' }, {})).toBe(true)
    expect(waitsForAnswer({ state: 'working' }, { answer: { part: true, interim: true } })).toBe(true)
    expect(waitsForAnswer({ state: 'answered' }, { answer: { part: true, interim: true } })).toBe(false)
    expect(waitsForAnswer({ state: 'working' }, { answer: { part: true } })).toBe(false)
  })

  it('a part for a thread Walnut closed while a question was held is not filed (today: partAnswers skips a closed thread)', () => {
    const { f, id } = held()
    const closed = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, closed: { how: 'acked' as const, at: at(4), by: 'agent', settled: 'chat' as const } } : t)) }
    expect(partAnswers(closed, cardsOf(`The fence is 1.2 metres.\n<walnut-card thread="${id}" state="answered"/>`), () => true, { after: at(3), upTo: at(6) }, at(6))).toEqual([])
  })
})

describe('M4: with the switch off the answered check reads his messages as main does', () => {
  const iso = (m: number) => new Date(Date.UTC(2026, 11, 3, 9, m)).toISOString()
  const fileWith = (extra: Record<string, unknown>) => ({ version: 1, taskId: 'lead-1', threads: [{
    id: 'th-aaaaaa', title: 'Fence', state: 'answered', createdAt: iso(0), updatedAt: iso(2),
    messages: [
      { id: 'tm-aaaaaa', at: iso(0), via: 'chat', text: 'what is the fence plan?', answer: { text: 'Posts every two metres.', at: iso(1), judged: true } },
      { id: 'tm-bbbbbb', at: iso(2), via: 'chat', text: 'and the gate?', ...extra },
    ],
  }] }) as unknown as ThreadsFile

  it('a message joined for its timing counts as his word after the judged answer, as a plain one does', () => {
    const plain = answerCandidates(fileWith({}), iso(3), Date.parse(iso(3))).length
    expect(answerCandidates(fileWith({ joined: 'recent' }), iso(3), Date.parse(iso(3))).length).toBe(plain)
  })
})
