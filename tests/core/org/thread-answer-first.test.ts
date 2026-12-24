/**
 * His reply on a card that waits on his decision ends that decision, whatever he wrote, and is answered
 * before he is asked anything there again (experiment threads_answer_before_ask; src/core/org/thread-return.ts).
 *
 * The case, with invented garden data (2026-12-22): a card asked him whether to send five drafts for review,
 * with three buttons. He wrote a question on it. 22 seconds later the task put the same decision back, saying
 * it had explained everything; the real answer came 19 minutes later. The next day, translated: "once I reply,
 * that multiple choice question is past. If you still want me to decide, give me another one. But you cannot
 * just repeat it and not answer my question."
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, openThread, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { waitsOnHisDecision } from '../../../src/core/org/thread-one-matter.js'
import { owedQuestions } from '../../../src/core/org/thread-owed.js'
import { answerFirstWords, endedUnanswered, returnLack } from '../../../src/core/org/thread-return.js'
import { endedOnThreads, needsThreadOf } from '../../../src/core/org/card-decision.js'
import { otherAsksRefusal, otherAsksWords, ownNeedsThreads, supersededAsks } from '../../../src/core/org/thread-supersede.js'
import { LINE_TOLD_TEXTS } from '../../../src/core/org/reply-card-told.js'
import { placeAsk } from '../../../src/core/org/thread-report-ask.js'
import { endedPart } from '../../../src/core/sessions/status-thread-asked.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { ENDED_ASK_WORDS, threadHintText } from '../../../src/core/org/thread-capture.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'

const at = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 11, 22, h, m, s)).toISOString()
const TASK = 'task:garden-7'
const KIND = { user_kind: 'outward', user_kind_why: 'Sending drafts for review asks a neighbour for their time' }
const OPTIONS = [{ label: 'Send all five', recommended: true }, { label: 'Send four' }, { label: 'Not yet' }]
const DECISION = '**Decide:** send the five planting drafts to the neighbour for review? I recommend all five. Once you pick, I send them.'
const ANSWER = 'Right: the water split is not in the pump, so that draft is dropped.'
const AGAIN = { state: 'needs' as const, since_you_wrote: 'I explained each of your four questions in plain words.', reply: DECISION, options: OPTIONS, ...KIND }

/** Every kind of reply, none told from another: a question, a complaint, a change, a "later", a yes in words (escaped: "approved, I will click it in the review page"). */
const REPLIES: Array<[string, string]> = [
  ['a question', '\u7b49\u4e00\u4e0b\uff0c\u7b2c\u4e00\u4e2a\u8349\u7a3f\u6309\u6bd4\u4f8b\u5206\u6c34\uff0c\u62a5\u8b66\u90a3\u4e2a\u662f\u4ec0\u4e48\uff1f'],
  ['a complaint', "Damn so confusing, so he acutally see my quesiton, but he still don't abnswer and put it back"],
  ['a change', 'Drop the first draft and ask me about the other four'],
  ['a later', 'let me think about it'],
  ['a yes in words', '\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9'],
]

