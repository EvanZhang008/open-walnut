/**
 * A reply that only hands his request on is no answer to it (threads_reply_is_card,
 * src/core/org/thread-handed-on.ts): every door that files an answer under a message of his, with a
 * turn that handed the thread on and with a plain answer turn. Decided by what the turn did (the
 * thread's state, a hand-off noted between his message and the reply), never by the reply's words.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileAnswer, fileMessage, mergeThreads, setAnswers, updateThread, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { handOffHold, holdsHandOff, noteHandedOn, resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { markAnswered } from '../../../src/core/org/thread-answered-check.js'
import { isQuestionThread, setEachQuestion } from '../../../src/core/org/thread-question.js'
import { cardRefusal } from '../../../src/core/org/thread-audit-merge.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { heldOpen, waitsForAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'lead-1'
const BY = `task:${NODE}` as const
const WORKER = 'task-fence-1'
const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); setEachQuestion(false); resetHandedOn() })

const HANDOFF = 'I gave this to the fence task; it will report back.'
const RESULT = 'The fence is two metres of welded mesh; the posts go in on Monday.'
const whole = (text: string, min: number): ThreadAnswer => ({ text, at: at(min), sid: 'S1', host: '__local__' })
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

/** His question at 1 on the lead's node; the thread in `state`, listing `tasks`. */
function asked(state: OrgThread['state'] = 'working', tasks?: string[]): { f: ThreadsFile; id: string; q: string } {
  inForce(true)
  const f0 = fileMessage(emptyThreads(NODE), { text: 'why is the orchard fence still not up?', via: 'chat', sid: 'S1', at: at(1) }).file
  const t = f0.threads[0]
  const f = { ...f0, threads: [{ ...t, state, ...(tasks ? { tasks } : {}) }] }
  return { f, id: t.id, q: t.messages[0].id }
}
const fileWhole = (f: ThreadsFile, q: string, a: ThreadAnswer, opts: { replace?: boolean } = {}) => setAnswers(f, new Map([[q, a]]), opts).file
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' })).file

describe('the rule (pure)', () => {
  it('a hand-off is read from the state or the turn, never from the words; a real part and a letter never', () => {
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, { text: '' } as ThreadAnswer, undefined)).toBe(true)
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'new' }, { via: 'chat' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'answered' }, { via: 'chat' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(false)
    // Answered by a line after the hand-off (the status answer's reading of it): still a hand-off.
    expect(holdsHandOff({ state: 'answered', lineState: '2026-12-03T09:04:00.000Z' }, { via: 'chat' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'answered', lineState: '2026-12-03T09:04:00.000Z' }, { via: 'chat' }, { text: '' } as ThreadAnswer, undefined)).toBe(false)
    expect(holdsHandOff({ state: 'needs' }, { via: 'chat' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, { text: '' } as ThreadAnswer, undefined)).toBe(false)
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, { text: '', part: true } as ThreadAnswer, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, { text: '', part: true, interim: true } as ThreadAnswer, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'pending' }, { via: 'letter' }, { text: '' } as ThreadAnswer, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, { text: '', from: 'letter' } as ThreadAnswer, [WORKER])).toBe(false)
  })

  it('a hand-off before his message, or after the reply, is not the turn that answered him', () => {
    const { f, id, q } = asked()
    const m = thread(f, id).messages[0]
    noteHandedOn(NODE, id, [WORKER], at(0))
    noteHandedOn(NODE, id, ['task-late'], at(9))
    expect(handOffHold(NODE, thread(f, id), m, whole(HANDOFF, 3))).toEqual(whole(HANDOFF, 3))
    expect(q).toBe(m.id)
  })
})

