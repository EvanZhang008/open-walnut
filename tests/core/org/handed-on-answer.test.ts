/**
 * A reply that only hands his request on is no answer to it (threads_reply_is_card,
 * src/core/org/thread-handed-on.ts): every door that files an answer under a message of his, with a
 * turn that handed the thread on and with a plain answer turn. Decided by what the turn did (a
 * hand-off noted under his waiting message), never by the reply's words. The review's repros R1 to
 * R5 are kept here, R1 to R4 showing the right behaviour and R5 pinned as accepted.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { emptyThreads, fileAnswer, fileMessage, mergeThreads, moveThreadIn, moveThreadOut, normalizeThreads, setAnswers, splitThreadMessage, updateThread, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { byMessage, heldBackAnswers, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { handedByWrite, handedOnFor, handOffHold, holdsHandOff, noteHandedOn, resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { markAnswered, markAnsweredGroup } from '../../../src/core/org/thread-answered-check.js'
import { cardLines } from '../../../src/core/org/reply-card.js'
import { carrierOf, withCarriers } from '../../../src/core/org/reply-card-merged.js'
import { isQuestionThread, setEachQuestion } from '../../../src/core/org/thread-question.js'
import { cardRefusal } from '../../../src/core/org/thread-audit-merge.js'
import { cardView, overdueLine, REPLY_DUE_MS, threadOverdue } from '../../../src/core/org/thread-view.js'
import { handedWorkOf } from '../../../src/core/org/thread-at-work.js'
import { heldOpen, waitsForAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { cardOpenLine, cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'lead-1'
const BY = `task:${NODE}` as const
const WORKER = 'task-fence-1'
const at = (min: number, s = 0) => new Date(Date.UTC(2026, 11, 3, 9, min, s)).toISOString()
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); setEachQuestion(false); resetHandedOn() })

const HANDOFF = 'I gave this to the fence task; it will report back.'
const RESULT = 'The fence is two metres of welded mesh; the posts go in on Monday.'
const whole = (text: string, min: number, s = 0): ThreadAnswer => ({ text, at: at(min, s), sid: 'S1', host: '__local__' })
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const msg = (f: ThreadsFile, id: string) => f.threads.flatMap((t) => t.messages).find((m) => m.id === id)!

/** His question at 1 on the lead's node; the thread in `state`, listing `tasks`. */
function asked(state: OrgThread['state'] = 'working', tasks?: string[]): { f: ThreadsFile; id: string; q: string } {
  inForce(true)
  const f0 = fileMessage(emptyThreads(NODE), { text: 'why is the orchard fence still not up?', via: 'chat', sid: 'S1', at: at(1) }).file
  const t = f0.threads[0]
  const f = { ...f0, threads: [{ ...t, state, ...(tasks ? { tasks } : {}) }] }
  return { f, id: t.id, q: t.messages[0].id }
}
/** The node handed the thread on at `min` (a task op naming it, or its own thread_update). */
const handOff = (f: ThreadsFile, id: string, min: number, tasks = [WORKER]) => noteHandedOn(thread(f, id), tasks, at(min))
const fileWhole = (f: ThreadsFile, q: string, a: ThreadAnswer, opts: { replace?: boolean; upTo?: string } = {}) => setAnswers(f, new Map([[q, a]]), opts).file
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' }), { upTo: turn.upTo }).file

