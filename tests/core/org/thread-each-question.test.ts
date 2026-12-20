/**
 * Each question he asks is its own thread (experiment threads_each_question,
 * src/core/org/thread-question.ts; 2026-11-25, the user, after his second question on one subject
 * was merged into the thread of his first: "each question I ask needs to have one thread, otherwise
 * how can I track").
 *
 * The predicate by form (asksQuestion), the filing (threads-model.ts fileMessage: no join by timing
 * or as a reaction), the one merge function (mergeThreads, own_question) and its pure callers, the
 * status question's words (status-thread-title.ts, status-threads.ts), and every text that told a
 * node to merge a thread of his. Each part with the switch on and off: off is today's behaviour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-each-question'))

import {
  emptyThreads, fileMessage, mergeThreads, SAME_CONVERSATION_MS, setAnswers, splitMessageInto, ThreadError, updateThread,
  type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { asksQuestion, isPlainReaction, isReactionOnly, ownQuestionOf, setEachQuestion } from '../../../src/core/org/thread-question.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { holdRepeatTitles, heldTitleOf, MERGE_UNTITLED_LINE, mergeQuestionPart, nearThreads, settleHeldTitles } from '../../../src/core/sessions/status-thread-title.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'
import { splitWhereItIs } from '../../../src/core/org/thread-join-check.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { relatedThreadsText } from '../../../src/core/org/thread-related.js'
import { answeredBeforeHimReason } from '../../../src/core/org/thread-summary-stop.js'
import { repeatCandidates, repeatFinding } from '../../../src/core/org/thread-audit-rules.js'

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

beforeEach(() => { setEachQuestion(true) })
afterEach(() => { setEachQuestion(false); setThreadsKept(false) })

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
  it('fileMessage: his question right after another opens its own thread (the recent join)', () => {
    const { f, a, b } = twoQuestions()
    expect(b).not.toBe(a)
    expect(f.threads.find((t) => t.id === b)!.messages.map((m) => m.text)).toEqual([Q_B])
    expect(f.threads.find((t) => t.id === a)!.messages.map((m) => m.text)).toEqual([Q_A])
    // The remark that asks nothing still goes with the thread it came after.
    const r = chat(f, REMARK, 80)
    expect(r.thread.id).toBe(b)
    expect(r.joined).toBe('recent')
  })

  it('fileMessage: off, his second question joins the first by timing', () => {
    setEachQuestion(false)
    const { f, a, b } = twoQuestions()
    expect(b).toBe(a)
    expect(f.threads).toHaveLength(1)
    expect(f.threads[0].messages.at(-1)).toMatchObject({ text: Q_B, joined: 'recent' })
  })

  it('fileMessage: a question right after a decision waits on him opens its own thread', () => {
    let f = chat(emptyThreads(TASK), 'paint the fence green or brown', 0).file
    const ask = f.threads[0].id
    f = updateThread(f, ask, { state: 'needs', reply: 'Green or brown?', options: [{ label: 'Green', recommended: true }, { label: 'Brown' }], user_kind: 'single', user_kind_why: 'his taste' } as never, 'human', at(5)).file
    const q = chat(f, 'what does the brown look like in the rain?', 30)
    expect(q.created).toBe(true)
    expect(q.file.threads.find((t) => t.id === ask)!.state).toBe('needs')
    setEachQuestion(false)
    expect(chat(f, 'what does the brown look like in the rain?', 30).thread.id).toBe(ask)
  })

  it('fileMessage: a question never joins as a bare reaction (the reaction join)', () => {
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

  it('a Follow up that names a thread keeps today\'s rules', () => {
    const { f, a } = twoQuestions()
    const r = fileMessage(f, { text: 'and how long does it take to dry?', via: 'follow-up', threadId: a, at: at(90) })
    expect(r.thread.id).toBe(a)
    expect(r.created).toBe(false)
  })

  it('a short question right after his last message keeps today\'s join', () => {
    const { f, b } = twoQuestions()
    expect(chat(f, 'why?', 70).thread.id).toBe(b)
  })
})

describe('mergeThreads: a thread his question opened stays its own', () => {
  it('mergeThreads: a node\'s merge of his question is refused, and he may merge it himself', () => {
    const { f, a, b } = twoQuestions()
    let err: unknown
    try { mergeThreads(f, b, a, NODE, at(100)) } catch (e) { err = e }
    expect(err).toBeInstanceOf(ThreadError)
    expect((err as ThreadError).code).toBe('own_question')
    expect((err as ThreadError).status).toBe(409)
    expect((err as ThreadError).message).toContain(b)
    expect((err as ThreadError).message).toContain('give it a title that says what this question asks')
    expect(() => mergeThreads(f, b, a, 'agent', at(100))).toThrow(/own question/)
    // His own merge goes through.
    expect(mergeThreads(f, b, a, 'human', at(100)).thread.messages.map((m) => m.text)).toEqual([Q_A, Q_B])
  })

  // 2026-11-25, the same day the rule shipped: one question typed as two messages seconds apart gave
  // two cards with the same answer, and the node's merge was refused three times after his "you
  // need to combine them". The rule guards a question going out of his sight unanswered, no more.
  it('mergeThreads: once his question has its answer, the node may put it with a thread on the same matter', () => {
    const { f, a, b } = twoQuestions()
    for (const state of ['working', 'pending'] as const) {
      const waits = updateThread(f, b, { reply: 'Handed on.', state }, NODE, at(90)).file
      expect(() => mergeThreads(waits, b, a, NODE, at(100)), state).toThrow(/still waits for its answer/)
    }
    const answered = updateThread(f, b, { reply: 'It holds until spring.' }, NODE, at(90)).file
    expect(answered.threads.find((t) => t.id === b)!.state).toBe('answered')
    const merged = mergeThreads(answered, b, a, NODE, at(100))
    expect(merged.thread.id).toBe(a)
    expect(merged.thread.messages.map((m) => m.text)).toEqual([Q_A, Q_B])
    expect(merged.file.threads.find((t) => t.id === b)?.mergedInto?.id).toBe(a)
  })

  // 2026-11-29, real use: the reply that answered his question ended with a merge line, and the
  // merge was refused because its thread still read working; the session then wrote it answered, a
  // Done card of its own. The answer under it, or the merging reply of the session it went to, counts.
  it('mergeThreads: an answer under his question, or the merging reply of its session, lets it go into a thread on the same matter', () => {
    const SID = 'aaaaaaaa-0000-4000-8000-000000000001'
    const one = chat(emptyThreads(TASK), Q_A, 0)
    const a = one.thread.id
    const f0 = updateThread(one.file, a, { reply: 'Outdoor acrylic holds best.' }, NODE, at(20)).file
    const two = fileMessage(f0, { text: Q_B, via: 'chat', at: at(4 * 3600), sid: SID, joinRecent: SAME_CONVERSATION_MS })
    const b = two.thread.id
    expect(b).not.toBe(a)
    // No answer under it, no reply named: refused as before; another session's reply does not answer it.
    expect(() => mergeThreads(two.file, b, a, NODE, at(4 * 3600 + 5))).toThrow(/still waits for its answer/)
    expect(() => mergeThreads(two.file, b, a, NODE, at(4 * 3600 + 5), { replyTurn: { sid: 'bbbbbbbb-0000-4000-8000-000000000002', upTo: at(4 * 3600 + 5) } })).toThrow(/still waits for its answer/)
    // The reply of the session it went to carries the merge: it goes, and the target reads answered (in his sight).
    const byReply = mergeThreads(two.file, b, a, NODE, at(4 * 3600 + 5), { replyTurn: { sid: SID, after: at(3600), upTo: at(4 * 3600 + 5) } })
    expect(byReply.thread.messages.map((m) => m.text)).toEqual([Q_A, Q_B])
    expect(byReply.thread.state).toBe('answered')
    // An answer kept under it (thread-answers.ts) is its answer, whatever the thread's state says.
    const kept = setAnswers(two.file, new Map([[two.message.id, { text: 'Two coats before the frost.', at: at(4 * 3600 + 3) }]])).file
    expect(kept.threads.find((t) => t.id === b)!.state).not.toBe('answered')
    const byAnswer = mergeThreads(kept, b, a, NODE, at(4 * 3600 + 5))
    expect(byAnswer.thread.messages.map((m) => m.text)).toEqual([Q_A, Q_B])
    // Every word of his that joined has its answer: nothing new for the node, the target's state stays.
    expect(byAnswer.thread.state).toBe('answered')
    // A decision waiting on him stays in needs whatever reply merges into it.
    const asks = updateThread(two.file, a, { state: 'needs', ask: 'Acrylic or oil paint?', reply: 'Acrylic dries in a day; oil lasts longer but needs three days of dry weather.', options: [{ label: 'Acrylic' }, { label: 'Oil' }], user_kind: 'spending', user_kind_why: 'oil costs twice as much' } as never, NODE, at(4 * 3600 + 4)).file
    expect(mergeThreads(asks, b, a, NODE, at(4 * 3600 + 5), { replyTurn: { sid: SID, upTo: at(4 * 3600 + 5) } }).thread.state).toBe('needs')
  })

  // Review 2026-11-30: the reply's session alone named every question that session ever got.
  it('mergeThreads: only a question of the reply\'s own turn is its answer; one of an earlier turn with no answer stays its own', () => {
    const SID = 'aaaaaaaa-0000-4000-8000-000000000003'
    const one = chat(emptyThreads(TASK), Q_A, 0)
    const a = one.thread.id
    const f0 = updateThread(one.file, a, { reply: 'Outdoor acrylic holds best.' }, NODE, at(20)).file
    const two = fileMessage(f0, { text: Q_B, via: 'chat', at: at(4 * 3600), sid: SID, joinRecent: SAME_CONVERSATION_MS })
    const b = two.thread.id
    // A later turn (a quiet one, or the reply to Walnut's status question) read past it: not its answer.
    const later = { sid: SID, after: at(4 * 3600 + 60), upTo: at(5 * 3600) }
    expect(() => mergeThreads(two.file, b, a, NODE, at(5 * 3600), { replyTurn: later })).toThrow(/still waits for its answer/)
    // Nothing known of an earlier turn: a question older than the reply's window is not its own either.
    expect(() => mergeThreads(two.file, b, a, NODE, at(11 * 3600), { replyTurn: { sid: SID, upTo: at(11 * 3600) } })).toThrow(/still waits for its answer/)
    // One filed after the turn ended is not the reply's.
    expect(() => mergeThreads(two.file, b, a, NODE, at(4 * 3600 + 5), { replyTurn: { sid: SID, upTo: at(4 * 3600 - 1) } })).toThrow(/still waits for its answer/)
    // The same turn: it goes, the target reads answered.
    expect(mergeThreads(two.file, b, a, NODE, at(4 * 3600 + 5), { replyTurn: { sid: SID, after: at(3600), upTo: at(4 * 3600 + 5) } }).thread.state).toBe('answered')
  })

  // Review 2026-11-30: a question answered in an earlier turn, merged later into a card still waiting
  // or worked on, turned that card Done while the work went on.
  it('mergeThreads: a question answered in an earlier turn is no answer of this reply; its unread answer carried on top puts the target in his sight', () => {
    const SID = 'aaaaaaaa-0000-4000-8000-000000000004'
    const one = chat(emptyThreads(TASK), Q_A, 0)
    const a = one.thread.id
    const two = fileMessage(one.file, { text: Q_B, via: 'chat', at: at(4 * 3600), sid: SID, joinRecent: SAME_CONVERSATION_MS })
    const b = two.thread.id
    const answered = setAnswers(updateThread(two.file, b, { reply: 'Two coats before the frost.' }, NODE, at(4 * 3600 + 3)).file, new Map([[two.message.id, { text: 'Two coats before the frost.', at: at(4 * 3600 + 3) }]])).file
    expect(answered.threads.find((t) => t.id === b)!.state).toBe('answered')
    for (const state of ['pending', 'working'] as const) {
      const target = updateThread(answered, a, { state, reply: 'The paint shop answers on Monday.' }, NODE, at(4 * 3600 + 10)).file
      // Even inside the reply's window: its answer is in already, so this reply answers nothing of it.
      // Every merge but his own carries the moving card's words (thread-merge-carry.ts): its unread
      // answer goes on top, and that alone puts the card in his sight (raises), never Done.
      const turn = { sid: SID, upTo: at(4 * 3600 + 20) }
      const merged = mergeThreads(target, b, a, NODE, at(4 * 3600 + 20), { replyTurn: turn }).thread
      expect(merged.state, state).toBe('answered')
      expect(merged.closed, state).toBeFalsy()
    }
  })

  it('mergeThreads: he asked to combine them in his own words, so a waiting question may merge too', () => {
    const { f, a, b } = twoQuestions()
    // His words are a message of his on this node, filed in a thread of its own.
    const asked = chat(f, 'these two are the same thing, you need to combine them', 3 * 3600).file
    expect(() => mergeThreads(asked, b, a, NODE, at(3 * 3600 + 5))).toThrow(/user_words quoting his words/)
    // Words he never wrote, and a quote too short to be his ask, do not count.
    expect(() => mergeThreads(asked, b, a, NODE, at(3 * 3600 + 5), { userWords: 'please merge these cards now' })).toThrow(/own question/)
    expect(() => mergeThreads(asked, b, a, NODE, at(3 * 3600 + 5), { userWords: 'you' })).toThrow(/own question/)
    const merged = mergeThreads(asked, b, a, NODE, at(3 * 3600 + 5), { userWords: 'You need to  combine them' })
    expect(merged.thread.messages.map((m) => m.text)).toEqual([Q_A, Q_B])
  })

  it('mergeThreads: the very same question asked twice may merge', () => {
    const { f, a } = twoQuestions()
    const again = fileMessage(f, { text: `  ${Q_A.toUpperCase()} `, via: 'chat', at: at(2 * 3600), joinRecent: SAME_CONVERSATION_MS })
    expect(again.created).toBe(true)
    expect(mergeThreads(again.file, again.thread.id, a, NODE, at(2 * 3600 + 5)).thread.id).toBe(a)
  })

  it('mergeThreads: a thread no question opened merges as before, and off nothing is refused', () => {
    const one = chat(emptyThreads(TASK), 'the fence needs paint', 0)
    const two = chat(one.file, 'the gate too', 2 * 3600)
    expect(mergeThreads(two.file, two.thread.id, one.thread.id, NODE, at(2 * 3600 + 5)).thread.messages).toHaveLength(2)
    setEachQuestion(false)
    const { f, a, b } = twoQuestions()
    // Off: B joined A at filing; a separate question thread merges as today.
    expect(b).toBe(a)
    const lone = chat(f, 'which brush is best?', 3 * 3600)
    expect(mergeThreads(lone.file, lone.thread.id, a, NODE, at(3 * 3600 + 5)).thread.id).toBe(a)
  })

  it('splitMessageInto: his question that opened its thread is not moved into another, a remark is', () => {
    const { f, a, b } = twoQuestions()
    const withRemark = chat(f, REMARK, 80).file
    const bThread = withRemark.threads.find((t) => t.id === b)!
    expect(() => splitMessageInto(withRemark, b, bThread.messages[0].id, a, NODE, at(100))).toThrow(/own question/)
    const moved = splitMessageInto(withRemark, b, bThread.messages[1].id, a, NODE, at(100))
    expect(moved.thread.messages.map((m) => m.text)).toEqual([Q_A, REMARK])
    // A question that joined by timing before the switch (it opened nothing) moves as today.
    setEachQuestion(false)
    const old = chat(chat(emptyThreads(TASK), 'paint the fence', 0).file, 'which colour though?', 30).file
    const src = old.threads[0]
    const other = chat(old, 'the gate hinge squeaks', 4 * 3600).file
    const into = other.threads.find((t) => t.id !== src.id)!.id
    setEachQuestion(true)
    expect(splitMessageInto(other, src.id, src.messages[1].id, into, NODE, at(4 * 3600 + 5)).thread.id).toBe(into)
  })

  it('splitWhereItIs: a split the check already did is not merged into another thread when it holds his question', () => {
    const { f, a, b } = twoQuestions()
    // As the check leaves it: his question alone at the head of its own thread, gone from the source it was asked from.
    const qId = f.threads.find((t) => t.id === b)!.messages[0].id
    // The node asks to move it from the thread it was asked from (`a` here) into `a`: it would go under that thread.
    expect(() => splitWhereItIs(f, a, qId, a, NODE, at(100))).toThrow(/own question/)
    expect(f.threads.find((t) => t.id === b)!.messages).toHaveLength(1)
    // Into the thread that holds it already: done, nothing moves.
    expect(splitWhereItIs(f, a, qId, b, NODE, at(100))?.thread.id).toBe(b)
    setEachQuestion(false)
    expect(splitWhereItIs(f, a, qId, a, NODE, at(100))?.thread.id).toBe(a)
  })

  it('ownQuestionOf: never a thread the node opened, never a letter\'s answer', () => {
    const t = (over: Partial<OrgThread>): OrgThread => ({ id: 'th-aaaaaa', title: 'x', state: 'new', createdAt: at(0), updatedAt: at(0), messages: [{ id: 'tm-aaaaaa', at: at(0), text: Q_A, via: 'chat' }], ...over })
    expect(ownQuestionOf(t({}))?.text).toBe(Q_A)
    expect(ownQuestionOf(t({ opener: { text: 'The vendor wrote.', at: at(0), from: 'mail', by: NODE } as never }))).toBeUndefined()
    expect(ownQuestionOf(t({ messages: [{ id: 'tm-aaaaaa', at: at(0), text: Q_A, via: 'letter' }] }))).toBeUndefined()
    // A message moved in later is not the one that opened it.
    expect(ownQuestionOf(t({ createdAt: at(5) }))).toBeUndefined()
  })
})

describe('the status question and its answer (status-thread-title.ts)', () => {
  it('settleHeldTitles: the status answer\'s merge of his question is refused and its title stays held', () => {
    const { f, a, b } = twoQuestions()
    const held = holdRepeatTitles(f, [{ id: b, title: 'Outdoor paint choice for the north garden fence' }], at(100))
    expect([...held.held]).toEqual([b])
    const s = settleHeldTitles(held.file, [{ id: b, into: a }], [{ id: b, into: a }], NODE, at(110))
    expect(s.merged).toEqual([])
    expect(s.titled).toEqual([])
    const bt = s.file.threads.find((t) => t.id === b)!
    expect(bt.titleHeld).toMatchObject({ title: 'Outdoor paint choice for the north garden fence', like: a })
    expect(bt.titled).toBeFalsy()
    // Off: the same answer still merges nothing of his (2026-12-16): it is proposed to the chat, and its held title is written.
    setEachQuestion(false)
    const off = settleHeldTitles(held.file, [{ id: b, into: a }], [{ id: b, into: a }], NODE, at(110))
    expect(off.merged).toEqual([])
    expect(off.proposed).toEqual([{ from: b, into: a }])
    expect(off.titled).toEqual([b])
  })

  it('the next question asks his question a title of its own and offers no merge', () => {
    setThreadsKept(true)
    const { f, a, b } = twoQuestions()
    const file = holdRepeatTitles(f, [{ id: b, title: 'Outdoor paint choice for the north garden fence' }], at(100)).file
    const bt = file.threads.find((t) => t.id === b)!
    expect(heldTitleOf(file, bt)).toMatchObject({ like: a, own: true })
    expect(nearThreads(file, bt, T0 + 120_000)).toEqual([])
    const q = threadQuestionOf(file, { org_role: undefined } as never, { carded: new Set(), dropped: new Set(), last: new Map() }, undefined, T0 + 120_000)
    const ref = [...q.refs].find(([, r]) => r.id === b)![0]
    expect(q.refs.get(ref)).toMatchObject({ untitled: true, own: true })
    expect(q.refs.get(ref)!.mergeInto).toBeUndefined()
    expect(q.block).toContain(`His own questions whose title repeats another listed thread: ${ref}, which you titled "Outdoor paint choice for the north garden fence"`)
    expect(q.block).toContain('give it a title that says what this question asks, and answer it there (FOR_USER_THREAD_TITLE: <ref> | <title>)')
    expect(q.block).not.toContain('FOR_USER_THREAD_MERGE')
    expect(q.block).not.toContain(MERGE_UNTITLED_LINE)
  })

  it('off, the held title is offered as a merge, as before', () => {
    setThreadsKept(true)
    const one = chat(emptyThreads(TASK), Q_A, 0)
    let f = updateThread(one.file, one.thread.id, { title: 'Outdoor paint choice for the north garden fence', state: 'working' }, NODE, at(30)).file
    f = chat(f, Q_B, 2 * 3600).file
    const b = f.threads.find((t) => t.id !== one.thread.id)!.id
    setEachQuestion(false)
    const file = holdRepeatTitles(f, [{ id: b, title: 'Outdoor paint choice for the north garden fence' }], at(2 * 3600 + 100)).file
    expect(heldTitleOf(file, file.threads.find((t) => t.id === b)!)?.own).toBeUndefined()
    const q = threadQuestionOf(file, { org_role: undefined } as never, { carded: new Set(), dropped: new Set(), last: new Map() }, undefined, T0 + 2 * 3600_000 + 120_000)
    expect(q.block).toContain('The same subject: FOR_USER_THREAD_MERGE: <ref> | <that ref>')
    expect(mergeQuestionPart([{ ref: 't2', likeRef: 't1', held: { title: 'x', like: one.thread.id, likeTitle: 'y' } }])).toMatch(/^Threads whose title repeats another listed one/)
  })

  it('an untitled thread of his that asks nothing is still offered for a merge beside his question', () => {
    setThreadsKept(true)
    let f = chat(emptyThreads(TASK), Q_A, 0).file
    f = chat(f, 'the gate hinge squeaks', 2 * 3600).file
    const q = threadQuestionOf(f, { org_role: undefined } as never, { carded: new Set(), dropped: new Set(), last: new Map() }, undefined, T0 + 2 * 3600_000 + 60_000)
    expect(q.block).toContain(MERGE_UNTITLED_LINE)
    const only = chat(emptyThreads(TASK), Q_A, 0).file
    const q2 = threadQuestionOf(chat(only, Q_B, 2 * 3600).file, { org_role: undefined } as never, { carded: new Set(), dropped: new Set(), last: new Map() }, undefined, T0 + 2 * 3600_000 + 60_000)
    expect(q2.block).not.toContain(MERGE_UNTITLED_LINE)
  })
})

describe('what nodes are told', () => {
  const hint = (over: Partial<ThreadHintState>): ThreadHintState => ({
    threadId: 'th-bbbbbb', title: Q_B, created: true, followUp: false, duplicate: false, closed: [],
    open: [{ id: 'th-aaaaaa', title: 'Outdoor paint choice for the north garden fence', state: 'working' }], ...over,
  })

  it('the filing hint offers no merge for a thread his question opened', () => {
    const on = threadHintText(hint({ question: true }))
    expect(on).toContain('His own question: its own thread')
    expect(on).not.toContain('merge')
    expect(threadHintText(hint({}))).toContain('Same subject as one: thread_update merge_into')
    const card = threadHintText(hint({ question: true, card: true, untitled: true }))
    expect(card).not.toContain('merge=')
    expect(threadHintText(hint({ card: true, untitled: true }))).toContain('merge="th-..."')
  })

  it('the related threads are context, not a merge, for his question', () => {
    const related = [{ id: 'th-cccccc', title: 'Fence stain samples', state: 'answered' as const }]
    expect(relatedThreadsText(related as never, 'th-bbbbbb', new Set(), 'own')).toContain('his question stays its own thread')
    expect(relatedThreadsText(related as never, 'th-bbbbbb', new Set(), 'own')).not.toContain('merge')
    expect(relatedThreadsText(related as never, 'th-bbbbbb')).toContain('merge_into')
  })

  it('the turn-end check about answers before his message does not ask to merge his question', () => {
    const { f, a, b } = twoQuestions()
    const his = { at: at(60), thread: f.threads.find((t) => t.id === b)! }
    const answered = [f.threads.find((t) => t.id === a)!]
    expect(answeredBeforeHimReason(answered, his)).toContain('his question stays its own thread')
    expect(answeredBeforeHimReason(answered, his)).not.toContain('merge_into')
    setEachQuestion(false)
    expect(answeredBeforeHimReason(answered, his)).toContain('merge his message into it (thread_update merge_into)')
  })

  it('the thread check pairs no two of his questions, and keeps his question as the card that stays', () => {
    const { f, a, b } = twoQuestions()
    const tree = (file: ThreadsFile) => [{ task: { id: TASK, title: 'Fence work' }, threads: file.threads }] as never
    // Both still wait for their answer: no pair, each stays his own card.
    const named = updateThread(f, b, { reply: `Same as ${a}.`, state: 'working' }, NODE, at(100)).file
    expect(repeatCandidates(TASK, tree(named), T0 + 200_000)).toEqual([])
    // Both answered: two cards on one thing in his Done are a repeat again (2026-11-25, his words:
    // "look all duplicated ... you need to combine them").
    const answered = updateThread(updateThread(f, a, { reply: 'It holds.' }, NODE, at(90)).file, b, { reply: `Same as ${a}.` }, NODE, at(100)).file
    expect(repeatCandidates(TASK, tree(answered), T0 + 200_000).length).toBeGreaterThan(0)
    // His question beside a thread that asks nothing: that one goes into his.
    const remark = chat(named, 'the gate hinge squeaks', 4 * 3600)
    const withLink = updateThread(remark.file, remark.thread.id, { reply: `See ${b}.` }, NODE, at(4 * 3600 + 10)).file
    const pairs = repeatCandidates(TASK, tree(withLink), T0 + 4 * 3600_000 + 60_000)
    const pair = pairs.find((p) => [p.a.thread.id, p.b.thread.id].includes(remark.thread.id))!
    expect(pair).toBeDefined()
    expect(repeatFinding(pair, 'one subject')!.other!.id).toBe(b)
    setEachQuestion(false)
    expect(repeatCandidates(TASK, tree(named), T0 + 200_000).length).toBeGreaterThan(0)
  })
})
