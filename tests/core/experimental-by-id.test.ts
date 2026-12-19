/**
 * An experiment's switch is read by its id in one lookup (src/core/experimental.ts FEATURE_BY_ID),
 * never by searching the registry: every card and row asks on every draw (2026-12-11, his data:
 * 2 minutes of the Org page under live traffic spent 0.9 s in those searches).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EVERY_EXPERIMENT, EXPERIMENTAL_FEATURES, experimentalEnabled, keepsOwnSwitch, needsThreads } from '../../src/core/experimental'

afterEach(() => { vi.restoreAllMocks() })

describe('an experiment read by its id', () => {
  it('reads as the registry says, for every experiment and every way a switch is set', () => {
    const cases = [undefined, {}, { [EVERY_EXPERIMENT]: true }]
    for (const f of EXPERIMENTAL_FEATURES) {
      const own = 'ownSwitchOnly' in f && f.ownSwitchOnly === true
      // A part in the Threads set comes with Threads: it keeps no switch of its own (tests/core/threads-part-values.test.ts).
      const inSet = needsThreads(f.id) && 'inThreadsSet' in f && f.inThreadsSet === true
      expect(keepsOwnSwitch(f.id), f.id).toBe(own && !inSet)
      for (const flags of cases) {
        const every = (flags as Record<string, unknown> | undefined)?.[EVERY_EXPERIMENT] === true
        // A part of Threads: off while Threads are off; under Every experiment on, on in the set, else as before.
        const want = needsThreads(f.id) ? every && (inSet || !own || f.default) : (every && !own) || f.default
        expect(experimentalEnabled(flags, f.id), `${f.id} ${JSON.stringify(flags)}`).toBe(want)
      }
      expect(experimentalEnabled({ [f.id]: !f.default }, f.id), `${f.id} its own choice`).toBe(!f.default)
    }
  })

  it('never searches the registry', () => {
    const list = EXPERIMENTAL_FEATURES as unknown as unknown[]
    const searches = (['find', 'findIndex', 'some', 'filter'] as const).map((m) => vi.spyOn(list, m))
    for (let i = 0; i < 100; i++) for (const f of EXPERIMENTAL_FEATURES.slice(0, 10)) { experimentalEnabled({}, f.id); experimentalEnabled({ [EVERY_EXPERIMENT]: true }, f.id); keepsOwnSwitch(f.id) }
    for (const s of searches) expect(s).not.toHaveBeenCalled()
  })

  it('has one entry per id (a lookup by id keeps the last of two, where a search found the first)', () => {
    expect(new Set(EXPERIMENTAL_FEATURES.map((f) => f.id)).size).toBe(EXPERIMENTAL_FEATURES.length)
  })
})