describe('the rule (pure)', () => {
  it('a hand-off is read from a note only, never from the state or the words; a part and a letter never', () => {
    const A = { text: '' } as ThreadAnswer
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, A, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'new' }, { via: 'chat' }, A, [WORKER])).toBe(true)
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, A, [])).toBe(true)
    // S1: pending alone (his Acknowledge, a snooze, Walnut's park) is no hand-off.
    expect(holdsHandOff({ state: 'pending' }, { via: 'chat' }, A, undefined)).toBe(false)
    expect(holdsHandOff({ state: 'answered' }, { via: 'chat' }, A, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'needs' }, { via: 'chat' }, A, [WORKER])).toBe(false)
    // Answered by a line after the hand-off (the status answer's reading of it): still a hand-off.
    expect(holdsHandOff({ state: 'answered', lineState: at(4) }, { via: 'chat' }, A, [WORKER])).toBe(true)
    // R4: a line's part is the line's word, held or not by its own state.
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, { text: '', part: true } as ThreadAnswer, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, { text: '', part: true, interim: true } as ThreadAnswer, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'working' }, { via: 'letter' }, A, [WORKER])).toBe(false)
    expect(holdsHandOff({ state: 'working' }, { via: 'chat' }, { text: '', from: 'letter' } as ThreadAnswer, [WORKER])).toBe(false)
  })

  it('what the node\'s own thread_update gave away: tasks added or named anew, or the thread set pending', () => {
    expect(handedByWrite({ tasks: ['a'] }, { add_tasks: ['a'] }, { tasks: ['a'] })).toEqual(['a'])
    expect(handedByWrite({ tasks: ['a'] }, { tasks: ['a', 'b'] }, { tasks: ['a', 'b'] })).toEqual(['b'])
    expect(handedByWrite({ tasks: ['a'] }, { tasks: ['a'] }, { tasks: ['a'] })).toBeNull()
    expect(handedByWrite({ tasks: ['a'] }, { state: 'pending' }, { tasks: ['a'] })).toEqual(['a'])
    expect(handedByWrite(undefined, { state: 'pending' }, {})).toEqual([])
    expect(handedByWrite({}, { state: 'working', reply: 'x' } as never, {})).toBeNull()
  })

  it('a note covers only the messages of his waiting then, one note per hand-off (N2)', () => {
    const { f, id, q } = asked()
    const answered = fileWhole(f, q, whole(RESULT, 2))
    const r = fileMessage(answered, { text: 'and the gate?', via: 'chat', sid: 'S1', at: at(3), threadId: id })
    handOff(r.file, id, 4)
    expect(handedOnFor(q)).toBeUndefined()
    expect(handedOnFor(r.message.id)).toEqual([WORKER])
    handOff(r.file, id, 5, ['task-gate'])
    expect(handedOnFor(r.message.id)).toEqual([WORKER, 'task-gate'])
  })
})

