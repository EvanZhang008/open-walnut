/**
 * A status answer's line never replaces the summary the session's own op wrote in the turn the
 * answer is about (2026-12-02, production: a working card's 2,219-byte summary, written by the op
 * minutes before the turn's end and a restart, was replaced by the status answer's short line).
 *
 *   item 1  planThreadWrites with the answer's bound (org/reply-card-op.ts answerBound): the op's
 *           thread takes no line (`same` when it says what stands, else `yielded`). The status answer
 *           moves a thread's state alone (stateOnlyLine), so a line in the card's own state is `same`
 *           whatever its words, and one in another state yields. The bound is when
 *           the turn asked about began, from the turn ends kept in memory, else the session record's
 *           `turnEnds` (only a turn's end writes it; never the stored report, which moves mid-turn)
 *   item 2  the status question leaves that thread's row out, unless something is told on it
 *   item 3  (the reply's own card lines, `side` false: the status answer writes no words)
 *           a later line over the node's own picture on a card he has not read puts its words above
 *           it (threads_line_words_current; off: as before). Words that do not fit: a line that keeps
 *           the card's state leaves them off (kept_result, with their room); one that moves the state
 *           writes them alone and is told the picture is gone (picture_lost)
 *   item 4  a repeated decision with other words is found (sameAskNewWords); a refused close whose
 *           words do not fit gets no wordless fallback (a reply's own line)
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import { emptyThreads, fileMessage, setAnswers, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { answerBound } from '../../../src/core/org/reply-card-op.js'
import { noteTurnEnd, resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import { planThreadWrites, setLineWordsCurrent, toldReason, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'
import { lostPictureText, unwrittenRefusals, unwrittenText } from '../../../src/core/org/reply-card-told.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'
import { sameAskNewWords } from '../../../src/core/org/reply-card-decision.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 12, min)).toISOString()
const ms = (min: number) => Date.parse(at(min))
const SID = 'kitchen-node-session'
const NODE = 'task:kitchen-9' as const
const PICTURE = 'Kitchen shelves: the wall is plasterboard, so the brackets go into the two studs at 40 cm and 80 cm. Left: the third shelf, waiting on longer screws. Drawing at /tmp/kitchen/shelves.png'
const HEAD = '**Earlier on this card:**'

afterEach(() => { setLineWordsCurrent(false); resetTurnEnds() })

/** His request, and the session's own op writing a working card's whole picture at minute `m`. */
function byOp(m: number, state: 'working' | 'answered' = 'working'): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('kitchen-9'), { text: 'can you plan the kitchen shelves?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'On it.', at: at(1) }]])).file
  return { f: updateThread(f, id, { title: 'Kitchen shelves', state, reply: PICTURE }, NODE, at(m), { sid: SID }).file, id }
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const line = (t: OrgThread, state: StatusThreadLine['state'], progress?: string): StatusThreadLine =>
  ({ id: t.id, title: t.title, state, ...(progress ? { progress } : {}), upTo: t.messages[t.messages.length - 1]?.id ?? '' })
/** The status answer's line, with the answer's turn bound. */
const plan = (f: ThreadsFile, id: string, state: StatusThreadLine['state'], words: string | undefined, op?: { sid: string; since?: string }) =>
  planThreadWrites(f, [line(of(f, id), state, words)], [], {}, true, op)
/** The reply's own card line (`side` false): its words are written; no turn bound rides with it (status-threads.ts). */
const own = (f: ThreadsFile, id: string, state: StatusThreadLine['state'], words: string | undefined) =>
  planThreadWrites(f, [line(of(f, id), state, words)], [], {}, false)

describe('item 1: the status answer\'s bound', () => {
  it('is when the turn asked about began: the end noted before its own', () => {
    noteTurnEnd(SID, ms(5))
    noteTurnEnd(SID, ms(20))
    expect(answerBound(SID, null, ms(20))).toEqual({ sid: SID, since: at(5) })
    // Mid-turn, the running turn began at the latest end.
    expect(answerBound(SID, null, ms(30), true)).toEqual({ sid: SID, since: at(20) })
  })

  it('after a restart (only this turn\'s end noted, or none): the session record\'s turn ends, older than that end', () => {
    const rec = { turnEnds: { last: at(20), prev: at(5) } }
    noteTurnEnd(SID, ms(20))
    expect(answerBound(SID, rec, ms(20))).toEqual({ sid: SID, since: at(5) })
    resetTurnEnds()
    expect(answerBound(SID, rec, ms(20))).toEqual({ sid: SID, since: at(5) })
    // Mid-turn after a restart: the latest end the record holds.
    expect(answerBound(SID, rec, ms(30), true)).toEqual({ sid: SID, since: at(20) })
    // A record holding only this very turn's end, or an older build's record with none: the op stands.
    expect(answerBound(SID, { turnEnds: { last: at(20) } }, ms(20))).toEqual({ sid: SID })
    expect(answerBound(SID, {}, ms(20))).toEqual({ sid: SID })
    expect(answerBound(SID, null, ms(20))).toEqual({ sid: SID })
  })

  it('a report written mid-turn (task_report_set, a watch answer) cannot move it: only a turn\'s end writes the record', () => {
    // The reviewer's case: turn N-1 ended 12:40, the op wrote 12:57, task_report_set stored a report
    // at 12:58, a restart, turn N ended 13:01. The report is no input; the record still says 12:40.
    const bound = answerBound(SID, { turnEnds: { last: at(61), prev: at(40) } }, ms(61))
    expect(bound).toEqual({ sid: SID, since: at(40) })
    // N's end on neither the record nor the memory: N-1 reads as the turn, so no bound, and the op stands.
    expect(answerBound(SID, { turnEnds: { last: at(40) } }, ms(61))).toEqual({ sid: SID })
    const { f, id } = byOp(57)
    expect(plan(f, id, 'waiting', 'Shelves: brackets ordered.', bound).outcomes[0].why).toBe('yielded')
    expect(fs.readFileSync('src/core/org/reply-card-op.ts', 'utf8')).not.toMatch(/status_report|turn_ended_at/)
  })
})

describe('item 1, round 3: the answer\'s time need not be the stored end', () => {
  // The review's case: N-1 ended 12:40, the op wrote 12:57, N ended 13:01 (minute 61).
  const rec = { turnEnds: { last: at(61), prev: at(40) } }
  it('a status change 300 ms after the hook\'s end, or "now" hours later: the turn is the latest end at or before it, the bound the end before', () => {
    noteTurnEnd(SID, ms(40))
    noteTurnEnd(SID, ms(61))
    expect(answerBound(SID, null, ms(61) + 300)).toEqual({ sid: SID, since: at(40) })
    expect(answerBound(SID, null, ms(61) + 3 * 3_600_000)).toEqual({ sid: SID, since: at(40) })
    expect(answerBound(SID, rec, ms(61) + 300)).toEqual({ sid: SID, since: at(40) })
    const { f, id } = byOp(57)
    expect(plan(f, id, 'waiting', 'Shelves: brackets ordered.', answerBound(SID, rec, ms(61) + 300)).outcomes[0].why).toBe('yielded')
  })

  it('after a restart, from the record: the status change, or the reconnect time', () => {
    expect(answerBound(SID, rec, ms(61) + 300)).toEqual({ sid: SID, since: at(40) })
    expect(answerBound(SID, rec, ms(62))).toEqual({ sid: SID, since: at(40) })
    // Memory after the restart holds only N's end; the record still has the one before it.
    noteTurnEnd(SID, ms(61))
    expect(answerBound(SID, rec, ms(61) + 300)).toEqual({ sid: SID, since: at(40) })
  })

  it('an end never noted only widens the turn: the line yields once more, never less', () => {
    // A time just before the hook's own end reads N-1 as the turn: its bound is older still.
    noteTurnEnd(SID, ms(20)); noteTurnEnd(SID, ms(40)); noteTurnEnd(SID, ms(61))
    expect(answerBound(SID, null, ms(61) - 50)).toEqual({ sid: SID, since: at(20) })
    resetTurnEnds()
    // N's end never noted: N-1 reads as the turn, with no end before it: no bound, the op stands.
    noteTurnEnd(SID, ms(40))
    expect(answerBound(SID, null, ms(61) + 300)).toEqual({ sid: SID })
    // No end at or before the time at all: the op stands.
    expect(answerBound(SID, rec, ms(30))).toEqual({ sid: SID })
  })

  it('a late end goes in its place, and the mid-turn bound is the latest end', () => {
    expect(noteTurnEnd(SID, ms(61))).toBeUndefined()
    expect(noteTurnEnd(SID, ms(40))).toBeUndefined()
    expect(answerBound(SID, null, ms(61))).toEqual({ sid: SID, since: at(40) })
    expect(answerBound(SID, null, ms(70), true)).toEqual({ sid: SID, since: at(61) })
    resetTurnEnds()
    expect(answerBound(SID, rec, ms(70), true)).toEqual({ sid: SID, since: at(61) })
  })
})

describe('item 1: a status line yields to the op of its turn', () => {
  it('every other state is yielded and writes nothing; the card\'s own state is same, its words dropped', () => {
    const { f, id } = byOp(10)
    for (const state of ['waiting', 'answered', 'done'] as const) {
      const p = plan(f, id, state, 'Shelves: brackets ordered.', { sid: SID, since: at(5) })
      expect(p.writes, state).toEqual([])
      expect(p.outcomes, state).toEqual([{ id, why: 'yielded', news: false }])
    }
    for (const words of ['Shelves: brackets ordered.', undefined]) {
      const p = plan(f, id, 'working', words, { sid: SID, since: at(5) })
      expect(p.writes).toEqual([])
      expect(p.outcomes[0].why).toBe('same')
    }
    // No bound known: the op stands too.
    expect(plan(f, id, 'waiting', 'Shelves: brackets ordered.', { sid: SID }).outcomes[0].why).toBe('yielded')
  })

  it('an op of an earlier turn, or no bound handed on at all: the line plans as before, its state alone', () => {
    const { f, id } = byOp(3)
    const p = plan(f, id, 'waiting', 'Shelves: brackets ordered.', { sid: SID, since: at(5) })
    expect(p.outcomes[0].why).toBe('written')
    expect(p.writes[0].patch.reply).toBeUndefined()
    const now = byOp(10)
    expect(plan(now.f, now.id, 'waiting', 'Shelves: brackets ordered.').outcomes[0].why).toBe('written')
  })
})

describe('item 2: the question leaves out a thread the op spoke for', () => {
  const mem = (opWrote: Set<string>, refused = new Map<string, string>()) => ({ carded: new Set<string>(), dropped: new Set<string>(), refused, last: new Map<string, number>(), opWrote })
  it('no row for it, unless something is told on its row', () => {
    const { f, id } = byOp(10)
    expect(threadQuestionOf(f, {}, mem(new Set()), undefined, ms(30)).refs.size).toBe(1)
    expect(threadQuestionOf(f, {}, mem(new Set([id])), undefined, ms(30))).toEqual({ block: '', refs: new Map() })
  })
})

describe('item 3: a later line over the node\'s own picture on a working card', () => {
  it('with the switch on, its words go above the picture, kept whole; the next line replaces only the words', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp(3)
    const p = own(f, id, 'working', 'Screws came; mounting the third shelf.')
    expect(p.writes[0].patch).toEqual({ state: 'working', reply: `Screws came; mounting the third shelf.\n\n${HEAD} ${PICTURE}`, words_over: PICTURE })
    let g = updateThread(f, id, p.writes[0].patch, NODE, at(12), undefined, { line: true }).file
    const q = own(g, id, 'waiting', 'Waiting on the wall plugs.')
    g = updateThread(g, id, q.writes[0].patch, NODE, at(14), undefined, { line: true }).file
    expect(of(g, id).reply).toBe(`Waiting on the wall plugs.\n\n${HEAD} ${PICTURE}`)
  })

  it('with the switch off, or over a line\'s own summary, the words replace it as before', () => {
    const { f, id } = byOp(3)
    expect(own(f, id, 'working', 'Mounting now.').writes[0].patch).toEqual({ state: 'working', reply: 'Mounting now.' })
    setLineWordsCurrent(true)
    const lined = updateThread(f, id, { state: 'working', reply: 'Brackets ordered.' }, NODE, at(4), undefined, { line: true }).file
    expect(own(lined, id, 'working', 'Mounting now.').writes[0].patch).toEqual({ state: 'working', reply: 'Mounting now.' })
  })
})

