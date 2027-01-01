/** Which message an emoji lands on, what it settles, and what a turn left him (src/core/org/message-reactions.ts, sessions/report-phase.ts personsAnswer). Invented garden data. */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import { noteTurnLeft, reactedOwed, turnLeft, turnLeftAt, withReactions } from '../../../src/core/org/message-reactions.js'
import { nodeStands } from '../../../src/core/org/thread-status5.js'
import { answeredReadable } from '../../../src/core/org/thread-answered-readable.js'
import { answerInReply } from '../../../src/core/sessions/status-thread-line.js'
import { personsAnswer } from '../../../src/core/sessions/report-phase.js'
import { deriveUserStatus, type StatusReport } from '../../../src/core/user-status.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'

const UP = '\u{1F44D}', SID = 's-1'
const at = (m: number) => new Date(Date.UTC(2026, 11, 30, 8, m)).toISOString()
const msg = (id: string, m: number, more: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(m), text: `words ${id}`, via: 'chat', sid: SID, ...more })
const thread = (id: string, messages: ThreadMessage[]): OrgThread => ({ id, title: id, state: 'working', createdAt: at(0), updatedAt: at(0), messages } as OrgThread)
const file = (...threads: OrgThread[]) => ({ threads } as ThreadsFile)
const turn = { sid: SID, after: at(10), upTo: at(30) }
const put = (f: ThreadsFile, react: object, alone = true, saw = () => true) => withReactions(f, { reacts: [{ emoji: UP, ...react }], turn, saw, at: at(30), by: 'task:t', alone })
const marks = (f: ThreadsFile) => f.threads.flatMap((t) => t.messages.map((m) => [m.id, m.reactions?.[0]?.emoji ?? '-', !!m.asksNothing]))
const A = 'th-aaaaaaaaaaaa', B = 'th-bbbbbbbbbbbb'

describe('where the emoji goes', () => {
  it('two lines he wrote in a row: the newer carries it, and neither waits on', () => {
    expect(marks(put(file(thread(A, [msg('m0', 5), msg('m1', 11), msg('m2', 12)])), {}).file)).toEqual([['m0', '-', false], ['m1', '-', true], ['m2', UP, true]])
  })
  it('a number is a Request: the newest message of it the turn read, never its first', () => {
    const f = file(thread(A, [msg('m1', 5, { req: 4 }), msg('m2', 12, { req: 4 }), msg('m3', 13, { req: 5 })]))
    expect(marks(put(f, { thread: A, no: 4 }).file)).toEqual([['m1', '-', false], ['m2', UP, true], ['m3', '-', false]])
  })
  it('request= names the matter: his newest of it the turn read, and what he asked on another one there still waits', () => {
    const f = file(thread(A, [msg('m1', 5, { req: 4, asks: 'The beds' }), msg('m2', 12, { req: 5, sameAs: 'm1' }), msg('m3', 13, { req: 6, asks: 'The hose' })]))
    expect(marks(put(f, { thread: A, request: 4 }).file)).toEqual([['m1', '-', false], ['m2', UP, true], ['m3', '-', false]])
    // With no number, both are what the emoji is said of.
    expect(marks(put(f, { thread: A }).file)).toEqual([['m1', '-', false], ['m2', '-', true], ['m3', UP, true]])
  })
  it('request= with his messages\' ids: each of them, read in this turn or before, and no other', () => {
    const f = file(thread(A, [msg('m1', 5, { req: 4, asks: 'The beds' }), msg('m2', 6, { req: 4 }), msg('m3', 12, { req: 4 })]))
    expect(marks(put(f, { thread: A, ids: ['m1', 'm2'] }).file)).toEqual([['m1', '-', true], ['m2', UP, true], ['m3', '-', false]])
    // A turn with words of the agent's settles nothing by it, and names where nothing was settled.
    expect(put(f, { thread: A, ids: ['m1'] }, false).idle).toEqual([])
  })
  it('a message the turn never read takes nothing', () => {
    expect(put(file(thread(A, [msg('m1', 12)])), {}, true, () => false).changed).toEqual([])
    expect(put(file(thread(A, [msg('m1', 5)])), {}).changed).toEqual([])
  })
  it('his question whose line says it still waits, one with an answer, and a turn with words settle nothing', () => {
    expect(marks(put(file(thread(A, [msg('m1', 12)])), { open: true }).file)).toEqual([['m1', UP, false]])
    expect(marks(put(file(thread(A, [msg('m1', 12, { answer: { text: 'It is dug.', at: at(20) } })])), {}).file)).toEqual([['m1', UP, false]])
    expect(marks(put(file(thread(A, [msg('m1', 12)])), {}, false).file)).toEqual([['m1', UP, false]])
  })
  it('the same turn read twice changes nothing the second time', () => {
    const once = put(file(thread(A, [msg('m1', 12)])), {}).file
    expect(put(once, {}).changed).toEqual([])
  })
})

describe('a card he had acknowledged', () => {
  const acked = (more: Partial<OrgThread>, his: Partial<ThreadMessage>) => ({ ...thread(A, [msg('m1', 5, { answer: { text: 'Beans.', at: at(6) } }), msg('m2', 12, { ...his, cardWas: { state: 'pending' } })]), ackedAt: at(11), ...more } as OrgThread)
  const stands = (f: ThreadsFile) => nodeStands(f.threads[0]! as never, {})
  it('stands where it stood once an emoji is all he got: done is done, never put aside', () => {
    const f = put(file(acked({ ackedResult: true }, {})), { thread: A }).file
    expect([f.threads[0]!.state, stands(f)]).toEqual(['pending', 'done'])
  })
  it('his words still waiting, or with an emoji that says an answer is owed, keep it at work', () => {
    expect([stands(file(acked({ ackedResult: true }, {}))), stands(put(file(acked({ ackedResult: true }, {})), { thread: A, open: true }).file)]).toEqual(['wip', 'wip'])
  })
})

