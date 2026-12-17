/**
 * The kinds the Mac tells a host it drains (MAC_DRAINS) fit what every host keeps of them: a host
 * keeps the first DRAINS_CAP (leader-core.ts drainsOf), and one from before 2026-12-17 the first 32.
 * 2026-12-17: a 33rd kind ('start-dropped') pushed 'task-start' past 32, and every older host refused
 * its away starts ("your Mac runs an older Walnut that cannot take a session started here later").
 */
import { describe, expect, it } from 'vitest'
import { COMPANION_ONLY_V2_KINDS, LEGACY_HOST_DRAINS_CAP, MAC_DRAINS } from '../../../src/core/offline-merge/apply-v2.js'
import { DRAINS_CAP } from '../../../src/providers/leader-core.js'

describe('the kinds the Mac names to a host fit what the host keeps', () => {
  it('the whole list fits the host cap', () => {
    expect(MAC_DRAINS.length).toBeLessThanOrEqual(DRAINS_CAP)
    expect(new Set(MAC_DRAINS).size).toBe(MAC_DRAINS.length)
  })

  it.each(MAC_DRAINS.map((k, i) => [k, i] as const))('%s: within what an older host keeps, or a kind no host writes', (kind, i) => {
    if (i < LEGACY_HOST_DRAINS_CAP) return
    expect(COMPANION_ONLY_V2_KINDS as readonly string[]).toContain(kind)
  })

  it('companion-only kinds come last', () => {
    const tail = MAC_DRAINS.slice(MAC_DRAINS.length - COMPANION_ONLY_V2_KINDS.length)
    expect(tail).toEqual([...COMPANION_ONLY_V2_KINDS])
  })
})
