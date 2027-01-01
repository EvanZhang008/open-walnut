/**
 * A task's question is placed on its card by looks that run side by side (src/core/org/thread-report-ask.ts keepAskOnThread):
 * each holds the task as it was read. A look from before another write must not take back what that write's own look placed: the
 * two went back and forth until the brake (ask-place-brake.ts) stopped them, at times with the question on no card at all. Through keepAskOnThread, the task store and the threads store. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-place-stale'))
/** What happens between a look's decision to write and its write, set by the test; run once. */
const between = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }))
vi.mock('../../../src/core/org/threads-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...real, placeTaskAsk: async (...args: Parameters<typeof real.placeTaskAsk>) => { const run = between.run; between.run = null; await run?.(); return await real.placeTaskAsk(...args) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { PLACE_WINDOW_MS, PLACE_WRITES_MAX, _resetPlaceBrakeForTesting } from '../../../src/core/org/ask-place-brake.js'
import { keepAskOnThread } from '../../../src/core/org/thread-report-ask.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const ASK = 'Oak or ash for the gate?', ID = 'ask-garden1', AT = '2026-12-24T09:00:00.000Z'
const report = { at: AT, session_id: 's-1', state: 'needs', ask: ASK, ask_id: ID, ask_options: [{ label: 'Oak' }, { label: 'Ash' }], text: 'The gate.' }
const asks = { state: 'needs', source: 'session', at: AT, ask: ASK, decision: { id: ID, key: ID }, actions: [{ id: ID, kind: 'ask', summary: ASK, options: [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Ash' }] }] }
/** It waits behind a card of another task that asks the same. */
const behind = { same_as: 'garden-lead', decision_owner: { taskId: 'garden-lead', decisionId: 'ask-garden2', askKey: 'which wood?', thread: 'th-0a1b2c3d4e5f', at: AT } }
const waits = { state: 'waiting', source: 'session', at: AT, sameAsk: { id: 'garden-lead', title: 'Garden lead' }, actions: [] }

let id = ''
const become = async (status: Any): Promise<Any> => { await updateTaskRaw(id, { status_report: { ...report, ...(status === waits ? behind : {}) }, user_status: status } as Any, { source: 'test' }); return structuredClone(await getTask(id)) }
/** The open cards that hold its question. */
const places = async () => (await readThreads(id)).threads.filter((t) => t.reportAsk?.id === ID && !t.closed).length

beforeEach(async () => {
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
  _resetPlaceBrakeForTesting()
  id = (await addTask({ title: 'Garden gate' } as Any)).task.id
  await updateTaskRaw(id, { threads_on: true, phase: 'AGENT_COMPLETE' } as Any, { source: 'test' })
})
afterEach(() => { between.run = null; _resetPlaceBrakeForTesting(); vi.useRealTimers() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a look at the task as it was before another write', () => {
  it('that it waited behind another: the question it asks by now stays on its card', async () => {
    const before = await become(waits)
    await keepAskOnThread(await become(asks))
    expect(await places()).toBe(1)
    await keepAskOnThread(before)
    expect(await places()).toBe(1)
  })

  it('that it asked: the question that waits behind another by now gets no card again', async () => {
    const before = await become(asks)
    await keepAskOnThread(before)
    await keepAskOnThread(await become(waits))
    expect(await places()).toBe(0)
    await keepAskOnThread(before)
    expect(await places()).toBe(0)
  })

  it('whose write lands after the newer look found nothing to do: the newer state is what the cards show', async () => {
    for (const [older, newer] of [[asks, waits], [waits, asks]]) {
      _resetPlaceBrakeForTesting()
      await keepAskOnThread(await become(newer))
      const task = await become(older)
      between.run = async () => { await keepAskOnThread(await become(newer)) }
      await keepAskOnThread(task)
      expect(between.run).toBeNull()
      expect(await places()).toBe(newer === asks ? 1 : 0)
    }
  })

  it('many of them at once, in any order: the last state is what the cards show', async () => {
    for (const last of [asks, waits]) {
      _resetPlaceBrakeForTesting()
      const older = [await become(asks), await become(waits), await become(asks), await become(waits)]
      const now = await become(last)
      await Promise.all([...older, now, ...older].map((t) => keepAskOnThread(t)))
      expect(await places()).toBe(last === asks ? 1 : 0)
    }
  })
})

describe('the brake', () => {
  it('counts the changes, not the looks: many looks at one change leave the next changes their turn', async () => {
    for (const next of [asks, waits, asks]) {
      const task = await become(next)
      await Promise.all(Array.from({ length: PLACE_WRITES_MAX * 3 }, () => keepAskOnThread(task)))
      expect(await places()).toBe(next === asks ? 1 : 0)
    }
  })

  it('held after many changes in a minute: the question goes on its card when the minute is over, with no change of the task', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    await keepAskOnThread(await become(asks)); _resetPlaceBrakeForTesting()
    for (let i = 0; i < PLACE_WRITES_MAX; i++) await keepAskOnThread(await become(i % 2 ? asks : waits))
    await keepAskOnThread(await become(asks))
    expect(await places(), 'the brake held the last one').toBe(0)
    await vi.advanceTimersByTimeAsync(PLACE_WINDOW_MS)
    await vi.waitFor(async () => expect(await places()).toBe(1), { timeout: 5000 })
  })
})
