/**
 * The oldest Claude Code each model runs on (src/core/hosts/claude-version-floor.ts), and the guard
 * that a model Walnut offers is never missing from it unseen.
 *
 * 2026-12-22: the sessions of a host moved to Opus 5.6 while its Claude Code was 2.1.322. The table
 * had no row for it, so readiness said nothing was wrong and every turn failed with "version 2.1.323
 * or newer is required".
 */
import { describe, expect, it } from 'vitest'
import { claudeCliFloorFor, claudeVersionAtLeast } from '../../src/core/hosts/claude-version-floor.js'
import { DEFAULT_MODEL } from '../../src/model/providers/defaults.js'
import { MODEL_CATALOG } from '../../src/model/providers/model-catalog.js'

/** Catalog models from 5.5 on whose oldest Claude Code nobody has seen a refusal name. */
const NO_FLOOR_KNOWN = ['sonnet-5-5', 'haiku-5-5']

/** "opus-5-6" of any provider's id of a Claude model from 5.5 on; null for an older one or another maker's. */
function newClaude(id: string): string | null {
  const m = /claude-([a-z]+)-(\d+)[-.](\d{1,2})(?!\d)/i.exec(id)
  if (!m) return null
  const [major, minor] = [Number(m[2]), Number(m[3])]
  return major > 5 || (major === 5 && minor >= 5) ? `${m[1]!.toLowerCase()}-${major}-${minor}` : null
}

describe('the oldest Claude Code a model runs on', () => {
  it('Opus 5.6 needs 2.1.323, by any provider id; 2.1.322 is too old for it and new enough for Opus 5.5', () => {
    for (const id of ['global.anthropic.claude-opus-5-6', 'claude-opus-5-6', 'anthropic/claude-opus-5.6', 'claude-opus-5-6[1m]']) {
      expect(claudeCliFloorFor(id), id).toEqual({ minVersion: '2.1.323', model: 'Opus 5.6' })
    }
    expect(claudeVersionAtLeast('2.1.322', claudeCliFloorFor('claude-opus-5-6')!.minVersion)).toBe(false)
    expect(claudeVersionAtLeast('2.1.322', claudeCliFloorFor('claude-opus-5-5')!.minVersion)).toBe(true)
    expect(claudeCliFloorFor('claude-opus-5-60')).toBeNull()
  })

  it('every new Claude model Walnut offers has its row, or is listed as one with no floor known', () => {
    const offered = new Set([DEFAULT_MODEL, ...Object.values(MODEL_CATALOG).flat().map((m) => m.id)].map(newClaude).filter((n): n is string => !!n))
    expect(offered.size).toBeGreaterThan(0)
    const missing = [...offered].filter((n) => !NO_FLOOR_KNOWN.includes(n) && !claudeCliFloorFor(`claude-${n}`))
    expect(missing, 'add its row to claude-version-floor.ts: the version the CLI\'s own refusal names').toEqual([])
  })
})