describe('the Stop check asks no line where the emoji stands', () => {
  const m1 = msg('m1', 11), m2 = msg('m2', 12), a = thread(A, [m1]), b = thread(B, [m2]), owed = [{ t: a, m: m1 }, { t: b, m: m2 }]
  it('the thread of his newest message, or the one it names; the other is asked still', () => {
    expect([...reactedOwed(file(a, b), [{ emoji: UP }], owed)]).toEqual([B])
    expect([...reactedOwed(file(a, b), [{ emoji: UP, thread: A }], owed)]).toEqual([A])
  })
})

describe('a card where all he said got an emoji', () => {
  it('ends without words: none are asked for, and none of the status answer\'s are put there to read', () => {
    const open = thread(A, [msg('m1', 12)]), settled = put(file(open), {}).file.threads[0]!
    expect(answerInReply(open, { state: 'answered' } as never)).toBe(true)
    expect(answerInReply(settled, { state: 'answered' } as never)).toBe(false)
    expect(answeredReadable(settled, { ...settled, state: 'answered' }, 'The seeds are ordered.')).toEqual({ ok: true })
    expect(answeredReadable(open, { ...open, state: 'answered' }, undefined)).toEqual({ refuse: true })
  })
})

describe('what a turn left him', () => {
  const LINE = `<walnut-card react="${UP}"/>`, WIP = `<walnut-card thread="${A}" state="wip" react="${UP}" owed="yes" latest="On it"/>`
  it('an emoji alone, a line between tool calls or not', () => {
    expect(turnLeft({ result: LINE })).toEqual({ only: true, owed: false, words: false })
    expect(turnLeft({ result: LINE, replies: ['Saving that.', LINE] })).toEqual({ only: true, owed: false, words: false })
    expect(turnLeft({ result: WIP })).toEqual({ only: true, owed: true, words: false })
    // The matter goes on, his message does not: only the line's own word keeps it owed.
    expect(turnLeft({ result: WIP.replace(' owed="yes"', '') })).toEqual({ only: true, owed: false, words: false })
  })
  it('an answer earlier in the turn is something to read: the reply a Stop note sent on, or words for a card', () => {
    expect(turnLeft({ result: LINE, answerBefore: ['The hose is 15 m.'] }).only).toBe(false)
    expect(turnLeft({ result: LINE, replies: [`The hose is 15 m.\n<walnut-card thread="${A}" state="done"/>`, LINE] }).only).toBe(false)
  })
  it('an emoji first and a card line the Stop check asked for after it is still an emoji alone', () => {
    expect(turnLeft({ result: `<walnut-card thread="${A}" state="done"/>`, answerBefore: [LINE], replies: [LINE, `<walnut-card thread="${A}" state="done"/>`] }).only).toBe(true)
  })
  it('hands nothing back; the later turn that answers does, though he wrote nothing since', () => {
    const sent = at(11), end = Date.parse(at(12)), later = Date.parse(at(20)), says = { only: false, owed: false, words: true }, silent = { only: false, owed: false, words: false }
    expect(personsAnswer(sent, end, undefined, { only: true, owed: false, words: false })).toEqual({ answered: false, reacted: 'settled' })
    expect(personsAnswer(sent, end, undefined, { only: true, owed: true, words: false })).toEqual({ answered: false, reacted: 'owed' })
    const owed = { turn_ended_at: at(12), reacted: 'owed' as const }
    expect(personsAnswer(sent, later, owed, silent)).toEqual({ answered: false, reacted: 'owed' })
    expect(personsAnswer(sent, later, owed, says)).toEqual({ answered: true })
    // With nothing owed, a later turn's words are no answer to him, as before; and the same end asked again keeps its word.
    expect(personsAnswer(sent, later, { turn_ended_at: at(12), reacted: 'settled' }, says)).toEqual({ answered: false })
    expect(personsAnswer(sent, end, { turn_ended_at: at(12), reacted: 'settled' }, undefined)).toEqual({ answered: false, reacted: 'settled' })
    expect(personsAnswer(sent, end, undefined, undefined)).toEqual({ answered: true })
  })
  it('one end heard twice, the second time with no words, is one turn; a later silent end is its own', () => {
    noteTurnLeft('s-2', 1_000, 1_000, { result: LINE, replies: [LINE] })
    noteTurnLeft('s-2', 1_085, 1_080, { result: '', replies: [] })
    for (const t of [1_000, 1_080, 1_085]) expect(turnLeftAt('s-2', t)?.only).toBe(true)
    noteTurnLeft('s-2', 90_000, 90_000, { result: '' })
    expect(turnLeftAt('s-2', 90_000)?.only).toBe(false)
    expect(turnLeftAt('s-2', 1_000)).toBeUndefined()
  })
  it('a task whose turn left an emoji waits for his next message: no answer to read', () => {
    const report = { state: 'needs', at: at(12), now: 'The seeds are ordered.', reacted: 'settled' } as StatusReport
    const read = (r: StatusReport) => deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: r } as never, Date.parse(at(13)))
    expect(read(report)).toMatchObject({ state: 'waiting', waitingOn: 'Your next message' })
    expect(read({ ...report, reacted: undefined })).toMatchObject({ state: 'read' })
  })
})
