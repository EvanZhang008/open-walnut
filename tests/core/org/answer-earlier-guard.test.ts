/**
 * Guard: a door that writes a full answer for a thread (words that read on their own) leaves no
 * earlier message of his there that the writer had read with no answer at all and that came after the
 * thread's last full reply (src/core/org/thread-answer-earlier.ts owedPlain). Holding words under a
 * message keep the old rule (mayFillHeld; review round 3, M1/S1). 2026-12-12: a full answer after his last message went
 * under none of his messages, and the overdue recheck kept sending the node back to the thread.
 *
 * The doors are found in the source: every call in src/ of the writers of an answer under his
 * message (fileAnswer, setAnswers, setThreadAnswers) and of the turn's choice of messages
 * (partMessageIds). Each lies in a function named here, as a full-answer door with its case below,
 * or as no full answer for a thread (with why). A new call anywhere else fails this test until it is
 * sorted and, as a full-answer door, given a case. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { partAnswers, byMessage, type PartSkip } from '../../../src/core/org/reply-part-answers.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { mergeThreads, moveThreadIn, updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { owedPlain } from '../../../src/core/org/thread-answer-earlier.js'
import { answerInReply } from '../../../src/core/sessions/status-thread-line.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const CALL = /\b(fileAnswer|setAnswers|setThreadAnswers|partMessageIds)\(/

/** The full-answer doors, each with the case below that walks it. */
const FULL: Record<string, string> = {
  'src/core/org/reply-part-answers.ts:partAnswers': 'turn part',
  'src/core/org/reply-part-answers.ts:filePartAnswers': 'turn part',
  'src/core/org/threads-model.ts:updateThread': 'node summary',
  'src/core/org/thread-answer-write.ts:setAnswers': 'turn part',
  'web/src/components/org/card-live-thread.ts:liveAnswers': 'live card: tests/web/card-stream-model.test.ts, live equals the stored card',
}

/** Calls that write no full answer for a thread of their own. */
const NOT_FULL: Record<string, string> = {
  'src/core/org/threads-store.ts:setThreadAnswers': 'the store\'s wrapper of setAnswers: whatever its callers hand it',
  'src/core/org/thread-answers.ts:resolveOnce': 'a whole reply read from the chat may be one reply to several threads (answerShareable): it covers only the messages it was read for',
  'src/core/org/thread-held-ask-release.ts:releaseOne': 'the summary already on the card, under his questions since the last ask only (the write that gave it, updateThread, filled the earlier ones)',
  'src/core/org/thread-handed-settle.ts:settleHandedHolds': 'a hand-off\'s result filed under the questions handed with it (resultOfHandOff)',
}

const FN = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? tsFiles(p) : e.name.endsWith('.ts') ? [p] : []
  })
}