describe('S3: one clock, the server\'s, at both ends', () => {
  // R3: the hand-off noted at server 09:05:00; the host's transcript clock 2 s or 30 s behind or ahead.
  for (const skew of [-30, -2, 2, 30]) {
    it(`a remote host ${Math.abs(skew)} s ${skew < 0 ? 'behind' : 'ahead'}: still held`, () => {
      const { f, id, q } = asked()
      handOff(f, id, 5)
      const reply = new Date(Date.parse(at(5)) + skew * 1000).toISOString()
      const a = thread(fileWhole(f, q, { ...whole(HANDOFF, 5), at: reply }, { upTo: at(5, 4) }), id).messages[0].answer!
      expect(a).toMatchObject({ text: HANDOFF, interim: true, handedTo: [WORKER] })
    })
  }

  it('a hand-off after the turn\'s end (a later turn, the read came late) holds nothing of that turn', () => {
    const { f, id, q } = asked()
    handOff(f, id, 9)
    expect(thread(fileWhole(f, q, whole(RESULT, 3), { upTo: at(4) }), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })
})

describe('door 1: the chat read files the whole reply (thread-answers.ts, setAnswers)', () => {
  it('hand-off turn: holding words, with whom', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const a = thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0].answer!
    expect(a).toMatchObject({ text: HANDOFF, interim: true, handedTo: [WORKER] })
    expect(a.part).toBeUndefined()
  })

  it('the node set it pending itself, no task named: holding words, with the thread\'s own tasks', () => {
    const { f, id, q } = asked('pending', [WORKER])
    handOff(f, id, 2, handedByWrite(undefined, { state: 'pending' }, thread(f, id))!)
    expect(thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0].answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })

  it('plain answer turn: the answer, as before', () => {
    const { f, id, q } = asked('working')
    expect(thread(fileWhole(f, q, whole(RESULT, 3)), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })

  it('a hand-off, then the node answered the thread in the same turn: the answer, as before', () => {
    const { f, id, q } = asked('answered')
    handOff(f, id, 2)
    expect(thread(fileWhole(f, q, whole(RESULT, 3)), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })

  it('a hand-off\'s words give way only to words that may fill them (fileAnswer\'s rule)', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const m = thread(fileWhole(f, q, whole(HANDOFF, 3)), id).messages[0]
    const part: ThreadAnswer = { text: RESULT, at: at(12), part: true }
    expect(fileAnswer(m, part, { fillsHeld: false }).answer?.text).toBe(HANDOFF)
    expect(fileAnswer(m, whole(RESULT, 12), { replace: true, fillsHeld: false }).answer?.text).toBe(HANDOFF)
    expect(fileAnswer(m, part, { fillsHeld: true }).answer?.text).toBe(RESULT)
  })

  it('the chat\'s next whole reply never takes a hand-off\'s place', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    expect(thread(fileWhole(held, q, whole(RESULT, 20)), id).messages[0].answer?.text).toBe(HANDOFF)
  })
})

describe('S1: pending alone is no hand-off', () => {
  // R1: the node set it waiting on a supplier; his follow-up joins; the node answers it in full.
  it('a real answer to a follow-up on a pending thread is his answer', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'is the fence order in?', via: 'chat', sid: 'S1', at: at(1) }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, whole('Ordered; waiting on the supplier.', 2)]])).file
    f = updateThread(f, id, { state: 'pending' }, BY, at(2, 30)).file
    const r = fileMessage(f, { text: 'and what height did we pick', via: 'chat', sid: 'S1', at: at(3), joinRecent: 10 * 60_000 })
    expect(r.joined).toBe('recent')
    expect(thread(r.file, id).state).toBe('pending')
    const a = msg(setAnswers(r.file, new Map([[r.message.id, whole(RESULT, 4)]]), { upTo: at(4, 5) }).file, r.message.id).answer!
    expect(a).toEqual(whole(RESULT, 4))
  })

  it('his Acknowledge or Walnut\'s park leaves it pending: no note, so no hold', () => {
    const { f, id, q } = asked('working', [WORKER])
    const parked = updateThread(f, id, { state: 'pending' }, 'agent', at(2)).file
    expect(thread(fileWhole(parked, q, whole(RESULT, 3)), id).messages[0].answer).toEqual(whole(RESULT, 3))
  })
})

