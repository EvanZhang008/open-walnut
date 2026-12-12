/**
 * Guard: a door that writes a full answer for a thread (words that read on their own) leaves no
 * earlier message of his there that the writer had read with no answer or only plain holding words
 * (src/core/org/thread-answer-earlier.ts). 2026-12-12: a full answer after his last message went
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
import { partAnswers, byMessage } from '../../../src/core/org/reply-part-answers.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { owedPlain } from '../../../src/core/org/thread-answer-earlier.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
const CALL = /\b(fileAnswer|setAnswers|setThreadAnswers|partMessageIds)\(/

/** The full-answer doors, each with the case below that walks it. */
const FULL: Record<string, string> = {
  'src/core/org/reply-part-answers.ts:partAnswers': 'turn part',
  'src/core/org/reply-part-answers.ts:filePartAnswers': 'turn part',
  'src/core/org/threads-model.ts:updateThread': 'node summary',
  'src/core/org/thread-answer-write.ts:setAnswers': 'turn part',
}

/** Calls that write no full answer for a thread of their own. */
const NOT_FULL: Record<string, string> = {
  'src/core/org/threads-store.ts:setThreadAnswers': 'the store\'s wrapper of setAnswers: whatever its callers hand it',
  'src/core/org/thread-answers.ts:resolveOnce': 'a whole reply read from the chat may be one reply to several threads (answerShareable): it covers only the messages it was read for',
  'src/core/org/thread-answered-check.ts:answerOne': 'a whole reply a model judged the answer to the messages it names: shareable, never a thread\'s own words',
  'src/core/org/thread-handed-settle.ts:settleHandedHolds': 'a hand-off\'s result filed under the questions handed with it (resultOfHandOff)',
  'web/src/components/org/card-live-thread.ts:liveAnswers': 'the live card while words stream: the stored card files the turn\'s end',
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

/** What the guard holds: no message of his up to `readTo` is still owed after the write. */
function owedLeft(t: OrgThread, readTo: string): string[] {
  return t.messages.filter((m) => m.at <= readTo && owedPlain(t, m)).map((m) => m.id)
}

/** The shapes every full-answer door must clear: (a) held words behind a newer unanswered one, (b) one read by an earlier turn, (d) one whose answer was taken off. */
function shapes(): ThreadMessage[] {
  return [
    his('tm-a1', 1, 'How tall should the bean poles be?', { answer: HOLD }),
    his('tm-b1', 3, 'And should they lean together?'),
    his('tm-d1', 4, 'What wood for the poles?', { answerOff: { at: at(6), by: 'task:bean', replyAt: at(5), sig: 'beef00000000000000000000' } }),
  ]
}

describe('a full answer leaves no earlier message of his owed one', () => {
  it('every call of a writer of an answer is sorted', () => {
    const sorted = new Set([...Object.keys(FULL), ...Object.keys(NOT_FULL)])
    expect(callSites().filter((c) => !sorted.has(c)), 'a new door: sort it into FULL (with a case) or NOT_FULL').toEqual([])
    expect(Object.keys({ ...FULL, ...NOT_FULL }).filter((k) => !callSites().includes(k)), 'a sorted door no longer in the source').toEqual([])
  })

  it('turn part: an answered line\'s words go under every earlier message the session read', () => {
    const file = fileOf([...shapes(), his('tm-c1', 20, 'Separately, how long do the poles last?')])
    const turn = { after: at(10), upTo: at(25) }
    const parts = partAnswers(file, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)
    const r = setAnswers(file, byMessage(parts), { upTo: turn.upTo })
    expect(owedLeft(r.file.threads[0], at(20))).toEqual([])
    // Even with no message of his in the turn's own window.
    const quiet = fileOf(shapes())
    const q = setAnswers(quiet, byMessage(partAnswers(quiet, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
    expect(owedLeft(q.file.threads[0], at(10))).toEqual([])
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
    expect(owedLeft(r.thread, at(10))).toEqual([])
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
    ]
    const turn = { after: at(10), upTo: at(25) }
    const file = fileOf(kept)
    const parts = setAnswers(file, byMessage(partAnswers(file, [{ thread: 'th-bean00000001', part: FULL_WORDS, state: 'answered' }], () => true, turn, turn.upTo)), { upTo: turn.upTo })
    const summary = updateThread(file, 'th-bean00000001', { state: 'answered', reply: FULL_WORDS }, 'task:bean' as never, at(30), { sid: 'sess-bean' }, { readTo: at(10) })
    for (const t of [parts.file.threads[0], summary.thread]) {
      for (const id of ['tm-l1', 'tm-p1', 'tm-k1']) expect(t.messages.find((m) => m.id === id)?.answer, id).toBeUndefined()
    }
  })
})
