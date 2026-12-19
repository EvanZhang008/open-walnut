/**
 * His questions (src/core/org/thread-question.ts): the predicate by form (asksQuestion), the reaction
 * words, the question that opened a thread (ownQuestionOf), and how the filing treats them
 * (threads-model.ts fileMessage). Once the home of the experiment threads_each_question (2026-11-25:
 * each question its own thread, never merged before its answer), removed 2026-12-19: only the agent
 * files his messages, so no chat message joins another for its timing, a question or not.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-each-question'))

import {
  emptyThreads, fileMessage, SAME_CONVERSATION_MS, setAnswers, updateThread,
  type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { asksQuestion, isPlainReaction, isReactionOnly, ownQuestionOf } from '../../../src/core/org/thread-question.js'

const TASK = 'fence-each-question'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-11-25T09:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec), joinRecent: SAME_CONVERSATION_MS })

const Q_A = 'which paint holds best on the garden fence?'
const Q_B = 'how many coats does the fence need before winter'
const REMARK = 'the north side gets the most rain'

/** His question A, then 3.5 minutes later question B on the same subject (the reported case's timing). */
function twoQuestions(): { f: ThreadsFile; a: string; b: string } {
  const one = chat(emptyThreads(TASK), Q_A, 0)
  const a = one.thread.id
  let f = setAnswers(one.file, new Map([[one.message.id, { text: 'Looking at outdoor paints.', at: at(20) }]])).file
  f = updateThread(f, a, { title: 'Outdoor paint choice for the north garden fence', state: 'working' }, NODE, at(30)).file
  const two = chat(f, Q_B, 60)
  return { f: two.file, a, b: two.thread.id }
}

describe('asksQuestion: a question of its own, by form', () => {
  const cases: Array<[string, string, boolean]> = [
    ['an English question with a mark', 'Which train leaves first on Saturday?', true],
    ['a voice question with no mark', 'why are they still on the old path they are on 2 or 3', true],
    ['a request phrased as a question', 'can you check the fence posts', true],
    ['an auxiliary before a determiner', 'is the bike chain still loose', true],
    ['when before an auxiliary', 'when will the train arrive', true],
    ['do before you', 'do you have the timetable', true],
    ['an interrogative after "so"', 'so how many plants need water today', true],
    ['an interrogative after a comma', 'and the second bike, does it need a new tyre', true],
    ['an interrogative after a greeting', 'hey why is the bike chain loose', true],
    ['an interrogative at the end', 'the fence gate is stuck why', true],
    ['a request to be told which', 'tell me which train is faster', true],
    ['an auxiliary before a pronoun mid-sentence', 'for the garden charts is there a way to show the change', true],
    ['a closing tag', 'the bike is still working right', true],
    ['a Chinese how long', '\u8fd9\u4e2a\u8981\u591a\u4e45\u624d\u597d', true],
    ['a Chinese literary can', '\u80fd\u5426\u5148\u4e0a\u7ebf\u4e00\u4e0b', true],
    ['a Chinese done-or-not ending', '\u90a3\u4e2a\u4fee\u597d\u4e86\u6ca1', true],
    ['a Chinese what time', '\u706b\u8f66\u51e0\u70b9\u5230\u7ad9', true],
    ['a full-width question mark', 'the plants on the left\uff1f all of them', true],
    ['a Chinese why', '\u4e3a\u4ec0\u4e48\u8fd8\u5728\u7528\u65e7\u8def\u5f84', true],
    ['a Chinese have-or-not', '\u8fd9\u4e2a\u6709\u6ca1\u6709\u4fee\u597d', true],
    ['a Chinese particle at the end', '\u706b\u8f66\u51e0\u70b9\u5f00\u5417', true],
    ['a statement', 'the fence is done', false],
    ['an instruction that asks nothing', 'check the second one too', false],
    ['is before that in a statement', 'the problem is that the gate sticks', false],
    ['do it in an order', 'the first one is good so do it now', false],
    ['can after its subject', 'so we can just repaint the north side', false],
    ['an agreement that ends in right', 'yes you are right', false],
    ['an agreement that ends in correct', 'yes that is correct', false],
    ['what inside an order', 'do what you think is best', false],
    ['how inside a statement', 'that is how it should be', false],
    ['did it in a statement', 'I did it already today', false],
    ['is there in a statement', 'the bug is there too', false],
    ['a Chinese almost', '\u6811\u7bf1\u51e0\u4e4e\u4fee\u5b8c\u4e86', false],
    ['an order that starts with do', 'do the dishes after lunch', false],
    ['when that opens an instruction', 'when it ends, tell me', false],
    ['a question mark inside a link only', 'see https://example.com/plan?week=2 for the plan', false],
    ['a Chinese instruction', '\u4f60\u53bb\u770b\u4e00\u4e0b\u6811\u7bf1\u7b06', false],
    ['a short why', 'why?', false],
    ['a short what', 'what?', false],
    ['a short really', 'really?', false],
    ['a short Chinese why', '\u4e3a\u5565\uff1f', false],
    ['a plain reaction', 'ok thanks', false],
    ['a Chinese plain reaction', '\u597d\u7684', false],
  ]
  for (const [name, text, want] of cases) it(name, () => { expect(asksQuestion(text)).toBe(want) })

  it('a plain reaction is never a question', () => {
    for (const r of ['done', 'ok', 'thanks', 'got it', 'sounds good', '\u6536\u5230', 'great, thanks']) {
      expect(isPlainReaction(r), r).toBe(true)
      expect(asksQuestion(r), r).toBe(false)
    }
  })

  it('a message of nothing but reaction words, however many, reacts only', () => {
    for (const r of ['ok', 'OK!', 'ok got it, thanks', 'done. thanks!', 'cool thanks', '\u597d\u7684 \u8c22\u8c22']) expect(isReactionOnly(r), r).toBe(true)
    // A word that names something, a question, or a word that only starts like one of them.
    for (const r of ['ok got it, thanks, the lathe one makes sense', 'thanks, all three make sense', 'ok?', 'okra', 'good grief', '-', '']) expect(isReactionOnly(r), r).toBe(false)
  })
})