describe('door 2: a reply\'s part at the turn\'s end (reply-part-answers.ts)', () => {
  // 2026-12-03 (replaces R4's reading): words above a working or waiting line in the turn that handed his
  // request on are the hand-off's row, with whom, whatever their length; a turn that did not hand it on gives none.
  it('a working line in the turn that handed it on: the hand-off\'s row, with whom', () => {
    const { f, id } = asked('working')
    handOff(f, id, 2)
    const long = `${RESULT} I asked the fence task to also paint it, and to check every post on the north side before Monday.`
    const a = thread(fileParts(f, `${long}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) }), id).messages[0].answer!
    expect(a).toMatchObject({ part: true, interim: true, handedTo: [WORKER] })
    // A turn that ended before the hand-off (a later turn's op): holding words, no row of its own.
    const later = thread(fileParts(f, `${long}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(1, 30) }), id).messages[0].answer!
    expect(later).toMatchObject({ part: true, interim: true })
    expect(later.handedTo).toBeUndefined()
  })

  it('that line writes the state and the latest line, never the card\'s description, whatever its length', () => {
    const { f, id } = asked('working')
    handOff(f, id, 2)
    const long = `I gave this to the fence task: it measures the line, orders the mesh, sets the posts and reports back once the gate hangs straight.`
    expect(Array.from(long).length).toBeGreaterThanOrEqual(120)
    const turn = { sid: 'S1', after: at(0), upTo: at(3) }
    const cards = readCardTags(`${long}\n<walnut-card thread="${id}" state="working"/>`, { reply: true }).cards
    const line = cardLines(f, cards, { queued: new Map() }, undefined, undefined, turn).fields.threads![0]!
    expect(line).toMatchObject({ id, state: 'working', latest: long })
    expect(line.progress).toBeUndefined()
    expect((line as { part?: true }).part).toBeUndefined()
    // With no hand-off in the turn, the same words are the description, as before.
    resetHandedOn()
    expect(cardLines(f, cards, { queued: new Map() }, undefined, undefined, turn).fields.threads![0]).toMatchObject({ progress: long, part: true })
  })

  it('an answered line in a hand-off turn: the node\'s real answer, untouched', () => {
    const { f, id } = asked('working')
    handOff(f, id, 2)
    const a = thread(fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(0), upTo: at(3) }), id).messages[0].answer!
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  })

  it('the result ends it: a later answered line, in a turn he did not start, fills the hand-off', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const a = thread(fileParts(held, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(10), upTo: at(12) }), id).messages[0].answer!
    expect(a).toMatchObject({ text: RESULT, part: true })
    expect(a.interim).toBeUndefined()
    expect(a.handedTo).toBeUndefined()
  })

  it('S4, changed 2026-12-06 (review round 2 of the hand-off box): a reply\'s part above a later working line replaces the hand-off\'s words and restarts the wait: it keeps nothing of the hand-off', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const a = thread(fileParts(held, `The fence task is 60% done.\n<walnut-card thread="${id}" state="working"/>`, { after: at(10), upTo: at(12) }), id).messages[0].answer!
    expect(a).toMatchObject({ part: true, interim: true, text: 'The fence task is 60% done.' })
    expect(a.handedTo).toBeUndefined()
    expect(a.handedAsks).toBeUndefined()
    expect(a.handedSettledAt).toBeUndefined()
  })
})

