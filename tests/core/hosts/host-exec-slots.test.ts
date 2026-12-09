/**
 * host_exec's caps (src/core/hosts/host-exec-slots.ts): a run that only waits (resumable) takes a
 * place in its task's cap and one of its host's waits, never one for work. 2026-12-09: clouddev's 8 places were held by
 * lands and test runs, two only waiting for a land's result, and 47 calls were refused busy.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_RUNNING_PER_HOST, MAX_RUNNING_PER_TASK, MAX_WAITING_PER_HOST, capReached, countRunning, onHost, running, type Slot } from '../../../src/core/hosts/host-exec-slots.js'

function take(id: string, taskId: string, host: string, waitOnly: boolean, until = Date.now() + 60_000): void {
  const slot: Slot = { taskId, host, until, at: 0, waitOnly }
  running.set(id, slot)
}

afterEach(() => running.clear())

describe('host_exec places', () => {
  it('a full host refuses work, and still starts a run that only waits', () => {
    for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`w${i}`, `t${i % 2}`, 'big', false)
    expect(capReached('t9', 'big', false)).toBe('host')
    expect(capReached('t9', 'big', true)).toBeNull()
    // Another host is not full.
    expect(capReached('t9', 'small', false)).toBeNull()
  })

  it('waits never fill their host: work starts beside any number of them', () => {
    for (let i = 0; i < 3 * MAX_RUNNING_PER_HOST; i++) take(`p${i}`, `t${i}`, 'big', true)
    expect(countRunning(onHost('big'))).toBe(0)
    expect(capReached('t-new', 'big', false)).toBeNull()
  })

  it('waits have a host cap of their own: a host full of waits refuses another wait, never work', () => {
    for (let i = 0; i < MAX_WAITING_PER_HOST; i++) take(`q${i}`, `t${i}`, 'big', true)
    expect(capReached('t-new', 'big', true)).toBe('host-waits')
    expect(capReached('t-new', 'big', false)).toBeNull()
  })

  it('a task\'s waits count toward its own cap: one task cannot start waits without end', () => {
    for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) take(`m${i}`, 'mine', 'big', true)
    expect(capReached('mine', 'big', true)).toBe('task')
    expect(capReached('mine', 'other', false)).toBe('task')
  })

  it('a place past its deadline is freed when counted', () => {
    for (let i = 0; i < MAX_RUNNING_PER_HOST; i++) take(`e${i}`, `t${i}`, 'big', false, Date.now() - 1)
    expect(capReached('t9', 'big', false)).toBeNull()
    expect(running.size).toBe(0)
  })
})
