/**
 * A decision a card took is kept under the id that card holds (2026-12-19, main CI red on
 * tests/e2e/reply-card-one-decision-words.test.ts case 2). The task asked a decision in its own
 * words; its card asked it in other words under its own id; the session's next status answer said
 * the card's id (FOR_USER_ASK_ID, as the status question lists it) with the task's old words.
 * askOnNeedsThread found the card by that id, but the taken ask was stamped against the report before
 * it, which by the same words kept the task's OLD id (ask-decision.ts stampAskDecision). The derive
 * after (ask-taken.ts takenAskHeld) looked for a card holding the old id or those words exactly,
 * found none, and asked the decision again on the task beside the card that still asked it.
 *
 * The rule: the ask a card takes by the id the session declared is stored under the id the card
 * holds, so every reader of the taken ask (takenAskHeld, hisWordOn, cardsOf, movedCarries) finds the
 * same card the take found. Deterministic: each step is called in order, no timing.
 *
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-taken-declared-id'))
// The switch as set here, not read from the config (the mock home has none).
vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/org/reply-card-switch.js')>()
  return { ...real, replyTagOn: async () => real.replyTagNow() }
})

import { replyTagOn, setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { askAgainIfCardLeft, takenAskHeld, takenWords } from '../../../src/core/org/ask-taken.js'
import { askNotHisNow, askOnNeedsThread } from '../../../src/core/org/thread-report-ask.js'
import { needsThreadOf } from '../../../src/core/org/card-decision.js'
import { WORDS_APART } from '../../../src/core/org/ask-id-words.js'
import { askTakenOf, stampedAsCardHolds, takenAsksOf, withTakenCarried } from '../../../src/core/org/ask-taken-report.js'
import { stampSaidDecision } from '../../../src/core/ask-decision.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const T = (m: number) => new Date(Date.UTC(2026, 11, 19, 9, m)).toISOString()
const OWN_WORDS = 'Which wood should the orchard fence posts be: larch or oak?'
const CARD_WORDS = 'Larch or oak for the orchard fence posts?'
const TASK_ID = 'ask-w00df3nc'
const CARD_ID = 'ask-f3ncec4rd'
const OPTIONS = [{ label: 'Larch (recommended)' }, { label: 'Oak' }]
/** The task's own ask as stored: its words, under its own id. */
const asked: StatusReport = { state: 'needs', at: T(0), ask: OWN_WORDS, ask_id: TASK_ID, ask_kind: 'single', ask_options: OPTIONS } as StatusReport
/** The status answer as the session hands it in: the task's words again, naming the card's id. */
const answer: StatusReport = { state: 'needs', at: T(10), ask: OWN_WORDS, ask_id: CARD_ID, ask_kind: 'single', ask_options: OPTIONS } as StatusReport

let taskId = ''
const fenceCard = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-f3nce001', title: 'Fence posts', titled: true, state: 'needs', askId: CARD_ID, reply: CARD_WORDS, options: OPTIONS,
  reply_by: `task:${taskId}`, by: `task:${taskId}`, createdAt: T(5), updatedAt: T(5), needsAt: T(5), messages: [],
  opener: { text: 'The fence posts for the orchard are priced.', at: T(5), from: 'node', by: `task:${taskId}` }, ...over,
} as OrgThread)
const cards = async () => (await readThreads(taskId)).threads
const report = async () => (await getTask(taskId)).status_report!

beforeAll(async () => {
  setReplyTag(true)
  taskId = (await addTask({ title: 'Orchard fence', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', threads_on: true, status_report: asked } as never, { source: 'test' })
  await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [fenceCard()] }, out: null }))
})
afterAll(() => setReplyTag(false))

