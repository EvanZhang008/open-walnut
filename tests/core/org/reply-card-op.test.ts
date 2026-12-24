/**
 * The op stands inside one turn, whichever way it wrote the thread and whatever the server forgot
 * (src/core/org/reply-card-op.ts; 2026-12-02, production: a card line's short summary replaced the
 * whole summary the session's own op had written in the same turn, once right after a restart).
 *
 *   member 1  the turn's bound after a restart: the session record's `turnEnds` (never the stored
 *             report, which a mid-turn write moves), and with nothing known the op stands
 *   member 2  a summary thread_create wrote (no `lineReplyAt` at all) is the op's
 *   member 4  a decision line of the same turn writes nothing over the op's decision card
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { callsOf } from '../../helpers/source-calls.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-op'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { answerBound, noteLineWrote, opWroteThisTurn, resetLineWrote, turnBound } from '../../../src/core/org/reply-card-op.js'
import { applyNeedsCard } from '../../../src/core/org/reply-card-decision.js'
import { refusalText, yieldedText, yieldedUnboundedText } from '../../../src/core/org/reply-card-told.js'
import { lastTurnEnd, latestEnd, noteTurnEnd, recordedEndBefore, resetTurnEnds, SAME_END_MS, settledEndAt, turnBegan } from '../../../src/core/sessions/turn-ends.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, openThread, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 8, min)).toISOString()
const ALL: ReplySaw = { queued: new Map() }
const SID = 'kitchen-lead-session'
const NODE = 'task:kitchen-1' as const
const LONG = 'The new oven is in: preheat takes nine minutes, the left rack runs hot, and the manual is at /tmp/kitchen/oven-manual.pdf. Left: the hood filter, ordered for Friday.'
afterEach(() => setThreadsKept(false))

/** His question, answered, its summary written by the session's own thread_update at minute `m`. */
function byUpdate(m: number): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('kitchen-1'), { text: 'is the oven ready?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Yes, it is in.', at: at(1) }]])).file
  return { f: updateThread(f, id, { title: 'Kitchen oven', state: 'answered', reply: LONG }, NODE, at(m), { sid: SID }).file, id }
}

/** A thread the session opened itself with thread_create at minute `m`, its summary given. */
function byCreate(m: number): { f: ThreadsFile; id: string } {
  const r = openThread(emptyThreads('kitchen-1'), { title: 'Kitchen oven', text: 'The oven was delivered today.', from: 'node', state: 'answered', reply: LONG }, NODE, at(m), { sid: SID })
  return { f: r.file, id: r.thread.id }
}

const answeredLine = (id: string) => readCardTags(`Done.\n\n<walnut-card thread="${id}" state="answered" summary="Oven is in, preheat nine minutes."/>`).cards

