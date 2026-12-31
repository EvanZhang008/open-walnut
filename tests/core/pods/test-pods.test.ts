/** Pods lent to a queue of test runs: who gets which, that asking never waits, and when each sleeps or comes back. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const w = vi.hoisted(() => ({
  config: {} as Record<string, unknown>, why: '' as string, up: true, wake: 'up' as 'up' | 'full' | 'gone' | 'throws' | 'copy', linked: true, runs: [] as string[] | null,
  best: 'one', stuck: false, rates: { one: 1, two: 2 } as Record<string, number>,
  opened: [] as string[], woken: [] as string[], slept: [] as string[], closed: [] as string[], gate: null as Promise<void> | null, away: 0,
}))
vi.mock('../../../src/core/config-manager.js', () => ({ isFallbackConfig: () => false, getConfig: async () => w.config }))
vi.mock('../../../src/lib/sleep-ledger.js', async (orig) => ({ ...await orig<object>(), awakeBetween: (from: number, to: number) => Math.max(0, to - from) }))
vi.mock('../../../src/core/pods/host.js', () => ({
  connectPod: async () => w.linked, podRowThere: async () => true, removePodHost: async () => {}, setPodRowOn: async () => {}, unlistPodInPlugins: async () => false, whatRunsIn: async () => w.runs,
}))
vi.mock('../../../src/core/pods/manager.js', () => ({
  OPEN_DEADLINE_MS: 900_000, LINE_DEADLINE_MS: 2_700_000,
  backendWithRoom: async () => (w.why ? { why: w.why } : { backend: { id: w.best, host: 'ctl' } }),
  testRate: (s: { rate?: number } | Error) => (s instanceof Error ? Infinity : s.rate ?? Infinity),
  bringUp: async (_b: unknown, name: string) => { w.opened.push(name); await w.gate; if (!w.up) throw new Error('no such image'); return true },
  wakeUp: async (_b: unknown, name: string) => { w.woken.push(name); await w.gate; if (w.wake === 'throws') throw new Error('not in time'); return w.wake },
}))
vi.mock('../../../src/core/pods/status.js', () => ({ polledStatus: async (b: { id: string }) => ({ rate: w.rates[b.id] }) }))
vi.mock('../../../src/core/pods/client.js', () => ({ ControllerAwayError: class extends Error {}, podsClient: () => ({ sleep: async (n: string) => { w.slept.push(n) } }) }))
vi.mock('../../../src/core/pods/closing.js', () => ({ closeTestPod: async (_b: unknown, n: string) => { if (w.stuck) throw new Error('the controller is away'); w.closed.push(n) } }))

const { getTestPod, returnTestPod, sweepTestPods, testPods } = await import('../../../src/core/pods/test-pods.js')
const { noteMonth, resetMonthForTest } = await import('../../../src/core/pods/spend.js')
const { WALNUT_HOME } = await import('../../../src/constants.js')
const B = { id: 'one', host: 'ctl', idle_sleep_minutes: 10 }
const listed = async () => (await testPods()).pods
const status = async (state = 'awake', rate = 1) => ({ rate, pods: (await listed()).map((p) => ({ name: p.name, taskId: 'x', state, monthUsd: 1.5 })) }) as never
const settled = () => vi.waitFor(async () => expect((await listed()).every((p) => !['opening', 'waking'].includes(p.state))).toBe(true))
const later = Date.now() + 60_000

beforeEach(() => {
  fs.rmSync(path.join(WALNUT_HOME, 'local', 'pods'), { recursive: true, force: true })
  resetMonthForTest()
  Object.assign(w, { best: 'one', stuck: false, why: '', up: true, wake: 'up', linked: true, runs: [], opened: [], woken: [], slept: [], closed: [], gate: null })
  w.config = { experimental: { task_pods: true }, pods: { backends: [B] } }
  vi.useRealTimers()
})

// An open under way writes the list: it ends before the next test clears it.
afterEach(async () => { vi.useRealTimers(); await settled() })

describe('asking for a test pod', () => {
  it('answers at once that one is starting, then the same one ready, and never lends it twice', async () => {
    const first = await getTestPod('run 1')
    expect(first).toMatchObject({ state: 'starting', seconds: expect.any(Number) })
    await settled()
    expect(await getTestPod('run 1')).toMatchObject({ state: 'ready', pod: (first as { pod: string }).pod })
    const other = await getTestPod('run 2')
    expect((other as { pod: string }).pod).not.toBe((first as { pod: string }).pod)
    await vi.waitFor(() => expect(w.opened).toHaveLength(2))
  })
  it('two that ask together get two', async () => {
    const [a, b] = await Promise.all([getTestPod('run 1'), getTestPod('run 2')]) as Array<{ pod: string }>
    expect(a.pod).not.toBe(b.pod)
  })
  it('one given back goes to the next at once, and one asleep is woken before a new one opens', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled()
    expect(await returnTestPod('run 1')).toBe(true)
    expect(await returnTestPod('run 1')).toBe(false)
    expect(await getTestPod('run 2')).toEqual({ state: 'ready', pod, repos: '~/repos' })
    await returnTestPod('run 2')
    await sweepTestPods(B, await status('asleep'), later)
    expect(await getTestPod('run 3')).toMatchObject({ state: 'starting', pod })
    await settled()
    expect(w.woken).toEqual([pod])
    expect(w.opened).toHaveLength(1)
  })
  it('says none, and why, when no pod may open; one free and awake is lent all the same', async () => {
    w.why = 'pods reached the $5000 a month this Walnut is set to allow'
    expect(await getTestPod('run 1')).toEqual({ state: 'none', why: w.why })
    w.why = ''
    await getTestPod('run 1'); await settled(); await returnTestPod('run 1')
    w.why = '200 pods are awake'
    expect(await getTestPod('run 2')).toMatchObject({ state: 'ready' })
    expect(await getTestPod('run 3')).toMatchObject({ state: 'none' })
    w.config = { ...w.config, experimental: { task_pods: false } }
    expect(await getTestPod('run 4')).toMatchObject({ state: 'none' })
  })
  it('one that does not start is deleted, and the borrower gets another', async () => {
    w.up = false
    const { pod } = await getTestPod('run 1') as { pod: string }
    await vi.waitFor(async () => expect(await listed()).toEqual([]))
    expect(w.closed).toEqual([pod])
    w.up = true
    expect((await getTestPod('run 1') as { pod: string }).pod).not.toBe(pod)
  })
  it('no free place for a wake leaves it asleep and free', async () => {
    await getTestPod('run 1'); await settled(); await returnTestPod('run 1')
    await sweepTestPods(B, await status('asleep'), later)
    w.wake = 'full'
    await getTestPod('run 2')
    await settled()
    expect((await listed())[0]).toMatchObject({ state: 'asleep' })
    expect((await listed())[0].lent).toBeUndefined()
  })
})

describe('the minute\'s pass', () => {
  const at = async (minutes: number) => { vi.setSystemTime(Date.now() + minutes * 60_000); await sweepTestPods(B, await status(), Date.now() + 1) }
  it('a free one sleeps after the idle minutes, one in use never does, and what it cost is counted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await getTestPod('run 1'); await getTestPod('run 2'); await settled()
    await returnTestPod('run 1')
    w.runs = []
    await at(9)
    expect(w.slept).toEqual([])
    await at(2)
    expect(w.slept).toHaveLength(1)
    expect((await testPods())).toMatchObject({ in_use: 1, month_usd: 3 })
  })
  it('a borrower that is gone gives its pod back after half an hour with nothing running', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await getTestPod('run 1'); await settled()
    w.runs = ['node vitest']
    await at(40)
    expect((await testPods()).in_use).toBe(1)
    w.runs = []
    await at(29)
    expect((await testPods()).in_use).toBe(1)
    await at(2)
    expect((await testPods()).in_use).toBe(0)
  })
  it('one the cluster no longer has leaves the list, and one changed since the cluster was read waits for the next pass', async () => {
    await getTestPod('run 1'); await settled()
    await sweepTestPods(B, { pods: [] } as never, 0)
    expect(await listed()).toHaveLength(1)
    await sweepTestPods(B, { pods: [] } as never, later)
    expect(await listed()).toEqual([])
  })
})

describe('a machine taken back, and what is never repaired', () => {
  it('is not ready while it comes up on another machine, keeps its name and its borrower, and is ready again after', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled()
    let up!: () => void
    w.gate = new Promise((r) => { up = r })
    await sweepTestPods(B, await status('opening'), later)
    expect((await listed())[0]).toMatchObject({ name: pod, state: 'waking', message: expect.stringContaining('taken back'), lent: { to: 'run 1' } })
    expect(await getTestPod('run 1')).toMatchObject({ state: 'starting', pod })
    up()
    await settled()
    expect((await listed())[0]).toMatchObject({ name: pod, state: 'ready' })
    expect(w.closed).toEqual([])
  })
  it.each(['crashed', 'lost'])('one that is %s is deleted, never brought back from a snapshot or a copy', async (how) => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled()
    await sweepTestPods(B, { pods: [{ name: pod, taskId: 'x', state: how === 'lost' ? 'waking' : how, ...(how === 'lost' ? { lost: true } : {}) }] } as never, later)
    expect(w.closed).toEqual([pod]); expect(w.woken).toEqual([]); expect(await listed()).toEqual([])
  })
  it('one that reads as failed once is left alone, and replaced when it still does', async () => {
    await getTestPod('run 1'); await settled()
    await sweepTestPods(B, await status('failed'), later)
    expect(w.closed).toEqual([])
    await sweepTestPods(B, await status('failed'), later)
    expect(w.closed).toHaveLength(1)
  })
  it('one that crashed as it is woken is replaced, not taken back to its snapshot', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled(); await returnTestPod('run 1'); await sweepTestPods(B, await status('asleep'), later)
    w.wake = 'copy'
    await getTestPod('run 2')
    await vi.waitFor(async () => expect(await listed()).toEqual([]))
    expect(w.closed).toEqual([pod])
  })
  it('one whose delete fails is given to nobody, and the next pass deletes it', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled()
    w.stuck = true
    await sweepTestPods(B, await status('crashed'), later)
    expect((await listed())[0].state).toBe('failed')
    expect((await getTestPod('run 1') as { pod: string }).pod).not.toBe(pod)
    await settled()
    w.stuck = false
    await sweepTestPods(B, await status('asleep'), later)
    expect(w.closed).toContain(pod)
    expect((await listed()).map((p) => p.name)).not.toContain(pod)
  })
  it('one that does not come up is tried twice, then replaced', async () => {
    await getTestPod('run 1'); await settled()
    w.wake = 'throws'
    for (let i = 0; i < 2; i++) { await sweepTestPods(B, await status('opening'), later); await settled(); expect(w.closed).toEqual([]) }
    await sweepTestPods(B, await status('opening'), later)
    expect(w.closed).toHaveLength(1)
    expect(await listed()).toEqual([])
  })
})

describe('where an hour costs less', () => {
  it('one asleep moves there under its name; one awake, or lent, stays, and nothing moves to a dearer one', async () => {
    w.config = { ...w.config, pods: { backends: [B, { id: 'two', host: 'ctl2' }], test_pods: 2 } }
    await sweepTestPods(B, { pods: [] } as never, later); await settled()
    w.best = 'two'
    await sweepTestPods(B, await status('awake', 3), later)
    await sweepTestPods(B, await status('asleep', 1), later)
    expect(w.closed).toEqual([])
    expect((await listed()).every((p) => p.state === 'asleep')).toBe(true)
    await sweepTestPods(B, await status('asleep', 3), later)
    expect(w.closed.sort()).toEqual(['pod-test-1', 'pod-test-2'])
    await sweepTestPods(B, await status('asleep', 3), later); await settled()
    expect((await listed()).map((p) => [p.name, p.backend])).toEqual([['pod-test-1', 'two'], ['pod-test-2', 'two']])
  })
})

describe('where none can open now', () => {
  it('no more are deleted than eight on their way: the others keep their disks', async () => {
    w.config = { ...w.config, pods: { backends: [B, { id: 'two', host: 'ctl2' }], test_pods: 12 } }
    await sweepTestPods(B, { pods: [] } as never, later); await settled()
    await sweepTestPods(B, await status('asleep', 3), later)
    w.best = 'two'
    let open!: () => void
    w.gate = new Promise((r) => { open = r })
    await sweepTestPods(B, await status('asleep', 3), later)
    expect(w.closed).toHaveLength(8)
    await sweepTestPods(B, await status('asleep', 3), later)
    expect(w.closed).toHaveLength(8)
    open(); await settled()
    await sweepTestPods(B, await status('asleep', 3), later)
    expect(w.closed).toHaveLength(12)
  })
})

describe('the month\'s line for tests', () => {
  it('past it none opens, wakes or is lent, and the list says why; one in use is left alone', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await getTestPod('run 2'); await settled(); await returnTestPod('run 2')
    noteMonth('one', { month: new Date().toISOString().slice(0, 7), usd: 3_100, testsUsd: 3_000 })
    expect(await getTestPod('run 1')).toMatchObject({ state: 'ready', pod })
    expect(await getTestPod('run 3')).toMatchObject({ state: 'none', why: expect.stringContaining('that run tests') })
    expect(await testPods()).toMatchObject({ month_usd: 3_000, stopped: expect.stringContaining('$3000') })
    await returnTestPod('run 1'); await sweepTestPods(B, await status('asleep'), later)
    const { wakeTestPod } = await import('../../../src/core/pods/test-pods.js')
    expect(await wakeTestPod(pod)).toMatchObject({ state: 'asleep', message: expect.stringContaining('$3000') })
    expect(w.woken).toEqual([])
  })
})

describe('the pool', () => {
  it('opens as many as pods.test_pods names, by fixed names, once; pod_wake wakes one asleep', async () => {
    w.config = { ...w.config, pods: { backends: [B], test_pods: 2 } }
    await sweepTestPods(B, { pods: [] } as never, later)
    await settled()
    expect((await listed()).map((p) => p.name).sort()).toEqual(['pod-test-1', 'pod-test-2'])
    await sweepTestPods(B, await status(), later)
    expect(w.opened.sort()).toEqual(['pod-test-1', 'pod-test-2'])
    await sweepTestPods(B, await status('asleep'), later)
    const { wakeTestPod } = await import('../../../src/core/pods/test-pods.js')
    expect(await wakeTestPod('pod-test-1')).toMatchObject({ state: 'waking' })
    await settled()
    expect(w.woken).toEqual(['pod-test-1'])
    await expect(wakeTestPod('pod-test-9')).rejects.toThrow(/No pod/)
  })
})

describe('a cluster taken out of the settings', () => {
  it('has its free test pods deleted at once, and a lent one when it is given back', async () => {
    const { pod } = await getTestPod('run 1') as { pod: string }
    await getTestPod('run 2'); await settled(); await returnTestPod('run 2')
    const gone = { ...B, open: false, removed: true as const }
    w.config = { experimental: { task_pods: true }, pods: { backends: [] } }
    await sweepTestPods(gone, await status(), later)
    expect((await listed()).map((p) => p.name)).toEqual([pod]); expect(w.closed).toHaveLength(1)
    await returnTestPod('run 1')
    await sweepTestPods(gone, await status(), later)
    expect(await listed()).toEqual([]); expect(w.closed).toHaveLength(2)
  })
})

describe('since when one runs its build', () => {
  it('counts from when the build was first seen on it, across wakes, and anew for another build', async () => {
    const { testPodBuildSince } = await import('../../../src/core/pods/test-pods.js')
    const { pod } = await getTestPod('run 1') as { pod: string }
    await settled()
    expect(await testPodBuildSince(pod, 'a', 1_000)).toBe(1_000)
    await sweepTestPods(B, await status('asleep'), later)
    await getTestPod('run 2'); await settled()
    expect(await testPodBuildSince(pod, 'a', 5_000)).toBe(1_000)
    expect(await testPodBuildSince(pod, 'b', 6_000)).toBe(6_000)
    expect(await testPodBuildSince(pod, 'b', 7_000)).toBe(6_000)
    // A clock set back does not hold it for longer than a day.
    expect(await testPodBuildSince(pod, 'b', 2_000)).toBe(2_000)
    expect(await testPodBuildSince('pod-test-none', 'a', 9_000)).toBeNull()
  })
})