describe('door 1: the chat read files the whole reply (thread-answers.ts, setAnswers)', () => {
  it('hand-off turn (a task got the thread after his message): holding words, with whom', () => {
    const { f, id, q } = asked('working')
    noteHandedOn(NODE, id, [WORKER], at(2))
    const a = thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0].answer!
    expect(a).toMatchObject({ text: HANDOFF, interim: true, handedTo: [WORKER] })
    expect(a.part).toBeUndefined()
  })

  it('hand-off turn (the node set it pending): holding words, with the thread\'s own tasks', () => {
    const { f, id, q } = asked('pending', [WORKER])
    expect(thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0].answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })

  it('plain answer turn: the answer, as before', () => {
    const { f, id, q } = asked('working')
    expect(thread(fileWhole(f, q, whole(RESULT, 3)), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })

  it('a hand-off, then the node answered the thread in the same turn: the answer, as before', () => {
    const { f, id, q } = asked('answered')
    noteHandedOn(NODE, id, [WORKER], at(2))
    expect(thread(fileWhole(f, q, whole(RESULT, 3)), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })

  it('a hand-off\'s words give way only to words that may fill them (fileAnswer\'s rule)', () => {
    const { f, id, q } = asked('pending', [WORKER])
    const m = thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0]
    const part: ThreadAnswer = { text: RESULT, at: at(12), part: true }
    expect(fileAnswer(m, part, { fillsHeld: false }).answer?.text).toBe(HANDOFF)
    expect(fileAnswer(m, whole(RESULT, 12), { replace: true, fillsHeld: false }).answer?.text).toBe(HANDOFF)
    expect(fileAnswer(m, part, { fillsHeld: true }).answer?.text).toBe(RESULT)
  })

  it('the chat\'s next whole reply never takes a hand-off\'s place', () => {
    const { f, id, q } = asked('pending', [WORKER])
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const again = fileWhole({ ...held, threads: held.threads.map((t) => ({ ...t, state: 'working' as const })) }, q, whole(RESULT, 20))
    expect(thread(again, id).messages[0].answer?.text).toBe(HANDOFF)
  })
})

describe('door 2: a reply\'s part at the turn\'s end (reply-part-answers.ts)', () => {
  it('a working line in a hand-off turn: holding words, with whom', () => {
    const { f, id } = asked('working')
    noteHandedOn(NODE, id, [WORKER], at(2))
    const a = thread(fileParts(f, `${HANDOFF}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) }), id).messages[0].answer!
    expect(a).toMatchObject({ text: HANDOFF, part: true, interim: true, handedTo: [WORKER] })
  })

  it('an answered line in a hand-off turn: the node\'s real answer, untouched', () => {
    const { f, id } = asked('working')
    noteHandedOn(NODE, id, [WORKER], at(2))
    const a = thread(fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(0), upTo: at(3) }), id).messages[0].answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  })

  it('a working line in a plain turn: holding words with no hand-off mark, as before', () => {
    const { f, id } = asked('working')
    const a = thread(fileParts(f, `Looking at it.\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) }), id).messages[0].answer!
    expect(a.interim).toBe(true)
    expect(a.handedTo).toBeUndefined()
  })

  it('the result ends it: a later answered line, in a turn he did not start, fills the hand-off', () => {
    const { f, id, q } = asked('pending', [WORKER])
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const done = fileParts(held, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(10), upTo: at(12) })
    const a = thread(done, id).messages[0].answer!
    expect(a).toMatchObject({ text: RESULT, part: true })
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  })
})

describe('door 3: the answered check (thread-answered-check.ts answerOne)', () => {
  it('a hand-off turn: nothing is marked answered', () => {
    const { f, id } = asked('working')
    noteHandedOn(NODE, id, [WORKER], at(2))
    expect(markAnswered(f, id, whole(HANDOFF, 3), at(4), at(0)).out).toBe(false)
  })

  it('a plain answer turn: marked answered, as before', () => {
    const { f, id } = asked('working')
    const r = markAnswered(f, id, whole(RESULT, 3), at(4), at(0))
    expect(r.out).toBe(true)
    expect(thread(r.file, id).messages[0].answer).toMatchObject({ text: RESULT, judged: true })
  })
})

