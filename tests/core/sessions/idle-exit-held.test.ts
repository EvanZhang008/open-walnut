/**
 * The held-row log's own memory (src/core/sessions/idle-exit-held.ts): one row per reason per quiet
 * episode, a stopped session starts afresh, and the map stays bounded to the sessions still scanned.
 * Through the health monitor: tests/core/session-health-monitor-idle-held.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('idle-exit-held'))

import { IdleExitHeldLog, type IdleHeldNote } from '../../../src/core/sessions/idle-exit-held.js'
import { log } from '../../../src/logging/index.js'

const MIN = 60_000
const HELD = 'health monitor: idle exit held'
let info: ReturnType<typeof vi.spyOn>
const written = () => info.mock.calls.filter((c) => c[0] === HELD).map((c) => (c[1] as { sessionId: string; reason: string }))
const past = (over: Partial<IdleHeldNote> = {}): IdleHeldNote => ({
  why: { reason: 'team-active' }, raised: null, quietMs: 20 * MIN, episodeBaseMs: 1_000, dueMs: 15 * MIN, timeoutMs: 15 * MIN, ...over,
})

beforeEach(() => { info = vi.spyOn(log.session, 'info') })
afterEach(() => { vi.restoreAllMocks() })

describe('the held-row log', () => {
  it('writes each reason once per episode, never before the exit, and again in a new episode', async () => {
    const held = new IdleExitHeldLog()
    const s = { claudeSessionId: 'h-1' }
    expect(await held.note(s, past({ quietMs: 10 * MIN }))).toBe(false)
    expect(await held.note(s, past())).toBe(true)
    expect(await held.note(s, past({ why: { reason: 'host-busy' } }))).toBe(true)
    // Back to a reason already written this episode: no row.
    expect(await held.note(s, past())).toBe(false)
    expect(await held.note(s, past({ why: { reason: 'host-busy' } }))).toBe(false)
    // A base that moved forward is a new episode.
    expect(await held.note(s, past({ episodeBaseMs: 2_000 }))).toBe(true)
    expect(written().map((r) => r.reason)).toEqual(['team-active', 'host-busy', 'team-active'])
  })

  it('reads outliving sources only for the row it writes', async () => {
    const held = new IdleExitHeldLog()
    const sources = vi.fn(async () => ['background'])
    const why = { reason: 'outliving-work' as const, sources }
    await held.note({ claudeSessionId: 'h-src' }, past({ why, quietMs: 10 * MIN }))
    expect(sources).not.toHaveBeenCalled()
    await held.note({ claudeSessionId: 'h-src' }, past({ why }))
    await held.note({ claudeSessionId: 'h-src' }, past({ why }))
    expect(sources).toHaveBeenCalledTimes(1)
    expect(info.mock.calls.find((c) => c[0] === HELD)?.[1]).toMatchObject({ reason: 'outliving-work', sources: ['background'] })
  })

  it('forget: a stopped session writes again in its next life', async () => {
    const held = new IdleExitHeldLog()
    const s = { claudeSessionId: 'h-forget' }
    await held.note(s, past())
    held.forget('h-forget')
    expect(held.size).toBe(0)
    expect(await held.note(s, past())).toBe(true)
  })

  it('prune: past 200 sessions, those no longer scanned are dropped', async () => {
    const held = new IdleExitHeldLog()
    for (let i = 0; i < 200; i++) await held.note({ claudeSessionId: `h-${i}` }, past())
    held.prune(new Set(['h-0']))
    expect(held.size).toBe(200)
    await held.note({ claudeSessionId: 'h-200' }, past())
    held.prune(new Set(['h-0', 'h-200']))
    expect(held.size).toBe(2)
  })
})
