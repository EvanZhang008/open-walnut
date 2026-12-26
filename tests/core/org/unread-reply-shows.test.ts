/**
 * A reply he has not read keeps its card in front of him, whatever the thread's state
 * (threads_reply_is_card; 2026-12-03, a lead answered him in its chat with substance and a waiting
 * line, and the card stayed in the "in progress" fold; follow-ups he typed on cards of tasks below
 * were answered under working lines and left his sight). Written through the product's own writer
 * (a turn's card lines, reply-part-answers.ts), read through the one rule every surface asks
 * (thread-view.ts shownToHim and hasUnreadReply, thread-groups.ts threadGroupWhy and threadsForHim,
 * thread-answer-ack.ts). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, mergeThreads, openThread, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { BARE_HOLD_MAX, answerForHim, cardView, hasUnreadReply, listedAbove, listedForHim, shownToHim, unreadReplyAbove } from '../../../src/core/org/thread-view.js'
import { threadGroupWhy, threadStateOf, threadsForHim } from '../../../src/core/org/thread-groups.js'
import { ackAnswersOn, ackClosesCard, ackLeavesOwed, owedCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { noteHandedOn, resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { cardLines } from '../../../src/core/org/reply-card.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const NOW = Date.parse(at(20))
const BY = 'task:lead-1' as const
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); resetReadMarks(); resetHandedOn() })
const cardsOf = (reply: string) => readCardTags(reply, { reply: true }).cards
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' })).file
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

/** Words for him: the node cannot tell which of two gates he means, and asks. */
const SUBSTANCE = 'There are two gates you might mean: the north gate by the barn, which needs new hinges, and the south gate by the road, which needs a latch. Which one should I order parts for first?'
const BARE = 'On it, back with the hinge sizes shortly.'
const RESULT = 'Ordered two heavy hinges for the north gate; they arrive on Thursday.'

/** He typed q1 in the chat; the turn answered it with `words` under a `state` line, and the line moved the thread there. */
function asked(words: string, state: 'waiting' | 'working', via: 'chat' | 'follow-up' = 'chat'): { f: ThreadsFile; id: string; q: string } {
  inForce(true)
  let f = fileMessage(emptyThreads('lead-1'), { text: 'order the parts for the gate', via, sid: 'S1', at: at(1) }).file
  const id = f.threads[0].id
  f = fileParts(f, `${words}\n<walnut-card thread="${id}" state="${state}"/>`, { after: at(0), upTo: at(2) })
  f = updateThread(f, id, { state: state === 'waiting' ? 'pending' : 'working' }, BY, at(2), undefined, { line: true }).file
  return { f, id, q: thread(f, id).messages[0].id }
}
const groupOf = (t: OrgThread) => threadGroupWhy(t, listedForHim([t], NOW).includes(t), NOW)