describe('member 1: the turn\'s bound survives a restart', () => {
  it('the memory\'s turn end first, else the session record\'s, which only a turn\'s end writes; else none', () => {
    expect(turnBound(SID, at(8))).toEqual({ sid: SID, since: at(8) })
    expect(turnBound(SID)).toEqual({ sid: SID })
    const rec = { turnEnds: { last: at(5), prev: at(2) } }
    expect(recordedEndBefore(rec)).toBe(Date.parse(at(5)))
    // The status answer, about the turn that ended at 5, reads the end before it.
    expect(recordedEndBefore(rec, Date.parse(at(5)))).toBe(Date.parse(at(2)))
    expect(recordedEndBefore(rec, Date.parse(at(2)))).toBeUndefined()
    // A record an older build wrote has no turn ends: the op stands.
    expect(recordedEndBefore({})).toBeUndefined()
    expect(recordedEndBefore(null)).toBeUndefined()
  })

  it('after a restart, the record bounds the turn: the op of this turn stands and the line is told; an op before it does not', () => {
    setThreadsKept(true)
    const ms = recordedEndBefore({ turnEnds: { last: at(5) } })!
    const bound = turnBound(SID, new Date(ms).toISOString())
    const now = byUpdate(10)
    const out = cardLines(now.f, answeredLine(now.id), ALL, bound)
    expect(out.fields.threads).toBeUndefined()
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'yielded', thread: now.id })])
    const before = byUpdate(3)
    expect(cardLines(before.f, answeredLine(before.id), ALL, bound).fields.threads?.map((l) => l.id)).toEqual([before.id])
  })

  it('nothing known (a first turn, or a restart with no report of its own): the op stands', async () => {
    setThreadsKept(true)
    const { f, id } = byUpdate(10)
    expect(opWroteThisTurn(f.threads[0], { sid: SID })).toBe(true)
    const out = cardLines(f, answeredLine(id), ALL, turnBound(SID))
    expect(out.fields.threads).toBeUndefined()
    expect(out.refused.map((r) => r.kind)).toEqual(['yielded'])
    // Told in words of its own: that op may be from any turn, never "of this turn" (review 2026-12-02).
    expect(await refusalText(out.refused[0])).toBe(yieldedUnboundedText(id))
    expect(yieldedUnboundedText(id)).not.toMatch(/this turn/)
    const bounded = cardLines(f, answeredLine(id), ALL, { sid: SID, since: at(8) }).refused[0]
    expect(await refusalText(bounded)).toBe(yieldedText(id))
    expect(bounded.key).toBe(out.refused[0].key)
    // His words after that op: the line answers them, so nothing older stands over it (2026-12-23: an answer with its decision lost). An agent's words are not his.
    const wrote = (more: object) => ({ ...f.threads[0], messages: [...f.threads[0].messages, { id: 'tm-bbbbbb09', at: at(12), text: 'How deep is the bed?', via: 'follow-up' as const, ...more }] })
    expect(opWroteThisTurn(wrote({}), { sid: SID })).toBe(false)
    // The same with the turn before known: a card opened by op between two turns, then his question (2026-12-23, an answer with no buttons).
    expect(opWroteThisTurn(wrote({}), { sid: SID, since: at(8) })).toBe(false)
    expect(opWroteThisTurn(wrote({ delivery: { state: 'delivered', at: at(12), by: 'task:shed' } }), { sid: SID })).toBe(true)
    // Another session's line, or a caller that reads no turn at all, is not held to it.
    expect(opWroteThisTurn(f.threads[0], { sid: 'another-session' })).toBe(false)
    expect(opWroteThisTurn(f.threads[0], undefined)).toBe(false)
  })
})

