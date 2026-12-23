/**
 * A test server started by hand waits while a Mac is busy (src/commands/ephemeral-load.ts).
 * 2026-12-23 00:49: one was started at load 130, past the test queue's own load rule, and the
 * load reached 205 two minutes later.
 */
import { describe, expect, it } from 'vitest'
import { ephemeralLoadWaitMs, ephemeralMaxLoad, waitForCalmMachine } from '../../src/commands/ephemeral-load.js'

/** A made-up machine: its load over time, on a clock that only sleeping moves. */
function machine(loadAt: (min: number) => number) {
  let t = 0
  const lines: string[] = []
  return {
    lines, minutes: () => t / 60_000,
    o: { load: () => loadAt(t / 60_000), now: () => t, sleep: async (ms: number) => { t += ms }, say: (l: string) => { lines.push(l) } },
  }
}

describe('the load a test server waits under', () => {
  it('is 8 per CPU on a Mac, none elsewhere, and the environment wins', () => {
    expect(ephemeralMaxLoad({}, 'darwin', 14)).toBe(112)
    expect(ephemeralMaxLoad({}, 'linux', 14)).toBe(0)
    expect(ephemeralMaxLoad({ WALNUT_EPHEMERAL_MAX_LOAD: '0' }, 'darwin', 14)).toBe(0)
    expect(ephemeralMaxLoad({ WALNUT_EPHEMERAL_MAX_LOAD: '40' }, 'linux', 14)).toBe(40)
    expect(ephemeralMaxLoad({ WALNUT_EPHEMERAL_MAX_LOAD: 'lots' }, 'darwin', 14)).toBe(112)
    expect(ephemeralLoadWaitMs({})).toBe(15 * 60_000)
    expect(ephemeralLoadWaitMs({ WALNUT_EPHEMERAL_LOAD_WAIT_MINUTES: '2' })).toBe(120_000)
  })

  it('starts at once on a calm machine, with no line, and with no limit at any load', async () => {
    const calm = machine(() => 112)
    expect(await waitForCalmMachine({ ...calm.o, max: 112, waitMs: 60_000 })).toBe('calm')
    const off = machine(() => 900)
    expect(await waitForCalmMachine({ ...off.o, max: 0, waitMs: 60_000 })).toBe('calm')
    const unread = machine(() => NaN)
    expect(await waitForCalmMachine({ ...unread.o, max: 112, waitMs: 60_000 })).toBe('calm')
    expect([...calm.lines, ...off.lines, ...unread.lines]).toEqual([])
    expect(calm.minutes() + off.minutes() + unread.minutes()).toBe(0)
  })

  it('waits while it is busy, says why once a minute, and starts when it eases', async () => {
    const m = machine((min) => (min < 3 ? 130 : 60))
    expect(await waitForCalmMachine({ ...m.o, max: 112, waitMs: 15 * 60_000 })).toBe('calm')
    expect(m.minutes()).toBe(3)
    expect(m.lines).toHaveLength(4)
    expect(m.lines[0]).toContain('busy (load 130, over 112)')
    expect(m.lines[0]).toContain('15 min at most')
    expect(m.lines[3]).toContain('the load is 60')
  })

  it('never waits for ever: it starts anyway once the wait is over, and says so', async () => {
    const m = machine(() => 300)
    expect(await waitForCalmMachine({ ...m.o, max: 112, waitMs: 15 * 60_000 })).toBe('waited')
    expect(m.minutes()).toBe(15)
    expect(m.lines.at(-1)).toContain('still 300 after 15 min: starting the test server anyway')
  })

  it('starts nothing once the process that asked for it is gone', async () => {
    const m = machine(() => 300)
    expect(await waitForCalmMachine({ ...m.o, max: 112, waitMs: 15 * 60_000, ownerGone: async () => m.minutes() >= 1 })).toBe('owner-gone')
    expect(m.minutes()).toBe(1)
  })
})
