/**
 * A slow send's 'session:send steps' line names which part of the queue's store held it
 * (session-queue-store.ts mutateStore): `enqueue.store.fifo` (this process's earlier writes ahead of
 * it), `enqueue.store.lock` (the cross-process file lock: its wait, every round of it, and its
 * release), `enqueue.store.read` (the fresh read and the change), `enqueue.store.write` (the write,
 * its sync and its exits) and `enqueue.store` (the rest of the enqueue). A lock that gives up and a
 * write that throws book their time under their own names too: they are the slowest sends.
 *
 * 2026-12-21: in real use the store step was a send's longest tail and the line said only
 * `enqueue.store`, so a wait in the FIFO, on the lock or in the sync could not be told apart.
 *
 * Real: the queue file in a temp home, the real store, lock and step clock. The disk's write and the
 * lock can be made to block or fail (the mocks below), and time is a clock the test moves: no case
 * waits on the wall clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-store-steps'))

/** The queue file's writes and lock, as each case sets them (hoisted above the mocks). */
const disk = vi.hoisted(() => ({
  writes: 0,
  /** Set: the queue file's next write waits for it. */
  gate: null as Promise<void> | null,
  /** Writes of the queue file left to fail, and what a failing one does first. */
  failWrites: 0,
  onWriteFail: () => {},
  /** Set: every take of the queue file's lock gives up, after `onLockTry`. */
  lockGivesUp: false,
  onLockTry: () => {},
}))
vi.mock('../../src/utils/fs.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/utils/fs.js')>()
  return {
    ...orig,
    writeJsonFile: async (...args: Parameters<typeof orig.writeJsonFile>) => {
      if (!String(args[0]).endsWith('session-message-queue.json')) return orig.writeJsonFile(...args)
      disk.writes++
      if (disk.gate) { const gate = disk.gate; disk.gate = null; await gate }
      if (disk.failWrites > 0) { disk.failWrites--; disk.onWriteFail(); throw new Error('EIO: simulated failed sync') }
      return orig.writeJsonFile(...args)
    },
  }
})
vi.mock('../../src/utils/file-lock.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/utils/file-lock.js')>()
  return {
    ...orig,
    withFileLock: (async (file: string, ...rest: unknown[]) => {
      if (disk.lockGivesUp && file.endsWith('session-message-queue.json')) {
        disk.onLockTry()
        throw new orig.FileLockTimeoutError(`${file}.lock`, 10_000)
      }
      return (orig.withFileLock as (...a: unknown[]) => unknown)(file, ...rest)
    }) as typeof orig.withFileLock,
  }
})