describe('door 4 and 5: a summary that answers the thread (threads-model.ts updateThread)', () => {
  const heldPending = () => {
    const { f, id, q } = asked('pending', [WORKER])
    return { f: fileWhole(f, q, whole(HANDOFF, 3)), id }
  }

  it('the node\'s own thread_update with its result fills the hand-off', () => {
    const { f, id } = heldPending()
    const a = thread(updateThread(f, id, { state: 'answered', reply: RESULT }, BY, at(15)).file, id).messages[0].answer!
    expect(a).toMatchObject({ text: RESULT, part: true })
    expect(a.handedTo).toBeUndefined()
  })

  it('a status line of the hand-off\'s own turn never fills it; one of a later turn does', () => {
    const { f, id } = heldPending()
    const sameTurn = updateThread(f, id, { state: 'answered', reply: 'The fence task is on it.', line_since: at(0) }, BY, at(4), undefined, { line: true }).file
    expect(thread(sameTurn, id).messages[0].answer).toMatchObject({ text: HANDOFF, interim: true })
    const unknown = updateThread(f, id, { state: 'answered', reply: 'The fence task is on it.' }, BY, at(4), undefined, { line: true }).file
    expect(thread(unknown, id).messages[0].answer?.text).toBe(HANDOFF)
    const later = updateThread(f, id, { state: 'answered', reply: RESULT, line_since: at(10) }, BY, at(12), undefined, { line: true }).file
    expect(thread(later, id).messages[0].answer).toMatchObject({ text: RESULT, part: true })
    expect(JSON.stringify(thread(later, id))).not.toContain('line_since')
  })

  it('a status line still fills holding words that are no hand-off, as before', () => {
    const { f, id } = asked('working')
    const held = fileParts(f, `Looking at it.\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) })
    const r = updateThread(held, id, { state: 'answered', reply: RESULT }, BY, at(5), undefined, { line: true }).file
    expect(thread(r, id).messages[0].answer?.text).toBe(RESULT)
  })
})

describe('door 6: a merge carries the holding words and who has it', () => {
  it('the moved message keeps interim and handedTo', () => {
    const { f, id, q } = asked('pending', [WORKER])
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const two = fileMessage(held, { text: 'Separately: the gate hinges?', via: 'chat', sid: 'S1', at: at(5) }).file
    const other = two.threads.find((t) => t.id !== id)!
    const merged = mergeThreads(two, id, other.id, BY, at(6)).thread
    expect(merged.messages.find((m) => m.id === q)!.answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })
})

describe('the incident\'s shape: a new ask on a lead, a hand-off reply', () => {
  it('his question still waits, the card names who has it, and Walnut\'s merge refuses it as his_question', () => {
    setEachQuestion(true)
    const { f, id, q } = asked('working')
    noteHandedOn(NODE, id, [WORKER], at(2))
    let file = fileWhole(f, q, whole(HANDOFF, 3))
    // The node set it pending: the brief's shape.
    file = updateThread(file, id, { state: 'pending' }, BY, at(4)).file
    let t = thread(file, id)
    expect(waitsForAnswer(t, t.messages[0])).toBe(true)
    expect(isQuestionThread(t)).toBe(true)
    expect(cardRefusal(t, Date.parse(at(5)))).toBe('his_question')
    // What production did next: the status line of that turn wrote answered, with the task's progress.
    file = updateThread(file, id, { state: 'answered', reply: 'The fence task is changing three things.', line_since: at(0) }, BY, at(5), undefined, { line: true }).file
    t = thread(file, id)
    expect(t.state).toBe('answered')
    expect(heldOpen(t, t.messages[0])).toBe(true)
    expect(isQuestionThread(t)).toBe(true)
    expect(cardRefusal(t, Date.parse(at(6)))).toBe('his_question')
    // The card keeps his question waiting, with the hand-off's mark.
    const view = cardView(t, undefined, { reply: true })
    expect(view.waiting.flatMap((x) => x.messages.map((m) => m.id))).toEqual([q])
    expect(view.waiting[0].answer?.handedTo).toEqual([WORKER])
  })

  it('a plain answer: no longer his question waiting, as before', () => {
    setEachQuestion(true)
    const { f, id, q } = asked('working')
    const file = updateThread(fileWhole(f, q, whole(RESULT, 3)), id, { state: 'answered' }, BY, at(4)).file
    expect(isQuestionThread(thread(file, id))).toBe(false)
    expect(cardRefusal(thread(file, id), Date.parse(at(5)))).toBeNull()
  })
})

describe('switch off: nothing changes', () => {
  it('stored bytes are the given answer, and the card reads as before', () => {
    const { f, id, q } = asked('pending', [WORKER])
    inForce(false)
    noteHandedOn(NODE, id, [WORKER], at(2))
    const file = fileWhole(f, q, whole(HANDOFF, 3))
    expect(JSON.stringify(thread(file, id).messages[0].answer)).toBe(JSON.stringify(whole(HANDOFF, 3)))
    expect(cardView(thread(file, id)).waiting).toEqual([])
    const parts = fileParts(f, `${HANDOFF}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) })
    expect(JSON.stringify(parts)).not.toContain('handedTo')
  })
})