describe('the turn ends kept in memory', () => {
  it('a full map forgets only the session silent the longest, never every session at once', () => {
    resetTurnEnds()
    for (let i = 0; i < 500; i++) noteTurnEnd(`garden-${i}`, i)
    noteTurnEnd('garden-0', 100_000)
    noteTurnEnd('garden-new', 100_001)
    expect(lastTurnEnd('garden-1')).toBeUndefined()
    expect(lastTurnEnd('garden-0')).toBe(100_000)
    expect(lastTurnEnd('garden-2')).toBe(2)
    expect(lastTurnEnd('garden-new')).toBe(100_001)
    resetTurnEnds()
  })

  // Production 2026-12-02: 14 of 25 turn ends ran the turn-end hook twice, 13 to 54 ms apart (the
  // result, then a snapshot that saw the turn settle). The second hearing read as a turn 54 ms long,
  // so the op the turn had called 12 s before its end read as an older turn's.
  it('an end heard twice is one end: the turn still began at the end before it, and its op stands', () => {
    resetTurnEnds()
    const prev = Date.parse(at(1)), end = Date.parse(at(9)), again = end + 54
    noteTurnEnd(SID, prev)
    expect(noteTurnEnd(SID, end)).toBe(prev)
    // The second hearing answers what the first did, and adds no end.
    expect(noteTurnEnd(SID, again)).toBe(prev)
    expect(lastTurnEnd(SID)).toBe(end)
    for (const asked of [end, again, again + 60_000]) expect(turnBegan(SID, null, asked)).toBe(prev)
    expect(latestEnd(SID, null)).toBe(end)
    const { f } = byUpdate(8)
    expect(opWroteThisTurn(f.threads[0], answerBound(SID, null, again))).toBe(true)
    // An op of the turn before it is still an older turn's.
    expect(opWroteThisTurn(byUpdate(0).f.threads[0], answerBound(SID, null, again))).toBe(false)
    resetTurnEnds()
  })

  it('a record that holds one end twice (written before this) reads it once: with nothing else known the op stands', () => {
    resetTurnEnds()
    const end = Date.parse(at(9))
    const rec = { turnEnds: { last: new Date(end + 54).toISOString(), prev: new Date(end).toISOString() } }
    expect(turnBegan(SID, rec, end + 60_000)).toBeUndefined()
    expect(answerBound(SID, rec, end + 60_000)).toEqual({ sid: SID })
    // With the end before it in memory, the turn began there.
    noteTurnEnd(SID, Date.parse(at(1)))
    expect(turnBegan(SID, rec, end + 60_000)).toBe(Date.parse(at(1)))
    resetTurnEnds()
  })

  it('a settle is dated when the session went idle: a restart\'s ask minutes later falls on the end already on the record', () => {
    resetTurnEnds()
    const prev = Date.parse(at(1)), end = Date.parse(at(9)), heard = Date.parse(at(30))
    const idle = { process_status: 'idle' as const, last_status_change: new Date(end + 41).toISOString() }
    expect(settledEndAt(idle, heard)).toBe(end + 41)
    // A record that does not read idle, holds no time, or a time after the hearing: the hearing's own time.
    expect(settledEndAt({ process_status: 'running', last_status_change: idle.last_status_change }, heard)).toBe(heard)
    expect(settledEndAt({ process_status: 'idle' }, heard)).toBe(heard)
    expect(settledEndAt({ process_status: 'idle', last_status_change: new Date(heard + 5).toISOString() }, heard)).toBe(heard)
    expect(settledEndAt(null, heard)).toBe(heard)
    // After a restart (nothing in memory) the record holds the turn's end and the one before it.
    const rec = { turnEnds: { last: new Date(end + 3).toISOString(), prev: new Date(prev).toISOString() } }
    noteTurnEnd(SID, settledEndAt(idle, heard))
    expect(turnBegan(SID, rec, heard)).toBe(prev)
    expect(opWroteThisTurn(byUpdate(8).f.threads[0], answerBound(SID, rec, heard))).toBe(true)
    // Dated when it was heard, the same settle is a second end, and the op reads as an older turn's.
    resetTurnEnds()
    noteTurnEnd(SID, heard)
    expect(turnBegan(SID, rec, heard)).toBe(end + 3)
    resetTurnEnds()
  })

  it('two ends the same-end time apart or more stay two turns', () => {
    resetTurnEnds()
    const first = Date.parse(at(9))
    noteTurnEnd(SID, first)
    expect(noteTurnEnd(SID, first + SAME_END_MS)).toBe(first)
    expect(turnBegan(SID, null, first + SAME_END_MS)).toBe(first)
    // Three hearings spread over more than the time: the third is a turn of its own.
    resetTurnEnds()
    noteTurnEnd(SID, first); noteTurnEnd(SID, first + SAME_END_MS - 1); noteTurnEnd(SID, first + 2 * SAME_END_MS - 2)
    expect(turnBegan(SID, null, first + 2 * SAME_END_MS)).toBe(first)
    resetTurnEnds()
  })
})

describe('member 2: a summary thread_create wrote is the op\'s', () => {
  it('thread_create leaves no line mark, and its summary stands against a line of the same turn', () => {
    setThreadsKept(true)
    const { f, id } = byCreate(10)
    expect(f.threads[0].lineReplyAt).toBeUndefined()
    expect(opWroteThisTurn(f.threads[0], { sid: SID, since: at(8) })).toBe(true)
    const out = cardLines(f, answeredLine(id), ALL, { sid: SID, since: at(8) })
    expect(out.fields.threads).toBeUndefined()
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'yielded', thread: id })])
  })

  it('a line\'s own summary is still no op\'s', () => {
    const { f, id } = byCreate(2)
    const lined = updateThread(f, id, { reply: 'Oven is in.' }, NODE, at(10), { sid: SID }, { line: true }).file
    expect(opWroteThisTurn(lined.threads[0], { sid: SID, since: at(8) })).toBe(false)
  })
})

