/**
 * His question is read as his message whatever Walnut put around his words in the chat row
 * (src/core/org/thread-answer-rows.ts hisWordsInRow), on a real server. 2026-12-04, a build of the
 * quoted hand-off: the queue handed the CLI his question and a Walnut notice that waited behind it
 * as ONE line, the row no longer matched his message, and the answered check dropped the question:
 * the lead's plain-words answer never marked it answered, and his card kept waiting.
 *
 * He asks in the chat of a lead that keeps Threads; the turn ends with a plain-words answer and no
 * card line for the thread; the status question the turn-complete hook arms is answered, and the
 * answered check reads the turn's reply from the transcript.
 *
 *   1. a Walnut notice after his words in the row: the question reads answered;
 *   2. a hint and a note in front of his words: the same;
 *   3. his very words inside another session's mail (the row is the agent's): not his message, so
 *      the turn's answered check (waited for until it finishes) marks nothing answered.
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the status
 * question and its answer, the transcript projection (sentBy, personText), the answered check.
 * Mocked: constants, the daemon file reader, the CLI (a recorded fake session), the fast model at its
 * one seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-row-words'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
/** Each answered check the turn end starts, as it runs (the real one, watched). */
const checks = vi.hoisted(() => [] as Array<Promise<{ marked: number }>>)
vi.mock('../../src/core/org/thread-answered-check.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/thread-answered-check.js')>()
  return { ...real, checkTurnVerdict: (...args: Parameters<typeof real.checkTurnVerdict>) => { const run = real.checkTurnVerdict(...args); checks.push(run); return run } }
})

import { readThreads } from '../../src/core/org/threads-store.js'
import { eachQuestionNow } from '../../src/core/org/thread-question.js'
import { setAnsweredJudgeOverride } from '../../src/core/org/thread-answered-check.js'
import { renderHintBlock } from '../../src/core/hints/hint-format.js'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'

const SID = '5e55104a-0000-4000-8000-0000000ea3a1'
const STATUS = 'FOR_USER_STATE: working\nFOR_USER_NOW: Keeping the mill running.'

/** The model's stand-ins: a reply holding `words` answers the one question listed. */
let answerWords = ''
/** The replies the list call was shown. */
const judged: string[] = []
const judge = async (input: string): Promise<string> => { judged.push(input); return answerWords && input.includes(answerWords) ? 'ANSWERED: 1' : 'NONE' }
const confirm = async (input: string): Promise<string> => (answerWords && input.includes(answerWords) ? `"${answerWords}" => YES` : '"-" => NO')

const notice = (outcome: string, body: string) => buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome }, body })

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Mill keeper', project: 'Mill' })
  setAnsweredJudgeOverride(judge, confirm)
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true })
  await vi.waitFor(() => { expect(eachQuestionNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(async () => {
  setAnsweredJudgeOverride(null)
  await stopFlow()
})

/** His question's thread as it stands. */
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!

/** He asks; the CLI reads his row as `line` makes it from the queued one; the lead answers in plain words. */
async function askAndAnswer(question: string, answer: string, line: (row: string) => string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0]!)
  answerWords = answer.split(';')[0]!
  flow.statusAnswer = STATUS
  const read: QueuedMessage[] = rows.map((r, i) => (i === 0 ? { ...r, message: line(r.message) } : r))
  await questionAfter(await turnEnds(read, answer))
  return id
}

describe('his question in a chat row with Walnut\'s additions around it', () => {
  it('a Walnut notice after his words (the reported order): the plain-words answer marks it answered', async () => {
    const id = await askAndAnswer(
      'When does the old mill open on Sundays?',
      'The old mill opens at ten on Sundays; it closes at four.',
      (row) => `${row}\n\n${notice('status', 'The fence task finished.')}\n\n${notice('moved', 'Your task moved to the Mill project.')}`,
    )
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 15_000, interval: 100 })
    // The chat's read files the reply under his question too: it finds his row again.
    expect((await thread(id)).messages[0]!.answer).toMatchObject({ text: 'The old mill opens at ten on Sundays; it closes at four.' })
  }, 60_000)

  it('a hint and a note in front of his words: the same', async () => {
    const id = await askAndAnswer(
      'Who greases the mill wheel axle each spring?',
      'The miller greases the wheel axle each spring; he does it in March.',
      (row) => `${notice('status', 'The gate task is waiting.')}\n\n${renderHintBlock('user-away', 'He is away from this chat.')}\n\n${row}`,
    )
    await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 15_000, interval: 100 })
  }, 60_000)

  it('his very words inside another session\'s mail: not his message, so nothing marks his question answered', async () => {
    const Q = 'Which flour sacks go to the bakery this week?'
    const started = checks.length
    const id = await askAndAnswer(Q, 'The rye sacks go to the bakery this week; the wheat ones wait.', () => buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Bakery task' }, body: Q }))
    // The turn end started the answered check for this turn: wait for it to finish, then read what it did.
    await vi.waitFor(() => { expect(checks.length).toBeGreaterThan(started) }, { timeout: 15_000, interval: 50 })
    expect((await checks[checks.length - 1]!).marked).toBe(0)
    // It found no row of his for the question, so the reply was never put to the model beside it.
    expect(judged.some((input) => input.includes(answerWords))).toBe(false)
    expect((await thread(id)).state).not.toBe('answered')
  }, 60_000)
})
