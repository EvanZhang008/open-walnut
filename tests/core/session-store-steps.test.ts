/**
 * A slow send's 'session:send steps' line names which part of the queue's store held it
 * (session-queue-store.ts mutateStore): `enqueue.store` (the enqueue's own work before and after the
 * write), `enqueue.store.fifo` (this process's earlier writes ahead of it), `enqueue.store.lock` (the
 * cross-process file lock), `enqueue.store.read` (the fresh read and the change) and
 * `enqueue.store.write` (the write and its sync).
 *
 * 2026-12-21: in real use the store step was a send's longest tail and the line said only
 * `enqueue.store`, so a wait in the FIFO, on the lock or in the sync could not be told
 * apart.
 *
 * Real: the queue file in a temp home, the real store, the real step clock and its line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-store-steps'))

import { WALNUT_HOME } from '../../src/constants.js'
import { enqueueMessage, resetCache, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { addTask, _resetForTesting } from '../../src/core/task-manager.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { SEND_STEPS_MS, withSendSteps } from '../../src/core/sessions/send-steps.js'
import { stepClock, type StepClock } from '../../src/lib/step-clock.js'
import { log } from '../../src/logging/index.js'

const STORE_STEPS = ['enqueue.store', 'enqueue.store.fifo', 'enqueue.store.lock', 'enqueue.store.read', 'enqueue.store.write']

/** A clock that keeps the names it is marked with, in order. */
function recording(): StepClock & { marks: string[] } {
  const marks: string[] = []
  return { marks, mark: (n) => { marks.push(n) }, slow: () => undefined }
}

beforeEach(async () => {
  _resetForTesting()
  _resetSessionTrackerForTesting()
  resetCache()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the queue store marks its parts on the send\'s clock', () => {
  it('marks each part of a write, in order', async () => {
    const clock = recording()
    await enqueueMessage('s-store-steps', 'Prune the pears', { clock })
    expect(clock.marks).toEqual(STORE_STEPS)
  })

  it('marks every clock of a group written together', async () => {
    const clocks = [recording(), recording(), recording()]
    await Promise.all(clocks.map((clock, i) => enqueueMessage('s-store-steps', `Word ${i}`, { clock })))
    for (const clock of clocks) expect(clock.marks).toEqual(STORE_STEPS)
  })

  it('a send passes its clock to the store', async () => {
    const { task } = await addTask({ title: 'Prune the pears', project: 'Orchard' })
    const sid = '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e81'
    await createSessionRecord(sid, task.id, 'Orchard', WALNUT_HOME)
    let t = 0
    const clock = stepClock(() => (t += 1))
    await sendMessageToSession(sid, 'How are the pears?', { source: 'ui', taskId: task.id, clock })
    const steps = Object.keys(clock.slow(0)!.steps)
    expect(steps.filter((s) => s.startsWith('enqueue.store'))).toEqual(STORE_STEPS)
    // In the send's order: after the steps before the store, before what it tells after.
    expect(steps.indexOf('enqueue.cold')).toBeLessThan(steps.indexOf('enqueue.store'))
    expect(steps.indexOf('enqueue.store.write')).toBeLessThan(steps.indexOf('enqueue.told'))
  })

  it('the slow send\'s line carries the store\'s parts', async () => {
    const info = vi.spyOn(log.web, 'info')
    const warn = vi.spyOn(log.web, 'warn')
    // The step clock reads performance.now(): faked alone (timers stay real), so the send is made slow
    // enough for its line by moving that clock, not by waiting.
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      await withSendSteps('session:send', async (clock) => {
        clock.mark('hints')
        await enqueueMessage('s-store-steps', 'A slow one', { clock })
        vi.advanceTimersByTime(SEND_STEPS_MS + 20)
      })
    } finally { vi.useRealTimers() }
    const line = [...info.mock.calls, ...warn.mock.calls].find(([msg]) => msg === 'session:send steps' || msg === 'session:send slow')
    expect(line, 'the send\'s line').toBeDefined()
    const steps = (line![1] as { steps: Record<string, number> }).steps
    expect(Object.keys(steps)).toEqual(['hints', ...STORE_STEPS, 'rest'])
    for (const name of STORE_STEPS) expect(steps[name], name).toBeGreaterThanOrEqual(0)
  })
})
