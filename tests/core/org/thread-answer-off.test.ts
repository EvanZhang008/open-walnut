/**
 * The node takes a wrongly attached answer off a person's message (thread_update `answer_off`;
 * src/core/org/thread-answer-off.ts). The chat's next reply can be filed under a question it does
 * not answer, so it must be removable, and the answers job must not put it back.
 *
 *   - the answer comes off, the message keeps a mark (when, by whom, the reply's time and
 *     signature), the thread reads working unless the same write names a state;
 *   - refused for a message with no answer, a letter's own reply, an answer he reacted to (his later
 *     words, his read mark, his Acknowledge), a closed thread, and a malformed id;
 *   - the same reply never goes back: not through setAnswers (the answers job and the turn's end),
 *     the answers job's own reading of the chat, the answered check, nor a move that carries the
 *     message's other copy; a later reply in other words may answer it, and ends the mark;
 *   - read from disk: a malformed mark goes, a refused answer an older release put back comes off
 *     again, and another answer under it ends the mark;
 *   - back and forth with the last release: its own reader (git show of the newest release tag)
 *     reads the new file with the answer gone and the mark kept, may put the reply back, and the new
 *     reader reads what it wrote as before.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  emptyThreads, fileMessage, moveThreadIn, normalizeThreads, setAnswers, THREAD_ANSWER_MAX, updateThread, ThreadError,
  type OrgThread, type ThreadAnswer, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { ANSWER_SIG_CHARS, answerMayAttach, answerSig } from '../../../src/core/org/thread-answer-off.js'
import { answersFromRows, type AnswerRow } from '../../../src/core/org/thread-answers.js'

const TASK = 'orchard-answer-off'
const NODE = `task:${TASK}` as const
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

const QUESTION = 'Which paper boat reaches the far side of the pond first?'
const WRONG = 'The hedge by the north fence needs a trim before the frost.'
const RIGHT = 'The blue boat with the tall sail reaches the far side first.'

/** His question at minute 0, Walnut's answer from the chat under it at minute 1 (the wrong reply), the thread answered. */
function answered(text = WRONG): { f: ThreadsFile; thread: string; message: string } {
  const a = fileMessage(emptyThreads(TASK), { text: QUESTION, via: 'chat', at: at(0) })
  let f = setAnswers(a.file, new Map([[a.message.id, { text, at: at(1) }]])).file
  f = updateThread(f, a.thread.id, { state: 'answered' }, NODE, at(1)).file
  return { f, thread: a.thread.id, message: a.message.id }
}

const msg = (f: ThreadsFile, thread: string) => f.threads.find((t) => t.id === thread)!.messages[0]
const refusal = (fn: () => unknown): ThreadError => {
  try { fn() } catch (err) { if (err instanceof ThreadError) return err; throw err }
  throw new Error('not refused')
}

