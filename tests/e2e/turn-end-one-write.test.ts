/**
 * A turn's end writes a thread's state and latest line, then the answer under his message. No reader of
 * the node's threads sees the first without the second (src/core/org/thread-filings.ts writtenAsOne,
 * reply-card.ts writeCards), on a real server with only the CLI faked. 2026-12-23: a page's read landed
 * between the two and the card drew the reply as the node's own update for a frame, its words 256 px up
 * (tests/e2e/browser/card-stream-org.spec.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-end-one-write'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardOf, cliTakes, flow, of, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0126'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden bed helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('a turn\'s end is one write to every reader', () => {
  it('reading all through it: the thread is never answered with his message unanswered', async () => {
    await say('How deep should the raised bed be?')
    const rows = await cliTakes()
    const bed = await cardOf(rows[0])
    const seen: string[] = []
    let done = false
    const reads = (async () => {
      while (!done) {
        const t = of((await readThreads(flow.taskId)).threads, bed)!
        const now = `${t.state === 'answered' ? 'answered' : 'open'}, ${t.messages[0]?.answer ? 'its answer stored' : 'no answer'}`
        if (seen.at(-1) !== now) seen.push(now)
        await new Promise((r) => setImmediate(r))
      }
    })()
    try {
      await turnEnds(rows, `Forty centimetres.\n\n<walnut-card thread="${bed}" state="answered" latest="Forty centimetres deep"/>`)
      await vi.waitFor(() => { expect(seen.at(-1)).toBe('answered, its answer stored') }, { timeout: 10_000, interval: 50 })
    } finally {
      done = true
      await reads
    }
    expect(seen).toEqual(['open, no answer', 'answered, its answer stored'])
  }, 60_000)
})
