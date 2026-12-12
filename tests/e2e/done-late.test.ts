/**
 * A Done check verdict that comes after the Stop check stopped waiting still reaches the session,
 * once, on its next message (experiment threads_done_has_result; src/core/org/done-read.ts), on a
 * real server walked as a real turn (tests/helpers/reply-card-flow.ts), the fast model faked by the
 * test seam and the times shortened:
 *
 *   - the Stop check holds nothing (no verdict within its wait) and returns inside it;
 *   - the turn's end writes the card as given at once, before the verdict;
 *   - the verdict, when it comes, rides his next message, with the one text that says what to send;
 *     one model call in all; and the next turn's end with the same line is held again by that verdict
 *     (the card unchanged) and tells nothing again (the task owner, 2026-12-12: the verdict always wins).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-done-late'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { setDoneJudgeOverride, setDoneReadTimes } from '../../src/core/org/done-has-result.js'
import { doneLateSettled } from '../../src/core/org/done-read.js'
import { CARD_STOP_LINES } from '../../src/core/org/reply-card-stop.js'
import { DONE_LATE_TAIL, DONE_UNDONE_TAIL, unwrittenText } from '../../src/core/org/reply-card-told.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000d0a7e'
const HANDED = 'Handed to the nursery task; it reports back here.'
/** The fast model answers only when the test lets it: a step that waited for its verdict would never return. */
let letModelAnswer!: () => void
const modelMayAnswer = new Promise<void>((r) => { letModelAnswer = r })

const model = { calls: 0 }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_done_has_result: true })
  // The Stop check waits 300 ms for the read; the read may take 30 s; the model answers once the test lets it.
  setDoneReadTimes({ capMs: 30_000, stopWaitMs: 300 })
  setDoneJudgeOverride(async (input) => {
    model.calls++
    const ids = input.split('\n').filter((l) => l.startsWith('{')).map((l) => (JSON.parse(l) as { id: string }).id)
    await modelMayAnswer
    return ids.map((id) => JSON.stringify({ id, kind: 'handed', why: 'only passed on' })).join('\n')
  })
}, 40_000)

afterAll(async () => {
  setDoneJudgeOverride(null)
  setDoneReadTimes()
  await stopFlow()
})

describe('a late Done check verdict', () => {
  it('the card is written as given at once; the late handed verdict takes it off again and rides his next message, once, from one call', async () => {
    await say('Buy a dozen clay pots.')
    const rows = await cliTakes()
    const pots = filedUnder(rows[0])
    const line = `<walnut-card thread="${pots}" state="answered" title="Clay pots" summary="${HANDED}"/>`
    const reply = `The nursery task has it.\n\n${line}`
    const key = `card-line:${pots}:nothing`

    // The Stop check: no verdict within its wait (the model has not answered), nothing held, back inside it.
    expect(JSON.stringify(await stopHook(reply))).not.toContain('card line')

    // The turn's end writes the card as given, before the verdict came.
    const ended = await turnEnds(rows, reply)
    // The question is awaited from the turn's end on: the write waits for the verdict (at most the turn's wait),
    // so the question may be asked while the steps below still wait.
    const asked = questionAfter(ended, 30_000)
    await vi.waitFor(async () => {
      expect((await readThreads(flow.taskId)).threads.find((t) => t.id === pots)).toMatchObject({ state: 'answered', reply: HANDED })
    }, { timeout: 20_000, interval: 50 })
    expect(ridingKeys(SID)).not.toContain(key)

    // The verdict comes after: it rides the session's next message.
    letModelAnswer()
    await vi.waitFor(() => { expect(ridingKeys(SID)).toContain(key) }, { timeout: 8_000, interval: 50 })
    await doneLateSettled(SID)
    expect(model.calls).toBe(1)
    await asked

    await say('Thanks. And the hose?')
    const next = await cliTakes()
    expect(next[0].message).toContain(CARD_STOP_LINES.nothing(pots, 'handed'))
    // The verdict wins (the holding-words fix, review r1 B1): a late `handed` takes the line's words and state off the card again.
    expect(next[0].message).toContain(DONE_UNDONE_TAIL)
    expect(next[0].message).not.toContain(DONE_LATE_TAIL)
    const back = (await readThreads(flow.taskId)).threads.find((t) => t.id === pots)!
    expect(back.reply ?? '').not.toBe(HANDED)
    expect(ridingKeys(SID)).not.toContain(key)

    // The same line at the next turn's end (the task owner, 2026-12-12: the verdict always wins): no second
    // read, the kept verdict holds it again, so the card is unchanged, and nothing is told again.
    const ended2 = await turnEnds(next, `The hose is next.\n\n${line}`)
    const asked2 = questionAfter(ended2, 30_000)
    await doneLateSettled(SID)
    await asked2
    expect(ridingKeys(SID)).not.toContain(key)
    expect(ridingKeys(SID)).not.toContain(`card-line:${pots}:unwritten`)
    const after = (await readThreads(flow.taskId)).threads.find((t) => t.id === pots)!
    expect({ state: after.state, reply: after.reply ?? null, replyAt: after.replyAt ?? null }).toEqual({ state: back.state, reply: back.reply ?? null, replyAt: back.replyAt ?? null })
    expect(model.calls).toBe(1)

    // His next message carries no second telling of that line.
    await say('And the seeds?')
    const third = await cliTakes()
    expect(third[0].message).not.toContain(CARD_STOP_LINES.nothing(pots, 'handed'))
    expect(third[0].message).not.toContain(unwrittenText(pots, 'nothing_to_read'))
  }, 60_000)
})
