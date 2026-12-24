/**
 * A decision line that was not written reaches its session now, as one note (src/core/org/reply-card-told.ts).
 * 2026-12-01, production: the refusal only rode the session's next message. The session was idle,
 * waiting on him: no next message came, and the node believed it had asked.
 *
 * The turn end, the status question the turn-complete hook arms, the store and the session's queue
 * are the real ones (tests/helpers/reply-card-flow.ts). The model is stubbed (the read of a step
 * that sends words in his name), answering MISSING: slow, with the turn's write also held behind the
 * session's write before it, so the refusal comes after the question went on; and at once, known before it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-told-late', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getQueue } from '../../src/core/session-message-queue.js'
import { recordTold } from '../helpers/session-told.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { queueCardWrite } from '../../src/core/sessions/status-thread-carded.js'
import { cardOf, cliAnswers, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

const SID = '5e55104a-0000-4000-8000-00000000a7e2'
const KIND = 'kind="spending" why="the raised bed costs twice the budget he set"'
const POINTING = withAfterPick('Both beds were priced this week. Answering one of the three questions is enough for me to go on.')

let reads = 0
/** The read of a step that sends words in his name (card-kind-read.ts): not on the card, after `ms`. */
function judge(ms: number): void {
  setAuditReadOverride('words', async () => {
    reads += 1
    if (ms) await new Promise((r) => setTimeout(r, ms))
    return 'MISSING: TEXT - the reply to the seed shop'
  })
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Vegetable bed helper', project: 'Garden' })
  await setTag(true, { threads_card_whole: true, needs_his_kinds_only: true })
}, 40_000)

afterAll(async () => {
  toldLog.stop()
  setAuditReadOverride('words', null)
  await stopFlow()
})

const line = (tid: string, what: string) => `<walnut-card thread="${tid}" state="needs" title="${what}" ask="Which ${what.toLowerCase()} should I build first?" summary="${POINTING}" options="The first one (recommended); Wait a week" ${KIND}/>`
// What the session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold()
const notes = async () => (await toldLog.rowsTo(SID)).filter((r) => r.message.includes('outcome="card-line-late"'))

describe('a decision line that was not written', () => {
  it('slow: the question goes on without it, and the session gets one note now with the refusal\'s words', async () => {
    await say('Raised bed or straight in the ground for the tomatoes? Put it to me as a decision.')
    const rows = await cliTakes()
    const tid = await cardOf(rows[0])
    judge(7_000)
    reads = 0
    // The session's write before this turn's is still on its way (a slow store): it holds the turn's
    // write its bound, so the read ends after the question stopped waiting.
    let release = () => {}
    void queueCardWrite(SID, () => new Promise<void>((r) => { release = r }))
    const endedAt = await turnEnds(rows, `Both can work.\n\n${line(tid, 'Tomato bed')}`)
    const q = await questionAfter(endedAt, 20_000)
    // The question was built while the line was still being read: it names no refusal.
    expect(q.prompt).not.toContain('your card line was not written')
    await vi.waitFor(async () => expect(await notes()).toHaveLength(1), { timeout: 20_000, interval: 200 })
    release()
    expect(reads).toBe(1)
    const [note] = await notes()
    expect(note.message).toContain('from="Walnut: threads"')
    expect(note.message).toContain('so he does not see the decision')
    const said = `the decision on ${tid} was not put to him.`
    expect(note.message).toContain(said)
    expect(note.message).toContain('the reply to the seed shop')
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
    judge(0)
    const before = (await notes()).length
    const endedAt = await turnEnds(rows, `Both last.\n\n${line(tid, 'Herb edging')}`)
    const q = await questionAfter(endedAt)
    const said = `the decision on ${tid} was not put to him.`
    expect(q.prompt).not.toContain(said)
    await vi.waitFor(async () => expect(await notes()).toHaveLength(before + 1), { timeout: 20_000, interval: 200 })
    expect((await notes())[before].message.split(said)).toHaveLength(2)
  }, 60_000)
})