describe('door 3: the answered check (thread-answered-check.ts answerOne)', () => {
  it('a hand-off turn: nothing is marked answered', () => {
    const { f, id } = asked('working')
    handOff(f, id, 2)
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
  const held = () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    return { f: fileWhole(f, q, whole(HANDOFF, 3)), id, q }
  }

  it('the node\'s own thread_update with its result fills the hand-off', () => {
    const { f, id } = held()
    const a = thread(updateThread(f, id, { state: 'answered', reply: RESULT }, BY, at(15)).file, id).messages[0].answer!
    expect(a).toMatchObject({ text: RESULT, part: true })
    expect(a.handedTo).toBeUndefined()
  })

  // 2026-12-03: a status answer writes the thread's state and its latest line only; a hand-off row is
  // filled only by a reply's part or the node's own thread_update.
  it('a status answer never fills it, whatever its state or words: the row and its handedTo stay', () => {
    const { f, id } = held()
    for (const [state, reply] of [['answered', 'The fence task is 60% done.'], ['answered', RESULT], ['working', 'The fence task is on it.'], ['pending', 'The fence task has it.']] as const) {
      const out = updateThread(f, id, { state, reply }, BY, at(12), undefined, { line: true }).file
      expect(thread(out, id).messages[0].answer, `${state}: ${reply}`).toMatchObject({ text: HANDOFF, interim: true, handedTo: [WORKER] })
    }
  })

  it('a status line still fills holding words that are no hand-off, as before', () => {
    const { f, id } = asked('working')
    const h = fileParts(f, `Looking at it.\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(3) })
    expect(thread(updateThread(h, id, { state: 'answered', reply: RESULT }, BY, at(5), undefined, { line: true }).file, id).messages[0].answer?.text).toBe(RESULT)
  })
})

describe('S6: the hold goes with his message, whatever moves it (M1)', () => {
  // R2, the incident's turn 2: noted on the provisional thread, then a merge line moves q2 into the older one.
  it('a merge by the node (the merge line\'s write): the reply filed after it is holding words', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'why is the gate still open', via: 'chat', sid: 'S1', at: at(1) }).file
    const older = f.threads[0].id
    f = updateThread(f, older, { state: 'working', add_tasks: [WORKER] }, BY, at(1, 30)).file
    const r2 = fileMessage(f, { text: 'the hens got out again last night', via: 'chat', sid: 'S1', at: at(20) })
    const prov = r2.thread.id
    expect(prov).not.toBe(older)
    handOff(r2.file, prov, 20)
    const merged = mergeThreads(r2.file, prov, older, BY, at(20, 16)).file
    const a = msg(setAnswers(merged, new Map([[r2.message.id, whole('I passed this to the gate task.', 20, 15)]]), { upTo: at(20, 20) }).file, r2.message.id).answer!
    expect(a).toMatchObject({ interim: true, handedTo: [WORKER] })
  })

  it('a split: the hold goes with the message to its new thread', () => {
    const { f, id } = asked('working')
    const r = fileMessage(f, { text: 'and the gate?', via: 'chat', sid: 'S1', at: at(2), threadId: id })
    handOff(r.file, id, 3)
    const s = splitThreadMessage(r.file, id, r.message.id, BY, at(4))
    expect(s.thread.id).not.toBe(id)
    expect(msg(fileWhole(s.file, r.message.id, whole(HANDOFF, 5)), r.message.id).answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })

  it('the answered check\'s own group merge: the question handed on stays held, the other is answered', () => {
    setEachQuestion(true)
    const { f, id, q } = asked('working')
    const r = fileMessage(f, { text: 'Separately: the hen house door?', via: 'chat', sid: 'S1', at: at(2) })
    const other = r.thread.id
    expect(other).not.toBe(id)
    handOff(r.file, other, 3)
    const g = markAnsweredGroup(r.file, [id, other], whole(RESULT, 4), at(5), at(0))
    expect(g.out.marked).toBe(id)
    expect(msg(g.file, q).answer).toMatchObject({ text: RESULT, judged: true })
    expect(msg(g.file, r.message.id).answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })

  it('a move to another lead: the reply filed there is holding words', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const out = moveThreadOut(f, id, { task: 'lead-2', title: 'Orchard lead' }, BY, at(3))
    const there = moveThreadIn(emptyThreads('lead-2'), out.thread, { task: NODE, title: 'Garden lead' }, BY, at(3)).file
    expect(msg(fileWhole(there, q, whole(HANDOFF, 4)), q).answer).toMatchObject({ interim: true, handedTo: [WORKER] })
  })
})

describe('S5: no reply clock while a task it was handed to works', () => {
  const heldAt = () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    return thread(fileWhole(f, q, whole(HANDOFF, 3)), id)
  }
  const late = Date.parse(at(1)) + 3 * REPLY_DUE_MS

  it('the worker works: not overdue, and the card has no overdue line', () => {
    const t = heldAt()
    const work = handedWorkOf([{ id: WORKER, phase: 'IN_PROGRESS' }])
    expect(threadOverdue(t, late, undefined, work)).toBeNull()
    expect(overdueLine(t, 'Garden lead', late, undefined, undefined, work)).toBeNull()
    // Without the lookup (a reader that knows no tasks): his message's clock, as before.
    expect(threadOverdue(t, late)).not.toBeNull()
  })

  it('no task works any more and no result came: the clock runs from when the last of them changed, and the line names the node', () => {
    const t = heldAt()
    const stopped = handedWorkOf([{ id: WORKER, phase: 'TODO', user_status: { state: 'waiting', at: at(40) } as never }])
    expect(threadOverdue(t, Date.parse(at(40)) + REPLY_DUE_MS - 1, undefined, stopped)).toBeNull()
    const o = threadOverdue(t, Date.parse(at(40)) + REPLY_DUE_MS + 1, undefined, stopped)!
    expect(o).toMatchObject({ why: 'reply', since: at(40), holding: true })
    expect(overdueLine(t, 'Garden lead', Date.parse(at(40)) + 2 * REPLY_DUE_MS + 1, undefined, undefined, stopped)).toContain('Garden lead')
  })

  it('a question of his with no answer at all keeps its own clock beside a handed one', () => {
    const t0 = heldAt()
    const f = fileMessage({ ...emptyThreads(NODE), threads: [t0] }, { text: 'and the gate?', via: 'chat', sid: 'S1', at: at(5), threadId: t0.id }).file
    const work = handedWorkOf([{ id: WORKER, phase: 'IN_PROGRESS' }])
    expect(threadOverdue(thread(f, t0.id), Date.parse(at(5)) + 2 * REPLY_DUE_MS, undefined, work)).not.toBeNull()
  })
})

describe('N4: a stored handedTo is read back only as a list of ids', () => {
  it('anything else is dropped; the holding words stay', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const held = fileWhole(f, q, whole(HANDOFF, 3))
    const raw = JSON.parse(JSON.stringify(held)) as ThreadsFile
    const put = (v: unknown) => { const x = structuredClone(raw); (x.threads[0].messages[0].answer as unknown as Record<string, unknown>).handedTo = v; return normalizeThreads(x, NODE).threads[0].messages[0].answer! }
    expect(put([WORKER]).handedTo).toEqual([WORKER])
    expect(put([]).handedTo).toEqual([])
    expect(put('task-fence-1').handedTo).toBeUndefined()
    expect(put([WORKER, 7]).handedTo).toBeUndefined()
    expect(put({ id: WORKER }).handedTo).toBeUndefined()
    expect(put('x').interim).toBe(true)
  })
})

describe('the incident\'s shape: a new ask on a lead, a hand-off reply', () => {
  it('his question still waits, the card names who has it, and Walnut\'s merge refuses it as his_question', () => {
    setEachQuestion(true)
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    let file = fileWhole(f, q, whole(HANDOFF, 3))
    let t = thread(file, id)
    expect(waitsForAnswer(t, t.messages[0])).toBe(true)
    expect(isQuestionThread(t)).toBe(true)
    expect(cardRefusal(t, Date.parse(at(5)))).toBe('his_question')
    // What production did next: the status line of that turn wrote answered, with the task's progress.
    file = updateThread(file, id, { state: 'answered', reply: 'The fence task is changing three things.' }, BY, at(5), undefined, { line: true }).file
    t = thread(file, id)
    expect(t.state).toBe('answered')
    expect(heldOpen(t, t.messages[0])).toBe(true)
    expect(isQuestionThread(t)).toBe(true)
    expect(cardRefusal(t, Date.parse(at(6)))).toBe('his_question')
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

  // R5, accepted (N1): an answered card whose opener kept ordinary "on it" words is still his question.
  it('R5 pinned: holding words of any kind keep his question open, whatever the state', () => {
    inForce(true); setEachQuestion(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'why did the pump stop?', via: 'chat', sid: 'S1', at: at(1) }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Looking at it.', at: at(2), part: true, interim: true }]])).file
    // A node's bare answered on it is refused now (holding words are nothing to read, thread-answered-readable.ts):
    // the card as one written before that rule stands, answered with its holding words only.
    expect(() => updateThread(f, id, { state: 'answered' }, BY, at(3))).toThrow(/nothing for him to read/)
    f = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'answered' as const } : t)) }
    expect(isQuestionThread(thread(f, id))).toBe(true)
  })
})

describe('switch off: nothing changes', () => {
  it('stored bytes are the given answer, and the card reads as before', () => {
    const { f, id, q } = asked('working', [WORKER])
    inForce(false)
    handOff(f, id, 2)
    const file = fileWhole(f, q, whole(HANDOFF, 3))
    expect(JSON.stringify(thread(file, id).messages[0].answer)).toBe(JSON.stringify(whole(HANDOFF, 3)))
    expect(cardView(thread(file, id)).waiting).toEqual([])
    expect(handOffHold(thread(f, id), thread(f, id).messages[0], whole(HANDOFF, 3))).toEqual(whole(HANDOFF, 3))
  })
})

describe('a part whose line says no state (a merge line\'s words, review handed-merge r1)', () => {
  const turn = { after: at(0), upTo: at(5) }
  const parts = (f: ThreadsFile, cards: Parameters<typeof partAnswers>[1]) => partAnswers(f, cards, () => true, turn, turn.upTo)
  it('in a turn that handed his request on: the hand-off\'s row, with whom', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    expect(parts(f, [{ thread: id, part: HANDOFF }])).toEqual([{ thread: id, messages: [q], answer: { text: HANDOFF, at: turn.upTo, part: true, interim: true, handedTo: [WORKER] } }])
  })
  it('a hand-off noted before this turn, while the task works: still the hand-off\'s row (F5)', () => {
    const { f, id, q } = asked('working')
    noteHandedOn(thread(f, id), [WORKER], at(1, 30))
    // Turn 2 held its words; turn 3 (after 3) merges with words while the task still works.
    const held = fileWhole(f, q, whole(HANDOFF, 2), { upTo: at(2) })
    expect(msg(held, q).answer).toMatchObject({ interim: true, handedTo: [WORKER] })
    const later = 'I put this with the gate thread, where the fence task has it.'
    expect(partAnswers(held, [{ thread: id, part: later }], () => true, { after: at(3), upTo: at(5) }, at(5))).toEqual([{ thread: id, messages: [q], answer: { text: later, at: at(5), part: true, interim: true, handedTo: [WORKER] } }])
  })
  it('a decision or close line\'s words a merge left behind keep that reading: never holding words (F2)', () => {
    for (const carriedState of ['needs', 'done']) {
      const { f, id, q } = asked('working')
      handOff(f, id, 2)
      expect(parts(f, [{ thread: id, part: 'Which latch for the gate?', carriedState }]), carriedState).toEqual([{ thread: id, messages: [q], answer: { text: 'Which latch for the gate?', at: turn.upTo, part: true } }])
      resetHandedOn()
    }
  })
  it('a decision line\'s words joined onto the target\'s wordless working line: the hand-off\'s row, as with words of its own (review r2 F1)', () => {
    for (const own of ['', 'The fence task has the gate.']) {
      const { f, id, q } = asked('working')
      handOff(f, id, 2)
      const needs = { thread: 'th-0000000b0b0b', state: 'needs' as const, ask: 'Which latch?', options: ['Brass', 'Steel'], part: 'Two latches are in stock.' }
      const kept = { thread: id, state: 'working' as const, ...(own ? { part: own } : {}) }
      const { cards } = withCarriers([{ c: kept, at: 0 }], [{ c: carrierOf(needs, id), at: 1, from: needs.thread }])
      expect(parts(f, cards)[0]?.answer, own || 'no words').toMatchObject({ interim: true, handedTo: [WORKER] })
      resetHandedOn()
    }
  })
  it('a thread still queued at the turn\'s end (heldBackAnswers): a hand-off\'s words are its row too (F4)', () => {
    const { f, id, q } = asked('working')
    handOff(f, id, 2)
    const cards = readCardTags([cardOpenLine(id), HANDOFF, cardTagLine(id, 'working')].join('\n'), { reply: true }).cards
    const queued = new Map([[id, [{ id: 'qm-row-1', sid: 'S1', text: msg(f, q).text, at: at(1), sentBy: 'person' as const, taken: true as const }]]])
    expect(heldBackAnswers(f, cards, new Set(), queued, turn, turn.upTo)).toEqual([{ thread: id, messages: [q], answer: { text: HANDOFF, at: turn.upTo, part: true, interim: true, handedTo: [WORKER] } }])
  })
  it('no hand-off noted, or the node set a result state: his answer', () => {
    const a = asked('working')
    expect(parts(a.f, [{ thread: a.id, part: RESULT }])[0]?.answer).toEqual({ text: RESULT, at: turn.upTo, part: true })
    const b = asked('answered')
    handOff(b.f, b.id, 2)
    expect(parts(b.f, [{ thread: b.id, part: RESULT }])[0]?.answer).toEqual({ text: RESULT, at: turn.upTo, part: true })
  })
})
