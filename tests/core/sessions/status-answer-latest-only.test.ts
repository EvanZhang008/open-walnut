/**
 * A status answer says where a thread stands by its state alone: its words are written nowhere, not
 * the description, not the `latest` line, not under his message (src/core/sessions/status-thread-line.ts
 * stateOnlyLine, planThreadWrites and answerInReply; explicit open, always on). 2026-12-03, the half
 * hour after threads_reply_is_card went on: of 12 card descriptions not written by an op, 6 were a
 * status answer's 7 to 41 characters on a thread it set to answered, an answer of up to 819
 * characters under his message beside them; on one card the same 27 characters were the
 * description and the answer under his message. QA 2026-12-18: a status answer's latest line gave a
 * reason the reply never gave, so it writes none either. Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-answer-latest-only'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'
import { unwrittenText } from '../../../src/core/org/reply-card-told.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const OP = { sid: 'lead-session', since: at(3) }
const replyIsCard = (on = true) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { setThreadsKept(false); replyIsCard(false) })

const PART = 'The pond liner goes 80 cm deep at the deep end and 30 cm at the planting shelf; a 6 by 4 m sheet covers it with room to spare.'
const SHORT = 'Depth found.'

function apply(file: ThreadsFile, plan: ReturnType<typeof planThreadWrites>, when: string): ThreadsFile {
  for (const w of plan.writes) {
    for (const p of [w.patch, w.fallback]) {
      if (!p) continue
      try { file = updateThread(file, w.id, p, BY, when, undefined, { line: true }).file; break } catch (err) { if (!(err instanceof ThreadError)) throw err }
    }
  }
  return file
}
const status = (f: ThreadsFile, id: string, state: 'working' | 'answered' | 'done', words = SHORT) =>
  planThreadWrites(f, [{ id, title: 'Pond liner', state, progress: words }], [], {}, true, OP)

/** His question, answered by an earlier turn's reply part (the card's description and the answer under his message). */
function answeredByPart(): ThreadsFile {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the pond liner go?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = updateThread(f, id, { title: 'Pond liner', state: 'answered', reply: PART, reply_is: 'reply' }, BY, at(1), undefined, { line: true }).file
  return setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: PART, at: at(1), part: true }]])).file
}
/** His question with no answer yet: an interim reply's holding words under it, no description. */
function waiting(holding = true): ThreadsFile {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the pond liner go?', via: 'chat', at: at(0) }).file
  f = updateThread(f, f.threads[0].id, { title: 'Pond liner', state: 'working' }, BY, at(1)).file
  return holding ? setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Measuring the slope first.', at: at(1), part: true, interim: true }]])).file : f
}

describe('3a: a status answer writes the state only', () => {
  for (const state of ['answered', 'done', 'working'] as const) {
    it(`${state}: the description a reply's part wrote stays, and the answer under his message`, () => {
      setThreadsKept(true); replyIsCard()
      const f = answeredByPart()
      const id = f.threads[0].id
      const t = apply(f, status(f, id, state), at(7)).threads[0]
      expect(descriptionOf(t)).toBe(PART)
      expect(t.messages[0].answer).toMatchObject({ text: PART, part: true })
      // Its words are written nowhere, its latest line included.
      expect(JSON.stringify(t)).not.toContain(SHORT)
    })
  }

  it('over a description an op or an older line wrote: it stays too', () => {
    setThreadsKept(true); replyIsCard()
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the pond liner go?', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { title: 'Pond liner', state: 'answered', reply: 'Eighty centimetres, per the op.' }, BY, at(1)).file
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Eighty centimetres, per the op.', at: at(1) }]])).file
    const t = apply(f, status(f, id, 'answered', 'Result: the liner depth is settled at eighty centimetres.'), at(7)).threads[0]
    expect(descriptionOf(t)).toBe('Eighty centimetres, per the op.')
    expect(t.messages[0].answer?.text).toBe('Eighty centimetres, per the op.')
  })
})

describe('3b: a thread with no description at all', () => {
  it('its card draws "No answer yet": never empty, the status answer\'s words on it nowhere', () => {
    setThreadsKept(true); replyIsCard()
    const f = waiting(false)
    const id = f.threads[0].id
    const t = apply(f, status(f, id, 'working', 'Measuring the slope of the pond bed.'), at(7)).threads[0]
    expect(t.latest).toBeUndefined()
    expect(descriptionOf(t)).toBeUndefined()
    const card = cardView(t, undefined, { reply: true })
    expect(card.summary).toMatchObject({ text: 'No answer yet', from: 'none' })
    expect(JSON.stringify(t)).not.toContain('Measuring the slope of the pond bed.')
  })
})

