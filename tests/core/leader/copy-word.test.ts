/**
 * What a heartbeat says the companion's copy is behind on (src/core/leader/copy-word.ts): beats run beside
 * each other (the regular one, one sent at once after a write), and the word of an older look never goes out
 * after a newer one's, or a task just started here would read as free to start there. And the beat never waits for
 * the stores: one that throws or hangs makes the word `many`, and the beats and the restart notice go out in time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('copy-word'))
const h = vi.hoisted(() => ({ on: true, looks: [] as Array<(w: string[] | 'many') => void>, store: 'asked' as 'asked' | 'throws' | 'hangs', beats: [] as Array<Record<string, unknown>> }))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/replica-takeover.js')>()), leaderExperimentOn: async () => h.on }))
vi.mock('../../../src/core/replication/copy-behind.js', () => ({ tasksBehind: () => h.store === 'throws' ? Promise.reject(new Error('database is locked')) : new Promise((r) => { if (h.store === 'asked') h.looks.push(r) }) }))
vi.mock('../../../src/web/routes/events-v1.js', () => ({ forwardMobileEventToBridge: async (_kind: string, frame: Record<string, unknown>) => { h.beats.push(frame); return true } }))

import { WORD_MS, _resetCopyWordForTesting, copyWord } from '../../../src/core/leader/copy-word.js'
import { announceLeaderRestart, startLeaderHeartbeat } from '../../../src/core/leader/primary-leader.js'

beforeEach(() => { h.on = true; h.looks = []; h.store = 'asked'; h.beats = []; _resetCopyWordForTesting() })

describe('the word of the companion\'s copy', () => {
  it('an older look that ends last says what the newer one saw', async () => {
    const older = copyWord()
    await vi.waitFor(() => expect(h.looks).toHaveLength(1))
    const newer = copyWord()
    await vi.waitFor(() => expect(h.looks).toHaveLength(2))
    h.looks[1]!(['mtaskword-0001'])
    expect(await newer).toEqual({ tasksBehind: ['mtaskword-0001'] })
    h.looks[0]!([])
    expect(await older).toEqual({ tasksBehind: ['mtaskword-0001'] })
    // The next look speaks for itself.
    const next = copyWord()
    await vi.waitFor(() => expect(h.looks).toHaveLength(3))
    h.looks[2]!([])
    expect(await next).toEqual({ tasksBehind: [] })
  })

  it.each(['throws', 'hangs'] as const)('a store that %s: the beats go on and say `many`, the restart notice too', async (store) => {
    h.store = store
    const env = process.env.WALNUT_LEADER_HEARTBEAT_MS
    process.env.WALNUT_LEADER_HEARTBEAT_MS = '200'
    const beating = startLeaderHeartbeat()
    try {
      await vi.waitFor(() => expect(h.beats.length).toBeGreaterThan(2), { timeout: WORD_MS + 9_000 })
      expect(h.beats.every((b) => b.tasksBehind === 'many')).toBe(true)
      await announceLeaderRestart()
      await vi.waitFor(() => expect(h.beats.some((b) => typeof b.restartingMs === 'number' && b.tasksBehind === 'many')).toBe(true))
    } finally {
      beating.stop()
      if (env === undefined) delete process.env.WALNUT_LEADER_HEARTBEAT_MS
      else process.env.WALNUT_LEADER_HEARTBEAT_MS = env
    }
    // The store answers again: so does the word.
    h.store = 'asked'
    const word = copyWord()
    await vi.waitFor(() => expect(h.looks.length).toBeGreaterThan(0))
    for (const look of h.looks) look([])
    expect(await word).toEqual({ tasksBehind: [] })
  }, 30_000)

  it('with the switch off it says nothing and looks at nothing', async () => {
    h.on = false
    expect(await copyWord()).toEqual({})
    expect(h.looks).toHaveLength(0)
  })
})