describe('answer_off takes Walnut\'s answer off his message', () => {
  it('a decision the card asks him stays asked, with its choices, when a wrong answer comes off another message there', () => {
    const w = answered()
    const f = updateThread(w.f, w.thread, { state: 'needs', ask: 'Which sail goes on the blue boat?', options: [{ label: 'The tall one' }, { label: 'The wide one' }], user_kind: 'user_own', user_kind_why: 'It is his boat' }, NODE, at(2)).file
    const before = f.threads.find((t) => t.id === w.thread)!
    expect(before.options?.length).toBe(2)
    const r = updateThread(f, w.thread, { answer_off: w.message }, NODE, at(3))
    expect(r.thread.messages[0].answer).toBeUndefined()
    expect(r.thread).toMatchObject({ state: 'needs', ask: before.ask, options: before.options, needsAt: before.needsAt })
  })

  it('the answer goes, the mark stays, the thread reads working', () => {
    const w = answered()
    const r = updateThread(w.f, w.thread, { answer_off: w.message }, NODE, at(3))
    expect(r.thread.state).toBe('working')
    expect(r.thread.messages[0].answer).toBeUndefined()
    expect(r.thread.messages[0].answerOff).toEqual({ at: at(3), by: NODE, replyAt: at(1), sig: answerSig(WRONG) })
    // His words stay as they were.
    expect(r.thread.messages[0].text).toBe(QUESTION)
  })

  it('a state named in the same write wins; a person may do it as well as the node', () => {
    const w = answered()
    expect(updateThread(w.f, w.thread, { answer_off: w.message, state: 'pending' }, NODE, at(3)).thread.state).toBe('pending')
    expect(updateThread(w.f, w.thread, { answer_off: w.message }, 'human', at(3)).thread.messages[0].answerOff?.by).toBe('human')
  })

  it('refused: no such message, no answer on it, a malformed id, with a close', () => {
    const w = answered()
    expect(refusal(() => updateThread(w.f, w.thread, { answer_off: 'tm-00aa00aa00aa' }, NODE, at(3)))).toMatchObject({ code: 'no_message', status: 404 })
    const off = updateThread(w.f, w.thread, { answer_off: w.message }, NODE, at(3)).file
    expect(refusal(() => updateThread(off, w.thread, { answer_off: w.message }, NODE, at(4)))).toMatchObject({ code: 'no_message', status: 409 })
    expect(refusal(() => updateThread(w.f, w.thread, { answer_off: 'all' }, NODE, at(3)))).toMatchObject({ code: 'bad_input', status: 400 })
    expect(refusal(() => updateThread(w.f, w.thread, { answer_off: w.message, close: 'dropped' }, NODE, at(3)))).toMatchObject({ code: 'bad_input' })
  })

  it('refused for an answer he reacted to: his later ok on its card, his read mark, his Acknowledge', () => {
    const w = answered()
    const followed = fileMessage(w.f, { text: 'ok, thanks', via: 'follow-up', threadId: w.thread, at: at(5) }).file
    expect(refusal(() => updateThread(followed, w.thread, { answer_off: w.message }, NODE, at(6)))).toMatchObject({ code: 'he_has_it' })
    const known = updateThread(w.f, w.thread, { known: 'all' }, 'human', at(5)).file
    expect(refusal(() => updateThread(known, w.thread, { answer_off: w.message }, NODE, at(6)))).toMatchObject({ code: 'he_has_it' })
    const acked = { ...w.f, threads: w.f.threads.map((t) => ({ ...t, ackedAt: at(5) })) }
    expect(refusal(() => updateThread(acked, w.thread, { answer_off: w.message }, NODE, at(6)))).toMatchObject({ code: 'he_has_it' })
  })

  it('refused for a letter\'s own reply and on a closed thread', () => {
    const a = fileMessage(emptyThreads(TASK), { text: 'Yes, label the top shelf.', via: 'letter', letter: 'lt-00aa00aa', about: 'Shelf labels', at: at(0) })
    const f = setAnswers(a.file, new Map([[a.message.id, { text: 'Labelled.', at: at(1), from: 'letter' as const }]])).file
    expect(refusal(() => updateThread(f, a.thread.id, { answer_off: a.message.id }, NODE, at(3)))).toMatchObject({ code: 'bad_input' })
    const w = answered()
    const closed = updateThread(w.f, w.thread, { close: 'dropped' }, 'human', at(2)).file
    expect(refusal(() => updateThread(closed, w.thread, { answer_off: w.message }, NODE, at(3)))).toMatchObject({ code: 'thread_closed' })
  })
})

describe('the reply taken off never goes back; a later one may answer', () => {
  const off = () => {
    const w = answered()
    return { ...w, f: updateThread(w.f, w.thread, { answer_off: w.message }, NODE, at(3)).file }
  }

  it('setAnswers (the answers job, the turn\'s end) refuses the same reply, and one no later than it', () => {
    const w = off()
    expect(setAnswers(w.f, new Map([[w.message, { text: WRONG, at: at(1) }]])).changed).toEqual([])
    expect(setAnswers(w.f, new Map([[w.message, { text: 'An older word.', at: at(0.5) }]])).changed).toEqual([])
    // The same words read again at another time (another copy of the chat) stay off too.
    expect(setAnswers(w.f, new Map([[w.message, { text: WRONG, at: at(9) }]])).changed).toEqual([])
  })

  it('a later reply in other words is kept, and the mark ends', () => {
    const w = off()
    const r = setAnswers(w.f, new Map([[w.message, { text: RIGHT, at: at(8) }]]))
    expect(r.changed).toEqual([w.thread])
    expect(msg(r.file, w.thread).answer?.text).toBe(RIGHT)
    expect(msg(r.file, w.thread).answerOff).toBeUndefined()
  })

  it('the answers job reads the same reply from the chat and keeps nothing', () => {
    const w = off()
    const rows: AnswerRow[] = [
      { role: 'user', sentBy: 'person', text: QUESTION, timestamp: at(0) },
      { role: 'assistant', text: WRONG, timestamp: at(1) },
      { role: 'user', sentBy: 'person', text: 'Something else entirely', timestamp: at(30) },
    ]
    expect(answersFromRows(w.f.threads[0].messages, rows, { wholeUntil: at(40) }).size).toBe(0)
    // Unmarked, the same rows answer it: the mark is what holds it off.
    const { answerOff: _mark, ...unmarked } = w.f.threads[0].messages[0]
    expect(answersFromRows([unmarked], rows, { wholeUntil: at(40) }).size).toBe(1)
  })

  it('a move run again carries the mark, never the other copy\'s answer back', () => {
    const w = off()
    const here = w.f.threads[0]
    const withAnswer = answered().f.threads[0]
    // The source still holds the message with its answer (it moved before the answer came off here).
    const { answerOff: _mark, ...plain } = here.messages[0]
    const src: OrgThread = { ...here, messages: [{ ...plain, answer: withAnswer.messages[0].answer! }] }
    const r = moveThreadIn(w.f, src, { task: 'orchard-other', title: 'Other' }, NODE, at(10))
    expect(r.thread.messages[0].answer).toBeUndefined()
    expect(r.thread.messages[0].answerOff?.sig).toBe(answerSig(WRONG))
  })
})