describe('a status answer naming the card\'s id with the task\'s old words', () => {
  it('the card takes it under the id it holds, and the ask stays on the card at every step until the card stops asking', async () => {
    // The setting: the switch is on and the card holds its own id for certain.
    expect(await replyTagOn()).toBe(true)
    expect(await cards()).toMatchObject([{ id: 'th-f3nce001', state: 'needs', askId: CARD_ID }])
    expect(needsThreadOf(await cards(), { id: CARD_ID, ask: OWN_WORDS })?.id).toBe('th-f3nce001')
    expect(askNotHisNow(await getTask(taskId), answer)).toBe(false)
    // The take: the answer is stored asking nothing, its ask kept under the card's id.
    const taken = await askOnNeedsThread(taskId, answer)
    expect(taken.ask).toBeUndefined()
    expect(askTakenOf(taken)).toMatchObject({ thread: 'th-f3nce001', ask: { ask: OWN_WORDS, ask_id: CARD_ID } })
    expect(takenWords(askTakenOf(taken)!).id).toBe(CARD_ID)
    // Stored as the caller stores it (status-question.ts saveStatusAnswer stamps it against the report before).
    await updateTaskRaw(taskId, (cur) => ({ status_report: stampSaidDecision(taken, cur.status_report) }), { source: 'test' })

    // The derive after: the card still asks it, so nothing is put back on the task.
    expect(takenAskHeld(await getTask(taskId), await cards())).toBe('carried')
    expect(await askAgainIfCardLeft(await getTask(taskId))).toBe(false)
    expect((await report()).ask).toBeUndefined()
    // A second derive changes nothing either.
    expect(await askAgainIfCardLeft(await getTask(taskId))).toBe(false)
    expect((await report()).ask).toBeUndefined()

    // The session's next status answer works on and asks nothing: the take is carried, still held by the card.
    await updateTaskRaw(taskId, (cur) => ({ status_report: withTakenCarried({ state: 'working', at: T(20), now: 'Pricing the posts.' } as StatusReport, cur.status_report) }), { source: 'test' })
    expect(takenAsksOf(await report()).map((e) => e.ask.ask_id)).toEqual([CARD_ID])
    expect(takenAskHeld(await getTask(taskId), await cards())).toBe('carried')
    expect(await askAgainIfCardLeft(await getTask(taskId))).toBe(false)
    expect((await report()).ask).toBeUndefined()

    // The card stops asking without his answer: the decision is asked again on the task, once, under the card's id.
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, state: 'pending' as const })) }, out: null }))
    expect(takenAskHeld(await getTask(taskId), await cards())).toBeNull()
    expect(await askAgainIfCardLeft(await getTask(taskId))).toBe(true)
    expect(await report()).toMatchObject({ state: 'needs', ask: OWN_WORDS, ask_id: CARD_ID })
    expect(takenAsksOf(await report())).toEqual([])
  })
})

describe('stampedAsCardHolds: only a card found by the id the session named changes the taken id', () => {
  const stamped = { ...asked, at: T(10) } as StatusReport
  it('named and held: the card\'s id, the session having said it', () => {
    expect(stampedAsCardHolds(stamped, fenceCard(), CARD_ID)).toMatchObject({ ask: OWN_WORDS, ask_id: CARD_ID, ask_said: true })
    // Ids of a report's kind match in any case; the card's own spelling is kept.
    expect(stampedAsCardHolds(stamped, fenceCard(), CARD_ID.toUpperCase()).ask_id).toBe(CARD_ID)
  })
  it('no id said, another id said, or the card holding its id only by likeness of words: as stamped', () => {
    expect(stampedAsCardHolds(stamped, fenceCard(), undefined)).toBe(stamped)
    expect(stampedAsCardHolds(stamped, fenceCard(), 'ask-0therb3d')).toBe(stamped)
    expect(stampedAsCardHolds(stamped, fenceCard({ askIdByWords: `${WORDS_APART}${CARD_ID}` }), CARD_ID).ask_id).toBe(TASK_ID)
    // The card already holds the stamped id: nothing to change.
    expect(stampedAsCardHolds(stamped, fenceCard({ askId: TASK_ID }), TASK_ID)).toBe(stamped)
  })
})