import { SESSION_QUEUE_FILE, WALNUT_HOME } from '../../src/constants.js'
import { enqueueMessage, resetCache, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { addTask, _resetForTesting } from '../../src/core/task-manager.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { SEND_STEPS_MS, withSendSteps } from '../../src/core/sessions/send-steps.js'
import { stepClock, type StepClock } from '../../src/lib/step-clock.js'
import { withFileLock } from '../../src/utils/file-lock.js'
import { log } from '../../src/logging/index.js'

/** The store's steps as the line holds them, in order. */
const STORE_STEPS = ['enqueue.store', 'enqueue.store.fifo', 'enqueue.store.lock', 'enqueue.store.read', 'enqueue.store.write']
/** The marks of one write, in order: the lock is marked again at its release. */
const STORE_MARKS = [...STORE_STEPS, 'enqueue.store.lock']

/** A step clock on a time the test moves (`time.t`), that keeps the names it is marked with. */
function moved(): StepClock & { marks: string[]; time: { t: number } } {
  const time = { t: 0 }
  const clock = stepClock(() => time.t)
  const marks: string[] = []
  return { marks, time, mark: (n) => { marks.push(n); clock.mark(n) }, slow: (ms) => clock.slow(ms) }
}
const stepsOf = (clock: StepClock): Record<string, number> => clock.slow(0)!.steps

beforeEach(async () => {
  _resetForTesting()
  _resetSessionTrackerForTesting()
  resetCache()
  Object.assign(disk, { writes: 0, gate: null, failWrites: 0, onWriteFail: () => {}, lockGivesUp: false, onLockTry: () => {} })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the queue store marks its parts on the send\'s clock', () => {
  it('marks each part of a write, in order', async () => {
    const clock = moved()
    await enqueueMessage('s-store-steps', 'Prune the pears', { clock })
    expect(clock.marks).toEqual(STORE_MARKS)
  })

  it('marks every clock of a group written in one write', async () => {
    // The first send's write waits; two more queue behind it and go in the next write, together.
    let open = (): void => {}
    disk.gate = new Promise<void>((resolve) => { open = resolve })
    const clocks = [moved(), moved(), moved()]
    const first = enqueueMessage('s-store-steps', 'Word 0', { clock: clocks[0] })
    await vi.waitFor(() => expect(disk.writes).toBe(1))
    const rest = [1, 2].map((i) => enqueueMessage('s-store-steps', `Word ${i}`, { clock: clocks[i] }))
    await vi.waitFor(() => { for (const c of clocks.slice(1)) expect(c.marks).toContain('enqueue.store') })
    open()
    await Promise.all([first, ...rest])
    expect(disk.writes, 'three sends, two writes').toBe(2)
    for (const clock of clocks) expect(clock.marks).toEqual(STORE_MARKS)
  })

  it('books a lock that waits under the lock, not the FIFO or the read', async () => {
    // Another holder has the queue file's lock (withFileLock is cross-process; here the test holds it).
    let release = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let holding = false
    const holder = withFileLock(SESSION_QUEUE_FILE, async () => { holding = true; await held })
    await vi.waitFor(() => expect(holding).toBe(true))
    const clock = moved()
    const send = enqueueMessage('s-store-steps', 'Behind the lock', { clock })
    await vi.waitFor(() => expect(clock.marks).toContain('enqueue.store.fifo'))
    clock.time.t += 500
    release()
    await holder
    await send
    const steps = stepsOf(clock)
    expect(steps['enqueue.store.lock']).toBe(500)
    expect(steps['enqueue.store.fifo']).toBe(0)
    expect(steps['enqueue.store.read']).toBe(0)
  })

  it('books a lock that gives up under the lock: all its rounds', async () => {
    const clock = moved()
    disk.lockGivesUp = true
    // Each round of the lock's own wait (10 s) passes before it gives up.
    disk.onLockTry = () => { clock.time.t += 10_000 }
    // Not written: the row goes to the spool (session-queue-spool.ts), as before.
    await enqueueMessage('s-store-steps', 'Never locked', { clock })
    const steps = stepsOf(clock)
    expect(steps['enqueue.store.lock'], 'six rounds of 10 s').toBe(60_000)
    expect(steps['enqueue.store'] ?? 0).toBe(0)
    expect(steps.rest ?? 0).toBe(0)
  })

  it('books a write that throws under the write', async () => {
    const clock = moved()
    disk.failWrites = 1
    // The failed sync took 300 ms; the next try writes it.
    disk.onWriteFail = () => { clock.time.t += 300 }
    await enqueueMessage('s-store-steps', 'Written the second time', { clock })
    const steps = stepsOf(clock)
    expect(steps['enqueue.store.write']).toBe(300)
    expect(steps['enqueue.store'] ?? 0).toBe(0)
    expect(disk.writes).toBe(2)
  })

  it('a send passes its clock to the store, and the parts add up to the one number the line had', async () => {
    const { task } = await addTask({ title: 'Prune the pears', project: 'Orchard' })
    const sid = '7c3e9f4a-5d6b-4c8a-9e0f-1a2b3c4d5e81'
    await createSessionRecord(sid, task.id, 'Orchard', WALNUT_HOME)
    let t = 0
    const inner = stepClock(() => (t += 1))
    // When the send marked the step before the store, and its own last mark of the store.
    let coldAt = 0
    let storedAt = 0
    const clock: StepClock = {
      mark: (n) => { inner.mark(n); if (n === 'enqueue.cold') coldAt = t; if (n === 'enqueue.store') storedAt = t },
      slow: (ms) => inner.slow(ms),
    }
    await sendMessageToSession(sid, 'How are the pears?', { source: 'ui', taskId: task.id, clock })
    const steps = stepsOf(clock)
    const names = Object.keys(steps)
    expect(names.filter((s) => s.startsWith('enqueue.store'))).toEqual(STORE_STEPS)
    // In the send's order: after the steps before the store, before what it tells after.
    expect(names.indexOf('enqueue.cold')).toBeLessThan(names.indexOf('enqueue.store'))
    expect(names.indexOf('enqueue.store.write')).toBeLessThan(names.indexOf('enqueue.told'))
    // Before the split, `enqueue.store` was the time from `enqueue.cold` to the send's last store mark.
    const parts = STORE_STEPS.reduce((sum, n) => sum + steps[n]!, 0)
    expect(Math.abs(parts - (storedAt - coldAt)), 'each mark rounds on its own: at most 2.5 ms apart').toBeLessThanOrEqual(2.5) // wall-clock-ok: a fake clock that moves 1 a read; 2.5 is the rounding of five marks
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
    const { steps, totalMs } = line![1] as { steps: Record<string, number>; totalMs: number }
    expect(Object.keys(steps)).toEqual(['hints', ...STORE_STEPS, 'rest'])
    expect(Object.values(steps).reduce((a, b) => a + b, 0), 'the steps are the whole send').toBe(totalMs)
    expect(steps.rest).toBe(SEND_STEPS_MS + 20)
  })
})