describe('read from disk', () => {
  it('a malformed mark goes; a refused answer an older release put back comes off again; another answer ends the mark', () => {
    const w = answered()
    const t = w.f.threads[0]
    const mark = { at: at(3), by: NODE, replyAt: at(1), sig: answerSig(WRONG) }
    const read = (m: Record<string, unknown>) => normalizeThreads({ ...w.f, threads: [{ ...t, messages: [{ ...t.messages[0], ...m }] }] }, TASK).threads[0].messages[0]
    expect(read({ answerOff: { at: at(3) } }).answerOff).toBeUndefined()
    expect(read({ answerOff: { at: at(3) } }).answer?.text).toBe(WRONG)
    const back = read({ answerOff: mark })
    expect(back.answer).toBeUndefined()
    expect(back.answerOff).toEqual(mark)
    const other = read({ answerOff: mark, answer: { text: RIGHT, at: at(8) } })
    expect(other.answer?.text).toBe(RIGHT)
    expect(other.answerOff).toBeUndefined()
  })

  it('a clipped stored answer and its whole reply have one signature', () => {
    expect(THREAD_ANSWER_MAX - 1).toBeGreaterThanOrEqual(ANSWER_SIG_CHARS)
    const long = 'the seed list reads '.repeat(1200)
    const stored = `${long.slice(0, THREAD_ANSWER_MAX - 1)}…`
    expect(answerSig(stored, true)).toBe(answerSig(long))
    expect(answerMayAttach({ answerOff: { at: at(3), by: NODE, replyAt: at(1), sig: answerSig(stored, true) } }, { text: long, at: at(9) })).toBe(false)
  })
})

const ROOT = path.resolve(__dirname, '../../..')

/** The newest release tag's threads model, run against today's helpers (as thread-merged-record.test.ts reads it). Null when this clone has no such tag. */
function releaseReader(): string | null {
  let tags: string[] = []
  try { tags = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean) } catch { return null }
  if (!tags.length) return null
  let src = ''
  try { src = execFileSync('git', ['show', `${tags[0]}:src/core/org/threads-model.ts`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
  // Today's mark is not in that release (that is the point): its reader must not know it.
  if (!src || src.includes('answerOff')) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-release-reader-'))
  const org = path.join(ROOT, 'src/core/org/')
  const core = path.join(ROOT, 'src/core/')
  const file = path.join(dir, 'threads-model.ts')
  fs.writeFileSync(file, src.replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${org}${p}'`).replace(/from '\.\.\/([^']+)'/g, (_m, p: string) => `from '${core}${p}'`))
  return file
}

type ReleaseModel = {
  normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile
  setAnswers: (file: ThreadsFile, answers: ReadonlyMap<string, ThreadAnswer>) => { file: ThreadsFile; changed: string[] }
}

describe('back and forth with the last release', () => {
  const reader = releaseReader()
  const taken = () => {
    const w = answered()
    return { ...w, f: updateThread(w.f, w.thread, { answer_off: w.message }, NODE, at(3)).file }
  }

  it.skipIf(!reader)('the release reads the new file: his message without the answer, the thread working, the mark kept for the way back', async () => {
    const old = await import(reader!) as ReleaseModel
    const w = taken()
    const read = old.normalizeThreads(JSON.parse(JSON.stringify(w.f)), TASK)
    expect(read.threads[0]).toMatchObject({ id: w.thread, state: 'working' })
    expect(read.threads[0].messages[0]).toMatchObject({ id: w.message, text: QUESTION })
    expect(read.threads[0].messages[0].answer).toBeUndefined()
    expect(read.threads[0].messages[0].answerOff?.sig).toBe(answerSig(WRONG))
  })

  it.skipIf(!reader)('the release may put the same reply back (docs/reference/threads.md says so); this one takes it off again on read', async () => {
    const old = await import(reader!) as ReleaseModel
    const w = taken()
    const back = old.setAnswers(old.normalizeThreads(JSON.parse(JSON.stringify(w.f)), TASK), new Map([[w.message, { text: WRONG, at: at(1) }]]))
    expect(back.changed).toEqual([w.thread])
    const ours = normalizeThreads(JSON.parse(JSON.stringify(back.file)), TASK)
    expect(ours.threads[0].messages[0].answer).toBeUndefined()
    expect(ours.threads[0].messages[0].answerOff?.sig).toBe(answerSig(WRONG))
  })

  it.skipIf(!reader)('the new reader reads what the release wrote as before: no mark, its answer kept', async () => {
    const old = await import(reader!) as ReleaseModel
    const a = fileMessage(emptyThreads(TASK), { text: QUESTION, via: 'chat', at: at(0) })
    const theirs = old.setAnswers(a.file, new Map([[a.message.id, { text: WRONG, at: at(1) }]])).file
    const ours = normalizeThreads(JSON.parse(JSON.stringify(theirs)), TASK)
    expect(ours.threads[0].messages[0].answer?.text).toBe(WRONG)
    expect(ours.threads[0].messages[0].answerOff).toBeUndefined()
  })
})