describe('a reply with words for him keeps the card in his sight, its state word unchanged', () => {
  it('a substantive reply under a waiting line: shown, counted, drawn for him, still reading Waiting', () => {
    const { f, id } = asked(SUBSTANCE, 'waiting')
    const t = thread(f, id)
    expect(t.state).toBe('pending')
    expect(t.messages[0].answer).toMatchObject({ part: true, interim: true })
    expect(shownToHim(t, undefined, NOW)).toBe(true)
    expect(threadsForHim([t], NOW)).toEqual([t])
    expect(groupOf(t)).toEqual({ group: 'read', why: 'unread_reply', stands: 'waiting' })
    // Not Needs you: his decision is not asked, the state is the node's.
    expect(t.state).not.toBe('needs')
  })

  it('the same under a working line reads Working', () => {
    const { f, id } = asked(SUBSTANCE, 'working')
    expect(groupOf(thread(f, id))).toMatchObject({ group: 'read', stands: 'working' })
  })

  it.each(['waiting', 'working'] as const)('a merge with a thread put aside takes no unread reply from his sight, whichever of the two stays (%s line)', (state) => {
    for (const [words, unread] of [[SUBSTANCE, true], [BARE, false]] as const) {
      const { f, id } = asked(words, state)
      // His other ask, held with bare words and put aside, goes under the card.
      let g = fileMessage(f, { text: 'and lime for the beds', via: 'chat', sid: 'S1', at: at(3) }).file
      const lime = g.threads.find((t) => t.id !== id)!.id
      g = fileParts(g, `${BARE}\n<walnut-card thread="${lime}" state="waiting"/>`, { after: at(2), upTo: at(4) })
      g = updateThread(g, lime, { state: 'pending', snooze: '3d' }, BY, at(4)).file
      const until = thread(g, lime).snoozed!.until
      const into = mergeThreads(g, lime, id, BY, at(5)).thread
      expect(into.snoozed?.until, words).toBe(unread ? undefined : until)
      expect(shownToHim(into, undefined, NOW), words).toBe(unread)
      // The card goes under a thread of the node's own that is put aside.
      const own = openThread(f, { title: 'Lime', text: 'Lime for the beds.', from: 'node', state: 'pending' }, BY, at(3))
      const aside = updateThread(own.file, own.thread.id, { snooze: '3d' }, BY, at(4))
      const under = mergeThreads(aside.file, id, own.thread.id, BY, at(5)).thread
      expect(under.snoozed?.until, words).toBe(unread ? undefined : aside.thread.snoozed!.until)
      expect(shownToHim(under, undefined, NOW), words).toBe(unread)
    }
  })

  it('bare holding words surface nothing: the card stays the node\'s move', () => {
    expect(Array.from(BARE).length).toBeLessThan(BARE_HOLD_MAX)
    const { f, id } = asked(BARE, 'working')
    const t = thread(f, id)
    expect(shownToHim(t, undefined, NOW)).toBe(false)
    expect(groupOf(t).group).toBe('working')
    expect(threadsForHim([t], NOW)).toEqual([])
  })

  it('a hand-off row (handedTo, from the hand-off change) surfaces nothing, however long', () => {
    expect(answerForHim({ text: SUBSTANCE, part: true, interim: true })).toBe(true)
    expect(answerForHim({ text: SUBSTANCE, part: true, interim: true, handedTo: { task: 'task-2' } })).toBe(false)
  })

  it('with the switch off the same data reads as today: pending stays out of sight', () => {
    const { f, id } = asked(SUBSTANCE, 'waiting')
    inForce(false)
    const t = thread(f, id)
    expect(hasUnreadReply(t, {}, NOW)).toBe(false)
    expect(shownToHim(t, undefined, NOW)).toBe(false)
    expect(groupOf(t)).toEqual({ group: 'waiting', why: 'pending' })
  })

  it('an answer written before the switch (no `part`) never brings an old card back', () => {
    inForce(true)
    const { f, id } = asked(SUBSTANCE, 'waiting')
    const old = { ...thread(f, id), messages: thread(f, id).messages.map((m) => ({ ...m, answer: { text: m.answer!.text, at: m.answer!.at } })) }
    expect(shownToHim(old, undefined, NOW)).toBe(false)
  })

  it('a letter\'s answer is not words he typed; a snoozed card stays snoozed; a closed one stays closed', () => {
    const { f, id } = asked(SUBSTANCE, 'waiting')
    const t = thread(f, id)
    const letter = { ...t, messages: t.messages.map((m) => ({ ...m, via: 'letter' as const })) }
    expect(shownToHim(letter, undefined, NOW)).toBe(false)
    const snoozed = { ...t, snoozed: { until: at(90), at: at(3) } }
    expect(shownToHim(snoozed, undefined, NOW)).toBe(false)
    expect(groupOf(snoozed)).toEqual({ group: 'waiting', why: 'snoozed' })
    const closed = { ...t, closed: { by: 'human' as const, at: at(4), how: 'dropped' as const } }
    expect(shownToHim(closed, undefined, NOW)).toBe(false)
  })
})

