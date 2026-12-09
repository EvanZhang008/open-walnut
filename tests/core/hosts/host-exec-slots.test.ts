/**
 * host_exec's caps (src/core/hosts/host-exec-slots.ts): a run that only waits (resumable) takes a
 * place in its task's cap and one of its host's waits, never one for work. 2026-12-09: clouddev's 8 places were held by
 * lands and test runs, two only waiting for a land's result, and 47 calls were refused busy.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_RUNNING_PER_HOST, MAX_RUNNING_PER_TASK, MAX_WAITING_PER_HOST, capReached, capRefusalTail, countRunning, holdersOf, holdersSaid, noteSeen, onHost, otherTasksRun, refreshHostOnce, resetRefreshesForTest, running, type Slot } from '../../../src/core/hosts/host-exec-slots.js'

function take(id: string, taskId: string, host: string, waitOnly: boolean, until = Date.now() + 60_000): void {
  const slot: Slot = { taskId, host, until, at: 0, waitOnly }
  running.set(id, slot)
}

afterEach(() => { running.clear(); resetRefreshesForTest() })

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

describe('a full cap says who holds it (2026-12-09: 471 refusals of a full host named none)', () => {
  const MIN = 60_000

  it('names every sent run on the host, the longest silent first, and leaves out the call\'s own and unsent places', () => {
    const now = Date.now()
    running.set('hx-new', { taskId: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: false, startedAt: now - 2 * MIN, quietSince: now - MIN })
    running.set('hx-stuck', { taskId: 'beta', host: 'big', until: now + MIN, at: 0, waitOnly: false, startedAt: now - 120 * MIN, quietSince: now - 110 * MIN })
    running.set('hx-wait', { taskId: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: true, startedAt: now - 30 * MIN })
    running.set('hx-unsent', { taskId: 'gamma', host: 'big', until: now + MIN, at: now, pending: true, waitOnly: false })
    running.set('hx-mine', { taskId: 'alpha', host: 'big', until: now + MIN, at: now, waitOnly: false })
    running.set('hx-elsewhere', { taskId: 'beta', host: 'small', until: now + MIN, at: 0, waitOnly: false })
    const held = holdersOf((r) => r.host === 'big', 'hx-mine', now)
    expect(held.map((h) => h.jobId)).toEqual(['hx-stuck', 'hx-new', 'hx-wait'])
    expect(held[0]).toEqual({ jobId: 'hx-stuck', host: 'big', taskId: 'beta', waitOnly: false, ranMs: 120 * MIN, quietMs: 110 * MIN })
    expect(holdersSaid(held, 'alpha')).toBe(' Held by: hx-stuck on big (task beta, running 120 min, no output for 110 min); hx-new on big (this task, running 2 min);'
      + ' hx-wait on big (this task, running 30 min, only waits). To free one: stop one of this task\'s with host_exec_stop (or wait for it with host_exec_read);'
      + ' another task\'s run is that task\'s to stop: task_send it if it looks stuck.')
    expect(capRefusalTail(held, 'alpha')).toMatch(/if it looks stuck\. Or try again in a few minutes\.$/)
  })

  it('says at most eight, counting the rest, and with no sent run known only to come back later', () => {
    const now = Date.now()
    for (let i = 0; i < 12; i++) running.set(`hx-${i}`, { taskId: 'alpha', host: 'big', until: now + MIN, at: 0, waitOnly: true })
    const said = holdersSaid(holdersOf((r) => r.host === 'big', '', now), 'alpha')
    expect(said).toContain('; and 4 more.')
    expect(said).not.toContain('another task')
    expect(holdersSaid([], 'alpha')).toBe('')
    expect(capRefusalTail([], 'alpha')).toBe(' Try again in a few minutes.')
  })

  it('a run is silent from the first look that repeats its size; output that grows starts the count again; a detached run is never silent', () => {
    const slot: Slot = { taskId: 't', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false }
    noteSeen(slot, { ms: 4_000, outputBytes: 10 }, 5_000)
    // How long it ran is the host's own count, so no clock between two machines enters it.
    expect(slot).toMatchObject({ startedAt: 1_000, bytes: 10, quietSince: 5_000 })
    noteSeen(slot, { ms: 8_000, outputBytes: 10 }, 9_000)
    expect(slot.quietSince).toBe(5_000)
    noteSeen(slot, { ms: 11_000, outputBytes: 11 }, 12_000)
    expect(slot).toMatchObject({ bytes: 11, quietSince: 12_000 })
    // A detached run's size is known only at its end.
    const detached: Slot = { taskId: 't', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false }
    noteSeen(detached, { ms: 1_000, outputBytes: 0, detached: true }, 5_000)
    expect(detached.quietSince).toBeUndefined()
  })

  it('a named run of another task is that task\'s: this server says whose it is', () => {
    running.set('hx-theirs', { taskId: 'beta', host: 'big', until: Date.now() + MIN, at: 0, waitOnly: false })
    expect(otherTasksRun('hx-theirs', 'alpha')).toBe('beta')
    expect(otherTasksRun('hx-theirs', 'beta')).toBeNull()
    expect(otherTasksRun('hx-unknown', 'alpha')).toBeNull()
  })
})

describe('one look at a host\'s list at a time (2026-12-09: every waiting call asked the host every 2 s)', () => {
  it('calls at once share one look, a call soon after reuses it, and a later one looks again', async () => {
    let looks = 0
    let open!: () => void
    const look = () => { looks++; return new Promise<void>((r) => { open = r }) }
    const all = Promise.all([0, 1, 2, 3].map(() => refreshHostOnce('big', 5_000, 1_000, 10_000, look)))
    expect(looks).toBe(1)
    open()
    await all
    await refreshHostOnce('big', 5_000, 1_000, 10_000, look)
    expect(looks).toBe(1)
    // Another host has a look of its own.
    await refreshHostOnce('small', 5_000, 1_000, 10_000, async () => { looks++ })
    expect(looks).toBe(2)
    // Past the fresh window (none here), a new look.
    await refreshHostOnce('big', 5_000, 0, 10_000, async () => { looks++ })
    expect(looks).toBe(3)
  })

  it('a failed look serves nobody: the next call looks again at once', async () => {
    await refreshHostOnce('big', 1_000, 60_000, 10_000, async () => { throw new Error('host away') })
    let ran = false
    await refreshHostOnce('big', 1_000, 60_000, 10_000, async () => { ran = true })
    expect(ran).toBe(true)
  })

  it('a caller waits for a shared look only as long as it has, and a look stuck past its bound holds no one back', async () => {
    // The shared look never ends: a caller that waited for it would outlast this test.
    void refreshHostOnce('big', 5_000, 1_000, 60_000, () => new Promise<void>(() => {}))
    let joined = false
    await refreshHostOnce('big', 50, 1_000, 60_000, async () => { joined = true })
    expect(joined, 'it shared the look in flight').toBe(false)
    // Past its bound (none here), the stuck look holds no one back: the next call looks itself.
    let ran = false
    await refreshHostOnce('big', 1_000, 1_000, 0, async () => { ran = true })
    expect(ran).toBe(true)
  })
})
