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
  const base = { sentAt: 10_000, sentOnHeardAt: 9_000, nextHeardAt: 12_000, sameLink: false, leftMs: 30_000, minMs: 2_000 }

  it('moves from a link silent since it went to one heard since', () => {
    expect(relayMovesOffSilentLink(base)).toBe(true)
    // Heard at the very moment it went still counts as silent since (passesSilentLeader).
    expect(relayMovesOffSilentLink({ ...base, sentOnHeardAt: 10_000 })).toBe(true)
  })

  it('stays where it went when that link spoke since, the other did not, or it is the same link', () => {
    expect(relayMovesOffSilentLink({ ...base, sentOnHeardAt: 10_001 })).toBe(false)
    expect(relayMovesOffSilentLink({ ...base, nextHeardAt: 10_000 })).toBe(false)
    expect(relayMovesOffSilentLink({ ...base, nextHeardAt: undefined })).toBe(false)
    expect(relayMovesOffSilentLink({ ...base, sameLink: true })).toBe(false)
  })

  it('never with too little time left for an attempt, nor for a relay that never went', () => {
    expect(relayMovesOffSilentLink({ ...base, leftMs: 1_999 })).toBe(false)
    expect(relayMovesOffSilentLink({ ...base, sentAt: undefined })).toBe(false)
  })
})
