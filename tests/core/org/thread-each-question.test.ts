/**
 * How the filing treats his questions (threads-model.ts fileMessage). Once the home of the experiment threads_each_question (2026-11-25:
 * each question its own thread, never merged before its answer), removed 2026-12-19: only the agent
 * files his messages, so no chat message joins another for its timing, a question or not.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-each-question'))

import {
  emptyThreads, fileMessage, setAnswers, updateThread,
  type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'

const TASK = 'fence-each-question'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-11-25T09:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec) })

const Q_A = 'which paint holds best on the garden fence?'
const Q_B = 'how many coats does the fence need before winter'
const REMARK = 'the north side gets the most rain'

/** His question A, then 3.5 minutes later question B on the same subject (the reported case's timing). */
function twoQuestions(): { f: ThreadsFile; a: string; b: string } {
  const one = chat(emptyThreads(TASK), Q_A, 0)
  const a = one.thread.id
  let f = setAnswers(one.file, new Map([[one.message.id, { text: 'Looking at outdoor paints.', at: at(20) }]])).file
  f = updateThread(f, a, { title: 'Outdoor paint choice for the north garden fence', state: 'working' }, NODE, at(30)).file
  const two = chat(f, Q_B, 60)
  return { f: two.file, a, b: two.thread.id }
}

describe('filing his chat message (fileMessage)', () => {
  it('his question right after another opens its own thread, and so does a remark: no join by timing', () => {
    const { f, a, b } = twoQuestions()
    expect(b).not.toBe(a)
    expect(f.threads.find((t) => t.id === b)!.messages.map((m) => m.text)).toEqual([Q_B])
    expect(f.threads.find((t) => t.id === a)!.messages.map((m) => m.text)).toEqual([Q_A])
    const r = chat(f, REMARK, 80)
    expect(r.created).toBe(true)
    expect(r.joined).toBeUndefined()
  })

  it('nor does anything he writes later, an ok or a question', () => {
    const { f } = twoQuestions()
    for (const words of ['ok thanks', 'does the paint need a primer first']) {
      const r = chat(f, words, 3 * 3600)
      expect([r.created, r.joined], words).toEqual([true, undefined])
    }
  })

  it('a Follow up that names a thread goes to that thread', () => {
    const { f, a } = twoQuestions()
    const r = fileMessage(f, { text: 'and how long does it take to dry?', via: 'follow-up', threadId: a, at: at(90) })
    expect(r.thread.id).toBe(a)
    expect(r.created).toBe(false)
  })
})