const get = (file: ThreadsFile, id: string) => file.threads.find((t) => t.id === id)!
const write = (file: ThreadsFile, id: string, patch: Parameters<typeof updateThread>[2], t: string, opts?: Parameters<typeof updateThread>[6]) => updateThread(file, id, patch, TASK, t, undefined, opts).file
/** A card waiting on his decision, and his reply on it at 18:35:41. */
function replied(text: string): { file: ThreadsFile; id: string; msg: string } {
  const r = openThread(emptyThreads('garden-7'), { title: 'Send the planting drafts for review?', text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(17, 22))
  const q = fileMessage(r.file, { text, via: 'follow-up', threadId: r.thread.id, at: at(18, 35, 41) })
  return { file: q.file, id: r.thread.id, msg: q.message.id }
}

describe('threads_answer_before_ask on', () => {
  beforeEach(() => setAnswerBeforeAsk(true))
  afterEach(() => { setAnswerBeforeAsk(false); setThreadsRequests(false) })

  it.each(REPLIES)('%s ends the decision: no buttons, nothing waits on him, his words wait for an answer', (_n, text) => {
    const { file, id, msg } = replied(text)
    const t = get(file, id)
    expect(t.state).toBe('working')
    expect(t.options).toBeUndefined()
    expect(waitsOnHisDecision(t)).toBe(false)
    expect(owedQuestions(t).map((m) => m.id)).toEqual([msg])
  })

  it.each(REPLIES)('%s: asked again before its answer is refused, and says to answer him; "I explained" is no answer', (_n, text) => {
    const { file, id } = replied(text)
    expect(() => write(file, id, AGAIN, at(18, 37, 29))).toThrow(/has no answer yet.*Answer him.*In your chat reply, answer him in words/s)
    // Words that only say the work goes on answer nothing.
    const f = write(file, id, { state: 'working', reply: 'Still checking the water split.' }, at(18, 38))
    expect(() => write(f, id, AGAIN, at(18, 39))).toThrow(/has no answer yet/)
  })

  it.each(REPLIES)('%s: a new decision goes up with its buttons once it is answered, or in the reply that answers it', (_n, text) => {
    const { file, id, msg } = replied(text)
    const labels = (f: ThreadsFile) => get(f, id).options?.map((o) => o.label)
    const with4 = { ...AGAIN, reply: '**Decide:** send the four that are left? I recommend all four. Once you pick, I send them.', options: [{ label: 'Send the four', recommended: true }, { label: 'Not yet' }] }
    const same = write(file, id, with4, at(18, 54), { answered: true })
    expect(get(same, id).state).toBe('needs')
    expect(labels(same)).toEqual(['Send the four', 'Not yet'])
    const filed = setAnswers(file, new Map([[msg, { text: ANSWER, at: at(18, 54) }]])).file
    const after = write(filed, id, with4, at(19, 0))
    expect(labels(after)).toEqual(['Send the four', 'Not yet'])
    // His words and their answer are on the card already: no line about them goes above the decision.
    expect(get(after, id).reply).toBe(with4.reply)
    const summed = write(file, id, { state: 'answered', reply: ANSWER }, at(18, 54))
    expect(labels(write(summed, id, with4, at(19, 0)))).toEqual(['Send the four', 'Not yet'])
  })

  it('a second reply is answered too before anything is asked', () => {
    const { file, id, msg } = replied(REPLIES[0]![1])
    const answered = setAnswers(file, new Map([[msg, { text: ANSWER, at: at(18, 54) }]])).file
    const second = fileMessage(answered, { text: 'And who reads the alarm at night?', via: 'follow-up', threadId: id, at: at(18, 56) }).file
    expect(() => write(second, id, AGAIN, at(18, 57))).toThrow(/has no answer yet/)
  })

  it('nothing brings the decision back by itself, and a decision an older build set aside is gone when read', () => {
    const { file, id, msg } = replied(REPLIES[0]![1])
    const f = write(setAnswers(file, new Map([[msg, { text: ANSWER, at: at(18, 54) }]])).file, id, { state: 'answered', reply: ANSWER }, at(18, 55))
    expect(get(f, id)).toMatchObject({ state: 'answered' })
    expect(get(f, id).options).toBeUndefined()
    expect(waitsOnHisDecision(get(f, id))).toBe(false)
  })

  it('a card line hears that the answer comes first, and the reply that answers may ask again', () => {
    const { file, id } = replied(REPLIES[0]![1])
    expect(returnLack(get(file, id), AGAIN, TASK, true)).toBe('answer')
    expect(returnLack(get(file, id), { ...AGAIN, decision: 'new' }, TASK, true, true)).toBeNull()
  })

  it('the session is told its decision ended, only on such a message', () => {
    const base = { threadId: 'th-000001', title: 'Planting drafts', created: false, followUp: true, duplicate: false, open: [], closed: [] }
    expect(threadHintText({ ...base, endedAsk: true })).toContain(ENDED_ASK_WORDS)
    expect(threadHintText(base)).not.toContain('ended the decision')
    // Both halves: answered first, and a matter he left open is asked again in that reply (2026-12-24: it stopped at the answer).
    expect(ENDED_ASK_WORDS).toMatch(/Answer each thing he says first\. If the matter still waits on him then .* end that same reply with the decision asked again/)
    expect(ENDED_ASK_WORDS).toContain('If his words settled or dropped it, ask nothing.')
    // Sent only with a reply of his that ended a decision, never with every message.
    expect(ENDED_ASK_WORDS.length).toBeLessThan(460)
  })
})

describe('threads_answer_before_ask off', () => {
  it('as before: the same decision goes back at once with a line on what was done', () => {
    const { file, id } = replied(REPLIES[0]![1])
    const t = get(write(file, id, AGAIN, at(18, 37, 29)), id)
    expect(t.state).toBe('needs')
    expect(t.reply).toContain('I explained each of your four questions')
  })
})

/** The question of `replied`'s card, as another place asks it. */
const ASK = 'Send the five planting drafts to the neighbour for review?'

describe('the same decision in another place, while his reply has no answer', () => {
  beforeEach(() => { setAnswerBeforeAsk(true); setReplyTag(true) })
  afterEach(() => { setAnswerBeforeAsk(false); setReplyTag(false) })

  /** The card asks ASK; he wrote on it. `answered`: his words have an answer. */
  const card = (answered: boolean, mine = true): ThreadsFile => {
    const r = openThread(emptyThreads('garden-7'), { title: 'Drafts', ask: ASK, text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(17, 22))
    const q = fileMessage(r.file, { text: 'How long are they?', via: 'follow-up', threadId: r.thread.id, at: at(18, 35) })
    const file = answered ? setAnswers(q.file, new Map([[q.message.id, { text: 'Two pages each.', at: at(18, 40) }]])).file : q.file
    // His own chat message opened it: no opener of the task's.
    return mine ? file : { ...file, threads: file.threads.map(({ opener: _o, ...t }) => t as typeof file.threads[number]) }
  }

  it('the task\'s own question of it is not put to him, by its words or its id; answered, it may be', () => {
    const report = { ask: ASK, options: OPTIONS.map((o) => o.label) }
    const open = card(false).threads
    expect(endedUnanswered(open[0]!)).toBe(true)
    expect(needsThreadOf(open, report)?.id).toBe(open[0]!.id)
    expect(needsThreadOf(open, { ask: 'Which day is the hedge cut?' })).toBeNull()
    expect(needsThreadOf(card(true).threads, report)).toBeNull()
    expect(endedPart(endedOnThreads({ threads_on: true }, open))).toContain(`"${ASK}"`)
    expect(endedPart(endedOnThreads({ threads_on: true }, card(true).threads))).toBe('')
  })

  it.each([['the task opened', true], ['his own message opened', false]])('a new card for it is refused on a card %s, named as replaced or not; answered, it goes', (_n, mine) => {
    const asks = { ask: ASK, options: OPTIONS.map((o) => o.label) }
    const others = ownNeedsThreads(card(false, mine), 'garden-7')
    const id = others[0]!.id
    for (const input of [{}, { supersedes: [id] }]) expect(otherAsksRefusal(others, input, asks)).toMatch(/has no answer yet.*Answer him/s)
    expect(supersededAsks(others, [id])).toEqual([])
    expect(otherAsksRefusal(others, { separate_reason: 'it is about the other neighbour' }, asks)).toBeNull()
    expect(otherAsksWords('th-aaaaaa09', others)).toBeNull()
    // Opened under another title with no `ask` (the open route takes none): its summary says it.
    expect(otherAsksRefusal(others, {}, { ask: 'Which drafts?', summary: DECISION })).toMatch(/has no answer yet/)
    expect(otherAsksRefusal(others, {}, { ask: 'Both were read this week.', title: ASK })).toMatch(/has no answer yet/)
    expect(otherAsksRefusal(others, {}, { ask: 'Which day is the hedge cut?' })).toBeNull()
    expect(ownNeedsThreads(card(true, mine), 'garden-7')).toEqual([])
  })

  it('a choice he pressed asks for no answer before the next decision; words beside it do', () => {
    const press = (text: string) => { const r = replied(text); return { ...r, t: get(r.file, r.id) } }
    const pick = press('Send four')
    expect(pick.t.messages.at(-1)).toMatchObject({ picked: true })
    expect(endedUnanswered(pick.t)).toBe(false)
    expect(get(write(pick.file, pick.id, { ...AGAIN, reply: '**Decide:** by mail or by hand? Once you pick, I bring them.', options: [{ label: 'By mail', recommended: true }, { label: 'By hand' }] }, at(18, 40)), pick.id).state).toBe('needs')
    expect(endedUnanswered(press('Send four\n\nwhich one is left out?').t)).toBe(true)
    const notYet = press('Not yet')
    expect(() => write(notYet.file, notYet.id, AGAIN, at(18, 40))).toThrow(/has no answer yet/)
  })

  it('a part whose line held the work is no answer; one that did not is, whatever its words', () => {
    const f = card(false); const m = f.threads[0]!.messages.at(-1)!.id
    const filed = (interim: boolean) => setAnswers(f, new Map([[m, { text: 'Let me check the drafts first.', at: at(18, 36), part: true as const, ...(interim ? { interim: true as const } : {}) }]])).file.threads[0]!
    expect(endedUnanswered(filed(true))).toBe(true)
    expect(endedUnanswered(filed(false))).toBe(false)
  })

  it('the task\'s own question his card shows is ended by his reply there too, never by his press on one of its choices', () => {
    const placed = (): ThreadsFile => {
      const r = openThread(emptyThreads('garden-7'), { title: 'Drafts', text: 'Two ways to go.', reply: 'Two ways to go.', from: 'node', state: 'answered' }, TASK, at(17, 22))
      return { ...r.file, threads: r.file.threads.map((t) => ({ ...t, reportAsk: { id: 'ask-aaaa01', at: at(17, 30), ask: ASK, options: OPTIONS.map((o) => o.label) } })) }
    }
    const reply = (text: string) => { const f = placed(); return fileMessage(f, { text, via: 'follow-up', threadId: f.threads[0]!.id, at: at(18, 35) }).file.threads }
    expect(needsThreadOf(reply('How long are they?'), { id: 'ask-aaaa01', ask: 'In other words: do the drafts go out?' })?.title).toBe('Drafts')
    // In any words, that card takes no question of the task's while he has no answer; his press leaves it free for the next one.
    const other = { id: 'ask-bbbb02', ask: 'Shall I mail the drafts out, or carry them over?', options: [{ label: 'Mail' }, { label: 'Carry' }] }
    const place = (text: string) => placeAsk({ ...emptyThreads('garden-7'), threads: reply(text) }, other, at(18, 50)).threads[0]!.reportAsk?.id
    expect(place('How long are they?')).toBeUndefined()
    expect(place('Send four')).toBe('ask-bbbb02')
    // The same question again after his press waits for an answer too.
    expect(needsThreadOf(reply('Send four'), { id: 'ask-aaaa01', ask: ASK })?.title).toBe('Drafts')
    setAnswerBeforeAsk(false)
    expect(reply('How long are they?')[0]!.needsAt).toBeUndefined()
  })

  it('new choices with no question of their own do not stand under the question he ended', () => {
    const f = card(true)
    const next = write(f, f.threads[0]!.id, { ...AGAIN, decision: 'new', reply: '**Decide:** by mail or by hand? Once you pick, I bring them.', options: [{ label: 'By mail', recommended: true }, { label: 'By hand' }] }, at(19, 0))
    expect(get(next, f.threads[0]!.id).ask).toBeUndefined()
  })

  it('what a refused line is told asks for the answer in words and never for the line alone', () => {
    const back = LINE_TOLD_TEXTS.needs('th-aaaaaa01', answerFirstWords())
    expect(back).toMatch(/Answer him/)
    expect(back).not.toMatch(/only this line/)
  })
})