describe('item 3: a line that moves the card\'s state always has its words on the card', () => {
  // The node's own op wrote a working card's picture near the cap (the review's case: 1,924
  // characters, room for 49); the turn after, the status answer's lines.
  const BIG = 'Still building: step 3 of 5, the test run is going. '.repeat(37).trim()
  const big = (state: 'working' | 'answered' = 'working'): { f: ThreadsFile; id: string } => {
    const { f, id } = byOp(3, state)
    return { f: updateThread(f, id, { state, reply: BIG }, NODE, at(4), { sid: SID }).file, id }
  }
  const words = 'Result is in: the build passed, proof video at /tmp/build/run.mp4, numbers 12 and 14 for the two runs.'

  it('switch on: waiting, answered and done over the working card move it, write their words alone, and tell the picture is gone', () => {
    setLineWordsCurrent(true)
    const { f, id } = big()
    for (const [state, to] of [['waiting', 'pending'], ['answered', 'answered'], ['done', 'answered']] as const) {
      const p = own(f, id, state, words)
      expect(p.writes, state).toHaveLength(1)
      expect(p.writes[0].patch.state, state).toBe(to)
      expect(p.writes[0].patch.reply, state).toBe(words)
      expect(p.writes[0].patch.words_over, state).toBeUndefined()
      expect(p.outcomes[0], state).toEqual({ id, why: 'written', news: true, lost: true })
      expect(toldReason(p.outcomes[0]), state).toBe('picture_lost')
      const told = unwrittenRefusals(p.outcomes)
      expect(told.map((r) => r.why), state).toEqual(['picture_lost'])
      expect(unwrittenText(id, told[0].why, told[0].store, told[0].room), state).toBe(lostPictureText(id))
      const g = updateThread(f, id, p.writes[0].patch, NODE, at(12), undefined, { line: true }).file
      expect(of(g, id), state).toMatchObject({ state: to, reply: words })
    }
    expect(lostPictureText(id)).toContain(`thread_update {"id":"${id}","reply":`)
  })

  it('switch on: a line that keeps the card\'s state may lose its words, the picture kept, told kept_result with its room', () => {
    setLineWordsCurrent(true)
    const w = big()
    const p = own(w.f, w.id, 'working', words)
    expect(p.writes).toEqual([])
    expect(p.outcomes[0]).toMatchObject({ why: 'kept_result', room: expect.any(Number) })
    // An answered card whose own picture he has not read: an answered or done line keeps it answered.
    const a = big('answered')
    for (const state of ['answered', 'done'] as const) {
      const q = own(a.f, a.id, state, words)
      expect(q.writes.every((x) => x.patch.reply === undefined), state).toBe(true)
      expect(toldReason(q.outcomes[0]), state).toBe('kept_result')
      expect(q.outcomes[0].room, state).toEqual(expect.any(Number))
    }
  })

  it('a done line on a subject the node opened still closes it, its fallback left off', () => {
    setLineWordsCurrent(true)
    const { f, id } = big()
    const opened: OrgThread = { ...of(f, id), opener: { text: 'shelves', at: at(0), from: 'node', by: NODE } }
    const p = planThreadWrites({ ...f, threads: [opened] }, [line(opened, 'done', words)], [], {}, false)
    expect(p.writes[0].patch).toMatchObject({ close: 'dropped' })
    expect(p.writes[0].fallback).toBeUndefined()
  })

  it('switch off: the words replace the picture as before, nothing told', () => {
    const { f, id } = big()
    for (const state of ['waiting', 'answered', 'done'] as const) {
      const p = own(f, id, state, words)
      expect(p.writes[0].patch.reply, state).toBe(words)
      expect(p.outcomes[0], state).toEqual({ id, why: 'written', news: true })
      expect(unwrittenRefusals(p.outcomes), state).toEqual([])
    }
  })
})

