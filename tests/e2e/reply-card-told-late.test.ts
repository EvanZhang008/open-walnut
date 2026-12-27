/**
 * A decision line that was not written reaches its session now, as one note (src/core/org/reply-card-told.ts).
 * 2026-12-01, production: the refusal only rode the session's next message. The session was idle,
 * waiting on him: no next message came, and the node believed it had asked.
 *
 * The turn end, the status question the turn-complete hook arms, the store and the session's queue
 * are the real ones (tests/helpers/reply-card-flow.ts). The line names no kind of the user's, which the
 * store refuses: late, with the turn's write held behind the session's writes before it, so the refusal
 * comes after the question went on; and at once, known before it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-told-late', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getQueue } from '../../src/core/session-message-queue.js'
import { recordTold } from '../helpers/session-told.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { queueCardWrite } from '../../src/core/sessions/status-thread-carded.js'
import { cardOf, cliAnswers, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-00000000a7e2'
const POINTING = withAfterPick('Both beds were priced this week. Answering one of the three questions is enough for me to go on.')

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Vegetable bed helper', project: 'Garden' })
  await setTag(true, { })
}, 40_000)

afterAll(async () => {
  toldLog.stop()
  await stopFlow()
})

const line = (tid: string, what: string) => `<walnut-card thread="${tid}" state="needs" title="${what}" ask="Which ${what.toLowerCase()} should I build first?" summary="${POINTING}" options="The first one (recommended); Wait a week"/>`
// What the session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold()
const notes = async () => (await toldLog.rowsTo(SID)).filter((r) => r.message.includes('outcome="card-line-late"'))

describe('a decision line that was not written', () => {
  it('slow: the question goes on without it, and the session gets one note now with the refusal\'s words', async () => {
    await say('Raised bed or straight in the ground for the tomatoes? Put it to me as a decision.')
    const rows = await cliTakes()
    const tid = await cardOf(rows[0])
    // The session's two writes before this turn's are still on their way (a slow store): each holds the
    // turn's write its bound, so the refusal comes after the question stopped waiting.
    const release: Array<() => void> = []
    for (let n = 0; n < 2; n++) void queueCardWrite(SID, () => new Promise<void>((r) => { release.push(r) }))
    const endedAt = await turnEnds(rows, `Both can work.\n\n${line(tid, 'Tomato bed')}`)
    const q = await questionAfter(endedAt, 40_000)
    // The question was built while the line still waited: it names no refusal.
    expect(q.prompt).not.toContain('your card line was not written')
    await vi.waitFor(async () => expect(await notes()).toHaveLength(1), { timeout: 20_000, interval: 200 })
    for (const end of release) end()
    const [note] = await notes()
    expect(note.message).toContain('from="Walnut: threads"')
    expect(note.message).toContain('so he does not see the decision')
    const said = `the decision on ${tid} was not put to him.`
    expect(note.message).toContain(said)
    expect(note.message).toContain('user_kind')
    // Said once in all that reaches the session: no riding copy of it in front of the note.
    const all = (await getQueue(SID)).map((r) => r.message).join('\n')
    expect(all.split(said)).toHaveLength(2)
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === tid)?.state).not.toBe('needs')
    // The session takes the note and answers it (its turn would give the line again).
    await cliAnswers(await cliTakes())
  }, 90_000)

  it('fast: the refusal is known before the question, which leaves its words to the one note', async () => {
    await say('Wood or stone edging for the herb bed? Put it to me as a decision.')
    const rows = await cliTakes()
    const tid = await cardOf(rows[0])
    const before = (await notes()).length
    const endedAt = await turnEnds(rows, `Both last.\n\n${line(tid, 'Herb edging')}`)
    const q = await questionAfter(endedAt)
    const said = `the decision on ${tid} was not put to him.`
    expect(q.prompt).not.toContain(said)
    await vi.waitFor(async () => expect(await notes()).toHaveLength(before + 1), { timeout: 20_000, interval: 200 })
    expect((await notes())[before].message.split(said)).toHaveLength(2)
  }, 60_000)
})