/** Every call of a writer, as `file:function` of the top-level function it is in. */
function callSites(): string[] {
  const out = new Set<string>()
  for (const f of [...tsFiles(SRC), path.join(ROOT, 'web/src/components/org/card-live-thread.ts')]) {
    const rel = path.relative(ROOT, f)
    let fn = ''
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      const m = FN.exec(line)
      if (m) fn = m[1]
      if (/^\s*(\*|\/\/)/.test(line) || !CALL.test(line)) continue
      // The definition itself is no call.
      if (/function\s+(fileAnswer|setAnswers|setThreadAnswers|partMessageIds)\(/.test(line)) continue
      out.add(`${rel}:${fn}`)
    }
  }
  return [...out].sort()
}

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 7, 0) + min * 60_000).toISOString()
const his = (id: string, min: number, text: string, more: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', sid: 'sess-bean', ...more } as ThreadMessage)
const HOLD = { text: 'On it.', at: at(2), part: true as const, interim: true as const }
const FULL_WORDS = 'Use poles two metres tall and lean them together, tied at the top with twine, so the wigwam stands in the wind.'

function fileOf(messages: ThreadMessage[], more: Partial<OrgThread> = {}): ThreadsFile {
  return { version: 1, taskId: 'task-bean', threads: [{ id: 'th-bean00000001', title: 'Bean poles', titled: true, state: 'working', messages, createdAt: at(0), updatedAt: at(5), ...more } as OrgThread] } as ThreadsFile
}

/** What the guard holds: no message of his up to `readTo` owed before the write (owedPlain on the thread as it was) is left with no answer after it. */
function owedLeft(before: OrgThread, after: OrgThread, readTo: string): string[] {
  const owed = before.messages.filter((m) => m.at <= readTo && owedPlain(before, m)).map((m) => m.id)
  expect(owed.length, 'the case has owed messages to clear').toBeGreaterThan(0)
  return owed.filter((id) => !after.messages.find((m) => m.id === id)?.answer)
}

/** The shapes every full-answer door must clear: (b) one read by an earlier turn, (c) one a merge brought in after its own turn, (d) one whose answer was taken off; and (a) held words, which keep theirs. */
function shapes(): ThreadMessage[] {
  return [
    his('tm-a1', 1, 'How tall should the bean poles be?', { answer: HOLD }),
    his('tm-b1', 3, 'And should they lean together?'),
    his('tm-d1', 4, 'What wood for the poles?', { answerOff: { at: at(6), by: 'task:bean', replyAt: at(5), sig: 'beef00000000000000000000' } }),
    his('tm-c1', 5, 'Separately, do they need a crossbar?', { arrivedAt: at(7) }),
  ]
}

describe('a full answer leaves no earlier message of his owed one', () => {
  it('every call of a writer of an answer is sorted', () => {
    const sorted = new Set([...Object.keys(FULL), ...Object.keys(NOT_FULL)])
    expect(callSites().filter((c) => !sorted.has(c)), 'a new door: sort it into FULL (with a case) or NOT_FULL').toEqual([])
    expect(Object.keys({ ...FULL, ...NOT_FULL }).filter((k) => !callSites().includes(k)), 'a sorted door no longer in the source').toEqual([])
  })

  it('turn part: an answered line\'s words go under the question of its turn alone, and with none under every earlier message the session read with no answer', () => {
    const file = fileOf([...shapes(), his('tm-e1', 20, 'Separately, how long do the poles last?')])
    const turn = { after: at(10), upTo: at(25) }
    const parts = partAnswers(file, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)
    const r = setAnswers(file, byMessage(parts), { upTo: turn.upTo })
    // 2026-12-23, production: one answer stood under two of his questions. An older one a merge brought in still takes it (arrivedAt).
    expect(r.file.threads[0].messages.filter((m) => m.answer?.text === FULL_WORDS && !m.arrivedAt).map((m) => m.id)).toEqual(['tm-e1'])
    // With no message of his in the turn's own window.
    const quiet = fileOf(shapes())
    const q = setAnswers(quiet, byMessage(partAnswers(quiet, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
    expect(owedLeft(quiet.threads[0], q.file.threads[0], at(10))).toEqual([])
    // Holding words keep the old rule (M1/S1): a newer message of his still waited before the write.
    for (const t of [r.file.threads[0], q.file.threads[0]]) expect(t.messages.find((m) => m.id === 'tm-a1')?.answer).toEqual(HOLD)
  })

  it('a message older than the thread\'s last full reply is never owed (review round 2, M2 repro C)', () => {
    const turn = { after: at(10), upTo: at(25) }
    // Answered by the description (at 2), or by a full answer under a later message of his (at 3). A newer question of
    // his (tm-o9) follows the first in the description's case: his newest one is owed whatever came after it (the next case).
    const byDescription = fileOf([his('tm-o1', 1, 'How tall should the fence be?'), his('tm-o9', 1.5, 'And which gate?')], { reply: 'Two metres, welded mesh.', replyAt: at(2), reply_by: 'task:bean' } as Partial<OrgThread>)
    const byAnswer = fileOf([his('tm-o1', 1, 'How tall should the fence be?'), his('tm-o2', 2, 'Which mesh?', { answer: { text: 'Welded mesh, two metres.', at: at(3), part: true } })])
    for (const file of [byDescription, byAnswer]) {
      expect(owedPlain(file.threads[0], file.threads[0].messages[0])).toBe(false)
      const r = setAnswers(file, byMessage(partAnswers(file, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
      expect(r.file.threads[0].messages[0].answer).toBeUndefined()
      const u = updateThread(file, 'th-bean00000001', { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
      expect(u.thread.messages[0].answer).toBeUndefined()
    }
    expect(byDescription.threads[0].messages[1].id).toBe('tm-o9')
    // A description he wrote himself answers nothing: the message stays owed.
    const his_ = fileOf([his('tm-o1', 1, 'How tall should the fence be?')], { reply: 'Two metres, welded mesh.', replyAt: at(2), reply_by: 'human' } as Partial<OrgThread>)
    expect(owedPlain(his_.threads[0], his_.threads[0].messages[0])).toBe(true)
  })

  it('turn part: holding words, a decision and words that only hold the work file nothing over earlier messages', () => {
    const turn = { after: at(10), upTo: at(25) }
    for (const [state, words] of [['working', FULL_WORDS], ['needs', FULL_WORDS], ['answered', 'On it, I will get back to you shortly.']] as const) {
      const file = fileOf(shapes())
      const r = setAnswers(file, byMessage(partAnswers(file, [{ thread: 'th-bean00000001', part: words, state }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
      expect(r.file.threads[0].messages.find((m) => m.id === 'tm-b1')?.answer, `${state}: no answer under the earlier message`).toBeUndefined()
    }
  })

  it('node summary: its own full answer fills every earlier message it had read', () => {
    const file = fileOf(shapes())
    const r = updateThread(file, 'th-bean00000001', { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
    expect(owedLeft(file.threads[0], r.thread, at(10))).toEqual([])
    expect(r.thread.messages.find((m) => m.id === 'tm-a1')?.answer).toEqual(HOLD)
  })

  it('a hand-off row is never owed (its task\'s result fills it, as before)', () => {
    const t = fileOf([his('tm-h1', 1, 'Who cuts the hazel?', { answer: { ...HOLD, handedTo: ['task-hazel'] } })]).threads[0]
    expect(owedPlain(t, t.messages[0])).toBe(false)
  })

  it('a letter, a plain reaction and his choice keep what they hold', () => {
    const kept = [
      his('tm-l1', 2, 'From the letter', { via: 'letter' }),
      his('tm-p1', 3, 'ok thanks'),
      his('tm-k1', 4, 'Hazel', { answers: { ask_id: 'ask-1' } }),
      // A choice filed from his card's Follow up with no ask id (thread-follow.ts): `chose` only (review r1, m1).
      his('tm-k2', 5, 'Willow', { chose: true }),
    ]
    const turn = { after: at(10), upTo: at(25) }
    const file = fileOf(kept)
    const parts = setAnswers(file, byMessage(partAnswers(file, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
    const summary = updateThread(file, 'th-bean00000001', { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
    for (const t of [parts.file.threads[0], summary.thread]) {
      for (const id of ['tm-l1', 'tm-p1', 'tm-k1', 'tm-k2']) expect(t.messages.find((m) => m.id === id)?.answer, id).toBeUndefined()
    }
  })

  // Review r2, m-a: the summary door fills the messages the turn's end fills (reply-card.ts sawMessage has no check of
  // whose session a message went to), so the two doors never disagree. Before, the summary door kept only messages with
  // this session's sid: one sent to another session, one with no sid, and every message of a thread moved in from a
  // subtask (moveThreadIn keeps the subtask's sid) stayed owed after the lead's full answer.
  it('node summary: every message of his up to what the session read is owed, whatever session it went to, as at the turn\'s end', () => {
    const file = fileOf([his('tm-s1', 3, 'And should they lean together?'), his('tm-s2', 4, 'Separately, which twine?', { sid: 'sess-other' }), his('tm-s3', 5, 'And how deep in the soil?', { sid: undefined })])
    const r = updateThread(file, 'th-bean00000001', { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
    for (const id of ['tm-s1', 'tm-s2', 'tm-s3']) expect(r.thread.messages.find((m) => m.id === id)?.answer?.text, id).toBe(FULL_WORDS)
    expect(owedLeft(file.threads[0], r.thread, at(10))).toEqual([])
  })

  it('node summary: a lead\'s full answer on a thread moved in from a subtask fills the subtask\'s messages of his (review r2, m-a)', () => {
    const sub = fileOf([his('tm-v1', 3, 'Which way should the row face?', { sid: 'sess-sub' })]).threads[0]
    const lead = moveThreadIn({ version: 1, taskId: 'task-lead', threads: [] } as ThreadsFile, sub, { task: 'task-bean', title: 'Beans' }, 'task:bean' as never, at(6)).file
    const before = lead.threads[0]
    expect(before.messages[0].sid).toBe('sess-sub')
    const r = updateThread(lead, before.id, { state: 'answered', reply: FULL_WORDS }, 'task:lead' as never, at(30), { sid: 'sess-lead' }, { readTo: at(10) })
    expect(r.thread.messages.find((m) => m.id === 'tm-v1')?.answer?.text).toBe(FULL_WORDS)
    expect(owedLeft(before, r.thread, at(10))).toEqual([])
  })

  // Review r1, M2 (r1-proof/merge-gap.ts): the thread a message joins had answered another question of his in full under
  // that message (with or without a description before), after the joining message was written and before it came.
  it('a message merged in after the thread\'s last full reply, older than that reply, is owed the next full answer', () => {
    for (const described of [false, true]) {
      const into = { ...fileOf([his('tm-q1', 1, 'How tall should the poles be?', { answer: { text: 'Two metres, hazel, tied at the top with garden twine so they hold.', at: at(10), part: true } })], described ? { reply: 'Hazel poles.', replyAt: at(2), reply_by: 'task:bean' } as Partial<OrgThread> : {}).threads[0], state: 'answered' } as OrgThread
      const from = { ...fileOf([his('tm-m1', 5, 'Separately, do they need a crossbar?')]).threads[0], id: 'th-bean00000002' } as OrgThread
      const file = mergeThreads({ version: 1, taskId: 'task-bean', threads: [into, from] } as ThreadsFile, from.id, into.id, 'task:bean' as never, at(20)).file
      const t = file.threads.find((x) => x.id === into.id)!
      const m = t.messages.find((x) => x.id === 'tm-m1')!
      expect(m.arrivedAt, `described ${described}: it reached the thread at the merge`).toBe(at(20))
      expect(owedPlain(t, m), `described ${described}`).toBe(true)
      const u = updateThread(file, into.id, { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(40), { sid: 'sess-bean' }, { readTo: at(30) })
      expect(u.thread.messages.find((x) => x.id === 'tm-m1')?.answer?.text, `described ${described}`).toBe(FULL_WORDS)
      // The answer under q1 stays q1's.
      expect(u.thread.messages.find((x) => x.id === 'tm-q1')?.answer?.at).toBe(at(10))
    }
  })

  it('turn part: words filed under none of his messages are logged only while one of his there has no answer (review r1, m3)', () => {
    const turn = { after: at(10), upTo: at(25) }
    const line = [{ thread: 'th-bean00000001', part: 'Still checking the hazel stock.', state: 'working' as const }]
    // All his messages answered: the normal case, no row.
    const quiet: PartSkip[] = []
    partAnswers(fileOf([his('tm-n1', 1, 'How tall?', { answer: { text: 'Two metres.', at: at(2), part: true } })]), line, () => true, turn, turn.upTo, undefined, undefined, undefined, quiet)
    expect(quiet).toEqual([])
    // One of his with no answer that the words went under none of: told.
    const told: PartSkip[] = []
    partAnswers(fileOf([his('tm-n2', 1, 'How tall?')]), line, () => true, turn, turn.upTo, undefined, undefined, undefined, told)
    expect(told).toEqual([{ thread: 'th-bean00000001', why: 'no_message' }])
  })

  // 2026-12-20: a working line's words, the reply itself as the card's description (replyIs), were read as the thread's last
  // full reply, so his messages before them were owed nothing for good and every later full answer went under none of them.
  it('a description that is a reply\'s own part is no full reply: the messages before it stay owed, at both doors', () => {
    const held = 'The frame rebuild is stopped: the change stays on a local branch. The soil readings came back at pH 6.5; the crop timing is next.'
    const file = fileOf([his('tm-r1', 1, 'Stop the frame rebuild for now.'), his('tm-r2', 1.4, 'I mean one frame per bed.'), his('tm-r3', 1.8, 'Fine if it crops in the end.')], { reply: held, replyAt: at(3), reply_by: 'task:bean', replyIs: 'reply' } as Partial<OrgThread>)
    const t = file.threads[0]
    for (const m of t.messages) expect(owedPlain(t, m), m.id).toBe(true)
    const turn = { after: at(10), upTo: at(25) }
    const parts = setAnswers(file, byMessage(partAnswers(file, [{ thread: t.id, part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
    const summary = updateThread(file, t.id, { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
    for (const after of [parts.file.threads[0], summary.thread]) expect(owedLeft(t, after, at(10))).toEqual([])
    // The same words written by the node's own thread_update (no replyIs) still answer them (repro C above).
    const own = { ...t, replyIs: undefined }
    expect(owedPlain(own, own.messages[0])).toBe(false)
  })

  // 2026-12-20: continues="#1" on the reply that answered #1 to #3 left #1 with its holding words, as #2 and #3 waited before the write.
  it('turn part: holding words under a message the line\'s continues names are filled, a newer message waiting or not', () => {
    const later = { text: 'Still measuring the rows.', at: at(4), part: true as const, interim: true as const }
    const file = fileOf([his('tm-h1', 1, 'Stop the net rebuild for now.', { answer: HOLD, req: 1 } as Partial<ThreadMessage>), his('tm-h2', 1.4, 'I mean one net per row.', { answer: later, req: 2 } as Partial<ThreadMessage>), his('tm-h3', 1.8, 'Fine if they climb in the end.', { answer: later, req: 3 } as Partial<ThreadMessage>)])
    const turn = { after: at(10), upTo: at(25) }
    const line = (continues?: number[]) => [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' as const, ...(continues ? { continues } : {}) }]
    const fill = (continues?: number[]) => {
      const parts = partAnswers(file, line(continues), () => true, turn, turn.upTo)
      return setAnswers(file, byMessage(parts), { upTo: turn.upTo, continued: new Set(parts.flatMap((p) => p.continued ?? [])) }).file.threads[0]
    }
    // Without the agent's word, the old rule (M1/S1): the newer messages waited, so #1 keeps its holding words.
    const plain = fill()
    expect(plain.messages.find((m) => m.id === 'tm-h1')?.answer).toEqual(HOLD)
    expect(plain.messages.find((m) => m.id === 'tm-h3')?.answer?.text).toBe(FULL_WORDS)
    // Named by continues: all three hold the answer.
    for (const m of fill([1]).messages) expect(m.answer, m.id).toMatchObject({ text: FULL_WORDS, part: true })
    expect(fill([1]).messages.every((m) => !m.answer?.interim)).toBe(true)
    // A number that is no request there names nothing.
    expect(fill([9]).messages.find((m) => m.id === 'tm-h1')?.answer).toEqual(HOLD)
    // One number that is no request there drops the whole attribute, as the server's check does (validateSaid): nothing is named.
    expect(fill([1, 9]).messages.find((m) => m.id === 'tm-h1')?.answer).toEqual(HOLD)
  })

  // 2026-12-20: his newest message, older than the node's own full thread_update summary, was owed nothing by the filing
  // (owedPlain) yet waited for the status answer's reminder, so the node was told to answer it after every turn and no
  // answer could ever go under it.
  it('his newest message the reminder names is owed a full answer, whatever full reply came after it, at both doors', () => {
    const file = fileOf([his('tm-w1', 1, 'Who owns the hedge?', { answer: HOLD }), his('tm-w2', 1.1, 'Explain that to me clearly.'), his('tm-w0', 0.5, 'And the old fence?')].sort((a, b) => a.at.localeCompare(b.at)), { reply: 'The hedge belongs to the allotment board, which trims it twice a year in spring and autumn.', replyAt: at(5), reply_by: 'task:bean' } as Partial<OrgThread>)
    const t = { ...file.threads[0], state: 'answered' } as OrgThread
    const f = { ...file, threads: [t] }
    // The reminder names it, and the rule of what is owed alone no longer would.
    expect(answerInReply(t, { state: 'answered' })).toBe(true)
    expect(owedPlain(t, t.messages.find((m) => m.id === 'tm-w2')!)).toBe(false)
    const turn = { after: at(10), upTo: at(25) }
    const parts = setAnswers(f, byMessage(partAnswers(f, [{ thread: t.id, part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo }).file.threads[0]
    const summary = updateThread(f, t.id, { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) }).thread
    for (const after of [parts, summary]) {
      expect(after.messages.find((m) => m.id === 'tm-w2')?.answer?.text ?? '', 'his newest gets the answer').toContain(FULL_WORDS)
      expect(answerInReply(after, { state: 'answered' }), 'and the reminder ends').toBe(false)
      // An older one the summary came after keeps repro C; holding words keep M1/S1.
      expect(after.messages.find((m) => m.id === 'tm-w0')?.answer).toBeUndefined()
      expect(after.messages.find((m) => m.id === 'tm-w1')?.answer).toEqual(HOLD)
    }
  })
})
