/**
 * A message of his never counts as answered by words that only say the work was handed on (2026-12-25).
 * The Done check had taken such words off a card; the session wrote the same line again in its reply to
 * another chat message of his, which named no other thread, so his message joined that card. The join
 * called the card answered before the line was judged, the line was held again, and the card stayed
 * answered with no answer to him on it.
 *
 * On a real server with the switches of a Walnut in daily use (tests/helpers/live-threads-flags.ts), real
 * turns (tests/helpers/reply-card-flow.ts); the fast model behind the Done check is a stand-in.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handed-words', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { setDoneJudgeOverride } from '../../src/core/org/done-has-result.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cardOf, cliTakes, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

const SID = '5e55104a-0000-4000-8000-0000000d0a7f'
const HANDED = 'Handed to the nursery task; it reports back here.'
const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true, LIVE_THREADS_FLAGS)
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the garden.'
  setDoneJudgeOverride(async (input) => input.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as { id: string })
    .map(({ id }) => JSON.stringify(input.includes(HANDED) ? { id, kind: 'handed', why: 'only passed on' } : { id, kind: 'result' })).join('\n'))
}, 40_000)
afterAll(async () => { setDoneJudgeOverride(null); await stopFlow() })

describe('words that only hand the work on', () => {
  let pots = ''
  const line = () => `<walnut-card thread="${pots}" state="done" title="Clay pots"/>`

  it('leave the card they are written on at work, his message waiting', async () => {
    await say('Buy a dozen clay pots.')
    const rows = await cliTakes()
    pots = await cardOf(rows[0])
    await questionAfter(await turnEnds(rows, `${HANDED}\n\n${line()}`))
    await doneLateSettled(SID)
    expect((await card(pots)).state).not.toBe('answered')
  }, 60_000)

  it('written again under his next message, which joins that card: he still waits for its answer', async () => {
    await say('And which hose do I need?')
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `${HANDED}\n\n${line()}`))
    await doneLateSettled(SID)
    const t = await card(pots)
    const his = t.messages.find((m) => m.text === 'And which hose do I need?')
    expect(his, 'his message is on the card the reply named').toBeDefined()
    expect(t.state).not.toBe('answered')
    // What his page says: the card is at work, and the box of his message waits.
    const s = status5Of(t, Date.now())
    expect(s.thread).toBe('wip')
    expect(s.boxes[his!.id]).toBe('wip')
  }, 60_000)

  it('the answer, when it comes, is what makes it answered', async () => {
    await say('Did you find out about the hose?', pots)
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `The blue hose, 20 metres long, fits your tap.\n\n${line()}`))
    await doneLateSettled(SID)
    const t = await card(pots)
    expect(t.state).toBe('answered')
    expect(t.reply).toContain('The blue hose')
    expect(status5Of(t, Date.now()).thread).toBe('read')
  }, 60_000)
})
