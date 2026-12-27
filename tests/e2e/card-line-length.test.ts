/**
 * The words of a card never lose their end without a word (2026-12-02: a session rewrote a card he had
 * complained about in one line, and its stored summary was exactly 240 characters, cut mid-sentence,
 * the session never told). On a real server: the reply above a card line is the card (the status
 * question's line writes no words, 2026-12-19), whole past 240 characters; past the summary's own cap (2,000) the answer under his message still holds every word.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-line-length-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { THREAD_REPLY_MAX } from '../../src/core/org/threads-model.js'
import { PROGRESS_MAX } from '../../src/core/sessions/status-threads.js'
import { clearRiding, ridingKeys } from '../../src/core/sessions/status-riding.js'
import { cardOf, cliTakes, flow, listed, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000cf012'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Checking the garden beds.'
/** A summary of `n` characters: plain sentences, its last words marking its end. */
const summaryOf = (n: number): string => {
  const end = ' The last bed waits for compost on Friday.'
  let s = 'Beds 1 to 4 are planted: tomatoes, beans, lettuce and basil.'
  while (s.length + end.length < n) s += ' The drip line reaches every bed and runs at six each morning.'
  return s + end
}
const LONG = summaryOf(700)
const HUGE = summaryOf(2_400)

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const refOf = (prompt: string, title: string): string => {
  const i = listed(prompt).findIndex((t) => t.startsWith(title.slice(0, 30)))
  if (i < 0) throw new Error(`"${title}" not listed in:\n${prompt}`)
  return `t${i + 1}`
}
/** The words of his card and its line: the reply above the line is the card. */
const line = (id: string, words: string) => `${words}\n\n<walnut-card thread="${id}" state="answered" title="Garden beds"/>`

/** He asks; the turn ends with `reply`; the status question after it is answered with `status`. Returns his thread. */
async function askAndEnd(question: string, reply: (id: string) => string, status: string | ((prompt: string) => string) = WORKING): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  flow.statusAnswer = status
  await questionAfter(await turnEnds(rows, reply(id)))
  return id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony garden', project: 'Garden' })
  await setTag(true)
}, 40_000)

afterAll(async () => { await stopFlow() })

describe('the words above a card line reach him whole', () => {
  it('card line: past 240 characters it is written whole, and nothing is told', async () => {
    clearRiding()
    const id = await askAndEnd('How are the garden beds doing?', (id) => line(id, LONG))
    expect(LONG.length).toBeGreaterThan(PROGRESS_MAX)
    expect((await thread(id)).reply).toBe(LONG)
    expect(ridingKeys(SID).filter((k) => k.endsWith(':cut'))).toEqual([])
  }, 90_000)

  it('card line: past the summary\'s cap the card\'s line of it is cut, and his answer holds every word, so nothing is told', async () => {
    clearRiding()
    const id = await askAndEnd('And the drip line, every bed?', (id) => line(id, HUGE))
    const t = await thread(id)
    expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
    expect(t.messages.at(-1)!.answer?.text).toBe(HUGE)
    expect(ridingKeys(SID).filter((k) => k.endsWith(':cut'))).toEqual([])
  }, 90_000)

  // Since 2026-12-19 a status answer moves a thread's state alone (status-thread-line.ts stateOnlyLine): no length to cut, nothing to tell.
  it('status line: its words are written nowhere, short of the cap or past it, and nothing is told', async () => {
    clearRiding()
    const end = LONG.slice(-40)
    for (const [q, said, words] of [
      ['Which beds get the most sun?', 'Beds 1 and 2, in the afternoon.', LONG],
      ['When do the beans need picking?', 'In about two weeks.', HUGE],
    ] as const) {
      const id = await askAndEnd(q, () => said, (prompt) => `${WORKING}\nFOR_USER_THREAD: ${refOf(prompt, q)} | answered | ${words}`)
      const t = await thread(id)
      expect(t.state).toBe('answered')
      expect(JSON.stringify(t)).not.toContain(end)
      expect(JSON.stringify(t)).not.toContain(words.slice(0, 60))
    }
    expect(ridingKeys(SID).filter((k) => k.endsWith(':cut'))).toEqual([])
  }, 120_000)
})
