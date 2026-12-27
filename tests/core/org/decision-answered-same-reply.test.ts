/**
 * One reply answers him on one card and asks the same decision on another (2026-12-26): the decision was refused, because
 * his words on the first card had no answer yet, though the same reply gives it: a reply's decisions are written before
 * its answers (src/core/org/reply-card-decision.ts answeredHere, thread-supersede.ts refuseOverHisReply). With no answer
 * in the reply, or only word that the work goes on or was handed on, it stays refused. The whole turn's end is run, on both stores.
 * Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-same-reply'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { resetDoneReads, setDoneJudgeOverride } from '../../../src/core/org/done-has-result.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ASK = 'Publish the watering change?', LABELS = ['Publish it', 'Not yet']
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
const PIPE = 'It is the pipe of the simulator, not the real one.'
let NODE = '', n = 0, first = '', second = ''
/** What the Done check reads a done line's words as. */
let reads = 'result'
const card = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const at = (min: number) => { vi.setSystemTime(NOW - min * 60_000) }

afterAll(async () => {
  vi.useRealTimers(); setAnswerBeforeAsk(false); setDoneJudgeOverride(null)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** What the reply says on the first card, and the decision it asks on the second. */
const onFirst = (words: string, attrs: string) => `<walnut-card open="${first}"/>\n${words}\n<walnut-card thread="${first}" ${attrs} latest="Watering: the pipe explained"/>`
const decision = () => `<walnut-card open="${second}"/>\n${ASK} I recommend it: it runs in the simulator only.\n<walnut-card thread="${second}" needs="you" options="${LABELS.join('; ')}" kind="user_own" why="It is his garden." latest="${ASK}"/>`
async function turn(...parts: string[]): Promise<string> {
  at(1)
  const reply = parts.join('\n\n')
  const r = await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: `5e55104a-0000-4000-8000-${String(n).padStart(12, '0')}`, reply, replies: [reply], endedAt: ago(1), prevEndedAt: ago(40), turn: { after: ago(40), upTo: ago(1) } as never })
  return JSON.stringify(r.refused)
}

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-same-reply-${++n}`
    closeThreadsDb(); resetHeldCards(); _forgetNumberMarks(); resetDoneReads(); reads = 'result'
    setDoneJudgeOverride(async (input) => input.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.stringify({ id: (JSON.parse(l) as { id: string }).id, kind: reads, why: 'by its words' })).join('\n'))
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs(); setAnswerBeforeAsk(true)
    const by = `task:${NODE}` as const
    at(60); first = (await store.openNodeThread(NODE, { title: ASK, text: ASK, reply: ASK, ask: ASK, from: 'node', state: 'needs', options: LABELS.map((label) => ({ label })), ...KIND } as never, by)).id
    at(50); second = (await store.openNodeThread(NODE, { title: 'Watering, in short', text: 'It runs in the simulator.', reply: 'It runs in the simulator.', from: 'node', state: 'answered' } as never, by)).id
    at(30); await store.fileThreadMessage(NODE, { text: 'What does watering through the pipe mean? Is it the real pipe?', via: 'follow-up', threadId: first, at: ago(30) })
  })
  const owed = async () => (status5Of((await card(first)) as never, Date.now()).unanswered ?? []).length

  it.each([['the answer first', true], ['the decision first', false]] as const)('an answer on the first card and the decision on the second go in one reply, %s', async (_order, answerFirst) => {
    const answer = onFirst(PIPE, 'state="done"')
    expect(await turn(...(answerFirst ? [answer, decision()] : [decision(), answer]))).toBe('[]')
    expect(await card(second)).toMatchObject({ state: 'needs', options: LABELS.map((label) => ({ label })) })
    expect([await owed(), JSON.stringify(await card(first)).includes(PIPE)]).toEqual([0, true])
  })

  it('with no answer in the reply, or only word that the work goes on, the decision stays refused', async () => {
    expect(await turn(decision())).toContain('has no answer yet')
    expect([(await card(second)).options, await owed()]).toEqual([undefined, 1])
    expect(await turn(onFirst('Looking into what the pipe means.', 'state="wip" needs="nothing"'), decision())).toContain('has no answer yet')
    expect([(await card(second)).options, await owed()]).toEqual([undefined, 1])
  })

  it('a done line whose words only hand the matter on is no answer: the decision stays refused', async () => {
    reads = 'handed'
    expect(await turn(onFirst('Handed to the simulator task; it reports back here.', 'state="done"'), decision())).toContain('has no answer yet')
    expect([(await card(second)).options, (await card(first)).messages[0]!.answer]).toMatchObject([undefined, { interim: true }])
  })
})