describe('read is his Acknowledge on that entry; the question still waits; the result brings it back', () => {
  it('Acknowledge on the holding words reads them only: the held row stays, the card goes back to Waiting, the result is unread again', () => {
    const { f, id, q } = asked(SUBSTANCE, 'waiting')
    const t = thread(f, id)
    const held = cardView(t, undefined, { reply: true }).waiting
    expect(held.map((x) => x.messages[0].id)).toEqual([q])
    // They say something, so his card says nobody waits (thread-status5.ts unansweredOf): what keeps it open is that the node put it in waiting.
    expect(owedCardAck(t)).toBeNull()
    const acked = ackAnswersOn(t, [{ id: q, at: t.messages[0].answer!.at }], at(5))
    expect(acked.ok).toBe(true)
    if (!acked.ok) return
    // Nothing else, and never the card's close.
    expect(acked.last).toBe(true)
    expect(ackClosesCard(t, acked)).toBe(false)
    expect(ackLeavesOwed(t, acked)).toBe(false)
    const read = { ...t, messages: acked.messages }
    expect(cardView(read, undefined, { reply: true }).waiting.map((x) => x.messages[0].id)).toEqual([q])
    expect(shownToHim(read, undefined, NOW)).toBe(false)
    expect(groupOf(read)).toEqual({ group: 'waiting', why: 'pending' })
    // The result fills the held entry and is unread again.
    let g: ThreadsFile = { ...f, threads: f.threads.map((x) => (x.id === id ? read : x)) }
    g = fileParts(g, `${RESULT}\n<walnut-card thread="${id}" state="answered" summary="Hinges ordered for Thursday."/>`, { after: at(5), upTo: at(8) })
    const back = thread(g, id)
    expect(back.messages[0].answer?.text).toBe(RESULT)
    expect(back.messages[0].answer?.interim).toBeUndefined()
    expect(hasUnreadReply(back, {}, NOW)).toBe(true)
    expect(shownToHim({ ...back, state: 'pending' }, undefined, NOW)).toBe(true)
  })

  it('bare holding words are still refused as nothing to acknowledge', () => {
    const { f, id, q } = asked(BARE, 'working')
    const t = thread(f, id)
    const acked = ackAnswersOn(t, [{ id: q, at: t.messages[0].answer!.at }], at(5))
    expect(acked).toMatchObject({ ok: false, code: 'no_answer' })
    expect(owedCardAck(t)).toEqual([])
  })
})

