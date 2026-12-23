/**
 * His question on a card that waits on his decision sets the decision aside until he asks for the
 * choices (experiment threads_answer_before_ask; src/core/org/thread-held-ask.ts, thread-held-ask-release.ts).
 *
 * The shape of the case (2026-12-22), with invented garden data: a card asked him whether to send
 * five drafts for review, with three buttons. He wrote a long question on it. 22 seconds later the
 * task put the same decision back with a line claiming it had explained everything, before it had
 * read anything; the real answer came under his message 19 minutes later. A first fix held that write
 * and put the decision back once the answer was in; he read that as his question ignored again. Now
 * nothing puts it back but his own words asking for it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, moveThreadIn, openThread, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { _forgetAnswerBeforeAskForTesting, setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import fs from 'node:fs'
import path from 'node:path'
import { askWaitsOn, splitDecision, wantsChoices } from '../../../src/core/org/thread-held-ask.js'
import { releaseHeldAsks } from '../../../src/core/org/thread-held-ask-release.js'
import { owedQuestions, owedRefusal } from '../../../src/core/org/thread-owed.js'
import { waitsOnHisDecision } from '../../../src/core/org/thread-one-matter.js'
import { askedOnThreads, asideOnThreads, needsThreadOf } from '../../../src/core/org/card-decision.js'
import { ackOutcome } from '../../../src/core/org/thread-ack-outcome.js'
import { closeReplaced, otherAsksRefusal, otherAsksWords, ownNeedsThreads } from '../../../src/core/org/thread-supersede.js'
import { namedVerdict } from '../../../src/core/org/thread-named-verdict.js'
import { openOn } from '../../../src/core/ask-open.js'
import { asidePart } from '../../../src/core/sessions/status-thread-asked.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'

const at = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 11, 22, h, m, s)).toISOString()
const TASK = 'task:garden-7'
const KIND = { user_kind: 'outward', user_kind_why: 'Sending drafts for review asks a neighbour for their time' }
const OPTIONS = [{ label: 'Send all five', recommended: true }, { label: 'Send four' }, { label: 'Not yet' }]
const DECISION = '**Decide:** send the five planting drafts to the neighbour for review? I recommend all five.'
// His question, as test data (escaped): "Wait, the first draft splits the water by share: I said before it should not live in the pump. What is the alarm one about?"
const HIS_QUESTION = '\u7b49\u4e00\u4e0b\uff0c\u7b2c\u4e00\u4e2a\u8349\u7a3f\u6309\u6bd4\u4f8b\u5206\u6c34\uff0c\u6211\u8bf4\u8fc7\u4e0d\u5e94\u8be5\u653e\u5728\u6c34\u6cf5\u91cc\u3002\u62a5\u8b66\u90a3\u4e2a\u662f\u4ec0\u4e48\uff1f'
const ANSWER = 'Right: the water split is not in the pump; that draft is dropped. The alarm draft pages the garden on-call when the moisture reader itself fails.'

/** A card waiting on his decision, and his question on it at 18:35:41. */
function asked(): { file: ThreadsFile; id: string; msg: string } {
  const r = openThread(emptyThreads('garden-7'), { title: 'Send the planting drafts for review?', text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(17, 22))
  const q = fileMessage(r.file, { text: HIS_QUESTION, via: 'follow-up', threadId: r.thread.id, at: at(18, 35, 41) })
  return { file: q.file, id: r.thread.id, msg: q.message.id }
}
/** The task's write at 18:37:29: the same decision again, with its line, before any answer. */
const againPatch = { state: 'needs' as const, decision: 'same' as const, since_you_wrote: 'I explained each of your four questions in plain words.', reply: DECISION, options: OPTIONS, ...KIND, title: 'Send the planting drafts for review (four left)?' }
const get = (file: ThreadsFile, id: string) => file.threads.find((t) => t.id === id)!

/** His words when the decision came back at him (2026-12-22), and how he decides one himself, escaped: "approved, I will click it in the review page". */
const HIS_CONFUSION = "Damn so confusing, so he acutally see my quesiton of ask for explination, but he still don't abnswer and put it back, I don't get it why this make no sens,e even if walnut show answer first"
const HIS_YES = '\u6279\u51c6\uff0c\u6211\u53bb\u8bc4\u5ba1\u9875\u9762\u70b9'
/** Escaped: "show me the options again". */
const SHOW_AGAIN = '\u518d\u7ed9\u6211\u770b\u9009\u9879'

/** He writes on the card at `t`. */
const says = (file: ThreadsFile, id: string, text: string, t: string) => { const q = fileMessage(file, { text, via: 'follow-up', threadId: id, at: t }); return { file: releaseHeldAsks(q.file, t), msg: q.message.id } }
/** The turn's reply, filed under his message at the turn's end (thread-answers.ts). */
const answer = (file: ThreadsFile, msg: string, t: string, text = ANSWER) => releaseHeldAsks(setAnswers(file, new Map([[msg, { text, at: t }]])).file, t)
const write = (file: ThreadsFile, id: string, patch: Parameters<typeof updateThread>[2], t: string, opts?: Parameters<typeof updateThread>[6]) => releaseHeldAsks(updateThread(file, id, patch, TASK, t, undefined, opts).file, t)

describe('threads_answer_before_ask on', () => {
  beforeEach(() => setAnswerBeforeAsk(true))
  afterEach(() => setAnswerBeforeAsk(false))

  it.each([['his question', HIS_QUESTION], ['his confusion', HIS_CONFUSION], ['a "later"', 'let me think about it']])('%s sets the decision aside: no choices, still his to decide', (_n, words) => {
    const r = openThread(emptyThreads('garden-7'), { title: 'Send the planting drafts for review?', text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(17, 22))
    const q = says(r.file, r.thread.id, words, at(18, 35, 41))
    const t = get(q.file, r.thread.id)
    expect(t.state).toBe('working')
    expect(t.options).toBeUndefined()
    expect(t.askAfterAnswer).toMatchObject({ own: true, for: q.msg, patch: { state: 'needs', reply: r.thread.reply, options: r.thread.options } })
    expect(waitsOnHisDecision(t)).toBe(true)
    expect(owedRefusal(t, 'closed')?.message).toContain('waits on his decision')
  })

  it('the decision asked again before his question has its answer is accepted and set aside, time never brings it back, and with his answer it is before him', () => {
    const { file, id, msg } = asked()
    let f = write(file, id, againPatch, at(18, 37, 29))
    expect(get(f, id)).toMatchObject({ state: 'working', title: 'Send the planting drafts for review (four left)?' })
    expect(get(f, id).options).toBeUndefined()
    expect(owedQuestions(get(f, id)).map((q) => q.id)).toEqual([msg])
    f = answer(f, msg, at(18, 54, 34))
    f = write(f, id, { state: 'answered', reply: ANSWER }, at(18, 54, 40))
    f = releaseHeldAsks(f, new Date(Date.UTC(2027, 1, 22)).toISOString())
    expect(get(f, id).state).toBe('answered')
    expect(get(f, id).askAfterAnswer).toBeDefined()
    // 2026-12-23: he read "please decide" under a full answer, and no buttons.
    f = write(f, id, { ...againPatch, reply: `${DECISION} Still all five.` }, at(18, 55))
    expect(get(f, id).state).toBe('needs')
    expect(get(f, id).options?.map((o) => o.label)).toEqual(OPTIONS.map((o) => o.label))
    expect(get(f, id).askAfterAnswer).toBeUndefined()
  })

  it('the note on other open asks names no call that would be refused', () => {
    expect(otherAsksWords('th-new', [{ id: 'th-a', kind: 'thread', title: 'Send the drafts?', aside: true }])).not.toContain('supersedes')
    expect(otherAsksWords('th-new', [{ id: 'th-a', kind: 'thread', title: 'Send the drafts?', aside: true }, { id: 'th-b', kind: 'thread', title: 'Rent the van?' }])).toContain('"supersedes":["th-b"]')
  })

  it('the answer that says it still waits on him is written, and a thanks alone brings nothing back', () => {
    const { file, id, msg } = asked()
    let f = write(answer(file, msg, at(18, 54)), id, { state: 'answered', reply: `${ANSWER} Do you want to send them? It still waits on your decision.` }, at(18, 54, 10))
    expect(get(f, id).state).toBe('answered')
    f = says(f, id, 'ok thanks', at(18, 56)).file
    expect(get(f, id).state).not.toBe('needs')
    expect(get(f, id).askAfterAnswer).toBeDefined()
    expect(get(write(f, id, againPatch, at(18, 57)), id).state).toBe('needs')
  })

  it('he asks for the choices: Walnut puts the decision back, buttons and all, once that message has its answer', () => {
    const { file, id, msg } = asked()
    let f = write(answer(file, msg, at(18, 54)), id, { state: 'answered', reply: ANSWER }, at(18, 54, 10))
    const again = says(f, id, SHOW_AGAIN, at(19, 0))
    expect(wantsChoices(get(again.file, id))).toBe(true)
    expect(get(again.file, id).state).toBe('working')
    f = answer(again.file, again.msg, at(19, 1), 'Here they are.')
    const t = get(f, id)
    expect(t).toMatchObject({ state: 'needs', needsAt: at(19, 1), reply: DECISION })
    expect(t.options?.map((o) => o.label)).toEqual(OPTIONS.map((o) => o.label))
    expect(t.askAfterAnswer).toBeUndefined()
    // A new question on it sets it aside again.
    expect(get(says(f, id, HIS_CONFUSION, at(19, 5)).file, id)).toMatchObject({ state: 'working', askAfterAnswer: { own: true } })
  })

  it('he asks for the choices: the node\'s own write goes up at once, with no line on his message asked', () => {
    const { file, id, msg } = asked()
    const again = says(answer(file, msg, at(18, 54)), id, 'show me the options again', at(19, 0))
    const { since_you_wrote: _s, ...bare } = againPatch
    const t = get(write(again.file, id, bare, at(19, 1)), id)
    expect(t.state).toBe('needs')
    expect(t.options).toHaveLength(3)
    expect(t.askAfterAnswer).toBeUndefined()
  })

  it('he decides in his own words: nothing is asked any more; the same words on the card itself set nothing aside', () => {
    const { file, id, msg } = asked()
    const yes = says(answer(file, msg, at(18, 54)), id, HIS_YES, at(19, 0))
    expect(get(yes.file, id)).toMatchObject({ state: 'working' })
    expect(get(yes.file, id).askAfterAnswer).toBeUndefined()
    expect(waitsOnHisDecision(get(yes.file, id))).toBe(false)
    const r = openThread(emptyThreads('garden-7'), { title: 'Send the planting drafts for review?', text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(17, 22))
    for (const words of [HIS_YES, 'Send four']) expect(get(says(r.file, r.thread.id, words, at(18, 0)).file, r.thread.id).askAfterAnswer).toBeUndefined()
    // Asking for the choices on the card that shows them: gone while the node answers, back with its answer.
    const show = says(r.file, r.thread.id, 'what are my options?', at(18, 0))
    expect(get(answer(show.file, show.msg, at(18, 1), 'These three.'), r.thread.id)).toMatchObject({ state: 'needs', reply: DECISION })
  })

  it('an instruction lets the node ask again; a question of his still open before it does not, until it is answered', () => {
    const { file, id, msg } = asked()
    const told = says(file, id, 'Change the first draft to plain words and ask me then', at(18, 40))
    expect(get(write(told.file, id, againPatch, at(18, 41)), id).state).toBe('working')
    const f = answer(answer(told.file, msg, at(18, 54)), told.msg, at(18, 54, 1))
    expect(get(write(f, id, againPatch, at(18, 55)), id).state).toBe('needs')
  })

  it('a card line with his answer above it shows the answer, and its decision with its buttons', () => {
    const { file, id } = asked()
    const { since_you_wrote: _s, ...bare } = againPatch
    const t = get(write(file, id, { ...bare, ask: 'Send the planting drafts?', reply: ANSWER, reply_is: 'reply' }, at(18, 54), { author: true, answered: true }), id)
    expect(t).toMatchObject({ state: 'needs', ask: 'Send the planting drafts?', reply: ANSWER })
    expect(t.options?.map((o) => o.label)).toEqual(OPTIONS.map((o) => o.label))
  })

  it('he types one of its choices: decided, and the node acts on it', () => {
    const { file, id, msg } = asked()
    const yes = says(answer(file, msg, at(18, 54)), id, 'Send four', at(19, 0))
    expect(get(yes.file, id).askAfterAnswer).toBeUndefined()
  })

  it('his thanks for the answer lets nobody close it; his own words, or the node saying why it is over, end it', () => {
    const { file, id, msg } = asked()
    const f = says(write(answer(file, msg, at(18, 54)), id, { state: 'answered', reply: ANSWER }, at(18, 54, 10)), id, 'ok thanks', at(18, 56)).file
    expect(() => updateThread(f, id, { close: 'acked' }, TASK, at(18, 57))).toThrow(/waits on his decision.*"ask":""/)
    const over = write(f, id, { ask: '', state: 'answered', reply: 'The neighbour moved away, so nothing is sent.' }, at(18, 58))
    expect(get(over, id).askAfterAnswer).toBeUndefined()
    // His Acknowledge of the answer keeps it open, undecided.
    expect(ackOutcome(get(f, id), new Map())).toMatchObject({ outcome: 'waiting', waits: { undecided: true } })
  })

  it('the same decision on another card meets it: named as open, never replaced while he asks', () => {
    const { file, id } = asked()
    expect(ownNeedsThreads(file, 'garden-7')).toMatchObject([{ id, aside: true }])
    const [held] = ownNeedsThreads(file, 'garden-7')
    expect(otherAsksRefusal([held!], {}, held!.asks!)).toContain('never asked on another card')
    expect(otherAsksWords('th-new000001', [held!])).toContain('set aside while he asks about it')
    expect(openOn('garden-7', file.threads)).toHaveLength(1)
    expect(namedVerdict(get(file, id), 'garden-7', { own: true, below: false, node: 'garden-7' })).toEqual({ verdict: 'refuse', why: 'aside' })
    // The other asks named by a write on the card itself bring it back neither.
    expect(updateThread(file, id, { ...againPatch, supersedes: ['th-0000aaaa'] }, TASK, at(18, 37)).thread.state).toBe('working')
  })

  it('another card asking the same decision, merged under it, brings no buttons back', () => {
    const { file, id } = asked()
    const twin = openThread(file, { title: 'Send the planting drafts to the neighbour?', text: DECISION, reply: DECISION, from: 'node', ...KIND, options: OPTIONS }, TASK, at(18, 36))
    const into = releaseHeldAsks(mergeThreads(twin.file, twin.thread.id, id, TASK, at(18, 37), { sameDecision: true }).file, at(18, 37))
    expect(get(into, id).state).not.toBe('needs')
    expect(get(into, id).options).toBeUndefined()
    expect(get(into, id).askAfterAnswer).toBeDefined()
  })

  it('a new card that replaces it, once he told the node to change it, takes it off', () => {
    const { file, id, msg } = asked()
    const told = says(answer(file, msg, at(18, 54)), id, 'Change the first draft to plain words and ask me then', at(18, 56))
    expect(namedVerdict(get(told.file, id), 'garden-7', { own: true, below: false, node: 'garden-7' }).verdict).not.toBe('nothing')
    const done = closeReplaced(answer(told.file, told.msg, at(18, 57)), id, 'Asked on the new card now.', TASK, at(18, 58))
    expect(['closed', 'held']).toContain(done.out)
    // Stepped aside instead while something on it is still his: what it held goes too (applySupersedes).
    const aside = write(told.file, id, { state: 'pending', reply: 'Asked on the new card now.', ask: '' }, at(18, 58))
    expect(get(aside, id).askAfterAnswer).toBeUndefined()
  })

  it('a move or a merge carries it', () => {
    const { file, id } = asked()
    const held = write(file, id, againPatch, at(18, 37, 29))
    const moved = moveThreadIn(emptyThreads('garden-8'), get(held, id), { task: 'garden-7', title: 'Garden' }, 'task:garden-7', at(18, 40))
    expect(moved.thread.askAfterAnswer).toMatchObject({ own: true, patch: { state: 'needs', reply: DECISION } })
    expect(moved.thread.askAfterAnswer?.patch.options).toHaveLength(3)
    const other = fileMessage(held, { text: 'Tell me when the drafts are printed', via: 'chat', at: at(18, 41) })
    // Under one that asks him nothing it stays with the card it is on, as one in needs does; were it to go, it goes whole.
    let into: ThreadsFile
    try { into = mergeThreads(other.file, id, other.thread.id, 'human', at(18, 42), { sameDecision: true }).file } catch (e) { expect(String(e)).toMatch(new RegExp(id)); return }
    expect(get(into, other.thread.id).askAfterAnswer).toMatchObject({ own: true })
  })

  it('the task\'s own status ask for it stays the card\'s, in other words too; another decision does not', () => {
    setReplyTag(true)
    try {
      const { file, id } = asked()
      const f = write(file, id, { ...againPatch, ask: 'Raised bed or planting straight in the ground for the tomatoes?', reply: `${againPatch.reply} Once you pick, I order the boards or dig the bed.`, options: [{ label: 'Raised bed' }, { label: 'In the ground' }] }, at(18, 37))
      expect(needsThreadOf(f.threads, { ask: 'Raised bed or planting straight in the ground, for the tomatoes?', options: ['Raised bed', 'In the ground'] })?.id).toBe(id)
      // Reworded only, or another matter with the same choices: never taken for it.
      expect(needsThreadOf(f.threads, { ask: 'Where should the beans go?', options: ['Raised bed', 'In the ground'] })).toBeNull()
      expect(needsThreadOf(f.threads, { ask: 'Buy the bigger water tank this month?' })).toBeNull()
      // The turn-end status question names it as set aside, never as one that asks him.
      expect(asideOnThreads({ threads_on: true }, f.threads)).toMatchObject([{ thread: id }])
      expect(askedOnThreads({ threads_on: true }, f.threads)).toEqual([])
      expect(asidePart(asideOnThreads({ threads_on: true }, f.threads))).toContain('still his to decide')
    } finally { setReplyTag(false) }
  })

  it('one that cannot be written is kept and tried again', () => {
    const { file, id, msg } = asked()
    const held = write(file, id, againPatch, at(18, 37, 29))
    // A patch no write takes (a choice with no words): kept, marked once, never written.
    const broken: ThreadsFile = { ...held, threads: held.threads.map((t) => (t.id === id ? { ...t, askAfterAnswer: { ...t.askAfterAnswer!, patch: { ...t.askAfterAnswer!.patch, options: [{ label: '' }] } } } : t)) }
    const again = says(answer(broken, msg, at(18, 54)), id, SHOW_AGAIN, at(19, 0))
    const once = answer(again.file, again.msg, at(19, 1), 'Here they are.')
    expect(get(once, id).state).not.toBe('needs')
    expect(get(once, id).askAfterAnswer?.failedAt).toBe(at(19, 1))
    expect(releaseHeldAsks(once, at(19, 2))).toBe(once)
  })

  it('before the switch is read from a real config, nothing held is written for it being off', () => {
    const { file, id } = asked()
    const held = updateThread(file, id, againPatch, TASK, at(18, 37, 29)).file
    _forgetAnswerBeforeAskForTesting()
    expect(releaseHeldAsks(held, at(18, 38))).toBe(held)
    expect(get(held, id).askAfterAnswer).toBeDefined()
  })

  it('holding words or a progress update let no decision through, and bring none back when he asked for the choices', () => {
    const { file, id, msg } = asked()
    const again = says(answer(write(file, id, againPatch, at(18, 37)), msg, at(18, 54)), id, SHOW_AGAIN, at(19, 0))
    const holding = releaseHeldAsks(setAnswers(again.file, new Map([[again.msg, { text: 'Looking into it now.', at: at(19, 1), part: true, interim: true }]])).file, at(19, 1))
    expect(get(holding, id).state).not.toBe('needs')
    const PROGRESS = 'Still checking the pump drafts, numbers in ten minutes.'
    const f = write(file, id, { state: 'working', reply: PROGRESS }, at(18, 36), { line: true })
    expect(get(write(f, id, againPatch, at(18, 37, 29)), id).state).toBe('working')
  })

  it('answered as the card\'s summary alone after he asked for the choices: that summary is filed under his message, then the decision is back', () => {
    const { file, id, msg } = asked()
    const again = says(answer(file, msg, at(18, 54)), id, SHOW_AGAIN, at(19, 0))
    const bare = updateThread(again.file, id, { state: 'answered', reply: 'The same three choices stand.' }, TASK, at(19, 1), undefined, { line: true }).file
    expect(get(releaseHeldAsks(bare, at(19, 1, 2)), id).state).toBe('answered')
    const back = get(releaseHeldAsks(bare, at(19, 2, 5)), id)
    expect(back).toMatchObject({ state: 'needs', reply: DECISION })
    expect(back.messages.find((m) => m.id === again.msg)?.answer?.text).toBe('The same three choices stand.')
  })

  it('a closed card drops what it held', () => {
    const { file, id } = asked()
    const held = updateThread(file, id, againPatch, TASK, at(18, 37, 29)).file
    const closed = updateThread(held, id, { close: 'dropped' }, 'human', at(18, 40)).file
    const c = get(releaseHeldAsks(closed, at(18, 40, 1)), id)
    expect(c.askAfterAnswer).toBeUndefined()
    expect(c.state).not.toBe('needs')
  })

  it('asked again with something its checks refuse: nothing goes back to the node to fix, the one set aside stays', () => {
    const { file, id } = asked()
    const f = write(file, id, { state: 'needs', reply: 'Which one?', title: 'Five planting drafts' }, at(18, 37))
    expect(get(f, id)).toMatchObject({ state: 'working', title: 'Five planting drafts', askAfterAnswer: { own: true, patch: { reply: DECISION } } })
    // Called new, it waits for his answer all the same: never in front of him over his question.
    expect(updateThread(file, id, { ...againPatch, decision: 'new' }, TASK, at(18, 37)).thread.state).toBe('working')
  })

  it('only a return after his words waits: a first ask and his own write go as sent', () => {
    // A thread his request opened: the node's first ask is its answer to him.
    const filed = fileMessage(emptyThreads('garden-7'), { text: 'Turn the sprinkler back on', via: 'chat', at: at(9, 0) })
    const first = updateThread(filed.file, filed.thread.id, { state: 'needs', reply: 'Run it with the shared garden key? I recommend yes.', options: [{ label: 'Run it', recommended: true }, { label: 'Leave it off' }], ...KIND }, TASK, at(9, 1))
    expect(first.thread.state).toBe('needs')
    const { file, id, msg } = asked()
    expect(askWaitsOn(get(file, id), againPatch, 'human', true)).toBeNull()
    expect(askWaitsOn(get(file, id), againPatch, TASK, true)?.id).toBe(msg)
  })

  it('a decision split keeps the card\'s words with the decision and lands the rest', () => {
    const { decision, rest } = splitDecision({ ...againPatch, description: 'Five drafts', tasks: ['garden-7'] })
    expect(Object.keys(decision).sort()).toEqual(['decision', 'options', 'reply', 'since_you_wrote', 'state', 'user_kind', 'user_kind_why'])
    expect(Object.keys(rest).sort()).toEqual(['description', 'tasks', 'title'])
  })
})

describe('threads_answer_before_ask off', () => {
  it('the write lands at once, with or without the line on his message, and nothing is held', () => {
    setAnswerBeforeAsk(false)
    const { file, id } = asked()
    const { since_you_wrote: _s, ...noLine } = againPatch
    expect(updateThread(file, id, noLine, TASK, at(18, 37)).thread.state).toBe('needs')
    const t = updateThread(file, id, againPatch, TASK, at(18, 37, 29)).thread
    expect(t.state).toBe('needs')
    expect(t.askAfterAnswer).toBeUndefined()
  })

  it('a decision set aside while it was on is back at once when it goes off', () => {
    setAnswerBeforeAsk(true)
    const { file, id } = asked()
    const held = updateThread(file, id, againPatch, TASK, at(18, 37, 29)).file
    setAnswerBeforeAsk(false)
    // The node's own rewrite of it, and the card's own.
    for (const f of [held, file]) expect(get(releaseHeldAsks(f, at(18, 38)), id)).toMatchObject({ state: 'needs', reply: expect.stringContaining(DECISION) })
  })
})

// Class guard: the hold sits in updateThread, so every door through it is held; only a write that
// must see the card as sent (the store's dry runs of a needs write, Walnut's own release) skips it.
describe('only the known doors write a needs card as sent', () => {
  it('asSent: true appears nowhere else in src', () => {
    const SRC = path.resolve(__dirname, '../../../src')
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
    })
    const uses = files(SRC).flatMap((f) => (fs.readFileSync(f, 'utf8').match(/asSent: true/g) ?? []).map(() => path.relative(SRC, f).split(path.sep).join('/')))
    expect(uses.sort()).toEqual(['core/org/thread-held-ask-release.ts', 'core/org/threads-model.ts', 'core/org/threads-model.ts', 'core/org/threads-model.ts', 'core/org/threads-store.ts', 'core/org/threads-store.ts'])
  })
})