describe('member 4: a decision line yields to the op\'s decision card of the same turn', () => {
  const TASK = 'kitchen-op-needs'
  /** The op asked him this turn (minute 10): its summary, the question, and choices with their detail lines. */
  async function seedDecision(): Promise<string> {
    const { f, id } = byUpdate(10)
    const file: ThreadsFile = { ...f, taskId: TASK, threads: f.threads.map((t) => (t.id === id ? {
      ...t, state: 'needs', needsAt: at(10), ask: 'Which hood filter?',
      options: [{ id: 'o1', label: 'Charcoal', recommended: true, detail: 'No duct needed; replace every 3 months.' }, { id: 'o2', label: 'Metal mesh', detail: 'Washable; needs the duct.' }],
    } : t)) }
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify(file))
    return id
  }

  it('the line\'s other summary and choices are not written: the card keeps the op\'s summary and the detail of each choice', async () => {
    const id = await seedDecision()
    const before = (await readThreads(TASK)).threads.find((t) => t.id === id)!
    const line: CardTag = { thread: id, state: 'needs', ask: 'Which filter for the hood?', options: ['Charcoal', 'Mesh'], summary: 'Two filters fit.' }
    expect(await applyNeedsCard(TASK, SID, line, { sid: SID, since: at(8) })).toEqual({ yielded: true })
    expect(await applyNeedsCard(TASK, SID, line, { sid: SID })).toEqual({ yielded: true })
    const after = (await readThreads(TASK)).threads.find((t) => t.id === id)!
    expect(after).toMatchObject({ reply: LONG, ask: before.ask, options: before.options })
  })

  it('a summary a decision line wrote (the op\'s own store write, after the turn\'s recorded end) is no op\'s for the next line', () => {
    resetLineWrote()
    const { f } = byUpdate(10)
    const t = f.threads[0]
    expect(opWroteThisTurn(t, { sid: SID, since: at(8) })).toBe(true)
    noteLineWrote([t])
    expect(opWroteThisTurn(t, { sid: SID, since: at(8) })).toBe(false)
    // A later write of the summary is the op's again.
    expect(opWroteThisTurn({ ...t, replyAt: at(12) }, { sid: SID, since: at(8) })).toBe(true)
    resetLineWrote()
    // Every summary a decision line writes is noted.
    const decision = fs.readFileSync(path.join('src', 'core', 'org', 'reply-card-decision.ts'), 'utf8')
    // All but the close on his words (its thread is closed, no line writes there again).
    expect(decision.match(/await store\.patchThread\(/g)).toHaveLength(3)
    expect(decision.match(/noteLineWrote\(\[await store\.patchThread\(/g)).toHaveLength(2)
    expect(decision).toMatch(/\n  await store\.patchThread\(taskId, card\.thread, \{ close: 'acked'/)
    expect(decision).toMatch(/noteLineWrote\(\[opened\]\)/)
  })

  it('both callers pass the turn\'s bound, and the turn\'s end tells a yielded decision', () => {
    const src = (f: string) => fs.readFileSync(path.join('src', 'core', 'org', f), 'utf8')
    // Inside the reply_turn_threads door (turn-wrote.ts writtenByTurn), which hands its answer back as it is.
    const stop = src('reply-card-stop.ts')
    const doors = callsOf(stop, 'writtenByTurn').filter((c) => c.includes('applyNeedsCard('))
    expect(doors).toHaveLength(1)
    expect(doors[0]).toMatch(/\(\) => applyNeedsCard\(taskId, sid, c, turnBound\(sid, prevEnd\)(?:, saidOut)?\)\)$/)
    // A decision that yielded is never counted as asked.
    expect(stop).toMatch(/const put = await writtenByTurn\(/)
    expect(stop).toMatch(/if \(!put\.yielded\) asked\.push\(needsKey\(c\)\)/)
    const end = src('reply-card.ts')
    expect(end).toMatch(/applyNeedsCard\(task\.id, sessionId, c, bound(?:, saidOut)?\)/)
    expect(end).toMatch(/if \(r\.yielded\) \{ refuse\(refusal\.yielded\(c, !bound\.since, r\.question\)\)/)
  })
})