describe('review round 1', () => {
  it('M1: his Acknowledge of holding words between the turn\'s end and the filing of its result leaves the result unread', () => {
    const { f, id, q } = asked(SUBSTANCE, 'waiting')
    const t = thread(f, id)
    // The turn with the result ended at 8; he clicks the held row's Acknowledge at 9, the held words
    // still on the card; the result is filed after that, with the turn's end (8) as its time.
    const acked = ackAnswersOn(t, [{ id: q, at: t.messages[0].answer!.at }], at(9))
    expect(acked.ok).toBe(true)
    if (!acked.ok) return
    // The read mark covers the words he read, as of their own time, never the click's.
    expect(acked.messages[0].readAt).toBe(t.messages[0].answer!.at)
    let g: ThreadsFile = { ...f, threads: f.threads.map((x) => (x.id === id ? { ...t, messages: acked.messages } : x)) }
    g = fileParts(g, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(5), upTo: at(8) })
    const back = thread(g, id)
    expect(back.messages[0].answer?.text).toBe(RESULT)
    expect(hasUnreadReply(back, {}, NOW)).toBe(true)
  })

  it('S1: a reply after his Acknowledge of the card is unread, and the card reads its state\'s word, never Acknowledged', () => {
    const { f, id } = asked(SUBSTANCE, 'waiting')
    // He acknowledged the card at 1:30, before the reply of 2 was filed.
    const t = { ...thread(f, id), ackedAt: new Date(Date.UTC(2026, 11, 3, 9, 1, 30)).toISOString() }
    expect(hasUnreadReply(t, {}, NOW)).toBe(true)
    expect(groupOf(t)).toEqual({ group: 'read', why: 'unread_reply', stands: 'waiting' })
    const w = asked(SUBSTANCE, 'working')
    expect(groupOf({ ...thread(w.f, w.id), ackedAt: new Date(Date.UTC(2026, 11, 3, 9, 1, 30)).toISOString() })).toEqual({ group: 'read', why: 'unread_reply', stands: 'working' })
  })

  it('a hand-off row of 300 characters neither brings the card into his sight nor becomes its description', () => {
    inForce(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'order the parts for the gate', via: 'chat', sid: 'S1', at: at(1) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { state: 'working', reply: 'Looking at the gate.' }, BY, at(1)).file
    // The node handed his request on at 2, within the turn that ends at 3.
    noteHandedOn(thread(f, id), ['task-gate-1'], at(2))
    const HANDOFF = `${'I gave the gate parts to the gate task: it measures both gates, orders the hinges and the latch, and reports back here. '.repeat(3)}`.slice(0, 300)
    expect(Array.from(HANDOFF).length).toBe(300)
    const reply = `${HANDOFF}\n<walnut-card thread="${id}" state="working"/>`
    const turn = { sid: 'S1', after: at(0), upTo: at(3) }
    const line = cardLines(f, readCardTags(reply, { reply: true }).cards, { queued: new Map() }, undefined, undefined, turn).fields.threads![0]!
    expect(line.progress).toBeUndefined()
    const g = setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' }), { upTo: turn.upTo }).file
    const t = thread(g, id)
    expect(t.messages[0].answer).toMatchObject({ handedTo: ['task-gate-1'], interim: true })
    expect(t.reply).toBe('Looking at the gate.')
    expect(answerForHim(t.messages[0].answer)).toBe(false)
    expect(hasUnreadReply(t, {}, NOW)).toBe(false)
    expect(shownToHim(t, undefined, NOW)).toBe(false)
    expect(threadsForHim([t], NOW)).toEqual([])
    // No answer of his to read: only the node's own words the card draws.
    expect((owedCardAck(t) ?? []).filter((s) => s.id.startsWith('tm-'))).toEqual([])
  })

  it('S2: a task\'s thread state (the Board chip) carries the word its card reads', () => {
    const { f, id } = asked(SUBSTANCE, 'working')
    const t = { ...thread(f, id), title: 'Gate parts' }
    expect(threadStateOf([t], NOW)).toEqual({ state: 'read', id, title: 'Gate parts', stands: 'working' })
    inForce(false)
    expect(threadStateOf([t], NOW)).toEqual({ state: 'working', id, title: 'Gate parts' })
  })
})

describe('a Follow up on a card of a task below, answered under a working line', () => {
  it('is listed above the task (his to read where he wrote it); a chat message there is not', () => {
    const typed = asked(SUBSTANCE, 'working', 'follow-up')
    const t0 = thread(typed.f, typed.id)
    // Typed on its card in the list of the node above (thread-reply.ts writes delivery.via): listed there only.
    const below = { ...t0, messages: t0.messages.map((m) => (m.via === 'follow-up' ? { ...m, delivery: { state: 'delivered' as const, at: at(1), via: 'vp-1' } } : m)), owner: { task_id: 'lead-1', title: 'Gate parts' } }
    expect(unreadReplyAbove(below, NOW)).toBe(true)
    expect(listedAbove(below, undefined, NOW)).toBe(true)
    expect(listedAbove(below, undefined, NOW, 'vp-1')).toBe(true)
    expect(listedAbove(below, undefined, NOW, 'main-1')).toBe(false)
    // Typed in the task's own list (no delivery): read there, listed above it nowhere (2026-12-12).
    expect(listedAbove({ ...t0, owner: below.owner }, undefined, NOW)).toBe(false)
    expect(threadsForHim([below], NOW)).toEqual([below])
    expect(groupOf(below)).toMatchObject({ group: 'read', why: 'unread_reply', stands: 'working' })
    const chat = asked(SUBSTANCE, 'working', 'chat')
    const inChat = { ...thread(chat.f, chat.id), owner: { task_id: 'lead-1', title: 'Gate parts' } }
    expect(listedAbove(inChat, undefined, NOW)).toBe(false)
  })
})