describe('3c: answered or done, his newest message still waiting, no part of the turn: the state stays, the session is told', () => {
  for (const [label, file] of [['holding words under it', () => waiting(true)], ['no answer under it', () => waiting(false)]] as const) {
    for (const state of ['answered', 'done'] as const) {
      it(`${label}, ${state}`, () => {
        setThreadsKept(true); replyIsCard()
        const f = file()
        const id = f.threads[0].id
        const plan = status(f, id, state)
        expect(plan.writes).toEqual([])
        expect(plan.outcomes).toEqual([{ id, why: 'answer_in_reply', news: true }])
        const t = apply(f, plan, at(7)).threads[0]
        expect(t.state).toBe('working')
        expect(t.closed).toBeFalsy()
      })
    }
  }

  it('the session is told where the answer goes, in a line of its own', () => {
    const told = unwrittenText('th-0000000000c3', 'answer_in_reply')
    expect(told).toContain('his newest message there still waits')
    expect(told).toContain('above this thread\'s card line')
  })

  it('a working line on such a thread keeps it working, its words nowhere; an answered one where his newest message has its answer is not refused', () => {
    setThreadsKept(true); replyIsCard()
    const w = waiting(true)
    const t = apply(w, status(w, w.threads[0].id, 'working', 'Still measuring.'), at(7)).threads[0]
    expect(t.state).toBe('working')
    expect(t.latest).toBeUndefined()
    const a = answeredByPart()
    // Already answered: the state it names stands, nothing to write.
    expect(status(a, a.threads[0].id, 'answered').outcomes[0].why).toBe('same')
  })
})

describe('3c after his plain reaction (review round 1, M2): a bare thanks waits for no answer', () => {
  /** His question answered by a reply's part, then a word of his on the thread at minute 5. */
  const after = (text: string) => {
    const f = answeredByPart()
    return fileMessage(f, { text, via: 'chat', threadId: f.threads[0].id, at: at(5) }).file
  }

  it('after "thanks, looks good", status answers of done with his reaction seen close the thread', () => {
    setThreadsKept(true); replyIsCard()
    const f = after('thanks, looks good')
    const id = f.threads[0].id
    const done = (file: ThreadsFile) => planThreadWrites(file, [{ id, title: 'Pond liner', state: 'done', progress: SHORT }], [], { seen: [{ id }] }, true, OP)
    // His reaction moved the card to working: the first done line brings it back to answered...
    const first = done(f)
    expect(first.outcomes.map((o) => o.why)).toEqual(['written'])
    const back = apply(f, first, at(7))
    expect(back.threads[0].state).toBe('answered')
    expect(back.threads[0].latest).toBeUndefined()
    expect(back.threads[0].messages[0].answer).toMatchObject({ text: PART, part: true })
    // ...and the next one closes it (before the fix both were refused as answer_in_reply: never closed).
    expect(apply(back, done(back), at(8)).threads[0].closed).toBeTruthy()
  })

  it('a real question of his after the answer still waits: the done line is not written, and the session is told', () => {
    setThreadsKept(true); replyIsCard()
    const f = after('and how wide should the shelf be?')
    const id = f.threads[0].id
    const plan = planThreadWrites(f, [{ id, title: 'Pond liner', state: 'done', progress: SHORT }], [], { seen: [{ id }] }, true, OP)
    expect(plan.outcomes).toEqual([{ id, why: 'answer_in_reply', news: true }])
    expect(apply(f, plan, at(7)).threads[0].closed).toBeFalsy()
  })
})

describe('3c and a hand-off: his request handed on to another task waits on it, not on this reply', () => {
  it('an answered status line on a hand-off row with nothing to read writes nothing, and fills nothing (nothing_to_read, told)', () => {
    setThreadsKept(true); replyIsCard()
    let f = fileMessage(emptyThreads('lead-1'), { text: 'why is the hen house door loose?', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { title: 'Hen house door', state: 'pending' }, BY, at(1)).file
    const HANDED = 'I passed this to the hen house task; it reports back.'
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: HANDED, at: at(1), part: true, interim: true, handedTo: ['task-hens'] }]])).file
    const plan = status(f, id, 'answered', 'The hen house task is 60% done.')
    // Its words written nowhere, an answered card would have nothing to read: it stays as it was.
    expect(plan.outcomes.map((o) => o.why)).toEqual(['nothing_to_read'])
    const t = apply(f, plan, at(7)).threads[0]
    expect(t.state).toBe('pending')
    expect(t.latest).toBeUndefined()
    expect(t.messages[0].answer).toMatchObject({ text: HANDED, interim: true, handedTo: ['task-hens'] })
  })
})

describe('3d: the switch off', () => {
  it('a status answer still writes no words: no summary, no answer_in_reply; with nothing to read it is not answered', () => {
    setThreadsKept(true)
    const f = waiting(true)
    const id = f.threads[0].id
    const plan = status(f, id, 'answered', 'Result: 80 cm at the deep end.')
    expect(plan.outcomes.map((o) => o.why)).toEqual(['nothing_to_read'])
    const t = apply(f, plan, at(7)).threads[0]
    expect(t.state).toBe('working')
    expect(JSON.stringify(t)).not.toContain('Result: 80 cm at the deep end.')
  })
})