describe('filing his chat message (fileMessage)', () => {
  it('his question right after another opens its own thread, and so does a remark: no join by timing', () => {
    const { f, a, b } = twoQuestions()
    expect(b).not.toBe(a)
    expect(f.threads.find((t) => t.id === b)!.messages.map((m) => m.text)).toEqual([Q_B])
    expect(f.threads.find((t) => t.id === a)!.messages.map((m) => m.text)).toEqual([Q_A])
    const r = chat(f, REMARK, 80)
    expect(r.created).toBe(true)
    expect(r.joined).toBeUndefined()
  })

  it('a question never joins as a bare reaction (the reaction join)', () => {
    // A bare reaction still goes to the node's newest answer; a question is never one, so it opens its own.
    const { f, a } = twoQuestions()
    const later = 3 * 3600
    const ok = chat(f, 'ok thanks', later)
    expect(ok.joined).toBe('reaction')
    expect(ok.thread.id).toBe(a)
    const q = chat(f, 'does the paint need a primer first', later)
    expect(q.created).toBe(true)
    expect(q.joined).toBeUndefined()
  })

  it('a Follow up that names a thread goes to that thread', () => {
    const { f, a } = twoQuestions()
    const r = fileMessage(f, { text: 'and how long does it take to dry?', via: 'follow-up', threadId: a, at: at(90) })
    expect(r.thread.id).toBe(a)
    expect(r.created).toBe(false)
  })
})

describe('the question that opened a thread', () => {
  it('ownQuestionOf: never a thread the node opened, never a letter\'s answer', () => {
    const t = (over: Partial<OrgThread>): OrgThread => ({ id: 'th-aaaaaa', title: 'x', state: 'new', createdAt: at(0), updatedAt: at(0), messages: [{ id: 'tm-aaaaaa', at: at(0), text: Q_A, via: 'chat' }], ...over })
    expect(ownQuestionOf(t({}))?.text).toBe(Q_A)
    expect(ownQuestionOf(t({ opener: { text: 'The vendor wrote.', at: at(0), from: 'mail', by: NODE } as never }))).toBeUndefined()
    expect(ownQuestionOf(t({ messages: [{ id: 'tm-aaaaaa', at: at(0), text: Q_A, via: 'letter' }] }))).toBeUndefined()
    // A message moved in later is not the one that opened it.
    expect(ownQuestionOf(t({ createdAt: at(5) }))).toBeUndefined()
  })
})
