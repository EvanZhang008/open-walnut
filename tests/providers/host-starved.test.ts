/**
 * Each Linux host's daemon records when the host starved it (providers/host-starved.ts): a hold of its
 * loop of a second or more spent mostly runnable and not run (the kernel's run delay), or reading its
 * pages back from disk, kept as episodes in the server's ledger (core/machine-starved-ledger.ts), so a
 * trigger check that failed then is the machine's (fault host_starved), never by a load number.
 *
 * 2026-12-21: a host that is only loaded showed nothing, its daemon kept no record of what the host did
 * to it. The review of the first cut found the server's counter rules without a profile read the
 * daemon's own blocking call as the machine's (a 1.5 s spawnSync on an idle Mac read `starved`): the
 * run delay never counts a thread blocked in its own call.
 *
 * Covered: the cause of a hold from its counters (run delay most of it: starved; blocked in its own call
 * or busy on its own: own; paging); the probe records the machine's holds as one episode and its own as
 * the end of a bridge; an on-time tick and a tick across a sleep record nothing; no probe where the
 * kernel keeps no run delay; the test switch; on Linux, the real counters and a real block of this
 * loop's own (Atomics.wait, off the run queue) that reads as its own whatever the load.
 *
 * MACHINE SAFETY: no process is signalled; the only real block is 1.3 s of this test's own thread asleep.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import {
  HOST_STARVED_HOLD_MS, HOST_STARVED_TICK_MS, hostHoldCause, hostStarvedWithin, readHoldCounters, startHostStarvedProbe, type HoldCounters,
} from '../../src/providers/host-starved.js'
import { _resetMachineStarvedLedgerForTesting, starvedEpisodes } from '../../src/core/machine-starved-ledger.js'

const zero: HoldCounters = { cpuNs: 0, runDelayNs: 0, majorFaults: 0 }
const ms = (n: number) => n * 1e6

afterEach(() => _resetMachineStarvedLedgerForTesting())

describe('whose a hold was, from the kernel\'s counters', () => {
  it('runnable and not run for most of it: the machine starved it', () => {
    expect(hostHoldCause(3_000, zero, { cpuNs: ms(20), runDelayNs: ms(2_200), majorFaults: 0 })).toBe('starved')
  })

  it('blocked in its own call (off the run queue, little CPU): its own, the review\'s spawnSync', () => {
    expect(hostHoldCause(2_000, zero, { cpuNs: ms(1), runDelayNs: ms(3), majorFaults: 0 })).toBe('own')
  })

  it('busy on its own code with a little queueing: its own', () => {
    expect(hostHoldCause(2_000, zero, { cpuNs: ms(1_500), runDelayNs: ms(400), majorFaults: 0 })).toBe('own')
  })

  it('reading its pages back from disk: the machine\'s', () => {
    expect(hostHoldCause(3_000, zero, { cpuNs: ms(100), runDelayNs: ms(50), majorFaults: 400 })).toBe('paging')
    // 4 KB pages: under 1 MB read back (a lazily loaded code path) is its own.
    expect(hostHoldCause(3_000, zero, { cpuNs: ms(100), runDelayNs: ms(50), majorFaults: 200 })).toBe('own')
  })
})

describe('the probe', () => {
  function fakeProbe() {
    const t = { mono: 0, wall: Date.UTC(2026, 11, 21, 4, 16), c: zero }
    let onTick = () => {}
    startHostStarvedProbe({ read: () => t.c, mono: () => t.mono, now: () => t.wall, setInterval: (fn) => { onTick = fn; return 0 }, clearInterval: () => {} })
    // The interval's own tick.
    const step = (gap: number, c: Partial<HoldCounters> = {}, sleptMs = 0) => {
      t.mono += gap; t.wall += gap + sleptMs
      t.c = { cpuNs: t.c.cpuNs + (c.cpuNs ?? 0), runDelayNs: t.c.runDelayNs + (c.runDelayNs ?? 0), majorFaults: t.c.majorFaults + (c.majorFaults ?? 0) }
      onTick()
    }
    return { t, step }
  }
  // The ledger itself, past the test setup's switch (which reads it empty for a check).
  const episodes = (from: number, to: number) => hostStarvedWithin(from, to, () => starvedEpisodes())

  it('records the machine\'s holds as one episode, readable for a run that overlaps it', () => {
    const { t, step } = fakeProbe()
    const start = t.wall
    step(4_000, { cpuNs: ms(3), runDelayNs: ms(3_000) })
    step(HOST_STARVED_TICK_MS)
    step(3_000, { cpuNs: ms(2), runDelayNs: ms(2_500) })
    // The first hold began where its tick was due, 3.5 s before its end; the second 1 s after the first ended.
    expect(episodes(start - 60_000, t.wall)).toEqual([{ start: start + HOST_STARVED_TICK_MS, end: t.wall }])
    expect(episodes(t.wall + 1, t.wall + 60_000)).toEqual([])
  })

  it('a tick on time, a hold of its own, or a tick across a sleep records no starving', () => {
    const { t, step } = fakeProbe()
    const from = t.wall
    for (let i = 0; i < 10; i++) step(HOST_STARVED_TICK_MS + 20, { cpuNs: ms(1), runDelayNs: ms(400) })
    step(HOST_STARVED_TICK_MS + HOST_STARVED_HOLD_MS + 500, { cpuNs: ms(1_900), runDelayNs: ms(100) })
    // A lid closed for 10 minutes, the monotonic clock running on through part of it.
    step(60_000, { runDelayNs: ms(59_000) }, 540_000)
    expect(episodes(from, t.wall)).toEqual([])
  })

  it('a look before a failure is read keeps the interval\'s baseline: a hold after it is measured from its due time', () => {
    const t = { mono: 0, wall: Date.UTC(2026, 11, 21, 4, 16), c: zero }
    let onTick = () => {}
    const probe = startHostStarvedProbe({ read: () => t.c, mono: () => t.mono, now: () => t.wall, setInterval: (fn) => { onTick = fn; return 0 }, clearInterval: () => {} })!
    const from = t.wall
    // A failure 400 ms into the interval forces a look: nothing late, nothing kept.
    t.mono += 400; t.wall += 400
    probe.tick()
    // The interval's tick then comes 1.2 s after it was due, starved the whole time.
    t.mono += 1_300; t.wall += 1_300
    t.c = { cpuNs: ms(2), runDelayNs: ms(1_500), majorFaults: 0 }
    // Had the forced look reset the baseline, this hold would read 800 ms late, under a hold.
    onTick()
    expect(episodes(from, t.wall)).toHaveLength(1)
  })

  it('a hold of its own between two of the machine\'s keeps them apart', () => {
    const { t, step } = fakeProbe()
    const from = t.wall
    step(3_000, { runDelayNs: ms(2_600) })
    step(HOST_STARVED_TICK_MS)
    step(2_000, { cpuNs: ms(1_900) })
    step(HOST_STARVED_TICK_MS)
    step(3_000, { runDelayNs: ms(2_600) })
    expect(episodes(from, t.wall)).toHaveLength(2)
  })

  it('no probe where the kernel keeps no run delay (macOS)', () => {
    expect(startHostStarvedProbe({ read: () => undefined })).toBeNull()
    expect(readHoldCounters(() => { throw new Error('ENOENT') })).toBeUndefined()
    expect(readHoldCounters(() => '123 456 7\n', () => 9)).toEqual({ cpuNs: 123, runDelayNs: 456, majorFaults: 9 })
    // A kernel that keeps no schedstats reads all zeros: no evidence.
    expect(readHoldCounters(() => '0 0 0\n', () => 9)).toBeUndefined()
  })

  it('under the test setup the daemon\'s own ledger reads empty for a check, as the server\'s does', () => {
    const { t, step } = fakeProbe()
    step(4_000, { runDelayNs: ms(3_500) })
    expect(hostStarvedWithin(t.wall - 60_000, t.wall)).toEqual([])
    expect(episodes(t.wall - 60_000, t.wall)).toHaveLength(1)
  })
})

describe.skipIf(!fs.existsSync('/proc/self/schedstat'))('on this Linux host', () => {
  it('the counters read, all finite', () => {
    const c = readHoldCounters()
    expect(c).toBeDefined()
    for (const v of Object.values(c!)) expect(Number.isFinite(v)).toBe(true)
  })

  it('a real block of this loop in its own wait reads as its own, however loaded the machine', async () => {
    const holds: Array<{ cause: string }> = []
    const probe = startHostStarvedProbe({ onHold: (h) => holds.push(h) })!
    try {
      await new Promise((r) => setTimeout(r, HOST_STARVED_TICK_MS + 100))
      // Asleep in the kernel, off the run queue: what a spawnSync or a slow sync write does to the loop.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_300 + HOST_STARVED_TICK_MS)
      await new Promise((r) => setTimeout(r, HOST_STARVED_TICK_MS + 100))
    } finally {
      probe.stop()
    }
    expect(holds.length, 'the probe saw the hold').toBeGreaterThan(0)
    expect(holds.map((h) => h.cause)).not.toContain('starved')
  })
})