describe('item 4: the two silent drops', () => {
  it('a decision asked again with other words is found; the same words, or none, are not', () => {
    const { f, id } = byOp(3)
    const t: OrgThread = { ...of(f, id), state: 'needs', ask: 'Oak or pine shelves?', options: [{ id: 'o1', label: 'Oak', recommended: true }, { id: 'o2', label: 'Pine' }] }
    const card = { thread: id, state: 'needs', ask: 'Oak or pine shelves?', options: ['Oak', 'Pine'] }
    expect(sameAskNewWords([t], { ...card, summary: 'Oak is twice the price.' })).toBe(id)
    expect(sameAskNewWords([t], { ...card, summary: 'the third shelf, waiting on longer screws' })).toBeUndefined()
    expect(sameAskNewWords([t], card)).toBeUndefined()
    // The turn's end tells it, with the switch on (its words are a line's words, LINE_TOLD's store_refused).
    const src = fs.readFileSync('src/core/org/reply-card.ts', 'utf8')
    expect(src).toMatch(/upAlready\(current, c\)\) \{[\s\S]{0,400}lineWordsCurrentNow\(\)\) \{ const up = sameAskNewWords\(current, c\); if \(up\) refuse\(refusal\.unwritten\(up, 'store_refused', ASK_UP\)\)/)
  })

  it('a refused close whose words do not fit above the picture gets no fallback (store_refused, told)', () => {
    setLineWordsCurrent(true)
    const big = byOp(3)
    // A subject the node opened, closed on a done line: the close is planned, its fallback holds no room.
    const opened: OrgThread = { ...of(big.f, big.id), opener: { text: 'shelves', at: at(0), from: 'node', by: NODE }, reply: 'y'.repeat(THREAD_REPLY_MAX - 5) }
    const f: ThreadsFile = { ...big.f, threads: [opened] }
    const p = planThreadWrites(f, [line(opened, 'done', 'All three shelves are up.')], [], {}, false)
    expect(p.writes[0].patch).toMatchObject({ close: 'dropped' })
    expect(p.writes[0].fallback).toBeUndefined()
  })
})
