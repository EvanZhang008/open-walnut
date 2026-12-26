/**
 * A question he has not answered leaves his page by his own Snooze alone, and is back with its choices when that ends
 * (src/core/org/thread-view.ts snoozedNow, thread-wait-time.ts). 2026-12-26: the card Walnut opens for a task's question is
 * stored pending, so the step that gives every waiting thread a time put its own 4 h wait on it a minute later: the question
 * read Snoozed though he had snoozed nothing, and each wait that ended was followed by a longer one, so it never came back.
 *
 * Through the real placement, the real store on both backends and the real step of the snoozes, read as the routes serve it
 * (withTaskAsks, then servedAsking, what the phone draws its choices from). Invented garden data in a temp home. Mocked: the
 * session records and the message queue.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const sends: string[] = []
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-snoozed-ask-back'))
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({ ...await orig<object>(), getSessionsForTask: async (id: string) => [{ claudeSessionId: 's-1', taskId: id, process_status: 'stopped' }] }))
vi.mock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (rows: unknown[]) => rows[0] ?? null }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({ ...await orig<object>(), sendMessageToSession: async (_sid: string, text: string) => { sends.push(text) } }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { askPlacesOf, setAskThreadsSwitch } from '../../../src/core/org/ask-threads.js'
import { servedAsking } from '../../../src/core/org/kept-served.js'
import { withTaskAsks } from '../../../src/core/org/node-view-compute.js'
import { keepAskOnThread } from '../../../src/core/org/thread-report-ask.js'
import { _resetSnoozesForTesting } from '../../../src/core/org/thread-snooze-times.js'
import { _resetWakesBeganForTesting, runSnoozeWakes } from '../../../src/core/org/thread-snooze-wake.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { nextWait } from '../../../src/core/org/thread-wait-time.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, putDefaultWaits, readThreads } from '../../../src/core/org/threads-store.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
let N = '', runs = 0
const ASK = 'Oak or ash for the gate?', ID = 'ask-garden1', T0 = Date.parse('2026-12-24T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const now = (min: number) => vi.setSystemTime(T0 + min * 60_000)
const options = [{ label: 'Oak' }, { label: 'Ash' }]
const taskNow = (): Any => ({
  id: N, title: 'Gate', phase: 'AGENT_COMPLETE', status: 'in_progress', threads_on: true, session_id: 's-1',
  status_report: { at: at(1), session_id: 's-1', state: 'needs', ask: ASK, ask_id: ID, ask_more: 'Oak lasts longer.', ask_options: options, options },
  user_status: { state: 'needs', source: 'session', at: at(1), ask: ASK, decision: { id: ID, key: ID }, actions: [{ id: ID, kind: 'ask', summary: ASK, detail: 'Oak lasts longer.', options }] },
})
const ASKED = { page: 'decide', shown: true, phone: 'needs', choices: ['Oak', 'Ash'] }
const ASIDE = { page: 'wait', shown: false, phone: 'pending', choices: [] }

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let task: Any
  const stored = async (): Promise<Any> => (await readThreads(N)).threads[0]
  /** The card as he has it at this moment, on the page and on the phone. */
  const seen = async () => {
    const [t] = await withTaskAsks(N, [await stored()], [task]) as Any[], phone = servedAsking(t) as Any
    return { page: status5Of(t, Date.now()).thread, shown: shownToHim(t), phone: phone.state, choices: (phone.options ?? []).map((o: Any) => o.label) }
  }
  const step = async (min: number) => { now(min); await runSnoozeWakes([task], Date.now()) }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); now(0); sends.length = 0
    // A task of its own each time: one report's places are written only a few times in a window (ask-place-brake.ts).
    N = `gardensnooze0${++runs}`; task = taskNow()
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb); _resetSnoozesForTesting(); _resetWakesBeganForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(true); setAskThreadsSwitch(true)
    now(2); await keepAskOnThread(task)
  })
  afterEach(() => { vi.useRealTimers() })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('the card opened for the question gets no wait of Walnut\'s, and asks at every step', async () => {
    expect(await stored()).toMatchObject({ state: 'pending', messages: [], reportAsk: { id: ID } })
    for (const min of [3, 60, 243, 300, 1500]) { await step(min); expect([(await stored()).snoozed, await seen()], `${min} min`).toEqual([undefined, ASKED]) }
    expect(sends).toEqual([])
  })

  it('one that has such a wait from before asks all the while, and its end wakes nobody and sets no other', async () => {
    const wait = { until: at(243), at: at(3), by: `task:${N}`, byDefault: 1 }
    now(3); await putDefaultWaits(N, () => wait)
    const card = await stored()
    expect([card.updatedAt, card.snoozed]).toEqual([card.createdAt, wait])
    for (const min of [4, 242, 244, 1500]) { await step(min); expect(await seen(), `${min} min`).toEqual(ASKED) }
    expect([(await stored()).snoozed.ended, sends]).toEqual([{ at: at(244) }, []])
    expect(nextWait(card, `task:${N}`, Date.now())).toBeUndefined()
  })

  it('a time its session chose for the card hides the question no more than a default', async () => {
    now(5); await patchThread(N, (await stored()).id, { snooze: at(245) } as Any, `task:${N}`)
    expect(await seen()).toEqual(ASKED)
    expect(askPlacesOf(task, [await stored()], Date.now()).get(ID)).toBe((await stored()).id)
  })

  it('his own Snooze puts it aside until its time, and then it is back with its choices', async () => {
    now(5); await patchThread(N, (await stored()).id, { snooze: at(245) } as Any, 'human')
    for (const min of [6, 244]) { await step(min); expect(await seen(), `${min} min`).toEqual(ASIDE) }
    now(246); expect(await seen()).toEqual(ASKED)
    await step(247); expect(await seen()).toEqual(ASKED)
    expect(sends).toHaveLength(1)
  })

  it('once a snooze ended, it is no news to read while its task asks nothing for a while', async () => {
    now(5); await patchThread(N, (await stored()).id, { snooze: at(245) } as Any, 'human')
    await step(247)
    expect((await stored()).snoozed?.ended).toBeTruthy()
    task = { ...task, user_status: { state: 'working', source: 'session', at: at(248), actions: [] } }
    now(249); expect(await seen()).toMatchObject({ page: 'wait', shown: false })
  })
})

describe('a decision a plain reply left open', () => {
  afterEach(async () => { vi.useRealTimers(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  const G = 'gardensnooze-bbbb', BY = `task:${G}` as const
  it.each([['its agent\'s wait', BY, 'decide', true], ['his own Snooze', 'human', 'wait', false]] as const)('%s', async (_who, by, page, shown) => {
    vi.useFakeTimers({ toFake: ['Date'] }); now(0)
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    const id = (await fileThreadMessage(G, { text: 'How is the gate?', via: 'chat', at: at(0) } as Any)).thread.id
    const write = (patch: Any) => patchThread(G, id, patch, BY, { sid: 's-2', host: '__local__' } as Any, { author: true } as Any)
    now(1); await write({ state: 'needs', ask: ASK, reply: 'Oak lasts longer.', options: ['Oak', 'Ash'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    // With no words for him: the question is all that is left on it.
    now(2); await write({ state: 'pending' })
    now(4); await patchThread(G, id, { snooze: at(600) } as Any, by)
    const t = (await readThreads(G)).threads.find((x) => x.id === id)! as Any
    expect(keptDecisions(t).map((r) => r.ask)).toEqual([ASK])
    expect([status5Of(t, Date.now()).thread, shownToHim(t)]).toEqual([page, shown])
  })
})
