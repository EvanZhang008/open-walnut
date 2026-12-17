/**
 * Which of a leader's links a relay rides (src/providers/relay-link-core.ts): the tiers the gateway
 * and pickTrustedClient share (a fresh send passing over a link that missed a beat is the pick's,
 * tests/providers/gateway-identity-core.test.ts), and a relay in flight leaving a link that said
 * nothing since it went. The whole path on the real process manager:
 * tests/providers/leader-back-relay-twins-e2e.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { linkTier, relayMovesOffSilentLink } from '../../src/providers/relay-link-core.js'

const FRESH = 20_000
const QUIET = 45_000

describe('linkTier', () => {
  it('reads a link by when it was last heard, a link never heard as heard now', () => {
    expect(linkTier(1_000, 1_000 + FRESH, FRESH, QUIET)).toBe('fresh')
    expect(linkTier(1_000, 1_001 + FRESH, FRESH, QUIET)).toBe('suspect')
    expect(linkTier(1_000, 1_000 + QUIET, FRESH, QUIET)).toBe('suspect')
    expect(linkTier(1_000, 1_001 + QUIET, FRESH, QUIET)).toBe('quiet')
    expect(linkTier(undefined, 5_000, FRESH, QUIET)).toBe('fresh')
  })
})

describe('relayMovesOffSilentLink (a relay in flight)', () => {
  const base = { sentOn: 'old', sentAt: 10_000, sentOnHeardAt: 9_000, leftMs: 30_000, minMs: 2_000 }
  const to = (link: string, heardAt: number | undefined) => () => ({ link, heardAt })

  it('moves from a link silent since it went to one heard since', () => {
    expect(relayMovesOffSilentLink(base, to('new', 12_000))).toBe('new')
    // Heard at the very moment it went still counts as silent since (passesSilentLeader).
    expect(relayMovesOffSilentLink({ ...base, sentOnHeardAt: 10_000 }, to('new', 12_000))).toBe('new')
  })

  it('stays where it went when that link spoke since, the other did not, or the pick is the same link', () => {
    expect(relayMovesOffSilentLink({ ...base, sentOnHeardAt: 10_001 }, to('new', 12_000))).toBeNull()
    expect(relayMovesOffSilentLink(base, to('new', 10_000))).toBeNull()
    expect(relayMovesOffSilentLink(base, to('new', undefined))).toBeNull()
    expect(relayMovesOffSilentLink(base, to('old', 12_000))).toBeNull()
    expect(relayMovesOffSilentLink(base, () => null)).toBeNull()
  })

  it('never with too little time left, nor for a relay that never went, and then the pick is not asked at all', () => {
    let asked = 0
    const counted = () => { asked++; return { link: 'new', heardAt: 12_000 } }
    expect(relayMovesOffSilentLink({ ...base, leftMs: 1_999 }, counted)).toBeNull()
    expect(relayMovesOffSilentLink({ ...base, sentAt: undefined }, counted)).toBeNull()
    expect(relayMovesOffSilentLink({ ...base, sentOnHeardAt: 10_001 }, counted)).toBeNull()
    expect(asked).toBe(0)
  })
})
